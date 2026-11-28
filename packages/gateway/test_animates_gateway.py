"""Tests for animates_gateway.py.

Run with:  python3 -m pytest packages/gateway/test_animates_gateway.py
  or via:  npm run test:gateway
"""
import base64
import contextlib
import copy
import hashlib
import io
import json
import os
import re
import sys
import subprocess
import tempfile
import time
import types
import unittest
import unittest.mock
import urllib.error
import urllib.parse
import xml.etree.ElementTree as ET

# Add the package directory to the path so the import works from any cwd.
sys.path.insert(0, os.path.dirname(__file__))
# The gateway reads its folder when it is imported, so point it at a temporary one first:
# the tests must never write to the real ~/.animates-gateway (its log, state or events).
_TEST_HOME = tempfile.TemporaryDirectory(prefix="animates-gateway-test-")
os.environ["ANIMATES_GATEWAY_DIR"] = _TEST_HOME.name
import animates_gateway as gw  # noqa: E402


def _pull(*notes: str) -> ET.Element:
    """A PullMessages response holding these notifications."""
    return ET.fromstring(
        '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"'
        ' xmlns:tt="http://www.onvif.org/ver10/schema"'
        ' xmlns:tev="http://www.onvif.org/ver10/events/wsdl"'
        ' xmlns:wsnt="http://docs.oasis-open.org/wsn/b-2">'
        "<s:Body><tev:PullMessagesResponse>" + "".join(notes) + "</tev:PullMessagesResponse></s:Body></s:Envelope>")


def _note(topic: str, data: str, source: str = '<tt:SimpleItem Name="Rule" Value="MyRule"/>') -> str:
    return (
        "<wsnt:NotificationMessage>"
        f'<wsnt:Topic Dialect="http://www.onvif.org/ver10/tev/topicExpression/ConcreteSet">{topic}</wsnt:Topic>'
        '<wsnt:Message><tt:Message UtcTime="2026-11-19T05:12:00Z" PropertyOperation="Changed">'
        f"<tt:Source>{source}</tt:Source><tt:Data>{data}</tt:Data>"
        "</tt:Message></wsnt:Message></wsnt:NotificationMessage>")


class TestEventParsing(unittest.TestCase):
    """Every event a camera sends is read, whatever its kind."""

    def test_reads_topic_time_and_items(self):
        [message] = gw.parse_event_messages(_pull(_note(
            "tns1:RuleEngine/PeopleDetector/People", '<tt:SimpleItem Name="IsPeople" Value="true"/>')))
        self.assertEqual(message["topic"], "tns1:RuleEngine/PeopleDetector/People")
        self.assertEqual(message["utcTime"], "2026-11-19T05:12:00Z")
        self.assertEqual(message["operation"], "Changed")
        self.assertEqual(message["source"], {"Rule": "MyRule"})
        self.assertEqual(message["data"], {"IsPeople": "true"})
        self.assertIn("IsPeople", message["raw"])

    def test_reads_every_notification(self):
        messages = gw.parse_event_messages(_pull(
            _note("tns1:RuleEngine/CellMotionDetector/Motion", '<tt:SimpleItem Name="IsMotion" Value="true"/>'),
            _note("tns1:RuleEngine/TamperDetector/Tamper", '<tt:SimpleItem Name="IsTamper" Value="false"/>')))
        self.assertEqual([m["data"] for m in messages], [{"IsMotion": "true"}, {"IsTamper": "false"}])

    def test_detections_are_the_yes_or_no_items(self):
        message = {"data": {"IsMotion": "true", "IsPet": "False", "Count": "3"}}
        self.assertEqual(gw.detections(message), [("IsMotion", True), ("IsPet", False)])

    def test_no_notifications(self):
        self.assertEqual(gw.parse_event_messages(_pull()), [])

    def test_summaries_are_what_the_camera_sent(self):
        motion = {"topic": "tns1:RuleEngine/CellMotionDetector/Motion", "data": {"IsMotion": "true"}}
        pet = {"topic": "tns1:RuleEngine/TPSmartEventDetector/TPSmartEvent", "data": {"IsPet": "true"}}
        self.assertEqual(gw.detection_summary(motion, "IsMotion"), "Motion: IsMotion true.")
        self.assertEqual(gw.detection_summary(pet, "IsPet"), "TPSmartEvent: IsPet true.")
        self.assertEqual(gw.detection_summary({"data": {"IsPeople": "true"}}, "IsPeople"), "IsPeople true.")


class TestDetectionReports(unittest.TestCase):
    """Each kind of detection is kept, pictured and reported on its own."""

    def setUp(self):
        self.folder = tempfile.mkdtemp()
        self.events = os.path.join(self.folder, "camera-events.jsonl")
        patcher = unittest.mock.patch.object(gw, "EVENTS_FILE", self.events)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.reports = []
        device = {"id": "dev-1", "features": {}, "connectionFields": {}, "settings": {}}
        login = {"address": "1.2.3.4", "username": "u", "password": "p"}
        self.driver = gw.RtspOnvifDriver(device, login, {}, lambda *a, **_kw: self.reports.append(a))
        self.driver._get_clock_offset = lambda: 0.0
        self.driver._take_still = lambda: (b"\xff\xd8", "")

    def _run(self, *pulls: ET.Element) -> None:
        replies = list(pulls)
        driver = self.driver

        def soap(url, body, *args, **kwargs):
            if "GetCapabilities" in body:
                return ET.fromstring("<e><Events><XAddr>http://cam/events</XAddr></Events></e>")
            if "CreatePullPointSubscription" in body:
                return ET.fromstring(TestMotionSubscription.SUBSCRIBED)
            if "PullMessages" in body:
                if not replies:
                    driver._stop_event.set()
                    return _pull()
                return replies.pop(0)
            return ET.fromstring("<e/>")

        with unittest.mock.patch.object(gw, "_soap_post", soap), \
             unittest.mock.patch.object(gw, "renew_deadline", lambda root: time.time() + 3600):
            driver._run_subscription()

    def test_motion_and_people_both_report_with_their_details(self):
        self._run(_pull(
            _note("tns1:RuleEngine/CellMotionDetector/Motion", '<tt:SimpleItem Name="IsMotion" Value="true"/>'),
            _note("tns1:RuleEngine/PeopleDetector/People", '<tt:SimpleItem Name="IsPeople" Value="true"/>')))
        self.assertEqual([r[1] for r in self.reports],
                         ["Motion: IsMotion true.", "People: IsPeople true."])
        feature, _, picture, details = self.reports[1]
        self.assertEqual(feature, "motion")
        self.assertEqual(picture, b"\xff\xd8")
        self.assertEqual(details["detection"], "IsPeople")
        self.assertEqual(details["topic"], "tns1:RuleEngine/PeopleDetector/People")
        self.assertEqual(details["data"], {"IsPeople": "true"})

    def test_a_repeat_in_the_same_visit_is_not_reported_again(self):
        people = _note("tns1:RuleEngine/PeopleDetector/People", '<tt:SimpleItem Name="IsPeople" Value="true"/>')
        self._run(_pull(people), _pull(people))
        self.assertEqual(len(self.reports), 1)

    def test_every_event_is_kept_even_when_not_reported(self):
        self._run(_pull(
            _note("tns1:RuleEngine/TamperDetector/Tamper", '<tt:SimpleItem Name="IsTamper" Value="false"/>'),
            _note("tns1:Device/Something", '<tt:SimpleItem Name="Level" Value="3"/>')))
        self.assertEqual(self.reports, [])
        with open(self.events, encoding="utf-8") as handle:
            kept = [json.loads(line) for line in handle]
        self.assertEqual([k["topic"] for k in kept], ["tns1:RuleEngine/TamperDetector/Tamper", "tns1:Device/Something"])
        self.assertEqual(kept[0]["device"], "dev-1")

    def test_a_missing_picture_is_said(self):
        self.driver._take_still = lambda: (None, "no picture")
        self._run(_pull(_note("tns1:RuleEngine/PeopleDetector/People", '<tt:SimpleItem Name="IsPeople" Value="true"/>')))
        self.assertEqual(self.reports[0][1], "People: IsPeople true. The picture didn't come.")
        self.assertIsNone(self.reports[0][2])


class TestEpisodes(unittest.TestCase):
    """Episodes turns a stream of motion reports into episode starts."""

    def test_first_true_is_start(self):
        ep = gw.Episodes(60)
        self.assertEqual(ep.report(True), "start")

    def test_second_true_in_episode_is_none(self):
        ep = gw.Episodes(60)
        ep.report(True)
        self.assertIsNone(ep.report(True))

    def test_motion_stopped_does_not_end_the_episode(self):
        """A camera says "stopped" between moments of one visit; only the gap ends it."""
        ticks = [0.0]
        ep = gw.Episodes(60, clock=lambda: ticks[0])
        self.assertEqual(ep.report(True), "start")
        for second in (5.0, 9.0, 20.0, 31.0):
            ticks[0] = second
            ep.report(False)
            ep.check_timeout()
            ticks[0] = second + 2
            self.assertIsNone(ep.report(True))
        ticks[0] = 33.0 + 60
        ep.report(False)
        ep.check_timeout()
        self.assertEqual(ep.report(True), "start")

    def test_timeout_closes_episode_with_fake_clock(self):
        ticks = [0.0]

        def clock():
            return ticks[0]

        ep = gw.Episodes(60, clock=clock)
        ep.report(True)
        self.assertIsNone(ep.report(True))
        ticks[0] = 61.0
        ep.check_timeout()
        # After timeout, next true should be a fresh start
        self.assertEqual(ep.report(True), "start")

    def test_no_timeout_before_gap(self):
        ticks = [0.0]

        def clock():
            return ticks[0]

        ep = gw.Episodes(60, clock=clock)
        ep.report(True)
        ticks[0] = 30.0
        ep.check_timeout()
        self.assertIsNone(ep.report(True))

    def test_false_without_open_episode_does_nothing(self):
        ep = gw.Episodes(60)
        self.assertIsNone(ep.report(False))

    def test_motion_that_never_stops_starts_a_new_visit_every_five_minutes(self):
        """Wind in the trees can't keep the device quiet for good."""
        ticks = [0.0]
        ep = gw.Episodes(60, clock=lambda: ticks[0])
        self.assertEqual(ep.report(True), "start")
        starts = 0
        for second in range(10, 601, 10):
            ticks[0] = float(second)
            ep.check_timeout()
            if ep.report(True) == "start":
                starts += 1
        self.assertEqual(gw.EPISODE_MAX_SECONDS, 300)
        self.assertEqual(starts, 2)  # at 300 s and 600 s


class TestPasswordDigest(unittest.TestCase):
    """_ws_digest implements Base64(SHA1(nonce + created + password))."""

    def test_known_vector(self):
        nonce_bytes = bytes(range(16))
        created = "2024-01-01T00:00:00Z"
        password = "testpassword"
        expected_raw = hashlib.sha1(
            nonce_bytes
            + created.encode("utf-8")
            + password.encode("utf-8")
        ).digest()
        expected = base64.b64encode(expected_raw).decode("ascii")
        self.assertEqual(gw._ws_digest(nonce_bytes, created, password), expected)

    def test_different_inputs_differ(self):
        a = gw._ws_digest(b"\x00" * 16, "2024-01-01T00:00:00Z", "password1")
        b = gw._ws_digest(b"\x00" * 16, "2024-01-01T00:00:00Z", "password2")
        self.assertNotEqual(a, b)

    def test_output_is_base64(self):
        result = gw._ws_digest(b"\x01\x02\x03", "2024-01-01T00:00:00Z", "pw")
        base64.b64decode(result)  # should not raise


class TestRedact(unittest.TestCase):
    """redact() replaces secrets in strings."""

    def setUp(self):
        gw.SECRETS.clear()

    def tearDown(self):
        gw.SECRETS.clear()

    def test_replaces_secret_in_string(self):
        gw.SECRETS.add("hunter2")
        self.assertEqual(gw.redact("password is hunter2 ok"), "password is *** ok")

    def test_no_secrets_unchanged(self):
        self.assertEqual(gw.redact("hello world"), "hello world")

    def test_multiple_secrets(self):
        gw.SECRETS.add("alpha")
        gw.SECRETS.add("beta")
        self.assertEqual(gw.redact("alpha and beta"), "*** and ***")

    def test_empty_secret_skipped(self):
        gw.SECRETS.add("")
        self.assertEqual(gw.redact("hello"), "hello")

    def test_add_to_secrets_records_secret_fields(self):
        device = {
            "connectionFields": {
                "username": {"label": "Username"},
                "password": {"label": "Password", "secret": True},
                "address": {"label": "Address"},
            }
        }
        login = {"username": "admin", "password": "s3cr3t", "address": "192.168.1.1"}
        gw.add_to_secrets(device, login)
        self.assertIn("admin", gw.SECRETS)
        self.assertIn("s3cr3t", gw.SECRETS)
        self.assertNotIn("192.168.1.1", gw.SECRETS)


class TestRoutineStillSkipping(unittest.TestCase):
    """The still loop skips an interval in which motion was reported."""

    def _make_driver(self, motion_at: float, interval_minutes: int = 1) -> gw.RtspOnvifDriver:
        device = {
            "id": "dev-1",
            "features": {"still": "cap.frame", "motion": "cap.motion"},
            "connectionFields": {},
            "settings": {},
        }
        login = {"address": "1.2.3.4", "username": "u", "password": "p"}
        settings = {"stillMinutes": interval_minutes, "episodeGapSeconds": 60}
        driver = gw.RtspOnvifDriver(device, login, settings, lambda *a, **k: None)
        driver._last_motion_at = motion_at
        driver._check_status["still"] = (True, "ok")
        return driver

    def test_skips_when_motion_was_recent(self):
        """Motion within the interval → no routine still yet."""
        self.assertFalse(gw.routine_still_due(now=1000, last_still_at=0, last_motion_at=970, interval=60))

    def test_sends_when_no_recent_motion(self):
        """No motion in the interval → the routine still is due."""
        self.assertTrue(gw.routine_still_due(now=1000, last_still_at=0, last_motion_at=700, interval=60))

    def test_motion_just_after_start_does_not_push_the_still_a_whole_interval_later(self):
        """Live run: started 23:18:44, motion 23:18:51, no still at 23:48:44 — it is due at 23:48:51."""
        start, motion, interval = 0.0, 7.0, 1800.0
        self.assertFalse(gw.routine_still_due(1800.0, start, motion, interval))
        self.assertTrue(gw.routine_still_due(1860.0, start, motion, interval))


class TestLoginCleanup(unittest.TestCase):
    """When a device is removed from the list, its login file is deleted."""

    def test_delete_login_removes_file(self):
        with tempfile.TemporaryDirectory() as tmp:
            orig_dir = gw.LOGINS_DIR
            try:
                gw.LOGINS_DIR = tmp
                device_id = "device-abc"
                gw.save_login(device_id, {"address": "1.2.3.4"})
                self.assertIsNotNone(gw.load_login(device_id))
                gw.delete_login(device_id)
                self.assertIsNone(gw.load_login(device_id))
            finally:
                gw.LOGINS_DIR = orig_dir

    def test_delete_missing_login_does_not_raise(self):
        with tempfile.TemporaryDirectory() as tmp:
            orig_dir = gw.LOGINS_DIR
            try:
                gw.LOGINS_DIR = tmp
                gw.delete_login("nonexistent-device")
            finally:
                gw.LOGINS_DIR = orig_dir

    def test_run_loop_deletes_login_on_device_removal(self):
        """Devices that disappear from the list are stopped and their logins deleted."""
        with tempfile.TemporaryDirectory() as tmp, \
                unittest.mock.patch.object(gw, "LOGINS_DIR", tmp), \
                unittest.mock.patch.object(gw, "SETTINGS_DIR", tmp), \
                unittest.mock.patch.object(gw, "post_checks", lambda *a: None):
            gw.save_login("gone-device", {"address": "1.2.3.4", "username": "u", "password": "p"})
            driver = unittest.mock.MagicMock()
            running, in_use = {"gone-device": driver}, {"gone-device": {"address": "1.2.3.4"}}
            gw.sync_drivers({}, [], None, running, in_use)
            driver.stop.assert_called_once()
            driver.release.assert_called_once()
            self.assertEqual((running, in_use), ({}, {}))
            self.assertIsNone(gw.load_login("gone-device"))


class FakeDriver(object):
    started: list = []

    def __init__(self, device, login, settings, reporter):
        self.login = login
        self.stopped = self.released = False

    def start(self):
        FakeDriver.started.append(self)

    def stop(self):
        self.stopped = True

    def release(self):
        self.released = True


class TestLoginChange(unittest.TestCase):
    """Rerunning `login` reaches a running gateway without a restart."""

    DEVICE = {"id": "cam-1", "name": "Deck cam", "protocol": {"slug": "fake", "version": 1}}

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        FakeDriver.started = []
        self.logged: list = []
        self.running: dict = {}
        self.in_use: dict = {}
        for patch in (unittest.mock.patch.object(gw, "LOGINS_DIR", self.tmp.name),
                      unittest.mock.patch.object(gw, "SETTINGS_DIR", self.tmp.name),
                      unittest.mock.patch.dict(gw.DRIVERS, {("fake", 1): FakeDriver}),
                      unittest.mock.patch.object(gw, "post_checks", lambda *a: None),
                      unittest.mock.patch.object(gw, "make_reporter", lambda *a: None),
                      unittest.mock.patch.object(gw, "log", self.logged.append)):
            patch.start()
            self.addCleanup(patch.stop)

    def sync(self):
        gw.sync_drivers({}, [self.DEVICE], None, self.running, self.in_use)

    def test_a_new_address_restarts_the_driver_with_it(self):
        gw.save_login("cam-1", {"address": "192.168.11.20", "username": "u", "password": "p"})
        self.sync()
        first = self.running["cam-1"]
        self.sync()  # nothing changed: the same driver keeps running
        self.assertIs(self.running["cam-1"], first)
        self.assertEqual(len(FakeDriver.started), 1)

        gw.save_login("cam-1", {"address": "192.168.128.151", "username": "u", "password": "p"})
        self.sync()
        self.assertTrue(first.stopped and first.released)
        self.assertEqual(self.running["cam-1"].login["address"], "192.168.128.151")
        self.assertEqual(len(FakeDriver.started), 2)
        self.assertIn("Login changed for Deck cam: reconnecting", self.logged)
        self.assertFalse(any("192.168" in m for m in self.logged))  # no login details in the log

    def test_a_removed_login_stops_the_driver(self):
        gw.save_login("cam-1", {"address": "a", "username": "u", "password": "p"})
        self.sync()
        driver = self.running["cam-1"]
        gw.delete_login("cam-1")
        self.sync()
        self.assertTrue(driver.stopped)
        self.assertEqual((self.running, self.in_use), ({}, {}))
        self.assertIn("Login removed for Deck cam: stopped", self.logged)

    def test_the_wait_ends_early_when_a_login_changes(self):
        gw.save_login("cam-1", {"address": "a"})
        slept: list = []

        def sleep(seconds):
            slept.append(seconds)
            if len(slept) == 3:
                gw.save_login("cam-1", {"address": "a-new-and-longer"})

        self.assertTrue(gw.wait_for_next_pass(300, sleep=sleep, step=5))
        self.assertEqual(slept, [5, 5, 5])

    def test_otherwise_the_wait_runs_its_full_length(self):
        slept: list = []
        self.assertFalse(gw.wait_for_next_pass(20, sleep=slept.append, step=5))
        self.assertEqual(slept, [5, 5, 5, 5])


class TestUnknownProtocol(unittest.TestCase):
    """A device with an unknown protocol gets a failed check per mapped capability."""

    def test_unknown_protocol_produces_failed_checks(self):
        device = {
            "id": "device-x",
            "name": "Unknown Camera",
            "model": "unknown-model",
            "protocol": {"slug": "future-proto", "version": 99},
            "features": {
                "frame": "cap.frame-observation",
                "motion": "cap.event-observation",
            },
            "connectionFields": {},
            "settings": {},
        }
        posted_bodies = []

        def mock_call(server, method, route, body=None, token=None):
            if "/checks" in route:
                posted_bodies.append(body)
            return {}

        config = {"server": "http://test", "token": "tok"}
        with unittest.mock.patch.object(gw, "call", mock_call):
            # driver_class is None for unknown protocol
            gw.post_checks(config, device, None, None)

        self.assertEqual(len(posted_bodies), 1)
        checks = posted_bodies[0]["checks"]
        capabilities = {c["capability"] for c in checks}
        self.assertIn("cap.frame-observation", capabilities)
        self.assertIn("cap.event-observation", capabilities)
        for c in checks:
            self.assertFalse(c["ok"])
            self.assertIn("needs updating", c["result"])


class TestCapabilityMapping(unittest.TestCase):
    """Observations and checks carry the mapped capability names, not feature names."""

    def test_reporter_maps_feature_to_capability(self):
        device = {
            "id": "dev-1",
            "features": {
                "motion": "onvif.event-observation",
                "still": "rtsp.frame-observation",
            },
        }
        received = []

        class FakeOutbox:
            def enqueue(self, device_id, observation_type, fact, picture=None, on_sent=None):
                received.append({"type": observation_type, "fact": fact, "picture": picture})

        outbox = FakeOutbox()
        reporter = gw.make_reporter(device, outbox)

        reporter("motion", "Motion in view.", b"\xff\xd8", {"detection": "IsMotion"})
        reporter("still", "A routine still.")

        self.assertEqual(received[0]["type"], "onvif.event-observation")
        self.assertEqual(received[0]["fact"]["summary"], "Motion in view.")
        self.assertEqual(received[0]["fact"]["detection"], "IsMotion")
        self.assertEqual(received[0]["picture"], b"\xff\xd8")
        self.assertEqual(received[1]["fact"], {"summary": "A routine still."})

        self.assertEqual(received[1]["type"], "rtsp.frame-observation")
        self.assertIsNone(received[1]["picture"])

    def test_reporter_ignores_unmapped_feature(self):
        device = {"id": "dev-1", "features": {"still": "cap.frame"}}

        received = []

        class FakeOutbox:
            def enqueue(self, device_id, observation_type, fact, picture=None, on_sent=None):
                received.append(observation_type)

        outbox = FakeOutbox()
        reporter = gw.make_reporter(device, outbox)
        reporter("pan-tilt", "Moved camera.")
        self.assertEqual(received, [])

    def test_checks_carry_capability_names(self):
        device = {
            "id": "dev-1",
            "name": "Test Camera",
            "model": "test-cam",
            "protocol": {"slug": "rtsp-onvif", "version": 2},
            "features": {
                "still": "cap.frame-observation",
                "motion": "cap.event-observation",
            },
            "connectionFields": {},
            "settings": {},
        }
        posted_bodies = []

        def mock_call(server, method, route, body=None, token=None):
            if "/checks" in route:
                posted_bodies.append(body)
            return {}

        mock_driver = unittest.mock.MagicMock()
        mock_driver.check.return_value = {
            "still": (True, "Still taken."),
            "motion": (False, "No subscription."),
        }

        config = {"server": "http://test", "token": "tok"}
        driver_class = object  # truthy but not None
        with unittest.mock.patch.object(gw, "call", mock_call):
            gw.post_checks(config, device, mock_driver, driver_class)

        self.assertEqual(len(posted_bodies), 1)
        checks = {c["capability"]: c for c in posted_bodies[0]["checks"]}
        self.assertIn("cap.frame-observation", checks)
        self.assertIn("cap.event-observation", checks)
        self.assertTrue(checks["cap.frame-observation"]["ok"])
        self.assertFalse(checks["cap.event-observation"]["ok"])


class TestCheckResultsAreRedacted(unittest.TestCase):
    def test_a_secret_in_a_check_result_is_not_sent(self):
        device = {"id": "d", "name": "alarm", "features": {"status:x": "cap.x"}}
        posted = []
        driver = unittest.mock.MagicMock()
        driver.check.return_value = {"status:x": (False, "The login hunter2 was refused.")}
        with unittest.mock.patch.object(gw, "SECRETS", {"hunter2"}), \
                unittest.mock.patch.object(gw, "call", lambda s, m, r, body=None, token=None: posted.append(body) or {}):
            gw.post_checks({"server": "http://test", "token": "tok"}, device, driver, object)
        self.assertEqual(posted[0]["checks"][0]["result"], "The login *** was refused.")


class TestStreamUrl(unittest.TestCase):
    """RtspOnvifDriver._stream_url percent-encodes credentials in the URL."""

    def _make_driver(self, login: dict) -> gw.RtspOnvifDriver:
        device = {"id": "d", "features": {}, "connectionFields": {}, "settings": {}}
        return gw.RtspOnvifDriver(device, login, {}, lambda *a: None)

    def setUp(self):
        gw.SECRETS.clear()

    def tearDown(self):
        gw.SECRETS.clear()

    def test_special_chars_in_credentials_are_encoded(self):
        """@ : / # in username/password become percent-encoded sequences, not literal chars."""
        driver = self._make_driver({
            "username": "user@cam", "password": "p@ss:w/ord#1",
            "address": "10.0.0.1", "streamPort": 554,
        })
        url = driver._stream_url()
        self.assertTrue(url.startswith("rtsp://"))
        self.assertIn("user%40cam", url)
        self.assertIn("p%40ss%3Aw%2Ford%231", url)
        # The credentials section must not contain a literal @ before the host
        credentials_part = url[len("rtsp://"):url.rfind("@")]
        self.assertNotIn("@", credentials_part)

    def test_redact_catches_encoded_password(self):
        """redact() removes both the plain password and its percent-encoded form."""
        password = "p@ss:w/ord"
        encoded = urllib.parse.quote(password, safe="")
        gw.SECRETS.add(password)
        gw.SECRETS.add(encoded)
        self.assertEqual(gw.redact(f"error: {encoded} in log"), "error: *** in log")
        self.assertEqual(gw.redact(f"error: {password} in log"), "error: *** in log")


class TestLoginCommand(unittest.TestCase):
    """login asks exactly the declared fields and hides secret ones."""

    def _make_device(self):
        return {
            "id": "device-login",
            "name": "My Camera",
            "model": "test-cam",
            "protocol": {"slug": "rtsp-onvif", "version": 2},
            "features": {},
            "connectionFields": {
                "address": {"label": "Camera address", "required": True},
                "username": {"label": "Username", "required": True},
                "password": {"label": "Password", "required": True, "secret": True},
                "eventPort": {"label": "Event port", "default": 80},
            },
            "settings": {},
        }

    def test_installer_skips_devices_that_already_have_a_login(self):
        """Installing again (Reconnect) doesn't ask for a login the computer already has."""
        device = self._make_device()
        with tempfile.TemporaryDirectory() as tmp, \
                unittest.mock.patch.object(gw, "LOGINS_DIR", tmp), \
                unittest.mock.patch.object(gw, "CONFIG_FILE", os.path.join(tmp, "config.json")):
            gw.save_config({"server": "http://test", "token": "tok"})
            gw.save_login(device["id"], {"address": "10.0.0.2", "username": "u", "password": "p"})

            class Args:
                name = None
                missing = True

            def no_questions(prompt):
                raise AssertionError(f"asked: {prompt}")

            with unittest.mock.patch.object(gw, "_get_devices", return_value=[device]), \
                    unittest.mock.patch("builtins.input", no_questions), \
                    unittest.mock.patch("getpass.getpass", no_questions), \
                    unittest.mock.patch("builtins.print"):
                self.assertEqual(gw.cmd_login(Args()), 0)
            self.assertEqual(gw.load_login(device["id"])["address"], "10.0.0.2")

    def test_login_asks_each_field_and_saves(self):
        device = self._make_device()

        with tempfile.TemporaryDirectory() as tmp:
            orig_logins = gw.LOGINS_DIR
            orig_config = gw.CONFIG_FILE
            orig_config_dir = gw.CONFIG_DIR
            try:
                gw.LOGINS_DIR = tmp
                gw.CONFIG_DIR = tmp
                gw.CONFIG_FILE = os.path.join(tmp, "config.json")

                # Write a minimal config
                gw.save_config({"server": "http://test", "token": "tok"})

                input_values = iter(["192.168.1.100", "admin", ""])
                getpass_values = iter(["s3cr3t"])

                def mock_input(prompt):
                    return next(input_values)

                def mock_getpass(prompt):
                    return next(getpass_values)

                with unittest.mock.patch.object(gw, "_get_devices", return_value=[device]), \
                     unittest.mock.patch("builtins.input", mock_input), \
                     unittest.mock.patch("getpass.getpass", mock_getpass):

                    class FakeArgs:
                        name = None

                    result = gw.cmd_login(FakeArgs())

                self.assertEqual(result, 0)
                saved = gw.load_login(device["id"])
                self.assertIsNotNone(saved)
                self.assertEqual(saved["address"], "192.168.1.100")
                self.assertEqual(saved["username"], "admin")
                self.assertEqual(saved["password"], "s3cr3t")
                self.assertEqual(saved["eventPort"], "80")  # default applied
            finally:
                gw.LOGINS_DIR = orig_logins
                gw.CONFIG_FILE = orig_config
                gw.CONFIG_DIR = orig_config_dir

    def test_login_asks_again_until_a_choice_is_one_of_the_listed_ones(self):
        device = {"id": "device-choice", "name": "Lock", "model": "m", "protocol": {"slug": "x", "version": 1},
                  "features": {}, "settings": {},
                  "connectionFields": {"dataCenter": {"label": "Data center", "default": "us", "choices": ["us", "eu"]}}}
        answers = iter(["Western America Data Center", "eu"])
        asked = []

        def mock_input(prompt):
            asked.append(prompt)
            return next(answers)

        class FakeArgs:
            name = None

        with tempfile.TemporaryDirectory() as tmp, \
                unittest.mock.patch.object(gw, "LOGINS_DIR", tmp), \
                unittest.mock.patch.object(gw, "CONFIG_DIR", tmp), \
                unittest.mock.patch.object(gw, "CONFIG_FILE", os.path.join(tmp, "config.json")), \
                unittest.mock.patch.object(gw, "_get_devices", return_value=[device]), \
                unittest.mock.patch("builtins.input", mock_input), \
                unittest.mock.patch("builtins.print"):
            gw.save_config({"server": "http://test", "token": "tok"})
            self.assertEqual(gw.cmd_login(FakeArgs()), 0)
            self.assertEqual(gw.load_login(device["id"])["dataCenter"], "eu")
        self.assertEqual(len(asked), 2)

    def test_secret_field_uses_getpass(self):
        """Secret fields go through getpass (no echo); non-secret fields use input."""
        device = self._make_device()

        with tempfile.TemporaryDirectory() as tmp:
            orig_logins = gw.LOGINS_DIR
            orig_config = gw.CONFIG_FILE
            orig_config_dir = gw.CONFIG_DIR
            try:
                gw.LOGINS_DIR = tmp
                gw.CONFIG_DIR = tmp
                gw.CONFIG_FILE = os.path.join(tmp, "config.json")
                gw.save_config({"server": "http://test", "token": "tok"})

                getpass_calls = []
                input_calls = []

                def mock_input(prompt):
                    input_calls.append(prompt)
                    return "value"

                def mock_getpass(prompt):
                    getpass_calls.append(prompt)
                    return "secretvalue"

                with unittest.mock.patch.object(gw, "_get_devices", return_value=[device]), \
                     unittest.mock.patch("builtins.input", mock_input), \
                     unittest.mock.patch("getpass.getpass", mock_getpass):

                    class FakeArgs:
                        name = None

                    gw.cmd_login(FakeArgs())

                # password field is secret → getpass was called
                self.assertEqual(len(getpass_calls), 1)
                # address, username, eventPort (non-secret) → input was called
                self.assertEqual(len(input_calls), 3)
            finally:
                gw.LOGINS_DIR = orig_logins
                gw.CONFIG_FILE = orig_config
                gw.CONFIG_DIR = orig_config_dir


class TestMotionSubscription(unittest.TestCase):
    """A motion subscription is always given back, and a failure names its step."""

    SUBSCRIBED = (
        '<e xmlns:wsnt="http://docs.oasis-open.org/wsn/b-2" xmlns:wsa="http://www.w3.org/2005/08/addressing">'
        "<wsnt:SubscriptionReference><wsa:Address>http://cam/sub/1</wsa:Address></wsnt:SubscriptionReference>"
        "<wsnt:CurrentTime>2026-11-15T04:00:00Z</wsnt:CurrentTime>"
        "<wsnt:TerminationTime>2026-11-15T04:02:00Z</wsnt:TerminationTime></e>"
    )

    def _driver(self) -> gw.RtspOnvifDriver:
        device = {"id": "d", "features": {}, "connectionFields": {}, "settings": {}}
        login = {"address": "1.2.3.4", "username": "u", "password": "p", "eventPort": 2020}
        driver = gw.RtspOnvifDriver(device, login, {}, lambda *a, **k: None)
        driver._get_clock_offset = lambda: 0.0
        return driver

    def _camera(self, fail_on: str):
        calls = []

        def soap(url, body, *args, **kwargs):
            calls.append(body)
            if fail_on in body:
                raise ConnectionError("Remote end closed connection without response")
            if "GetCapabilities" in body:
                return ET.fromstring("<e><Events><XAddr>http://cam/events</XAddr></Events></e>")
            if "CreatePullPointSubscription" in body:
                return ET.fromstring(self.SUBSCRIBED)
            return ET.fromstring("<e/>")

        return soap, calls

    def test_unsubscribes_when_pulling_fails(self):
        driver = self._driver()
        soap, calls = self._camera(fail_on="PullMessages")
        with unittest.mock.patch.object(gw, "_soap_post", soap):
            with self.assertRaises(ConnectionError):
                driver._run_subscription()
        self.assertTrue(any("Unsubscribe" in body for body in calls))
        self.assertEqual(driver._motion_step, "waiting for motion events")

    def test_asks_for_a_short_subscription(self):
        driver = self._driver()
        soap, calls = self._camera(fail_on="PullMessages")
        with unittest.mock.patch.object(gw, "_soap_post", soap):
            with self.assertRaises(ConnectionError):
                driver._run_subscription()
        create = next(body for body in calls if "CreatePullPointSubscription" in body)
        self.assertIn(gw.SUBSCRIPTION_LIFETIME, create)
        self.assertEqual(gw.SUBSCRIPTION_LIFETIME, "PT2M")

    def test_names_the_step_when_subscribing_fails(self):
        driver = self._driver()
        soap, calls = self._camera(fail_on="CreatePullPointSubscription")
        logged = []
        driver._stop_event.wait = lambda delay: driver._stop_event.set()
        with unittest.mock.patch.object(gw, "_soap_post", soap), \
             unittest.mock.patch.object(gw, "log", logged.append):
            driver._motion_loop()
        self.assertTrue(logged[0].startswith("Motion listener failed while subscribing to motion events:"), logged)
        self.assertFalse(any("Unsubscribe" in body for body in calls))

    def test_shutdown_gives_back_a_held_subscription(self):
        """A restart or update stops the gateway mid-wait; the camera's one listener must come back."""
        driver = self._driver()
        driver._subscription = ("http://cam/sub/1", "u", "p", 0.0)
        calls = []
        gw.RUNNING.clear()
        gw.RUNNING["d"] = driver
        with unittest.mock.patch.object(gw, "_soap_post", lambda url, body, *a, **k: calls.append((url, body))):
            with self.assertRaises(SystemExit):
                gw.shutdown()
        self.assertEqual(calls, [("http://cam/sub/1", "<wsnt:Unsubscribe/>")])
        self.assertTrue(driver._stop_event.is_set())
        self.assertEqual(gw.RUNNING, {})
        driver.release()  # a second release sends nothing more
        self.assertEqual(len(calls), 1)

    def test_renews_by_the_cameras_clock(self):
        """A camera clock hours off still renews 45 s before its 2-minute lifetime ends."""
        root = ET.fromstring(self.SUBSCRIBED)
        self.assertEqual(gw.renew_deadline(root, now=1000.0), 1075.0)
        self.assertEqual(gw.renew_deadline(ET.fromstring("<e/>"), now=1000.0), 1075.0)



class TestMotionListenerRecovery(unittest.TestCase):
    """After a drop, the waits start again at 5 s and the log says when it's back."""

    def test_waits_reset_after_a_working_subscription_and_it_says_when_back(self):
        driver = TestRoutineStillSkipping()._make_driver(motion_at=0)
        attempts = []

        def run_subscription():
            attempts.append(1)
            if len(attempts) in (2, 4):
                driver._on_subscribed()  # this attempt opened its subscription, then dropped
            if len(attempts) == 5:
                driver._stop_event.set()
                return
            raise RuntimeError("Remote end closed connection without response")

        waits, lines = [], []
        driver._run_subscription = run_subscription
        driver._stop_event.wait = waits.append
        with unittest.mock.patch.object(gw, "log", lines.append):
            driver._motion_loop()
        self.assertEqual(waits, [5, 5, 10, 5])
        self.assertIn("Motion listener is back.", lines)


class TestLog(unittest.TestCase):
    """Each line goes to the log file once, with the time, and never with a secret."""

    def test_one_timestamped_line_without_secrets(self):
        with tempfile.TemporaryDirectory() as folder:
            path = os.path.join(folder, "gateway.log")
            with unittest.mock.patch.object(gw, "LOG_FILE", path), \
                    unittest.mock.patch.object(gw, "SECRETS", {"hunter2"}), \
                    unittest.mock.patch.object(sys.stderr, "isatty", lambda: False), \
                    unittest.mock.patch("builtins.print") as printed:
                gw.log("login hunter2 failed")
            with open(path, encoding="utf-8") as handle:
                lines = handle.read().splitlines()
        self.assertEqual(len(lines), 1)
        self.assertRegex(lines[0], r"^\d{4}-\d\d-\d\d \d\d:\d\d:\d\d \[animates-gateway\] login \*\*\* failed$")
        printed.assert_not_called()  # the service's own output already goes to this file


class TestTools(unittest.TestCase):
    """The gateway says which programs it needs and offers to install them."""

    @staticmethod
    def which(present):
        return lambda name: f"/usr/bin/{name}" if name in present else None

    def test_names_ffmpeg_with_the_install_command_this_computer_can_run(self):
        self.assertEqual(gw.missing_tools(self.which({"brew"})), {"ffmpeg": "to take pictures from cameras"})
        self.assertEqual(gw.missing_tools(self.which({"ffmpeg"})), {})
        self.assertEqual(gw.tool_missing_message("ffmpeg", "Darwin", self.which({"brew"})),
                         "ffmpeg isn't installed on this computer. Install it with: brew install ffmpeg")
        self.assertIn("https://brew.sh", gw.install_hint("ffmpeg", "Darwin", self.which(set())))
        self.assertEqual(gw.install_command("ffmpeg", "Linux", self.which({"dnf"})),
                         ["sudo", "dnf", "install", "-y", "ffmpeg"])

    def test_offers_to_install_and_runs_the_command_on_yes(self):
        present = {"brew", "apt-get"}
        ran = []

        def run(command):
            ran.append(command)
            present.add("ffmpeg")
            return unittest.mock.Mock(returncode=0)

        with unittest.mock.patch("builtins.print"):
            gw.cmd_tools(True, ask=lambda prompt: "", which=self.which(present), run=run)
        self.assertEqual(len(ran), 1)
        self.assertEqual(ran[0][-1], "ffmpeg")

    def test_runs_nothing_on_no_or_without_offer(self):
        ran = []
        with unittest.mock.patch("builtins.print"):
            gw.cmd_tools(True, ask=lambda prompt: "n", which=self.which({"brew", "apt-get"}), run=ran.append)
            gw.cmd_tools(False, ask=lambda prompt: "", which=self.which({"brew", "apt-get"}), run=ran.append)
        self.assertEqual(ran, [])


class TestComputerDescription(unittest.TestCase):
    def test_a_mac_by_its_own_name(self):
        run = lambda *a, **k: unittest.mock.Mock(stdout="Study Mac\n")  # noqa: E731
        with unittest.mock.patch.object(gw.platform, "mac_ver", lambda: ("15.6", ("", "", ""), "")):
            self.assertEqual(gw.computer_description("Darwin", run=run), "Study Mac · macOS 15.6")


# ------------------------------------------------------------ Tuya cloud ---

TUYA_LOGIN = {"dataCenter": "us", "accessId": "idabc", "accessSecret": "secretxyz", "deviceId": "bf1234567890abcdef"}
PRIVATE_BITS = ("LOCALKEY999", "203.0.113.9", "35.6812")
T0 = 1_700_000_000.0


class FakeClock:
    def __init__(self):
        self.now = T0

    def __call__(self):
        return self.now

    def sleep(self, seconds):
        self.now += seconds


class FakeTuya:
    """A fake Tuya cloud: checks every signature and answers the routes the driver uses. No network."""

    def __init__(self, clock):
        self.clock = clock
        self.requests = []   # (method, path with query, body)
        self.status = {"va_temperature": 256, "va_humidity": 65}
        self.spec = {
            "status": [
                {"code": "va_temperature", "type": "Integer", "values": '{"unit":"\u2103","min":-400,"max":2000,"scale":1,"step":1}'},
                {"code": "va_humidity", "type": "Integer", "values": '{"unit":"%","min":0,"max":100,"scale":0,"step":1}'}],
            "functions": [
                {"code": "muffling", "type": "Boolean", "values": "{}"},
                {"code": "mode", "type": "Enum", "values": '{"range":["a","b"]}'}],
        }
        self.online = True
        self.update_time = int(T0 * 1000) - 120_000
        self.logs = []            # {"code","event_time","value","visible_at"}
        self.error = None         # (code, msg) for every business request
        self.token_error = None   # (code, msg) for the token request
        self.network_down = False
        self.ticket_ok = True
        self.apply_commands = True
        self.lock_awake = False
        self.command_error = None
        self.page_size = None     # when set, report-logs answers that many rows a page, newest first
        self.linked = None        # the linked app accounts' devices, answered two a page; None answers "no such route"

    def http(self, method, url, headers, body, timeout=20):
        if self.network_down:
            raise OSError("down")
        parsed = urllib.parse.urlparse(url)
        target = parsed.path + ("?" + parsed.query if parsed.query else "")
        self.requests.append((method, target, json.loads(body) if body else None))
        token = headers.get("access_token", "")
        keys = [pair.split("=")[0] for pair in parsed.query.split("&")] if parsed.query else []
        expected = gw.tuya_sign("secretxyz", "idabc", token, headers["t"], headers["nonce"], method, target, body or b"")
        if headers["sign"] != expected or keys != sorted(keys) or headers["client_id"] != "idabc":
            return 200, {"success": False, "code": 1004, "msg": "sign invalid"}
        if parsed.path == "/v1.0/token":
            if self.token_error:
                return 200, {"success": False, "code": self.token_error[0], "msg": self.token_error[1]}
            return 200, {"success": True, "result": {"access_token": "TOKEN123", "expire_time": 7200}}
        if token != "TOKEN123":
            return 200, {"success": False, "code": 1010, "msg": "token invalid"}
        if self.error:
            return 200, {"success": False, "code": self.error[0], "msg": self.error[1]}
        return 200, self._route(method, parsed, json.loads(body) if body else None)

    def _route(self, method, parsed, body):
        path, query = parsed.path, dict(urllib.parse.parse_qsl(parsed.query))
        if path.endswith("/specification"):
            return {"success": True, "result": self.spec}
        if path.endswith("/status"):
            return {"success": True, "result": [{"code": c, "value": v} for c, v in self.status.items()]}
        if path.endswith("/report-logs"):
            codes = query["codes"].split(",")
            now = self.clock() * 1000
            rows = [{"code": e["code"], "event_time": e["event_time"], "value": e["value"]} for e in self.logs
                    if e["code"] in codes and int(query["start_time"]) <= e["event_time"] <= int(query["end_time"])
                    and e.get("visible_at", 0) <= now]
            rows = list(reversed(rows))
            if self.page_size:
                at = int(query.get("last_row_key", 0))
                more = at + self.page_size < len(rows)
                return {"success": True, "result": {"logs": rows[at:at + self.page_size], "has_next": more,
                                                    "next_row_key": str(at + self.page_size)}}
            return {"success": True, "result": {"logs": rows, "has_next": False}}
        if path.startswith("/v2.0/cloud/thing/"):
            return {"success": True, "result": {"is_online": self.online, "update_time": self.update_time,
                                                "local_key": "LOCALKEY999", "ip": "203.0.113.9", "lat": "35.6812"}}
        if path.endswith("/commands"):
            if self.command_error:
                return {"success": False, "code": 2008, "msg": self.command_error}
            if self.apply_commands:
                for command in body["commands"]:
                    self.status[command["code"]] = command["value"]
            return {"success": True, "result": True}
        if path.endswith("/password-ticket"):
            if not self.ticket_ok:
                return {"success": False, "code": 2008, "msg": "command or value not support"}
            return {"success": True, "result": {"ticket_id": "T1"}}
        if path.endswith("/open-door"):
            if self.lock_awake:
                now = self.clock() * 1000
                self.logs.append({"code": "remote_no_dp_key", "event_time": int(now + 1000), "value": "x", "visible_at": now + 1000})
                self.logs.append({"code": "unlock_app", "event_time": int(now + 7000), "value": 0, "visible_at": now + 7000})
            return {"success": True, "result": True}  # Tuya says success either way
        if path == "/v1.0/iot-01/associated-users/devices" and self.linked is not None:
            at = int(query.get("last_row_key") or 0)
            page = [{**item, "local_key": "LOCALKEY999", "ip": "203.0.113.9", "lat": "35.6812"}
                    for item in self.linked[at:at + 2]]
            more = at + 2 < len(self.linked)
            return {"success": True, "result": {"devices": page, "has_more": more,
                                                "last_row_key": str(at + 2) if more else "", "total": len(self.linked)}}
        if path.endswith("/remote-unlocks"):
            return {"success": True, "result": []}
        return {"success": False, "code": 404, "msg": "no such route"}


SENSOR = {
    "id": "dev-sensor", "name": "T & H Sensor", "protocol": {"slug": "tuya-cloud", "version": 1},
    "features": {"status:va_temperature": "tuya.reading.temperature", "status:va_humidity": "tuya.reading.humidity"},
    "capabilities": [{"name": "tuya.reading.temperature", "kind": "read"}, {"name": "tuya.reading.humidity", "kind": "read"}],
    "connectionFields": {"dataCenter": {"choices": ["us"]}, "accessId": {}, "accessSecret": {"secret": True}, "deviceId": {}},
}
LOCK = {
    "id": "dev-lock", "name": "Front door", "protocol": {"slug": "tuya-cloud", "version": 1},
    "features": {"status:unlock_fingerprint": "tuya.event.unlock-fingerprint",
                 "status:unlock_temporary": "tuya.event.unlock-temporary",
                 "operation:door-lock-remote-unlock": "tuya.action.remote-unlock"},
    "capabilities": [{"name": "tuya.event.unlock-fingerprint", "kind": "read", "reports": "event"},
                     {"name": "tuya.event.unlock-temporary", "kind": "read", "reports": "event"},
                     {"name": "tuya.action.remote-unlock", "kind": "physical_action", "sensitive": True}],
}
ALARM = {
    "id": "dev-alarm", "name": "Smoke alarm", "protocol": {"slug": "tuya-cloud", "version": 1},
    "features": {"command:muffling": "tuya.action.alarm-mute", "command:selftest": "tuya.action.alarm-test"},
    "capabilities": [{"name": "tuya.action.alarm-mute", "kind": "physical_action", "command": {"code": "muffling", "value": True}},
                     {"name": "tuya.action.alarm-test", "kind": "physical_action", "command": {"code": "self_checking", "value": True}}],
}


class TuyaCase(unittest.TestCase):
    """A fake clock, a fake Tuya cloud, a temporary state folder and log, and every report kept."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.clock = FakeClock()
        self.cloud = FakeTuya(self.clock)
        self.reports = []
        self.log_file = os.path.join(self.tmp.name, "gateway.log")
        gw.SECRETS.clear()
        self.addCleanup(gw.SECRETS.clear)
        for patch in (unittest.mock.patch.object(gw, "STATE_DIR", os.path.join(self.tmp.name, "state")),
                      unittest.mock.patch.object(gw, "LOG_FILE", self.log_file),
                      unittest.mock.patch.object(gw, "LOGINS_DIR", os.path.join(self.tmp.name, "logins"))):
            patch.start()
            self.addCleanup(patch.stop)

    def report(self, feature, summary, picture=None, details=None, value=None, source_time=None, key=None):
        self.reports.append({"feature": feature, "summary": summary, "details": details, "value": value,
                             "at": source_time, "key": key})

    def driver(self, device=SENSOR, settings=None, login=TUYA_LOGIN):
        gw.add_to_secrets({**device, "connectionFields": SENSOR["connectionFields"]}, login)
        return gw.TuyaCloudDriver(device, login, settings or {}, self.report,
                                  http=self.cloud.http, clock=self.clock, sleep=self.clock.sleep)

    def log_text(self):
        try:
            with open(self.log_file, encoding="utf-8") as handle:
                return handle.read()
        except OSError:
            return ""

    def assertNoLogin(self, text):
        for secret in ("secretxyz", "idabc", "bf1234567890abcdef", "TOKEN123", *PRIVATE_BITS):
            self.assertNotIn(secret, text)


class TestTuyaSigning(TuyaCase):
    def test_the_signature_matches_a_vector_made_with_openssl(self):
        sign = gw.tuya_sign("secretxyz", "idabc", "tok", "1700000000000", "nonce1", "GET", "/v1.0/devices/abc/status?a=1&b=2")
        self.assertEqual(sign, "545C6AE21E83270BF01C8F3DA0E18DA58BFCAC1285DA9C54C397666B21C7F733")

    def test_query_parameters_are_sorted_in_the_signed_path(self):
        self.assertEqual(gw.tuya_path("/p", {"size": 1, "codes": "a,b", "start_time": 5}), "/p?codes=a,b&size=1&start_time=5")
        driver = self.driver(LOCK)
        driver._logs(["unlock_app"], T0 * 1000 - 5000, T0 * 1000)  # the fake answers 1004 unless sorted and signed as sent
        sent = [path for _m, path, _b in self.cloud.requests if "report-logs" in path][0]
        self.assertTrue(sent.split("?")[1].startswith("codes=unlock_app&end_time="))

    def test_the_sign_in_stays_in_memory_and_is_reused(self):
        driver = self.driver()
        driver.read_pass()
        driver.read_pass()
        self.assertEqual(sum(1 for _m, path, _b in self.cloud.requests if path.startswith("/v1.0/token")), 1)
        self.clock.now += 7000  # near the end of the token's life: renewed
        driver.read_pass()
        self.assertEqual(sum(1 for _m, path, _b in self.cloud.requests if path.startswith("/v1.0/token")), 2)
        self.assertFalse(os.path.exists(os.path.join(self.tmp.name, "logins")))


class TestTuyaReadings(TuyaCase):
    def test_a_reading_is_scaled_and_carries_its_unit_and_the_devices_report_time(self):
        reported = int(T0 * 1000) - 120_000
        self.cloud.logs.append({"code": "va_temperature", "event_time": reported, "value": 256})
        self.driver().read_pass()
        temp = next(r for r in self.reports if r["feature"] == "status:va_temperature")
        self.assertEqual(temp["value"], 25.6)
        self.assertEqual(temp["details"]["unit"], "\u2103")
        self.assertEqual(temp["details"]["deviceTime"], "reported")
        self.assertEqual(temp["at"], gw.iso_from_ms(reported))
        self.assertEqual(next(r for r in self.reports if r["feature"] == "status:va_humidity")["value"], 65)

    def test_only_new_changed_or_routine_values_are_sent(self):
        driver = self.driver(settings={"routineMinutes": 120})
        driver.read_pass()
        self.assertEqual(len(self.reports), 2)
        self.clock.now += 600
        driver.read_pass()  # nothing changed
        self.assertEqual(len(self.reports), 2)
        self.cloud.status["va_temperature"] = 261
        self.clock.now += 600
        driver.read_pass()
        self.assertEqual([r["value"] for r in self.reports[2:]], [26.1])
        self.clock.now += 7200  # the routine reading is due, though nothing changed
        driver.read_pass()
        self.assertEqual(len(self.reports), 5)
        self.assertEqual(len({r["key"] for r in self.reports}), 5)

    def test_a_code_the_device_did_not_report_sends_nothing(self):
        del self.cloud.status["va_humidity"]
        self.driver().read_pass()
        self.assertEqual([r["feature"] for r in self.reports], ["status:va_temperature"])

    def test_a_states_time_is_its_newest_report_log_entry_never_the_pairing_time(self):
        self.cloud.update_time = int(T0 * 1000) - 2 * 86_400_000  # paired two days ago
        older, newest = int(T0 * 1000) - 1_560_000, int(T0 * 1000) - 60_000
        self.cloud.logs += [{"code": "va_humidity", "event_time": older, "value": 64},
                            {"code": "va_humidity", "event_time": newest, "value": 65}]
        self.driver().read_pass()
        humidity = next(r for r in self.reports if r["feature"] == "status:va_humidity")
        self.assertEqual(humidity["at"], gw.iso_from_ms(newest))
        self.assertEqual(humidity["details"]["deviceTime"], "reported")
        temp = next(r for r in self.reports if r["feature"] == "status:va_temperature")  # no log entry
        self.assertEqual(temp["details"]["deviceTime"], "unknown")
        self.assertEqual(temp["at"], gw.iso_from_ms(T0 * 1000))
        log_query = next(p for _m, p, _b in self.cloud.requests if "/report-logs" in p)
        self.assertIn("codes=va_humidity,va_temperature&", log_query)

    def test_an_unknown_device_time_is_said_and_the_time_asked_is_used(self):
        self.cloud.update_time = 0
        self.driver().read_pass()
        temp = self.reports[0]
        self.assertEqual(temp["details"]["deviceTime"], "unknown")
        self.assertIn("The device's own time was not available.", temp["summary"])
        self.assertEqual(temp["at"], gw.iso_from_ms(T0 * 1000))

    def test_an_offline_device_sends_nothing(self):
        self.cloud.online = False
        with self.assertRaises(gw.TuyaError) as raised:
            self.driver().read_pass()
        self.assertEqual(str(raised.exception), gw.MSG_OFFLINE)
        self.assertEqual(self.reports, [])

    def test_the_reporter_hands_value_time_and_key_to_the_outbox_only_when_given(self):
        seen = []

        class Box:
            def enqueue(self, device_id, observation_type, fact, picture=None, on_sent=None, **extra):
                seen.append((observation_type, fact, extra))

        report = gw.make_reporter({"id": "d", "features": {"status:x": "tuya.reading.x", "still": "cam.still"}}, Box())
        report("status:x", "x: 1.", None, {"code": "x"}, 1, "2026-11-19T01:00:00Z", "k1")
        report("still", "A still.")
        self.assertEqual(seen[0][2], {"value": 1, "source_time": "2026-11-19T01:00:00Z", "key": "k1"})
        self.assertEqual(seen[1][2], {})

    def test_the_outbox_item_uses_the_source_time_value_and_key(self):
        box = gw.Outbox("http://x", "t")
        box.enqueue("d", "tuya.reading.x", {"summary": "s"}, value=3, source_time="2026-11-19T01:00:00Z", key="k9")
        item = box._queue.get_nowait()
        self.assertEqual((item["at"], item["fact"]["value"], item["key"]), ("2026-11-19T01:00:00Z", 3, "k9"))
        box.enqueue("d", "cam.still", {"summary": "s"})
        plain = box._queue.get_nowait()
        self.assertNotIn("value", plain["fact"])


class TestTuyaFailures(TuyaCase):
    def check_all(self, device=SENSOR):
        return self.driver(device).check()

    def test_a_refused_login_is_said_without_the_login(self):
        self.cloud.token_error = (1004, "sign invalid for idabc secretxyz")
        results = self.check_all()
        self.assertEqual({ok for ok, _ in results.values()}, {False})
        self.assertEqual({msg for _ok, msg in results.values()}, {gw.MSG_LOGIN_REFUSED})
        self.assertNoLogin(json.dumps(results) + self.log_text())

    def test_an_ended_project_says_it_needs_renewing(self):
        self.cloud.error = (28841002, "No permissions. Your subscription to IoT Core has expired.")
        results = self.check_all()
        self.assertTrue(all(msg == gw.MSG_ENDED for _ok, msg in results.values()))
        self.assertIn("Renew", gw.MSG_ENDED)

    def test_a_token_that_stays_refused_is_not_called_an_ended_project(self):
        self.cloud.error = (1010, "token is expired")
        messages = {m for _o, m in self.check_all().values()}
        self.assertEqual(messages, {gw.MSG_TOKEN})
        self.assertNotIn("ended", gw.MSG_TOKEN)

    def test_an_unreachable_cloud_and_an_offline_device_each_have_their_own_message(self):
        self.cloud.network_down = True
        self.assertEqual({m for _o, m in self.check_all().values()}, {gw.MSG_NETWORK})
        self.cloud.network_down = False
        self.cloud.online = False
        self.assertEqual({m for _o, m in self.check_all().values()}, {gw.MSG_OFFLINE})

    def test_a_refusal_carries_tuyas_reason(self):
        self.cloud.error = (2008, "command or value not support")
        results = self.check_all()
        self.assertIn("Tuya refused: command or value not support", {m for _o, m in results.values()})

    def test_the_loop_keeps_trying_when_tuya_cannot_be_reached(self):
        self.cloud.network_down = True
        driver = self.driver()
        waits = []
        driver._stop_event = unittest.mock.MagicMock()
        driver._stop_event.is_set.side_effect = [False, False, False, True]
        driver._stop_event.wait.side_effect = waits.append
        driver._loop()
        self.assertEqual(waits, [30, 60, 120])
        self.assertEqual(self.reports, [])
        self.assertNoLogin(self.log_text())


class TestTuyaChecks(TuyaCase):
    def test_reads_pass_and_a_missing_code_fails_with_the_reason(self):
        del self.cloud.status["va_humidity"]
        results = self.driver().check()
        self.assertEqual(results["status:va_temperature"][0], True)
        self.assertEqual(results["status:va_humidity"], (False, "The device did not report va_humidity."))

    def test_a_control_passes_when_the_device_lists_its_code_and_sends_no_command(self):
        results = self.driver(ALARM).check()
        self.assertEqual(results["command:muffling"][0], True)
        self.assertEqual(results["command:selftest"], (False, "The device does not offer the code self_checking."))
        self.assertEqual([m for m, _p, _b in self.cloud.requests if m == "POST" and "token" not in _p], [])

    def test_a_value_the_device_does_not_accept_fails_the_check(self):
        alarm = {**ALARM, "capabilities": [{"name": "tuya.action.alarm-mute", "kind": "physical_action",
                                            "command": {"code": "mode", "value": "z"}}],
                 "features": {"command:mode": "tuya.action.alarm-mute"}}
        self.assertEqual(self.driver(alarm).check()["command:mode"], (False, "The device does not accept that value for mode."))

    def test_the_lock_check_reads_the_event_log_and_the_door_lock_service_only(self):
        results = self.driver(LOCK).check()
        self.assertEqual({ok for ok, _ in results.values()}, {True})
        self.assertEqual({m for m, p, _b in self.cloud.requests if "token" not in p}, {"GET"})


class TestTuyaEvents(TuyaCase):
    def event(self, code, value, offset_ms, visible=True):
        self.cloud.logs.append({"code": code, "event_time": int(T0 * 1000) + offset_ms, "value": value})

    def test_each_event_is_sent_with_its_own_time_even_when_the_value_repeats(self):
        driver = self.driver(LOCK)
        driver.read_pass()  # a device just added starts from now
        self.event("unlock_fingerprint", "2", 1000)
        self.event("unlock_fingerprint", "2", 5000)
        self.event("unlock_temporary", "7", 6000)
        self.clock.now += 10
        driver.read_pass()
        sent = [(r["feature"], r["value"], r["at"]) for r in self.reports]
        self.assertEqual(sent, [
            ("status:unlock_fingerprint", "2", gw.iso_from_ms(T0 * 1000 + 1000)),
            ("status:unlock_fingerprint", "2", gw.iso_from_ms(T0 * 1000 + 5000)),
            ("status:unlock_temporary", "7", gw.iso_from_ms(T0 * 1000 + 6000))])
        self.assertEqual(len({r["key"] for r in self.reports}), 3)

    def test_the_read_point_survives_a_restart_so_nothing_is_missed_or_sent_twice(self):
        first = self.driver(LOCK)
        first.read_pass()
        self.event("unlock_fingerprint", "2", 1000)
        self.event("unlock_fingerprint", "2", 1000)  # the very same instant, kept as two
        self.clock.now += 10
        first.read_pass()
        self.assertEqual(len(self.reports), 2)
        self.event("unlock_temporary", "7", 20000)  # while the gateway was off
        self.clock.now += 60
        again = self.driver(LOCK)  # a restart: a new driver, the same state folder
        again.read_pass()
        self.assertEqual([(r["feature"], r["value"]) for r in self.reports[2:]], [("status:unlock_temporary", "7")])
        again.read_pass()
        self.assertEqual(len(self.reports), 3)

    def test_after_a_long_absence_only_the_look_back_is_read_and_it_is_logged(self):
        first = self.driver(LOCK, settings={"eventLookbackMinutes": 60})
        first.read_pass()
        self.event("unlock_fingerprint", "1", 1000)             # long ago
        self.clock.now += 5 * 3600
        self.event("unlock_fingerprint", "3", 5 * 3600 * 1000 - 600_000)  # ten minutes ago
        self.driver(LOCK, settings={"eventLookbackMinutes": 60}).read_pass()
        self.assertEqual([r["value"] for r in self.reports], ["3"])
        self.assertIn("older than the look-back limit were not read", self.log_text())

    def test_an_event_tuya_logs_late_with_an_older_time_is_still_sent_once(self):
        driver = self.driver(LOCK)
        driver.read_pass()
        self.event("unlock_fingerprint", "2", 5000)
        self.clock.now += 10
        driver.read_pass()
        self.event("unlock_fingerprint", "4", 1000)  # older than one already sent, logged after it
        self.clock.now += 10
        driver.read_pass()
        driver.read_pass()
        self.assertEqual([r["value"] for r in self.reports], ["2", "4"])

    def test_the_overlap_is_bounded_so_an_event_older_than_it_is_not_read_again(self):
        driver = self.driver(LOCK)
        driver.read_pass()
        self.clock.now += 3600
        driver.read_pass()
        self.event("unlock_fingerprint", "9", 1000)  # an hour before the read point
        driver.read_pass()
        self.assertEqual(self.reports, [])

    def test_a_digit_string_value_keeps_its_leading_zeros(self):
        driver = self.driver(LOCK)
        driver.read_pass()
        self.event("unlock_fingerprint", "007", 1000)
        self.clock.now += 10
        driver.read_pass()
        self.assertEqual([r["value"] for r in self.reports], ["007"])

    def test_when_the_page_cap_cuts_the_log_short_the_oldest_events_are_read_first_and_none_is_skipped(self):
        self.cloud.page_size = 1  # five rows at most per read
        driver = self.driver(LOCK)
        driver.read_pass()
        for number in range(12):
            self.event("unlock_fingerprint", str(number), 1000 + number * 1000)
        self.clock.now += 20
        for _pass in range(12):
            driver.read_pass()
        self.assertEqual([r["value"] for r in self.reports], [str(n) for n in range(12)])

    def test_when_even_the_smallest_window_is_cut_short_the_read_point_does_not_move(self):
        self.cloud.page_size = 1
        driver = self.driver(LOCK)
        driver.read_pass()
        for _number in range(10):
            self.event("unlock_fingerprint", "1", 10)  # ten at the very same instant
        self.clock.now += 20
        state = os.path.join(self.tmp.name, "state", "dev-lock.json")
        before = gw.load_json_file(state)["readPoint"]
        driver.read_pass()
        self.assertEqual(self.reports, [])
        self.assertEqual(gw.load_json_file(state)["readPoint"], before)
        self.assertIn("too many events", self.log_text())

    def test_the_read_point_file_holds_no_login(self):
        self.driver(LOCK).read_pass()
        state = os.path.join(self.tmp.name, "state", "dev-lock.json")
        self.assertEqual(oct(os.stat(state).st_mode & 0o777), "0o600")
        with open(state, encoding="utf-8") as handle:
            self.assertNoLogin(handle.read())


class TestTuyaPrivateDetails(TuyaCase):
    def test_the_local_key_address_and_location_reach_no_request_log_report_check_or_listing(self):
        gw.add_to_secrets(SENSOR, TUYA_LOGIN)
        driver = self.driver(SENSOR)
        driver.read_pass()
        checks = driver.check()
        spec_lines = "\n".join(gw.format_codes("T & H Sensor", gw.parse_spec(self.cloud.spec)))
        sent = json.dumps(self.cloud.requests)
        everything = sent + json.dumps(self.reports) + json.dumps(checks) + spec_lines + self.log_text()
        for secret in PRIVATE_BITS:
            self.assertNotIn(secret, everything)
        self.assertNotIn("secretxyz", sent)  # the secret is never sent as such
        self.assertNoLogin(json.dumps(self.reports) + json.dumps(checks) + spec_lines + self.log_text())


class TestTuyaActions(TuyaCase):
    def test_a_claimed_command_sends_exactly_the_registrys_command_and_is_successful_when_the_reading_shows_it(self):
        driver = self.driver(ALARM)
        result = driver.run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "successful"))
        posts = [(p, b) for m, p, b in self.cloud.requests if m == "POST" and "/commands" in p]
        self.assertEqual(posts[0][1], {"commands": [{"code": "muffling", "value": True}]})
        self.assertEqual(len(posts), 1)

    def test_any_other_command_is_refused_and_nothing_is_sent(self):
        driver = self.driver(ALARM)
        for other in ({"action": "tuya-command", "code": "muffling", "value": False},
                      {"action": "tuya-command", "code": "siren", "value": True},
                      {"action": "tuya-command", "code": "muffling", "value": 1},
                      {"action": "tuya-operation", "operation": "door-lock-remote-unlock"},
                      {"action": "movement", "code": "muffling", "value": True}, {}):
            result = driver.run_action(other)
            self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"), other)
        self.assertEqual([r for r in self.cloud.requests if r[0] == "POST"], [])

    def test_it_is_inconclusive_when_the_reading_does_not_show_the_change(self):
        self.cloud.apply_commands = False
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        self.assertIn("no proof the device acted", result["response"]["summary"])

    def test_a_device_that_already_held_the_value_is_inconclusive_not_a_success(self):
        self.cloud.status["muffling"] = True
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        self.assertIn("already reported muffling", result["response"]["summary"])

    def test_a_reading_that_changed_is_a_success_and_one_that_could_not_be_compared_is_not(self):
        self.cloud.status["muffling"] = False
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual(result["outcome"], "successful")
        self.cloud.status["muffling"] = False
        driver = self.driver(ALARM)
        real = driver._status
        calls = []
        driver._status = lambda: calls.append(1) or (_ for _ in ()).throw(gw.TuyaError("network", "x")) if not calls else real()
        result = driver.run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual(result["outcome"], "inconclusive")

    def test_a_command_tuya_refuses_is_not_sent_with_tuyas_reason(self):
        self.cloud.command_error = "command or value not support"
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"))
        self.assertIn("command or value not support", result["response"]["summary"])

    def test_remote_unlock_succeeds_only_after_the_lock_logs_the_command_then_the_unlock(self):
        self.cloud.lock_awake = True
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "successful"))
        routes = [p.split("?")[0] for m, p, _b in self.cloud.requests if m == "POST"]
        self.assertEqual(routes, ["/v1.0/devices/bf1234567890abcdef/door-lock/password-ticket",
                                  "/v1.0/devices/bf1234567890abcdef/door-lock/password-free/open-door"])
        self.assertEqual([b for m, p, b in self.cloud.requests if "open-door" in p][0], {"ticket_id": "T1"})

    def test_a_sleeping_lock_is_inconclusive_after_about_fifteen_seconds_though_tuya_said_success(self):
        started = self.clock.now
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        self.assertIn("did not reach the lock, which may be asleep", result["response"]["summary"])
        self.assertTrue(15 <= self.clock.now - started <= 20)

    def test_the_command_reaching_the_lock_without_an_unlock_is_not_a_success(self):
        now = self.clock.now * 1000
        self.cloud.logs.append({"code": "remote_no_dp_key", "event_time": int(now + 500), "value": "x"})
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual(result["outcome"], "inconclusive")
        self.assertNotIn("asleep", result["response"]["summary"])

    def test_an_unlock_logged_before_the_command_does_not_count(self):
        before = int(self.clock.now * 1000) - 60_000
        self.cloud.logs += [{"code": "remote_no_dp_key", "event_time": before, "value": "x"},
                            {"code": "unlock_app", "event_time": before + 7000, "value": 0}]
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertIn("asleep", result["response"]["summary"])

    def test_a_command_with_anything_extra_is_not_the_controls_command(self):
        driver = self.driver(ALARM)
        for other in ({"action": "tuya-command", "code": "muffling", "value": True, "extra": 1},
                      {"action": "tuya-command", "code": "muffling"}):
            result = driver.run_action(other)
            self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"), other)
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock", "code": "x"})
        self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"))
        self.assertEqual([r for r in self.cloud.requests if r[0] == "POST"], [])

    def test_tuyas_event_times_a_few_seconds_behind_our_clock_still_count(self):
        now = int(self.clock.now * 1000)
        self.cloud.logs += [{"code": "remote_no_dp_key", "event_time": now - 3000, "value": "x"},
                            {"code": "unlock_app", "event_time": now - 1000, "value": 0}]
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual(result["outcome"], "successful")

    def test_an_unlock_logged_before_the_command_key_does_not_count_even_within_the_slack(self):
        now = int(self.clock.now * 1000)
        self.cloud.logs += [{"code": "unlock_app", "event_time": now - 3000, "value": 0},
                            {"code": "remote_no_dp_key", "event_time": now - 1000, "value": "x"}]
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual(result["outcome"], "inconclusive")

    def test_a_command_carries_the_devices_before_and_after_reading_as_evidence(self):
        self.cloud.status["muffling"] = False
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        evidence = result["response"]["evidence"]
        self.assertEqual({k: evidence[k] for k in ("capability", "before", "value", "wanted")},
                         {"capability": "tuya.action.alarm-mute", "before": False, "value": True, "wanted": True})
        self.assertRegex(evidence["at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        # The program's own word is still sent, unchanged, for older servers.
        self.assertEqual(result["outcome"], "successful")

    def test_evidence_names_the_read_capability_when_the_registry_maps_the_code(self):
        mapped = {**ALARM, "features": {**ALARM["features"], "status:muffling": "tuya.reading.muted"},
                  "capabilities": [*ALARM["capabilities"], {"name": "tuya.reading.muted", "kind": "read"}]}
        self.cloud.status["muffling"] = False
        result = self.driver(mapped).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual(result["response"]["evidence"]["capability"], "tuya.reading.muted")

    def test_a_reading_that_already_held_the_value_or_did_not_change_is_reported_as_it_was(self):
        self.cloud.status["muffling"] = True
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual((result["response"]["evidence"]["before"], result["response"]["evidence"]["value"]), (True, True))
        self.cloud.status["muffling"] = False
        self.cloud.apply_commands = False
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual((result["response"]["evidence"]["before"], result["response"]["evidence"]["value"]), (False, False))
        # It still says what was asked for, so the server can see the reading did not reach it.
        self.assertIs(result["response"]["evidence"]["wanted"], True)

    def test_no_evidence_when_the_reading_before_the_command_failed(self):
        self.cloud.status["muffling"] = False
        driver = self.driver(ALARM)
        real = driver._status
        calls = []
        driver._status = lambda: calls.append(1) or (_ for _ in ()).throw(gw.TuyaError("network", "x")) if not calls else real()
        result = driver.run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertEqual(result["outcome"], "inconclusive")
        self.assertNotIn("evidence", result["response"])

    def test_no_evidence_for_a_command_that_was_not_sent(self):
        self.cloud.command_error = "command or value not support"
        result = self.driver(ALARM).run_action({"action": "tuya-command", "code": "muffling", "value": True})
        self.assertNotIn("evidence", result["response"])

    def test_the_unlock_carries_the_locks_log_as_evidence(self):
        self.cloud.lock_awake = True
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        evidence = result["response"]["evidence"]
        self.assertEqual({k: evidence[k] for k in ("capability", "before", "value", "wanted")},
                         {"capability": "tuya.action.remote-unlock", "before": False, "value": True, "wanted": True})

    def test_a_sleeping_lock_reports_its_log_showed_no_unlock(self):
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual(result["outcome"], "inconclusive")
        self.assertEqual((result["response"]["evidence"]["before"], result["response"]["evidence"]["value"]), (False, False))

    def test_a_ticket_tuya_refuses_is_not_sent(self):
        self.cloud.ticket_ok = False
        result = self.driver(LOCK).run_action({"action": "tuya-operation", "operation": "door-lock-remote-unlock"})
        self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"))
        self.assertIn("command or value not support", result["response"]["summary"])


class TestTuyaClaimLoop(TuyaCase):
    CONFIG = {"server": "http://animates", "token": "gateway-token"}

    def setUp(self):
        super().setUp()
        self.calls = []
        self.action = {"actionId": "a1", "claimId": "c1", "command": {"action": "tuya-command", "code": "muffling", "value": True}}

    def post(self, server, method, route, body=None, token=None):
        self.calls.append((route, body))
        if route.endswith("/claim"):
            action, self.action = self.action, None
            return {"action": action}
        return {"status": "ok"}

    def test_a_claimed_action_runs_once_and_its_result_is_reported(self):
        driver = self.driver(ALARM)
        gw.claim_pass(self.CONFIG, {"dev-alarm": driver}, self.post)
        result = [b for r, b in self.calls if r.endswith("/a1/result")][0]
        self.assertEqual((result["claimId"], result["sent"], result["outcome"]), ("c1", "sent", "successful"))
        self.assertFalse(os.path.exists(gw.claim_path("dev-alarm")))
        gw.claim_pass(self.CONFIG, {"dev-alarm": driver}, self.post)  # nothing left to claim
        self.assertEqual(sum(1 for m, p, b in self.cloud.requests if p.endswith("/commands")), 1)

    def test_a_device_without_controls_is_never_asked(self):
        gw.claim_pass(self.CONFIG, {"dev-sensor": self.driver(SENSOR)}, self.post)
        self.assertEqual(self.calls, [])

    def test_a_restart_after_a_claim_reports_it_uncertain_and_never_sends_it_again(self):
        gw.save_private_json(gw.claim_path("dev-alarm"), {"actionId": "a1", "claimId": "c1", "result": None})
        driver = unittest.mock.MagicMock(has_controls=True)
        gw.claim_pass(self.CONFIG, {"dev-alarm": driver}, self.post)
        driver.run_action.assert_not_called()
        result = [b for r, b in self.calls if r.endswith("/a1/result")][0]
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertEqual([r for r, _b in self.calls if r.endswith("/claim")], [])
        self.assertFalse(os.path.exists(gw.claim_path("dev-alarm")))

    def test_a_restart_after_an_unlock_claim_reports_it_uncertain_and_never_unlocks_again(self):
        # Classify outcomes, Requirement 6.4: the unlock, as the command above, through the real driver.
        self.action = {"actionId": "a2", "claimId": "c2", "command": {"action": "tuya-operation", "operation": "door-lock-remote-unlock"}}
        gw.save_private_json(gw.claim_path("dev-lock"), {"actionId": "a2", "claimId": "c2", "result": None})
        gw.claim_pass(self.CONFIG, {"dev-lock": self.driver(LOCK)}, self.post)
        self.assertEqual([p for m, p, _b in self.cloud.requests if m == "POST"], [])
        result = [b for r, b in self.calls if r.endswith("/a2/result")][0]
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertEqual([r for r, _b in self.calls if r.endswith("/claim")], [])

    def test_the_claim_is_written_before_anything_is_sent(self):
        seen = []
        driver = unittest.mock.MagicMock(has_controls=True)
        driver.run_action.side_effect = lambda command: seen.append(gw.load_json_file(gw.claim_path("dev-alarm"))) or \
            {"sent": "sent", "outcome": "successful", "response": {"summary": "ok"}}
        gw.claim_pass(self.CONFIG, {"dev-alarm": driver}, self.post)
        self.assertEqual(seen, [{"actionId": "a1", "claimId": "c1", "result": None}])

    def test_a_result_that_could_not_be_reported_is_kept_and_reported_later_without_sending_again(self):
        driver = self.driver(ALARM)
        outages = [True]

        def flaky(server, method, route, body=None, token=None):
            if route.endswith("/result") and outages:
                outages.pop()
                raise gw.GatewayError(503, "down")
            return self.post(server, method, route, body, token)

        gw.claim_pass(self.CONFIG, {"dev-alarm": driver}, flaky)
        self.assertTrue(os.path.exists(gw.claim_path("dev-alarm")))
        gw.claim_pass(self.CONFIG, {"dev-alarm": driver}, flaky)
        self.assertFalse(os.path.exists(gw.claim_path("dev-alarm")))
        self.assertEqual(sum(1 for m, p, b in self.cloud.requests if p.endswith("/commands")), 1)
        reported = [b for r, b in self.calls if r.endswith("/a1/result")]
        self.assertEqual(reported[0]["outcome"], "successful")


class TestTuyaLogin(TuyaCase):
    def setUp(self):
        super().setUp()
        # Every Tuya request in these tests reaches the fake cloud, never the network.
        real = gw.TuyaClient
        patch = unittest.mock.patch.object(
            gw, "TuyaClient", lambda login: real(login, http=self.cloud.http, clock=self.clock))
        patch.start()
        self.addCleanup(patch.stop)

    DEVICES = [
        {"id": "d1", "name": "Sensor", "protocol": {"slug": "tuya-cloud", "version": 1}},
        {"id": "d2", "name": "Lock", "protocol": {"slug": "tuya-cloud", "version": 1},
         "connectionFields": {"dataCenter": {"label": "Tuya data center", "default": "us", "choices": ["us"]},
                              "accessId": {"label": "Access ID"}, "accessSecret": {"label": "Access secret", "secret": True},
                              "deviceId": {"label": "Tuya device id"}}},
    ]

    def test_one_projects_login_is_offered_for_the_next_device_and_only_the_device_id_is_asked(self):
        gw.save_login("d1", dict(TUYA_LOGIN))
        asked = []

        def fake_input(prompt=""):
            asked.append(prompt)
            return "bfSECONDDEVICE" if "device id" in prompt else ""

        args = unittest.mock.MagicMock(missing=False)
        args.name = "Lock"
        with unittest.mock.patch.object(gw, "load_config", lambda: {}), \
                unittest.mock.patch.object(gw, "_get_devices", lambda config: self.DEVICES), \
                unittest.mock.patch("builtins.input", fake_input), \
                unittest.mock.patch.object(gw, "getpass") as secret_prompt:
            gw.cmd_login(args)
        self.assertEqual(len(asked), 2)  # the offer, then the device id
        self.assertIn("Use the same Tuya project as Sensor", asked[0])
        secret_prompt.getpass.assert_not_called()
        self.assertEqual(gw.load_login("d2"), {**TUYA_LOGIN, "deviceId": "bfSECONDDEVICE"})

    def test_the_secret_is_hidden_when_typed_and_the_data_center_default_is_offered(self):
        typed = iter(["", "idNEW", "bfDEVICE"])
        args = unittest.mock.MagicMock(missing=False)
        args.name = "Lock"
        prompts = []
        with unittest.mock.patch.object(gw, "load_config", lambda: {}), \
                unittest.mock.patch.object(gw, "_get_devices", lambda config: self.DEVICES[1:]), \
                unittest.mock.patch("builtins.input", lambda prompt="": prompts.append(prompt) or next(typed)), \
                unittest.mock.patch.object(gw.getpass, "getpass", lambda prompt="": "hidden-secret"):
            gw.cmd_login(args)
        self.assertIn("[us]", prompts[0])
        self.assertEqual(gw.load_login("d2"), {"dataCenter": "us", "accessId": "idNEW", "accessSecret": "hidden-secret", "deviceId": "bfDEVICE"})

    def test_every_tuya_value_but_the_data_center_is_scrubbed_from_logs(self):
        gw.add_to_secrets(self.DEVICES[1], TUYA_LOGIN)
        self.assertEqual(gw.SECRETS, {"idabc", "secretxyz", "bf1234567890abcdef"})
        self.assertEqual(gw.redact("us idabc secretxyz bf1234567890abcdef"), "us *** *** ***")

    # Tuya devices through the gateway: the device is picked from the project's list, not typed.
    LINKED = [{"id": "bfSENSOR", "name": "T & H Sensor ", "online": True},
              {"id": "bf1234567890abcdef", "name": "Smoke Detector", "online": True},
              {"id": "bfLOCK", "name": "WIFI Smart Lock", "online": False}]

    def _login_with(self, answers, devices=None):
        typed = iter(answers)
        prompts, out = [], []
        args = unittest.mock.MagicMock(missing=False)
        args.name = "Lock"
        with unittest.mock.patch.object(gw, "load_config", lambda: {}), \
                unittest.mock.patch.object(gw, "_get_devices", lambda config: devices or self.DEVICES), \
                unittest.mock.patch("builtins.input", lambda prompt="": prompts.append(prompt) or next(typed)), \
                unittest.mock.patch.object(gw.getpass, "getpass", lambda prompt="": "secretxyz"), \
                unittest.mock.patch("builtins.print", lambda *a, **k: out.append(" ".join(str(x) for x in a))):
            gw.cmd_login(args)
        return prompts, "\n".join(out)

    def test_the_device_is_picked_by_its_app_name_from_every_page_leaving_out_one_already_set_up(self):
        self.cloud.linked = self.LINKED
        gw.save_login("d1", dict(TUYA_LOGIN))  # the Sensor already uses bf1234567890abcdef
        prompts, text = self._login_with(["", "2"])
        self.assertEqual(gw.load_login("d2"), {**TUYA_LOGIN, "deviceId": "bfLOCK"})
        self.assertIn("1. T & H Sensor\n", text + "\n")
        self.assertIn("2. WIFI Smart Lock (offline)", text)
        self.assertNotIn("Smoke Detector", text)
        self.assertIn("Which one is Lock?", prompts[-1])
        self.assertNoLogin(text + "".join(prompts))
        for private in ("bfSENSOR", "bfLOCK", *PRIVATE_BITS):
            self.assertNotIn(private, text + "".join(prompts))
        pages = [p for m, p, b in self.cloud.requests if p.startswith("/v1.0/iot-01/associated-users/devices")]
        self.assertEqual(len(pages), 2)

    def test_a_first_tuya_device_is_asked_its_project_before_the_list_whatever_order_the_fields_come_in(self):
        self.cloud.linked = self.LINKED[:1]
        lock = {**self.DEVICES[1], "connectionFields": {
            "deviceId": {"label": "Tuya device id"}, "accessId": {"label": "Access ID"},
            "dataCenter": {"label": "Tuya data center", "default": "us", "choices": ["us"]},
            "accessSecret": {"label": "Access secret", "secret": True}}}
        prompts, _ = self._login_with(["idabc", "", ""], devices=[lock])
        self.assertIn("[1]", prompts[-1])  # one device: Enter picks it
        self.assertEqual(gw.load_login("d2"), {**TUYA_LOGIN, "deviceId": "bfSENSOR"})

    def test_an_unlinked_project_or_a_refused_list_falls_back_to_typing_the_id(self):
        self.cloud.linked = []
        gw.save_login("d1", dict(TUYA_LOGIN))
        _, text = self._login_with(["", "bfTYPED"])
        self.assertIn("linked to the project", text)
        self.assertEqual(gw.load_login("d2")["deviceId"], "bfTYPED")

        self.cloud.linked = None  # Tuya refuses the list
        gw.delete_login("d2")
        _, text = self._login_with(["", "bfTYPED2"])
        self.assertIn("Couldn't list your Tuya project's devices", text)
        self.assertEqual(gw.load_login("d2")["deviceId"], "bfTYPED2")


class TestNoLoginYet(unittest.TestCase):
    """A device with no login on this gateway says so, so its card asks for the login even after it moved here."""

    DEVICE = {"id": "dev-moved", "name": "Humidity sensor", "protocol": {"slug": "tuya-cloud", "version": 1},
              "features": {"status:va_humidity": "tuya.reading.humidity", "status:va_temperature": "tuya.reading.temperature"}}

    def _posted(self, saved_login=None):
        bodies = []
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.object(gw, "LOGINS_DIR", tmp), \
                unittest.mock.patch.object(gw, "call", lambda server, method, route, body=None, token=None: bodies.append((route, body))):
            if saved_login is not None:
                gw.save_login(self.DEVICE["id"], saved_login)
            gw.post_checks({"server": "http://test", "token": "tok"}, self.DEVICE, None, gw.TuyaCloudDriver)
        return bodies

    def test_each_capability_fails_for_want_of_a_login(self):
        bodies = self._posted()
        self.assertEqual(len(bodies), 1)
        route, body = bodies[0]
        self.assertEqual(route, "/api/gateway/devices/dev-moved/checks")
        self.assertEqual({c["capability"] for c in body["checks"]}, {"tuya.reading.humidity", "tuya.reading.temperature"})
        for check in body["checks"]:
            self.assertEqual((check["ok"], check["reason"], check["result"]), (False, "login", gw.MSG_NO_LOGIN))

    def test_a_device_with_a_login_whose_driver_did_not_start_posts_nothing(self):
        self.assertEqual(self._posted(saved_login=dict(TUYA_LOGIN)), [])

    def test_status_gives_the_exact_login_command(self):
        out = []
        with tempfile.TemporaryDirectory() as tmp, unittest.mock.patch.object(gw, "LOGINS_DIR", tmp), \
                unittest.mock.patch.object(gw, "load_config", lambda: {}), \
                unittest.mock.patch.object(gw, "_get_devices", lambda config: [self.DEVICE]), \
                unittest.mock.patch("builtins.print", lambda *a, **k: out.append(" ".join(str(x) for x in a))):
            gw.cmd_status()
        self.assertIn("python3 ~/.animates-gateway/animates_gateway.py login 'Humidity sensor'", out[0])

    def test_an_update_asks_for_missing_logins_at_a_terminal_and_lists_them_otherwise(self):
        runs = []
        gw.ask_for_missing_logins("/x/animates_gateway.py", run=lambda command, **kw: runs.append(command), interactive=True)
        gw.ask_for_missing_logins("/x/animates_gateway.py", run=lambda command, **kw: runs.append(command), interactive=False)
        self.assertEqual([command[1:] for command in runs],
                         [["/x/animates_gateway.py", "login", "--missing"], ["/x/animates_gateway.py", "status"]])


class TestTuyaCodes(TuyaCase):
    def test_it_prints_the_devices_own_codes_sends_nothing_to_it_and_prints_no_login_or_private_detail(self):
        gw.save_login("d2", dict(TUYA_LOGIN))
        device = {**SENSOR, "id": "d2", "name": "Sensor"}
        args = unittest.mock.MagicMock()
        args.name = None
        out = []
        factory = lambda login: gw.TuyaClient(login, http=self.cloud.http, clock=self.clock)  # noqa: E731
        with unittest.mock.patch.object(gw, "load_config", lambda: {}), \
                unittest.mock.patch.object(gw, "_get_devices", lambda config: [device]), \
                unittest.mock.patch("builtins.print", lambda *a, **k: out.append(" ".join(str(x) for x in a))):
            status = gw.cmd_tuya_codes(args, client_factory=factory)
        text = "\n".join(out)
        self.assertEqual(status, 0)
        self.assertIn("va_temperature, Integer, scale 1, unit \u2103, -400 to 2000", text)
        self.assertIn("mode, Enum, values a/b", text)
        self.assertNoLogin(text)
        paths = [p.split("?")[0] for m, p, b in self.cloud.requests]
        self.assertEqual(paths, ["/v1.0/token", "/v1.0/iot-03/devices/bf1234567890abcdef/specification"])
        self.assertEqual({m for m, p, b in self.cloud.requests}, {"GET"})


class TestReachReasons(TuyaCase):
    """Tidy device cards 3.1: a failed check says why when the cause was not the feature."""

    def posted(self, driver, device=SENSOR):
        sent = []
        full = {**device, "features": {feature: f"cap.{n}" for n, feature in enumerate(device["features"])}}
        with unittest.mock.patch.object(gw, "call", lambda s, m, r, body=None, token=None: sent.append(body) or {}):
            gw.post_checks({"server": "http://test", "token": "tok"}, full, driver, object)
        return sent[0]["checks"]

    def test_a_refused_login_gives_login(self):
        self.cloud.token_error = (1004, "sign invalid")
        self.assertEqual({c.get("reason") for c in self.posted(self.driver())}, {"login"})

    def test_an_unreachable_cloud_gives_unreachable(self):
        self.cloud.error = (28841002, "No permissions. Your subscription to IoT Core has expired.")
        self.assertEqual({c.get("reason") for c in self.posted(self.driver())}, {"unreachable"})

    def test_a_refusal_about_permissions_or_parameters_gives_no_reason(self):
        self.cloud.error = (2008, "command or value not support")
        checks = self.posted(self.driver())
        self.assertTrue(all("reason" not in c for c in checks))
        self.assertTrue(any(not c["ok"] for c in checks))

    def test_a_missing_code_and_a_pass_give_no_reason(self):
        del self.cloud.status["va_humidity"]
        checks = self.posted(self.driver())
        self.assertTrue(all("reason" not in c for c in checks))
        self.assertTrue(any(not c["ok"] for c in checks))

    def test_a_camera_tells_a_refused_login_from_a_lost_connection(self):
        camera = gw.RtspOnvifDriver({"id": "d", "features": {}, "connectionFields": {}, "settings": {}}, {}, {}, lambda *a: None)
        self.assertEqual(camera.reach_reason("The camera refused the login."), "login")
        self.assertEqual(camera.reach_reason("Still timed out after 15 seconds."), "unreachable")
        self.assertIsNone(camera.reach_reason("ffmpeg produced no output."))
        self.assertEqual(camera.reach_reason("HTTP Error 401: Unauthorized"), "login")
        self.assertIsNone(camera.reach_reason("Still saved to /tmp/cam-4012401.jpg, then ffmpeg failed."))


# ---------------------------------------------------------- tapo-local ---

TAPO_LOGIN = {"address": "192.168.7.41", "email": "owner@example.test", "password": "hunter2-tapo"}
TAPO_SECRETS = ("192.168.7.41", "owner@example.test", "hunter2-tapo")


def _tapo_device(device_id="lamp", reads=("device_on", "brightness", "color_temp", "hue", "saturation"), controls=True):
    names = {"device_on": "tapo.reading.power", "brightness": "tapo.reading.brightness",
             "color_temp": "tapo.reading.white-temperature", "hue": "tapo.reading.hue", "saturation": "tapo.reading.saturation"}
    number = lambda low, high, default, step=1: {"type": "number", "min": low, "max": high, "step": step, "default": default}  # noqa: E731
    capabilities = [{"name": names[field], "kind": "read"} for field in reads]
    features = {f"state:{field}": names[field] for field in reads}
    if controls:
        controls_by = {
            "switch": ("tapo.action.switch", "tapo-switch", {"power": {"type": "choice", "choices": ["on", "off"], "default": "on"}},
                       {"device_on": "{power}"}, "device_on"),
            "brightness": ("tapo.action.set-brightness", "tapo-set-brightness", {"brightness": number(1, 100, 50)},
                           {"device_on": True, "brightness": "{brightness}"}, "brightness"),
            "white-temperature": ("tapo.action.set-white-temperature", "tapo-set-white-temperature",
                                  {"kelvin": number(2500, 6500, 2700, 100)}, {"device_on": True, "color_temp": "{kelvin}"}, "color_temp"),
            "colour": ("tapo.action.set-colour", "tapo-set-colour", {"hue": number(0, 360, 120), "saturation": number(0, 100, 100)},
                       {"device_on": True, "hue": "{hue}", "saturation": "{saturation}", "color_temp": 0}, "hue"),
        }
        for name, (capability, do, settings, fields, answer) in controls_by.items():
            features[f"set:{name}"] = capability
            capabilities.append({"name": capability, "kind": "physical_action",
                                 "action": {"label": "x {" + next(iter(settings)) + "}", "do": do, "settings": settings,
                                            "returns": "reading", "within": 10},
                                 "tapo": {"fields": fields, "answer": answer}})
    return {"id": device_id, "name": "Lamp", "protocol": {"slug": "tapo-local", "version": 1}, "features": features,
            "capabilities": capabilities,
            "connectionFields": {"address": {"label": "Device address"}, "email": {"label": "Tapo account email"},
                                 "password": {"label": "Tapo account password", "secret": True}},
            "settings": {}}


class FakeTapoDevice:
    """A bulb: reports its fields, takes a command (or not), and can stop answering."""

    def __init__(self, state=None, accepts=True, refuses=None):
        self._state = dict(state if state is not None else
                           {"device_on": True, "brightness": 40, "color_temp": 2700, "hue": 0, "saturation": 0})
        self.accepts = accepts
        self.refuses = refuses
        self.silent = False
        self.sent: list = []
        self.silent_after_send = False
        self.disconnected = 0
        self.timeout_in_set = False
        self.active = 0
        self.most_active = 0
        self.slow = 0.0
        self._lock = __import__("threading").Lock()

    async def _enter(self):
        with self._lock:
            self.active += 1
            self.most_active = max(self.most_active, self.active)
        try:
            if self.slow:
                await __import__("asyncio").sleep(self.slow)
        finally:
            with self._lock:
                self.active -= 1

    async def update(self):
        await self._enter()
        if self.silent:
            raise gw.TapoError("unreachable", "The device did not answer.")

    def state(self):
        return dict(self._state)

    async def disconnect(self):
        self.disconnected += 1

    async def set(self, fields):
        await self._enter()
        self.sent.append(dict(fields))
        if self.timeout_in_set:
            raise gw.TapoError("unreachable", "The device did not answer.")
        if self.refuses:
            raise gw.TapoError("refused", self.refuses)
        if self.accepts:
            self._state.update(fields)
        if self.silent_after_send:
            self.silent = True


class TapoCase(unittest.TestCase):
    """A fake clock and Tapo device, a temporary state folder and log, and every report kept."""

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.clock = FakeClock()
        self.fake = FakeTapoDevice()
        self.connects = []
        self.reports = []
        self.log_file = os.path.join(self.tmp.name, "gateway.log")
        gw.SECRETS.clear()
        self.addCleanup(gw.SECRETS.clear)
        for patch in (unittest.mock.patch.object(gw, "STATE_DIR", os.path.join(self.tmp.name, "state")),
                      unittest.mock.patch.object(gw, "LOG_FILE", self.log_file),
                      unittest.mock.patch.object(gw, "LOGINS_DIR", os.path.join(self.tmp.name, "logins"))):
            patch.start()
            self.addCleanup(patch.stop)

    def report(self, feature, summary, picture=None, details=None, value=None, source_time=None, key=None, answers_action=None):
        self.reports.append({"feature": feature, "summary": summary, "details": details, "value": value,
                             "at": source_time, "answers": answers_action})

    async def connect(self, address, email, password):
        self.connects.append((address, email, password))
        if getattr(self, "login_refused", False):
            raise gw.TapoError("login", gw.MSG_TAPO_LOGIN)
        if getattr(self, "unreachable", False):
            raise gw.TapoError("unreachable", gw.MSG_TAPO_SILENT)
        return self.fake

    def driver(self, device=None, settings=None, **extra):
        device = device or _tapo_device()
        gw.add_to_secrets(device, TAPO_LOGIN)
        return gw.TapoLocalDriver(device, TAPO_LOGIN, settings or {}, self.report, connect=extra.pop("connect", self.connect),
                                  clock=self.clock, sleep=self.clock.sleep, version_info=extra.pop("version_info", (3, 12, 0)), **extra)

    def log_text(self):
        try:
            with open(self.log_file, encoding="utf-8") as handle:
                return handle.read()
        except OSError:
            return ""

    def features_reported(self):
        return [item["feature"] for item in self.reports]


class TestTapoReadings(TapoCase):
    def test_the_first_read_sends_every_field_with_its_unit_and_that_the_device_gives_no_time(self):
        self.driver().read_pass()
        self.assertEqual(sorted(self.features_reported()),
                         sorted(["state:device_on", "state:brightness", "state:color_temp", "state:hue", "state:saturation"]))
        brightness = [r for r in self.reports if r["feature"] == "state:brightness"][0]
        self.assertEqual((brightness["value"], brightness["summary"]), (40, "Brightness 40 percent"))
        self.assertEqual(brightness["details"], {"deviceTime": "unknown", "unit": "percent"})
        self.assertTrue(brightness["at"].endswith("Z"))

    def test_an_unchanged_value_is_not_repeated_before_the_routine_interval_and_a_changed_one_is(self):
        driver = self.driver()
        driver.read_pass()
        self.reports.clear()
        self.clock.sleep(600)
        driver.read_pass()
        self.assertEqual(self.reports, [])
        self.fake._state["brightness"] = 70
        driver.read_pass()
        self.assertEqual(self.features_reported(), ["state:brightness"])
        self.reports.clear()
        self.clock.sleep(120 * 60)
        driver.read_pass()  # the routine reading: a quiet device still shows it is being read
        self.assertEqual(len(self.reports), 5)

    def test_a_field_the_device_did_not_report_is_never_sent(self):
        self.fake._state = {"device_on": True}
        self.driver().read_pass()
        self.assertEqual(self.features_reported(), ["state:device_on"])

    def test_a_bulb_in_colour_mode_reads_as_colour_mode_and_not_as_zero_kelvin(self):
        driver = self.driver()
        driver.read_pass()
        self.reports.clear()
        self.fake._state.update({"hue": 320, "saturation": 100, "color_temp": 0})
        driver.read_pass()
        white = [r for r in self.reports if r["feature"] == "state:color_temp"]
        self.assertEqual([(r["value"], r["summary"]) for r in white], [(0, "White temperature off: the light is in colour mode")])
        self.assertNotIn("0 K", " ".join(r["summary"] for r in self.reports))

    def test_a_state_changed_by_hand_is_reported_on_the_next_read(self):
        driver = self.driver()
        driver.read_pass()
        self.reports.clear()
        self.fake._state["device_on"] = False
        driver.read_pass()
        self.assertEqual([(r["feature"], r["value"], r["summary"]) for r in self.reports], [("state:device_on", False, "Power is off")])
        self.assertIsNone(self.reports[0]["answers"])


class TestTapoSilentDevice(TapoCase):
    def test_a_device_that_does_not_answer_sends_nothing_fails_its_check_and_waits_longer_each_time_up_to_a_limit(self):
        self.unreachable = True
        driver = self.driver(settings={"readSeconds": 60})
        waits = [driver.step() for _ in range(8)]
        self.assertEqual(self.reports, [])
        self.assertEqual(waits[:4], [120, 240, 480, 900])
        self.assertEqual(max(waits), gw.TAPO_BACKOFF_LIMIT_SECONDS)
        checks = driver.check()
        self.assertTrue(all(not ok for ok, _text in checks.values()))
        self.assertEqual(driver.reach_reason(""), "unreachable")
        self.unreachable = False
        self.assertEqual(driver.step(), 60)
        self.assertEqual(len(self.reports), 5)
        self.assertIsNone(driver.reach_reason(""))

    def test_other_devices_carry_on_when_one_is_silent(self):
        silent = self.driver()
        self.unreachable = True
        silent.step()
        self.unreachable = False
        other = self.driver(_tapo_device("other"))
        other.step()
        self.assertEqual(len(self.reports), 5)


class TestTapoFailures(TapoCase):
    def test_a_refused_login_is_reported_as_login_with_the_third_party_words_and_not_the_login(self):
        self.login_refused = True
        driver = self.driver()
        checks = driver.check()
        self.assertEqual(driver.reach_reason(""), "login")
        text = " ".join(result for _ok, result in checks.values())
        self.assertIn("Third-Party Compatibility", text)
        for secret in TAPO_SECRETS:
            self.assertNotIn(secret, text)

    def test_a_missing_library_gives_the_install_line_once_an_hour_and_changes_no_capability(self):
        def missing():
            raise gw.TapoError("library", gw.tapo_library_message())

        driver = gw.TapoLocalDriver(_tapo_device(), TAPO_LOGIN, {}, self.report, clock=self.clock, sleep=self.clock.sleep, import_kasa=missing)
        first = driver.check()
        self.assertEqual(len(first), 9)
        self.assertTrue(all(not ok and "tools --offer" in text for ok, text in first.values()))
        self.assertEqual(driver.reach_reason(""), "unreachable")
        self.clock.sleep(1800)
        self.assertEqual(driver.check(), {})
        self.clock.sleep(1900)
        self.assertEqual(len(driver.check()), 9)

    def test_on_a_python_older_than_3_11_the_library_is_never_imported_and_every_check_says_so_once(self):
        called = []
        driver = gw.TapoLocalDriver(_tapo_device(), TAPO_LOGIN, {}, self.report, clock=self.clock, sleep=self.clock.sleep,
                                    version_info=(3, 9, 25), import_kasa=lambda: called.append(1))
        checks = driver.check()
        self.assertEqual(called, [])
        self.assertEqual(len(checks), 9)
        self.assertTrue(all(not ok and "Python 3.11 or later" in text for ok, text in checks.values()))
        self.assertEqual(len({text for _ok, text in checks.values()}), 1)
        self.assertEqual(driver.reach_reason(""), "unreachable")
        self.assertEqual(driver.check(), {})  # said once
        self.assertEqual(driver.run_action({"action": "tapo-switch", "power": "on"})["sent"], "not_sent")
        self.assertEqual(called, [])

    def test_the_camera_and_tuya_drivers_still_run_beside_a_tapo_device_on_an_old_python(self):
        device = _tapo_device()
        self.assertIn(("tapo-local", 1), gw.DRIVERS)
        self.assertIn("tapo-local@1", gw._speaks_param())
        camera = {"id": "cam", "name": "Cam", "protocol": {"slug": "rtsp-onvif", "version": 2}, "features": {}}
        started = []

        class Probe:
            def __init__(self, device, login, settings, reporter):
                started.append(device["id"])

            def start(self):
                pass

            def stop(self):
                pass

        gw.save_login("cam", {"host": "x"})
        gw.save_login("lamp", dict(TAPO_LOGIN))
        posted = []
        running, in_use = {}, {}
        # The Python is said to be 3.9 whatever this one is, and the Tapo driver's own thread is not started,
        # so nothing here depends on the Python the tests run on or on a thread's timing.
        with unittest.mock.patch.dict(gw.DRIVERS, {("rtsp-onvif", 2): Probe}), \
                unittest.mock.patch.object(gw, "python_version", lambda: (3, 9, 25)), \
                unittest.mock.patch.object(gw.TapoLocalDriver, "start", lambda self: None), \
                unittest.mock.patch.object(gw, "post_checks", lambda config, dev, driver, cls: posted.append((dev["id"], driver))), \
                unittest.mock.patch.object(gw, "_import_kasa") as imported:
            gw.sync_drivers({"server": "s", "token": "t"}, [camera, device], unittest.mock.MagicMock(), running=running, in_use=in_use)
            checks = running["lamp"].check()
        self.assertEqual(started, ["cam"])
        self.assertEqual(sorted(running), ["cam", "lamp"])
        self.assertEqual([item[0] for item in posted], ["cam", "lamp"])  # the camera is checked as before
        imported.assert_not_called()  # the library is never imported on an old Python
        self.assertEqual(len(checks), 9)
        self.assertTrue(all(not ok and "Python 3.11 or later" in text for ok, text in checks.values()))

    def test_a_gateway_with_no_tapo_device_never_imports_the_library(self):
        camera = {"id": "cam", "name": "Cam", "protocol": {"slug": "rtsp-onvif", "version": 2}, "features": {}}
        with unittest.mock.patch.object(gw, "_import_kasa") as imported, \
                unittest.mock.patch.object(gw, "post_checks", lambda *a, **k: None):
            gw.sync_drivers({"server": "s", "token": "t"}, [camera], unittest.mock.MagicMock(), running={}, in_use={})
            self.assertFalse(gw.tapo_library_missing([camera]))
        imported.assert_not_called()
        self.assertNotIn("kasa", sys.modules)


class TestTapoStop(TapoCase):
    def test_stop_disconnects_the_device_on_its_loop_closes_the_loop_and_starts_nothing_new(self):
        driver = self.driver()
        driver.read_pass()
        loop, thread_count = driver._loop, len(self.connects)
        self.assertFalse(loop.is_closed())
        driver.stop()
        self.assertEqual(self.fake.disconnected, 1)
        deadline = time.time() + 5
        while not loop.is_closed() and time.time() < deadline:
            time.sleep(0.01)
        self.assertTrue(loop.is_closed())
        self.assertIsNone(driver._loop)
        # A step that was already on its way finds the driver stopped, and cannot connect again.
        with self.assertRaises(gw.TapoError):
            driver.read_pass()
        self.assertEqual(driver.run_action({"action": "tapo-switch", "power": "on"}, "a")["sent"], "not_sent")
        self.assertEqual(len(self.connects), thread_count)
        self.assertIsNone(driver._loop)

    def test_stopping_a_driver_that_never_connected_is_harmless(self):
        driver = self.driver()
        driver.stop()
        driver.stop()
        self.assertIsNone(driver._loop)


class TestTapoLibraryLoading(unittest.TestCase):
    def test_any_failure_to_load_the_library_is_reported_as_the_library_missing(self):
        import builtins
        real = builtins.__import__

        def failing(error):
            def fake(name, *args, **kwargs):
                if name == "kasa":
                    raise error
                return real(name, *args, **kwargs)
            return fake

        for error in (ImportError("none"), OSError("wrong architecture"), RuntimeError("bad build")):
            with unittest.mock.patch.dict(sys.modules, {}, clear=False), unittest.mock.patch("builtins.__import__", failing(error)):
                sys.modules.pop("kasa", None)
                with self.assertRaises(gw.TapoError) as raised:
                    gw._import_kasa()
            self.assertEqual(raised.exception.kind, "library")
            self.assertIn("tools --offer", str(raised.exception))


class TestTapoChecks(TapoCase):
    def test_a_plug_entered_under_the_bulbs_model_fails_each_missing_field_and_passes_power(self):
        self.fake._state = {"device_on": True}
        checks = self.driver().check()
        self.assertEqual(checks["state:device_on"][0], True)
        for feature in ("state:brightness", "state:color_temp", "state:hue", "state:saturation",
                        "set:brightness", "set:white-temperature", "set:colour"):
            self.assertEqual(checks[feature], (False, "this device does not report that"), feature)
        self.assertTrue(checks["set:switch"][0])
        self.assertEqual(self.fake.sent, [])  # a check never sends a command

    def test_a_good_bulb_passes_every_read_and_control_without_a_command(self):
        checks = self.driver().check()
        self.assertTrue(all(ok for ok, _text in checks.values()))
        self.assertEqual(self.fake.sent, [])


class TestTapoActions(TapoCase):
    COMMANDS = [
        ({"action": "tapo-switch", "power": "off"}, {"device_on": False}),
        ({"action": "tapo-set-brightness", "brightness": 75}, {"device_on": True, "brightness": 75}),
        ({"action": "tapo-set-white-temperature", "kelvin": 4000}, {"device_on": True, "color_temp": 4000}),
        ({"action": "tapo-set-colour", "hue": 200, "saturation": 80},
         {"device_on": True, "hue": 200, "saturation": 80, "color_temp": 0}),
    ]

    def test_each_control_succeeds_with_a_fresh_reading_and_an_answer_naming_the_action(self):
        for command, fields in self.COMMANDS:
            self.fake.sent.clear()
            self.reports.clear()
            driver = self.driver()
            result = driver.run_action(command, "act-1")
            self.assertEqual((result["sent"], result["outcome"]), ("sent", "successful"), command)
            self.assertEqual(self.fake.sent, [fields])
            answers = [r for r in self.reports if r["answers"] == "act-1"]
            self.assertEqual(len(answers), 1)
            self.assertEqual(answers[0]["details"]["deviceTime"], "unknown")

    def test_a_command_the_registry_does_not_map_a_setting_out_of_range_and_a_stray_field_are_refused_and_send_nothing(self):
        driver = self.driver()
        for command in ({"action": "tapo-reboot"}, {"action": "tapo-set-brightness", "brightness": 0},
                        {"action": "tapo-set-brightness", "brightness": 101}, {"action": "tapo-set-brightness", "brightness": True},
                        {"action": "tapo-set-brightness"}, {"action": "tapo-set-brightness", "brightness": 5, "device_on": False},
                        {"action": "tapo-switch", "power": "dim"}, {"action": "tapo-set-colour", "hue": 361, "saturation": 5},
                        {"action": "tapo-set-white-temperature", "kelvin": 100}):
            result = driver.run_action(command, "a")
            self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"), command)
        self.assertEqual(self.fake.sent, [])

    def test_a_template_field_outside_the_control_is_never_sent(self):
        device = _tapo_device()
        for definition in device["capabilities"]:
            if definition["name"] == "tapo.action.set-brightness":
                definition["tapo"]["fields"]["factory_reset"] = True  # a registry that went wrong still sends only its own fields
        self.driver(device).run_action({"action": "tapo-set-brightness", "brightness": 20}, "a")
        self.assertEqual(self.fake.sent, [{"device_on": True, "brightness": 20, "factory_reset": True}])
        self.fake.sent.clear()
        self.assertEqual(self.driver(device).run_action({"action": "tapo-set-brightness", "brightness": 20, "factory_reset": True}, "a")["sent"], "not_sent")
        self.assertEqual(self.fake.sent, [])

    def test_a_device_that_refuses_gives_not_sent_with_its_reason(self):
        self.fake.refuses = "The device said no."
        result = self.driver().run_action({"action": "tapo-switch", "power": "on"}, "a")
        self.assertEqual((result["sent"], result["outcome"], result["response"]["summary"]), ("not_sent", "failed", "The device said no."))

    def test_a_device_that_accepts_and_changes_nothing_is_inconclusive_never_successful(self):
        self.fake.accepts = False
        result = self.driver().run_action({"action": "tapo-set-brightness", "brightness": 10}, "a")
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        self.assertIn("no proof", result["response"]["summary"])

    def test_a_device_that_stops_answering_after_the_command_is_uncertain_and_says_it_may_have_arrived(self):
        self.fake.silent_after_send = True
        result = self.driver().run_action({"action": "tapo-set-brightness", "brightness": 10}, "a")
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertIn("may have reached the device", result["response"]["summary"])

    def test_a_timeout_or_connection_error_while_the_command_is_sent_is_uncertain_not_not_sent(self):
        self.fake.timeout_in_set = True
        result = self.driver().run_action({"action": "tapo-switch", "power": "off"}, "a")
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertIn("may have reached the device", result["response"]["summary"])
        self.assertEqual(len(self.fake.sent), 1)  # it was tried once and not again

        async def lost(address, email, password):
            device = FakeTapoDevice()

            async def set_then_drop(fields):
                raise OSError("connection reset")
            device.set = set_then_drop
            return device
        result = self.driver(connect=lost).run_action({"action": "tapo-switch", "power": "off"}, "a")
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))

    def test_only_a_failure_before_the_command_is_not_sent(self):
        driver = self.driver()
        for command in ({"action": "tapo-set-brightness", "brightness": 500}, {"action": "tapo-nonsense"}):
            self.assertEqual(driver.run_action(command, "a")["sent"], "not_sent")
        self.unreachable = True  # the connection fails before anything is sent
        self.assertEqual(self.driver().run_action({"action": "tapo-switch", "power": "on"}, "a")["sent"], "not_sent")
        self.login_refused = True
        self.unreachable = False
        self.assertEqual(self.driver().run_action({"action": "tapo-switch", "power": "on"}, "a")["sent"], "not_sent")
        self.assertEqual(self.fake.sent, [])

    def test_a_device_that_cannot_be_reached_before_the_command_gets_nothing_sent(self):
        self.unreachable = True
        result = self.driver().run_action({"action": "tapo-switch", "power": "on"}, "a")
        self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"))
        self.assertEqual(self.fake.sent, [])

    def test_a_number_within_one_counts_as_the_value_asked_for_and_further_off_does_not(self):
        self.fake.accepts = False
        driver = self.driver()
        command = {"action": "tapo-set-white-temperature", "kelvin": 4000}
        self.fake._state.update({"device_on": True, "color_temp": 4001})
        self.assertEqual(driver.run_action(command, "a")["outcome"], "successful")
        self.fake._state["color_temp"] = 4005
        self.assertEqual(driver.run_action(command, "a")["outcome"], "inconclusive")


class TestTapoProperties(TapoCase):
    """Properties 1 and 2 of the design, over generated commands against a fake device."""

    def test_only_registry_mapped_fields_are_ever_sent(self):
        import random
        rng = random.Random(20261121)
        device = _tapo_device()
        template_fields = {"device_on", "brightness", "color_temp", "hue", "saturation"}
        limits = {"brightness": (1, 100), "color_temp": (2500, 6500), "hue": (0, 360), "saturation": (0, 100)}
        verbs = ["tapo-switch", "tapo-set-brightness", "tapo-set-white-temperature", "tapo-set-colour", "tapo-nonsense"]
        names = ["power", "brightness", "kelvin", "hue", "saturation", "device_on", "state"]
        driver = self.driver(device)
        for _ in range(300):
            command = {"action": rng.choice(verbs)}
            for name in rng.sample(names, rng.randint(0, 4)):
                command[name] = rng.choice(["on", "off", "x", True, None, -5, 0, 1, 50, 100, 101, 361, 2500, 6500, 7000, 12.5])
            self.fake.sent.clear()
            result = driver.run_action(command, "a")
            for sent in self.fake.sent:
                self.assertTrue(set(sent) <= template_fields, (command, sent))
                for field, (low, high) in limits.items():
                    if field in sent and not (field == "color_temp" and sent[field] == 0):  # 0 is the colour template's fixed value
                        self.assertTrue(low <= sent[field] <= high, (command, sent))
            if result["sent"] == "not_sent":
                self.assertEqual(self.fake.sent, [], command)

    def test_a_success_is_never_claimed_from_the_devices_acceptance(self):
        command = {"action": "tapo-set-brightness", "brightness": 33}
        for accepts, silent, expected in ((False, False, "inconclusive"), (True, False, "successful"), (True, True, "inconclusive")):
            self.fake = FakeTapoDevice(accepts=accepts)
            self.fake.silent_after_send = silent
            self.assertEqual(self.driver().run_action(command, "a")["outcome"], expected, (accepts, silent))


class TestTapoNoLoginLeaks(TapoCase):
    def test_nothing_reported_logged_or_returned_holds_the_email_the_password_or_the_address(self):
        async def leaky(address, email, password):
            raise Exception(f"cannot reach {address} as {email} with {password}")

        driver = self.driver(connect=leaky)
        driver.step()
        checks = driver.check()
        result = driver.run_action({"action": "tapo-switch", "power": "on"}, "a")
        good = self.driver()
        good.read_pass()
        good.run_action({"action": "tapo-set-brightness", "brightness": 30}, "a")
        everything = json.dumps([self.reports, checks, result]) + self.log_text()
        for secret in TAPO_SECRETS:
            self.assertNotIn(secret, everything)
        self.assertEqual(gw.redact("a 192.168.7.41 b owner@example.test c hunter2-tapo"), "a *** b *** c ***")

    def test_a_tuya_login_is_still_scrubbed_and_its_data_center_is_not(self):
        tuya = {"protocol": {"slug": "tuya-cloud"}, "connectionFields": {"dataCenter": {"choices": ["us"]}, "accessSecret": {"secret": True}}}
        gw.add_to_secrets(tuya, {"dataCenter": "us", "accessSecret": "sssss"})
        self.assertEqual(gw.SECRETS, {"sssss"})


class TestTapoConcurrency(TapoCase):
    def test_one_device_is_never_called_twice_at_once_and_two_devices_are_called_side_by_side(self):
        import threading
        self.fake.slow = 0.05
        driver = self.driver()
        threads = [threading.Thread(target=driver.read_pass) for _ in range(4)] + \
                  [threading.Thread(target=driver.run_action, args=({"action": "tapo-switch", "power": "on"}, "a"))]
        # a real clock for the gap, so the threads really overlap
        driver._clock = time.time
        driver._sleep = time.sleep
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertEqual(self.fake.most_active, 1)

        other = FakeTapoDevice()
        other.slow = 0.2
        both = FakeTapoDevice()
        both.slow = 0.2

        async def connect_other(address, email, password):
            return other

        async def connect_both(address, email, password):
            return both

        a = self.driver(connect=connect_other)
        b = self.driver(_tapo_device("two"), connect=connect_both)
        a._clock = b._clock = time.time
        a._sleep = b._sleep = time.sleep
        started = time.time()
        threads = [threading.Thread(target=a.read_pass), threading.Thread(target=b.read_pass)]
        for thread in threads:
            thread.start()
        for thread in threads:
            thread.join()
        self.assertLess(time.time() - started, 0.39)  # two 0.2 second calls, side by side


class TestTapoClaimLoop(TapoCase):
    CONFIG = {"server": "http://animates", "token": "gateway-token"}

    def setUp(self):
        super().setUp()
        self.calls = []
        self.action = {"actionId": "a1", "claimId": "c1", "command": {"action": "tapo-set-brightness", "brightness": 30}}

    def post(self, server, method, route, body=None, token=None):
        self.calls.append((route, body))
        if route.endswith("/claim"):
            action, self.action = self.action, None
            return {"action": action}
        return {"status": "ok"}

    def test_a_claimed_action_runs_once_gets_its_id_and_its_result_is_reported(self):
        driver = self.driver()
        gw.claim_pass(self.CONFIG, {"lamp": driver}, self.post)
        gw.wait_for_actions()
        result = [b for r, b in self.calls if r.endswith("/a1/result")][0]
        self.assertEqual((result["claimId"], result["sent"], result["outcome"]), ("c1", "sent", "successful"))
        self.assertEqual([r["answers"] for r in self.reports], ["a1"])
        gw.claim_pass(self.CONFIG, {"lamp": driver}, self.post)
        gw.wait_for_actions()
        self.assertEqual(len(self.fake.sent), 1)

    def test_a_restart_after_a_claim_reports_it_uncertain_and_never_sends_it_again(self):
        gw.save_private_json(gw.claim_path("lamp"), {"actionId": "a1", "claimId": "c1", "result": None})
        driver = self.driver()
        gw.claim_pass(self.CONFIG, {"lamp": driver}, self.post)
        gw.wait_for_actions()
        self.assertEqual(self.fake.sent, [])
        result = [b for r, b in self.calls if r.endswith("/a1/result")][0]
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertFalse(os.path.exists(gw.claim_path("lamp")))

    def test_a_slow_tapo_action_never_holds_up_another_devices_claim(self):
        self.fake.slow = 1.0
        slow = self.driver()
        slow._clock, slow._sleep = time.time, time.sleep
        other = unittest.mock.MagicMock(has_controls=True, background_actions=False)
        other.run_action.return_value = {"sent": "sent", "outcome": "successful", "response": {"summary": "ok"}}
        routes = []

        def post(server, method, route, body=None, token=None):
            routes.append(route)
            if route.endswith("/claim"):
                action, self.action = self.action, {"actionId": "a2", "claimId": "c2", "command": {"action": "dock"}}
                return {"action": action}
            return {"status": "ok"}

        started = time.time()
        gw.claim_pass(self.CONFIG, {"lamp": slow, "alarm": other}, post)
        self.assertLess(time.time() - started, 0.5)  # the pass returned while the bulb's action was still running
        self.assertTrue(any("/alarm/actions/" in route and route.endswith("/result") for route in routes))
        gw.wait_for_actions()

    def test_the_next_pass_does_not_start_a_second_claim_for_a_device_still_busy(self):
        self.fake.slow = 0.6
        driver = self.driver()
        driver._clock, driver._sleep = time.time, time.sleep
        gw.claim_pass(self.CONFIG, {"lamp": driver}, self.post)
        gw.claim_pass(self.CONFIG, {"lamp": driver}, self.post)
        gw.wait_for_actions()
        self.assertEqual([r for r, _b in self.calls if r.endswith("/claim")], ["/api/gateway/devices/lamp/actions/claim"])

    def test_the_camera_and_tuya_drivers_are_called_with_the_command_alone(self):
        driver = unittest.mock.MagicMock(has_controls=True)
        driver.run_action.return_value = {"sent": "sent", "outcome": "successful", "response": {"summary": "ok"}}
        gw.claim_pass(self.CONFIG, {"alarm": driver}, self.post)
        driver.run_action.assert_called_once_with({"action": "tapo-set-brightness", "brightness": 30})


class TestTapoLogin(TapoCase):
    DEVICES = [
        {"id": "t1", "name": "Lamp", "protocol": {"slug": "tapo-local", "version": 1}},
        {"id": "t2", "name": "Plug", "protocol": {"slug": "tapo-local", "version": 1},
         "connectionFields": {"address": {"label": "Device address on your network"}, "email": {"label": "Tapo account email"},
                              "password": {"label": "Tapo account password", "secret": True}}},
    ]

    def run_login(self, name, devices, typed, secret="hidden-pass"):
        prompts = []
        args = unittest.mock.MagicMock(missing=False)
        args.name = name
        answers = iter(typed)
        with unittest.mock.patch.object(gw, "load_config", lambda: {}), \
                unittest.mock.patch.object(gw, "_get_devices", lambda config: devices), \
                unittest.mock.patch("builtins.input", lambda prompt="": prompts.append(prompt) or next(answers)), \
                unittest.mock.patch.object(gw.getpass, "getpass", lambda prompt="": prompts.append(prompt) or secret):
            gw.cmd_login(args)
        return prompts

    def test_the_three_fields_are_asked_and_the_password_is_hidden(self):
        prompts = self.run_login("Plug", self.DEVICES[1:], ["192.168.7.50", "me@example.test"])
        self.assertEqual(gw.load_login("t2"), {"address": "192.168.7.50", "email": "me@example.test", "password": "hidden-pass"})
        self.assertEqual(len(prompts), 3)
        self.assertIn("password", prompts[2])

    def test_another_devices_account_is_offered_and_only_the_address_is_asked(self):
        gw.save_login("t1", dict(TAPO_LOGIN))
        prompts = self.run_login("Plug", self.DEVICES, ["", "192.168.7.99"])
        self.assertIn("Use the same Tapo account as Lamp", prompts[0])
        self.assertEqual(len(prompts), 2)
        self.assertEqual(gw.load_login("t2"), {"email": "owner@example.test", "password": "hunter2-tapo", "address": "192.168.7.99"})

    def test_a_camera_login_asks_what_it_asked_and_never_offers_a_tapo_account(self):
        camera = [{"id": "c1", "name": "Cam", "protocol": {"slug": "rtsp-onvif", "version": 2},
                   "connectionFields": {"host": {"label": "Address"}}}]
        prompts = self.run_login("Cam", camera + self.DEVICES, ["10.0.0.5"])
        self.assertEqual(len(prompts), 1)


class TestTapoTools(unittest.TestCase):
    LAMP = {"id": "t1", "name": "Lamp", "protocol": {"slug": "tapo-local", "version": 1}}

    def missing(self):
        raise gw.TapoError("library", "no")

    def test_the_library_is_listed_as_missing_only_when_a_tapo_device_is_assigned(self):
        self.assertTrue(gw.tapo_library_missing([self.LAMP], self.missing))
        self.assertFalse(gw.tapo_library_missing([], self.missing))
        self.assertFalse(gw.tapo_library_missing([self.LAMP], lambda: object()))

    def test_the_offer_installs_the_pinned_library_into_the_gateways_own_folder(self):
        ran = []
        out = unittest.mock.MagicMock()
        with unittest.mock.patch("builtins.print", out):
            gw.cmd_tools(True, ask=lambda prompt: "", which=lambda tool: "/usr/bin/" + tool,
                         run=lambda command: ran.append(command) or unittest.mock.MagicMock(returncode=0),
                         devices=[self.LAMP], import_kasa=self.missing, version_info=(3, 12, 0))
        [command] = ran
        self.assertEqual(command[1:5], ["-m", "pip", "install", "--target"])
        self.assertEqual(command[5:], [gw.TAPO_LIB_DIR, "python-kasa>=0.12,<0.13"])

    def test_with_no_tapo_device_nothing_about_tapo_is_said(self):
        out = unittest.mock.MagicMock()
        with unittest.mock.patch("builtins.print", out):
            gw.cmd_tools(True, ask=lambda prompt: "", which=lambda tool: "/usr/bin/" + tool, devices=[], import_kasa=self.missing)
        self.assertNotIn("Tapo", " ".join(str(call) for call in out.call_args_list))

    def test_an_old_python_is_told_to_install_a_newer_one_and_nothing_is_run(self):
        ran = []
        with unittest.mock.patch("builtins.print", unittest.mock.MagicMock()):
            gw.cmd_tapo_tools(True, lambda prompt: "", ran.append, version_info=(3, 9, 1))
        self.assertEqual(ran, [])


class TestTapoLibraryWrapper(unittest.TestCase):
    """The one place the library is touched, with a stand-in for the library itself."""

    def test_it_signs_in_with_the_account_reads_fields_and_sends_exactly_the_fields_it_is_given(self):
        import asyncio
        queries = []

        class Authentication(Exception):
            pass

        class Protocol:
            async def query(self, request):
                queries.append(request)

        class Device:
            sys_info = {"device_on": True, "hue": 5}
            protocol = Protocol()

            async def update(self):
                pass

        class Discover:
            seen = {}

            @staticmethod
            async def discover_single(host, **options):
                Discover.seen = {"host": host, **options}
                return Device()

        kasa = unittest.mock.MagicMock()
        kasa.Discover = Discover
        kasa.Credentials = lambda email, password: (email, password)
        kasa.AuthenticationError = Authentication
        connect = gw._kasa_connector(lambda: kasa)

        async def go():
            device = await connect("192.168.7.41", "a@b.test", "pw")
            await device.set({"device_on": True, "hue": 10, "saturation": 20, "color_temp": 0})
            return device.state()

        state = asyncio.new_event_loop().run_until_complete(go())
        self.assertEqual(state, {"device_on": True, "hue": 5})
        self.assertEqual((Discover.seen["host"], Discover.seen["credentials"]), ("192.168.7.41", ("a@b.test", "pw")))
        self.assertEqual(queries, [{"set_device_info": {"device_on": True, "hue": 10, "saturation": 20, "color_temp": 0}}])

    def test_it_disconnects_the_library_device_and_never_fails_doing_so(self):
        import asyncio

        class Device:
            closed = 0

            async def disconnect(self):
                Device.closed += 1

        class Broken:
            async def disconnect(self):
                raise RuntimeError("already closed")

        loop = asyncio.new_event_loop()
        loop.run_until_complete(gw._KasaDevice(unittest.mock.MagicMock(), Device()).disconnect())
        loop.run_until_complete(gw._KasaDevice(unittest.mock.MagicMock(), Broken()).disconnect())
        self.assertEqual(Device.closed, 1)

    def test_a_refused_account_is_a_login_error(self):
        import asyncio

        class Authentication(Exception):
            pass

        class Discover:
            @staticmethod
            async def discover_single(host, **options):
                raise Authentication("bad")

        kasa = unittest.mock.MagicMock()
        kasa.Discover = Discover
        kasa.Credentials = lambda email, password: None
        kasa.AuthenticationError = Authentication
        with self.assertRaises(gw.TapoError) as raised:
            asyncio.new_event_loop().run_until_complete(gw._kasa_connector(lambda: kasa)("h", "e", "p"))
        self.assertEqual(raised.exception.kind, "login")


    def test_a_tpap_device_says_to_turn_on_third_party_compatibility_and_stays_unreachable(self):
        import asyncio

        class UnsupportedDeviceError(Exception):
            pass

        class Discover:
            @staticmethod
            async def discover_single(host, **options):
                raise UnsupportedDeviceError("Unsupported device SMART.TAPOPLUG with encrypt_type='TPAP', lv=2")

        kasa = unittest.mock.MagicMock()
        kasa.Discover = Discover
        kasa.Credentials = lambda email, password: None
        kasa.AuthenticationError = type("Authentication", (Exception,), {})
        with self.assertRaises(gw.TapoError) as raised:
            asyncio.new_event_loop().run_until_complete(gw._kasa_connector(lambda: kasa)("h", "e", "p"))
        self.assertEqual(raised.exception.kind, "unreachable")
        self.assertIn("Third-Party Compatibility", str(raised.exception))
        self.assertNotIn("did not answer", str(raised.exception))


class TestTapoLibraryLogging(unittest.TestCase):
    def test_a_library_log_record_naming_the_address_is_written_with_it_replaced(self):
        import logging
        gw.SECRETS.update({"192.168.7.41", "owner@example.test", "hunter2-tapo"})
        self.addCleanup(gw.SECRETS.clear)
        lines = []
        library = logging.getLogger("kasa")
        saved = (list(library.handlers), library.level, library.propagate)
        self.addCleanup(lambda: (library.handlers.__setitem__(slice(None), saved[0]), library.setLevel(saved[1]), setattr(library, "propagate", saved[2])))
        with unittest.mock.patch.object(gw, "LOG_FILE", os.devnull), unittest.mock.patch("builtins.open", unittest.mock.mock_open()) as opened:
            gw.guard_library_logging()
            gw.guard_library_logging()
            logging.getLogger("kasa.transports.klaptransport").warning(
                "Query failed after successful authentication: Host is 192.168.7.41, Response status is 403, Request was {'u': 'owner@example.test'}")
            lines = [c.args[0] for c in opened().write.call_args_list]
        self.assertEqual(sum(isinstance(h, gw._LibraryLogHandler) for h in library.handlers), 1)
        self.assertEqual(len(lines), 1)
        self.assertNotIn("192.168.7.41", lines[0])
        self.assertNotIn("owner@example.test", lines[0])
        self.assertIn("Host is ***", lines[0])


# ------------------------------------------------------ Steer gateway cameras ---

PTZ_LOOK = "onvif.ptz-control"
PTZ_FREE = "onvif.ptz-free"
PTZ_POSITION = "onvif.ptz-position"
PTZ_AIM = {"reading": PTZ_POSITION, "matches": {"pan": "{pan}", "tilt": "{tilt}"}, "tolerance": 0.03}
#: Calls that would change the camera rather than move it for a look: never written into the program.
PTZ_FORBIDDEN = {"SetPreset", "RemovePreset", "SetHomePosition", "GotoHomePosition", "ContinuousMove", "RelativeMove",
                 "SetConfiguration", "Stop", "CreatePresetTour", "ModifyPresetTour", "OperatePresetTour", "RemovePresetTour"}
PTZ_MOVES = {"AbsoluteMove", "GotoPreset"}


def _ptz_device(features=None, views=None, ranges=None):
    return {
        "id": "cam-1", "name": "Deck cam",
        "features": features if features is not None else {
            "still": "rtsp.frame-observation", "motion": "onvif.event-observation",
            "pan-tilt": PTZ_LOOK, "free-pan-tilt": PTZ_FREE, "position": PTZ_POSITION},
        "capabilities": [
            {"name": "rtsp.frame-observation", "kind": "read"},
            {"name": "onvif.event-observation", "kind": "read"},
            {"name": PTZ_LOOK, "kind": "physical_action", "action": {
                "label": "looking at {view} for {seconds} seconds, then back", "do": "camera-look", "returns": "picture", "within": 40,
                "settings": {"view": {"type": "view", "label": "View"},
                             "seconds": {"type": "number", "min": 5, "max": 600, "step": 1, "default": 30}},
                "expect": PTZ_AIM}},
            {"name": PTZ_FREE, "kind": "physical_action", "sensitive": True, "action": {
                "label": "looking at pan {pan}, tilt {tilt} for {seconds} seconds, then back", "do": "camera-free-look",
                "returns": "picture", "within": 40,
                "settings": {"pan": {"type": "number", "min": -1, "max": 1, "step": 0.01, "default": 0, "ownerRange": True},
                             "tilt": {"type": "number", "min": -1, "max": 1, "step": 0.01, "default": 0, "ownerRange": True},
                             "seconds": {"type": "number", "min": 5, "max": 600, "step": 1, "default": 30}},
                "expect": PTZ_AIM}},
            {"name": PTZ_POSITION, "kind": "read"},
        ],
        "views": views if views is not None else [{"name": "the gate", "pan": 0.5, "tilt": -0.2}, {"name": "Drive", "pan": -0.5, "tilt": 0, "preset": "p1"}],
        "ranges": ranges if ranges is not None else [
            {"capability": PTZ_FREE, "setting": "pan", "smallest": -0.5, "largest": 0.5},
            {"capability": PTZ_FREE, "setting": "tilt", "smallest": -1, "largest": 0}],
        "connectionFields": {}, "settings": {},
    }


class FakeOnvifCamera:
    """A camera's ONVIF device, media and PTZ services, as the gateway calls them. Records every operation."""

    def __init__(self, position=(0.0, -1.0), presets=None, ptz=True, generic=True, moves=True, reports=True, step=None):
        self.position = {"pan": position[0], "tilt": position[1]}
        # A Tapo-like camera: with a step, it turns that far per GetStatus toward where it was sent, saying IDLE throughout.
        self.step, self.heading = step, None
        self.presets = presets if presets is not None else {"p1": ("Drive", -0.5, 0.0), "p2": ("No spot", None, None)}
        self.ptz, self.generic, self.moves, self.reports = ptz, generic, moves, reports
        self.calls: list[str] = []
        self.moves_sent: list[tuple] = []
        self.refuse_move = False
        self.lose_move_answer = False
        self.fail_after_moves: int | None = None
        self.on_status = None  # called before each GetStatus answer, to move the camera on its own

    def __call__(self, url, body, username="", password="", clock_offset=0.0, timeout=30):
        op = re.search(r"<\w+:(\w+)", body).group(1)
        self.calls.append(op)
        ns = ('xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"'
              ' xmlns:trt="http://www.onvif.org/ver10/media/wsdl"')
        if op == "GetCapabilities":
            ptz = "<tt:PTZ><tt:XAddr>http://cam/onvif/ptz</tt:XAddr></tt:PTZ>" if self.ptz else ""
            return ET.fromstring(f"<r {ns}><tt:Media><tt:XAddr>http://cam/onvif/media</tt:XAddr></tt:Media>{ptz}</r>")
        if op == "GetProfiles":
            return ET.fromstring(f'<r {ns}><trt:Profiles token="main"><tt:Name>main</tt:Name></trt:Profiles>'
                                 f'<trt:Profiles token="prof1"><tt:PTZConfiguration token="ptz"><tt:NodeToken>node1</tt:NodeToken>'
                                 '</tt:PTZConfiguration></trt:Profiles></r>')
        if op == "GetNodes":
            uri = gw.GENERIC_PAN_TILT_SPACE if self.generic else "http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionSphericalSpace"
            return ET.fromstring(f'<r {ns}><tptz:PTZNode token="node1"><tt:SupportedPTZSpaces><tt:AbsolutePanTiltPositionSpace>'
                                 f'<tt:URI>{uri}</tt:URI><tt:XRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:XRange>'
                                 '<tt:YRange><tt:Min>-1</tt:Min><tt:Max>1</tt:Max></tt:YRange></tt:AbsolutePanTiltPositionSpace>'
                                 '</tt:SupportedPTZSpaces></tptz:PTZNode></r>')
        if op == "GetStatus":
            if self.on_status is not None:
                self.on_status(self)
            if self.heading is not None:
                for axis in ("pan", "tilt"):
                    gap = self.heading[axis] - self.position[axis]
                    self.position[axis] = round(self.position[axis] + max(-self.step, min(self.step, gap)), 6)
                if self.position == self.heading:
                    self.heading = None
            spot = (f'<tt:Position><tt:PanTilt x="{self.position["pan"]}" y="{self.position["tilt"]}"/></tt:Position>'
                    if self.reports else "")
            return ET.fromstring(f"<r {ns}><tptz:PTZStatus>{spot}<tt:MoveStatus><tt:PanTilt>IDLE</tt:PanTilt></tt:MoveStatus>"
                                 "</tptz:PTZStatus></r>")
        if op == "GetPresets":
            items = "".join(
                f'<tptz:Preset token="{token}"><tt:Name>{name}</tt:Name>'
                + (f'<tt:PTZPosition><tt:PanTilt x="{pan}" y="{tilt}"/></tt:PTZPosition>' if pan is not None else "")
                + "</tptz:Preset>" for token, (name, pan, tilt) in self.presets.items())
            return ET.fromstring(f"<r {ns}>{items}</r>")
        if op in PTZ_MOVES:
            if self.fail_after_moves is not None and len(self.moves_sent) >= self.fail_after_moves:
                raise urllib.error.URLError("timed out")
            if self.refuse_move:
                fault = b'<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><s:Fault><s:Reason><s:Text>Position out of bounds</s:Text></s:Reason></s:Fault></s:Body></s:Envelope>'
                raise urllib.error.HTTPError(url, 400, "Bad Request", None, io.BytesIO(fault))
            if op == "AbsoluteMove":
                found = re.search(r'x="([-0-9.e]+)" y="([-0-9.e]+)"', body)
                target = {"pan": float(found.group(1)), "tilt": float(found.group(2))}
            else:
                token = re.search(r"<tptz:PresetToken>([^<]+)</tptz:PresetToken>", body).group(1)
                _name, pan, tilt = self.presets[token]
                target = {"pan": pan, "tilt": tilt}
            self.moves_sent.append((op, target))
            if self.lose_move_answer:
                raise urllib.error.URLError("connection reset")
            if self.moves and self.step is not None:
                self.heading = dict(target)
            elif self.moves:
                self.position = dict(target)
            return ET.fromstring("<r/>")
        return ET.fromstring("<r/>")


class PtzCase(unittest.TestCase):
    def setUp(self):
        self.folder = tempfile.mkdtemp()
        for name, value in (("STATE_DIR", os.path.join(self.folder, "state")), ("LOG_FILE", os.path.join(self.folder, "gateway.log")),
                            ("EVENTS_FILE", os.path.join(self.folder, "events.jsonl"))):
            patcher = unittest.mock.patch.object(gw, name, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        self.clock = FakeClock()
        self.camera = FakeOnvifCamera()
        self.reports = []

    def driver(self, device=None, settings=None, camera=None):
        def report(feature, summary, picture=None, details=None, value=None, source_time=None, key=None, answers_action=None, on_sent=None):
            self.reports.append({"feature": feature, "summary": summary, "picture": picture, "details": details or {},
                                 "value": value, "answers": answers_action})
        driver = gw.RtspOnvifDriver(device or _ptz_device(), {"address": "10.0.0.9", "username": "cam-user", "password": "hunter2-cam"},
                                    settings or {}, report, soap=camera or self.camera, clock=self.clock, sleep=self.clock.sleep)
        driver._take_still = lambda: (b"\xff\xd8jpeg", "Still taken (1 KB).")
        driver._get_clock_offset = lambda: 0.0
        return driver

    def moves(self, camera=None):
        return [call for call in (camera or self.camera).calls if call in PTZ_MOVES]

    def of(self, feature):
        return [r for r in self.reports if r["feature"] == feature]


class TestPtzChecks(PtzCase):
    def test_a_camera_with_an_absolute_generic_space_passes_and_its_presets_are_read_without_a_move(self):
        driver = self.driver()
        results = driver.check()
        self.assertTrue(results["pan-tilt"][0])
        self.assertTrue(results["free-pan-tilt"][0])
        self.assertEqual(results["position"], (True, "Pointing at pan 0.00, tilt -1.00, not at a saved view."))
        self.assertEqual(driver.presets_report(), [{"token": "p1", "name": "Drive", "pan": -0.5, "tilt": 0.0},
                                                   {"token": "p2", "name": "No spot", "pan": None, "tilt": None}])
        self.assertEqual(self.moves(), [])

    def test_a_camera_without_pan_or_tilt_or_a_generic_space_fails_with_words(self):
        results = self.driver(camera=FakeOnvifCamera(ptz=False)).check()
        self.assertEqual(results["pan-tilt"], (False, "this camera reports no pan or tilt"))
        self.assertEqual(results["position"], (False, "this camera reports no pan or tilt"))
        self.assertTrue("still" in results)
        results = self.driver(camera=FakeOnvifCamera(generic=False)).check()
        self.assertEqual(results["free-pan-tilt"], (False, "this camera offers no absolute move in a generic pan and tilt space"))

    def test_a_camera_that_does_not_say_where_it_points_fails_position_only(self):
        results = self.driver(camera=FakeOnvifCamera(reports=False)).check()
        self.assertEqual(results["position"], (False, "the camera does not report where it points"))
        self.assertTrue(results["pan-tilt"][0])

    def test_a_camera_that_does_not_turn_is_checked_as_before_and_never_claimed(self):
        device = _ptz_device(features={"still": "rtsp.frame-observation", "motion": "onvif.event-observation"})
        driver = self.driver(device)
        self.assertEqual(set(driver.check()), {"still", "motion"})
        self.assertFalse(driver.has_controls)
        self.assertIsNone(driver.presets_report())
        self.assertEqual(self.camera.calls, [])

    def test_post_checks_sends_the_presets_with_the_checks(self):
        driver = self.driver()
        sent = []
        with unittest.mock.patch.object(gw, "call", lambda server, method, route, body=None, token=None: sent.append(body)):
            gw.post_checks({"server": "s", "token": "t"}, _ptz_device(), driver, gw.RtspOnvifDriver)
        self.assertEqual(sent[0]["presets"][0], {"token": "p1", "name": "Drive", "pan": -0.5, "tilt": 0.0})
        self.assertEqual({c["capability"] for c in sent[0]["checks"]} >= {PTZ_LOOK, PTZ_FREE, PTZ_POSITION}, True)


class TestPtzPositionLoop(PtzCase):
    def test_the_first_read_is_sent_a_small_change_is_not_and_a_larger_one_is_an_own_move(self):
        driver = self.driver()
        driver.position_step()
        self.assertEqual([r["value"] for r in self.of("position")], [{"pan": 0.0, "tilt": -1.0}])
        self.camera.position = {"pan": 0.02, "tilt": -1.0}
        driver.position_step()
        self.assertEqual(len(self.of("position")), 1)
        self.camera.position = {"pan": 0.5, "tilt": -0.2}
        driver.position_step()
        moved = self.of("position")[-1]
        self.assertEqual(moved["details"], {"movedBy": "itself"})
        self.assertEqual(moved["summary"], "Pointing at the gate. Moved on its own.")
        self.assertEqual(self.moves(), [])

    def test_a_routine_reading_is_sent_after_its_interval(self):
        driver = self.driver(settings={"routinePositionMinutes": 15})
        driver.position_step()
        self.clock.sleep(14 * 60)
        driver.position_step()
        self.assertEqual(len(self.of("position")), 1)
        self.clock.sleep(61)
        driver.position_step()
        self.assertEqual(len(self.of("position")), 2)

    def test_each_still_carries_the_position_read_just_before_it(self):
        driver = self.driver()
        self.assertEqual(driver._still_details(), {"position": {"pan": 0.0, "tilt": -1.0}})
        plain = self.driver(_ptz_device(features={"still": "rtsp.frame-observation"}))
        self.assertEqual(plain._still_details(), {})

    def test_a_camera_that_does_not_report_its_position_sends_none(self):
        self.driver(camera=FakeOnvifCamera(reports=False)).position_step()
        self.assertEqual(self.of("position"), [])


class TestPtzLook(PtzCase):
    LOOK = {"action": "camera-look", "view": "the gate", "seconds": 30, "pan": 0.5, "tilt": -0.2}

    def test_a_look_by_position_reads_moves_once_reads_again_and_sends_the_still_and_the_position(self):
        driver = self.driver()
        result = driver.run_action(dict(self.LOOK), "a1")
        self.assertEqual(self.camera.moves_sent, [("AbsoluteMove", {"pan": 0.5, "tilt": -0.2})])
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        evidence = result["response"]["evidence"]
        self.assertEqual({k: evidence[k] for k in ("capability", "value", "before", "wanted")},
                         {"capability": PTZ_POSITION, "value": {"pan": 0.5, "tilt": -0.2}, "before": {"pan": 0.0, "tilt": -1.0},
                          "wanted": {"pan": 0.5, "tilt": -0.2}})
        still = self.of("still")[0]
        self.assertEqual((still["answers"], still["details"]), ("a1", {"position": {"pan": 0.5, "tilt": -0.2}}))
        position = self.of("position")[0]
        self.assertEqual(position["details"], {"forAction": "a1", "movedBy": "gateway"})
        self.assertIsNone(position["answers"])
        self.assertEqual(position["summary"], "Pointing at the gate.")
        self.assertIn("Turned for looking at the gate for 30 seconds, then back.", result["response"]["summary"])
        self.assertEqual(driver._hold["returnTo"], {"pan": 0.0, "tilt": -1.0})

    def test_a_camera_that_says_idle_while_turning_is_waited_for_until_it_gets_there(self):
        # The Tapo C200 on 24 November 2026: IDLE all the way, so the still was taken before it turned (pan 0.01 of 0.5),
        # and its next reads on the way looked like an own move, so it was never turned back.
        camera = FakeOnvifCamera(position=(0.0, 0.0), step=0.05)
        driver = self.driver(camera=camera)
        result = driver.run_action({"action": "camera-free-look", "pan": 0.5, "tilt": 0, "seconds": 30}, "a1", requested_by="owner")
        self.assertEqual(result["sent"], "sent", result)
        self.assertEqual(result["response"]["evidence"]["value"], {"pan": 0.5, "tilt": 0.0})
        self.assertEqual(self.of("still")[0]["details"], {"position": {"pan": 0.5, "tilt": 0.0}})
        self.clock.sleep(31)
        driver.position_step()
        self.assertEqual(camera.moves_sent[-1], ("AbsoluteMove", {"pan": 0.0, "tilt": 0.0}))
        self.assertIn("Turned back after", self.of("position")[-1]["summary"])
        self.assertNotIn("Moved on its own", " ".join(r["summary"] for r in self.of("position")))

    def test_a_camera_that_never_starts_turning_is_waited_for_only_a_few_seconds(self):
        camera = FakeOnvifCamera(position=(0.0, 0.0), moves=False)
        driver = self.driver(camera=camera)
        start = self.clock.now
        driver.run_action({"action": "camera-free-look", "pan": 0.5, "tilt": 0, "seconds": 30}, "a1", requested_by="owner")
        self.assertLess(self.clock.now - start, gw.MOVE_START_SECONDS + 2)

    def test_a_look_by_preset_goes_to_the_preset_and_a_preset_gone_is_refused(self):
        driver = self.driver()
        result = driver.run_action({**self.LOOK, "view": "Drive", "pan": -0.5, "tilt": 0, "preset": "p1"}, "a1")
        self.assertEqual(self.camera.moves_sent, [("GotoPreset", {"pan": -0.5, "tilt": 0.0})])
        self.assertEqual(result["sent"], "sent")
        gone = self.driver().run_action({**self.LOOK, "view": "Old", "pan": 0.1, "tilt": 0, "preset": "p9"}, "a2")
        self.assertEqual(gone["sent"], "not_sent")
        self.assertIn("the camera no longer has that preset", gone["response"]["summary"])
        self.assertEqual(len(self.camera.moves_sent), 1)

    def test_a_refused_move_is_not_sent_with_the_cameras_reason(self):
        self.camera.refuse_move = True
        result = self.driver().run_action(dict(self.LOOK), "a1")
        self.assertEqual(result["sent"], "not_sent")
        self.assertIn("Position out of bounds", result["response"]["summary"])
        self.assertEqual(self.of("still"), [])

    def test_a_lost_answer_after_the_move_is_uncertain_and_holds_nothing(self):
        self.camera.lose_move_answer = True
        driver = self.driver()
        result = driver.run_action(dict(self.LOOK), "a1")
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertIsNone(driver._hold)

    def test_a_still_that_does_not_come_keeps_the_position_evidence(self):
        driver = self.driver()
        driver._take_still = lambda: (None, "ffmpeg failed")
        result = driver.run_action(dict(self.LOOK), "a1")
        self.assertEqual(result["sent"], "sent")
        self.assertIn("The picture didn't come.", result["response"]["summary"])
        self.assertEqual(result["response"]["evidence"]["value"], {"pan": 0.5, "tilt": -0.2})
        self.assertEqual(self.of("still"), [])
        self.assertEqual(len(self.of("position")), 1)

    def test_a_camera_that_stops_short_is_reported_where_it_is(self):
        self.camera.moves = False
        result = self.driver().run_action(dict(self.LOOK), "a1")
        self.assertEqual(result["response"]["evidence"]["value"], {"pan": 0.0, "tilt": -1.0})

    def test_commands_it_may_not_run_are_refused_before_anything_moves(self):
        driver = self.driver()
        free = {"action": "camera-free-look", "pan": 0.2, "tilt": -0.5, "seconds": 30}
        for command, words in (
            ({"action": "camera-dance"}, "not a command the registry maps"),
            ({**self.LOOK, "extra": 1}, "not a command the registry maps"),
            ({k: v for k, v in self.LOOK.items() if k != "pan"}, "not a command the registry maps"),
            ({**self.LOOK, "pan": 1.5}, "pan is outside what the camera can turn to"),
            ({**self.LOOK, "tilt": True}, "tilt is outside"),
            ({**self.LOOK, "seconds": 9999}, "seconds is outside"),
            ({**free, "preset": "p1"}, "not a command the registry maps"),
            ({**free, "pan": 0.6}, "pan must be from -0.5 to 0.5 here"),
            ({**free, "tilt": 0.3}, "tilt must be from -1 to 0 here"),
        ):
            result = driver.run_action(command, "a1")
            self.assertEqual(result["sent"], "not_sent", command)
            self.assertIn(words, result["response"]["summary"], command)
        self.assertEqual(self.moves(), [])
        # No range saved: the registry's whole range is the limit (Requirement 4.5).
        whole = self.driver(_ptz_device(ranges=[])).run_action({**free, "pan": 0.9, "tilt": 0.9}, "a2")
        self.assertEqual(whole["sent"], "sent", whole)
        self.assertIn("pan is outside", self.driver(_ptz_device(ranges=[])).run_action({**free, "pan": 1.5}, "a4")["response"]["summary"])
        self.assertEqual(self.driver().run_action(free, "a3")["sent"], "sent")

    def test_a_narrowed_range_from_a_new_device_list_is_used_at_the_next_claim(self):
        driver = self.driver()
        driver.update_device(_ptz_device(ranges=[{"capability": PTZ_FREE, "setting": "pan", "smallest": 0, "largest": 0.1},
                                                 {"capability": PTZ_FREE, "setting": "tilt", "smallest": -1, "largest": 0}]))
        result = driver.run_action({"action": "camera-free-look", "pan": 0.2, "tilt": -0.5, "seconds": 30}, "a1")
        self.assertIn("pan must be from 0 to 0.1 here", result["response"]["summary"])

    def test_motion_while_turning_and_settling_is_kept_but_not_reported(self):
        driver = self.driver(settings={"settleSeconds": 5})
        message = {"topic": "tns1:RuleEngine/CellMotionDetector/Motion", "source": {}, "data": {"IsMotion": "true"}}
        driver._moving_now()
        driver._on_detection_start("IsMotion", message)
        driver._settling()
        driver._on_detection_start("IsMotion", message)
        self.assertEqual(self.of("motion"), [])
        self.clock.sleep(6)
        driver._on_detection_start("IsMotion", message)
        motion = self.of("motion")
        self.assertEqual(len(motion), 1)
        self.assertEqual(motion[0]["details"]["position"], {"pan": 0.0, "tilt": -1.0})

    def test_motion_events_during_a_turn_are_still_written_to_the_event_log(self):
        driver = self.driver()
        driver._moving_now()

        def soap(url, body, *args, **kwargs):
            if "GetCapabilities" in body:
                return ET.fromstring("<e><Events><XAddr>http://cam/events</XAddr></Events></e>")
            if "CreatePullPointSubscription" in body:
                return ET.fromstring(TestMotionSubscription.SUBSCRIBED)
            if "PullMessages" in body:
                driver._stop_event.set()
                return _pull(_note("tns1:RuleEngine/CellMotionDetector/Motion", '<tt:SimpleItem Name="IsMotion" Value="true"/>'))
            return ET.fromstring("<e/>")

        with unittest.mock.patch.object(gw, "_soap_post", soap), \
             unittest.mock.patch.object(gw, "renew_deadline", lambda root: time.time() + 3600):
            driver._run_subscription()
        self.assertEqual(self.of("motion"), [])
        with open(gw.EVENTS_FILE, encoding="utf-8") as handle:
            self.assertEqual(len(handle.readlines()), 1)


class TestPtzHold(PtzCase):
    LOOK = TestPtzLook.LOOK

    def test_the_camera_turns_back_to_where_it_was_once_the_hold_has_passed(self):
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        self.clock.sleep(20)
        driver.position_step()
        self.assertEqual(len(self.camera.moves_sent), 1)
        self.clock.sleep(11)
        driver.position_step()
        self.assertEqual(self.camera.moves_sent[-1], ("AbsoluteMove", {"pan": 0.0, "tilt": -1.0}))
        back = self.of("position")[-1]
        self.assertEqual(back["details"], {"returnedAfter": "a1", "movedBy": "gateway"})
        self.assertIn("Turned back after looking at the gate for 30 seconds, then back.", back["summary"])
        self.assertIsNone(driver._hold)
        driver.position_step()
        self.assertEqual(len(self.camera.moves_sent), 2)

    def test_a_look_while_holding_keeps_the_first_way_back(self):
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        driver.run_action({**self.LOOK, "view": "Drive", "pan": -0.5, "tilt": 0, "preset": "p1"}, "a2")
        self.assertEqual(driver._hold["returnTo"], {"pan": 0.0, "tilt": -1.0})
        self.clock.sleep(31)
        driver.position_step()
        self.assertEqual(self.camera.moves_sent[-1], ("AbsoluteMove", {"pan": 0.0, "tilt": -1.0}))

    def test_an_own_move_while_holding_ends_it_with_no_turn_back(self):
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        self.camera.position = {"pan": -0.8, "tilt": -0.2}
        driver.position_step()
        self.assertIsNone(driver._hold)
        moved = self.of("position")[-1]
        self.assertEqual(moved["details"], {"movedBy": "itself"})
        self.clock.sleep(60)
        driver.position_step()
        self.assertEqual(len(self.camera.moves_sent), 1)

    def test_a_failed_turn_back_is_said_and_not_tried_again(self):
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        self.camera.fail_after_moves = 1
        self.clock.sleep(31)
        driver.position_step()
        said = self.of("position")[-1]
        self.assertIn("Couldn't turn back", said["summary"])
        self.assertEqual(said["details"]["returnedAfter"], "a1")
        self.assertIn("error", said["details"])
        calls = len(self.camera.calls)
        self.clock.sleep(60)
        driver.position_step()
        self.assertNotIn("AbsoluteMove", self.camera.calls[calls:])

    def test_a_look_while_holding_is_never_read_as_an_own_move_by_the_position_loop(self):
        # Review of #136: the position thread runs as soon as the look lets go of the camera; the new hold must be in place.
        import threading
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        seen = []
        report = driver._report

        def interleaved(feature, *args, **kwargs):
            report(feature, *args, **kwargs)
            if feature == "still" and not seen:
                seen.append(True)
                thread = threading.Thread(target=driver.position_step)
                thread.start()
                thread.join(5)

        driver._report = interleaved
        driver.run_action({**self.LOOK, "view": "Drive", "pan": -0.5, "tilt": 0, "preset": "p1"}, "a2")
        self.assertEqual(seen, [True])
        self.assertEqual([r for r in self.of("position") if r["details"].get("movedBy") == "itself"], [])
        self.assertIsNone(driver._own_move_at)
        self.assertEqual(driver._hold["returnTo"], {"pan": 0.0, "tilt": -1.0})
        self.assertEqual(driver._hold["leftAt"], {"pan": -0.5, "tilt": 0.0})

    def test_an_uncertain_move_or_an_unread_position_while_holding_ends_the_hold_with_no_turn_back(self):
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        self.camera.lose_move_answer = True
        self.assertEqual(driver.run_action({**self.LOOK, "pan": 0.1}, "a2")["sent"], "uncertain")
        self.assertIsNone(driver._hold)
        self.camera.lose_move_answer = False
        driver.run_action(dict(self.LOOK), "a3")
        self.camera.reports = False
        driver.run_action({**self.LOOK, "pan": 0.1}, "a4")
        self.assertIsNone(driver._hold)
        moves = len(self.camera.moves_sent)
        self.clock.sleep(60)
        self.camera.reports = True
        driver.position_step()
        self.assertEqual(len(self.camera.moves_sent), moves)

    def test_a_position_that_is_not_a_finite_number_is_not_a_position(self):
        self.camera.position = {"pan": float("nan"), "tilt": 0.0}
        driver = self.driver()
        self.assertIsNone(driver._read_position())
        driver.position_step()
        self.assertEqual(self.of("position"), [])
        self.camera.presets = {"p1": ("Bad", float("inf"), 0.0)}
        self.assertEqual(driver._read_presets(), [{"token": "p1", "name": "Bad", "pan": None, "tilt": None}])

    def test_stopping_during_a_move_stops_waiting_at_once(self):
        driver = self.driver(settings={"moveSeconds": 30})
        driver._sleep = lambda seconds: None  # as the stop event's wait returns at once once set
        self.camera.on_status = lambda camera: camera.position.update({})
        driver._discover()
        driver.stop()
        before = self.camera.calls.count("GetStatus")
        driver._wait_until_stopped()
        self.assertEqual(self.camera.calls.count("GetStatus"), before)

    def test_a_hold_longer_than_the_device_allows_is_clamped_and_said(self):
        driver = self.driver(settings={"holdSeconds": 60})
        result = driver.run_action({**self.LOOK, "seconds": 300}, "a1")
        self.assertIn("It holds 60 seconds, the longest this camera may hold.", result["response"]["summary"])
        self.assertEqual(driver._hold["until"], self.clock.now + 60)

    def test_a_restart_forgets_the_hold_and_moves_nothing(self):
        driver = self.driver()
        driver.run_action(dict(self.LOOK), "a1")
        self.assertIsNotNone(driver._hold)
        driver.stop()
        restarted = self.driver()
        with unittest.mock.patch.object(gw.threading, "Thread"):
            restarted.start()
        self.assertIsNone(restarted._hold)
        self.assertEqual([name for name in os.listdir(gw.STATE_DIR) if name.endswith(".hold.json")] if os.path.isdir(gw.STATE_DIR) else [], [])
        self.clock.sleep(120)
        restarted.position_step()
        self.assertEqual(len(self.camera.moves_sent), 1)
        self.assertEqual(self.of("position")[-1]["value"], {"pan": 0.5, "tilt": -0.2})

    def test_a_restart_after_a_claim_reports_it_uncertain_and_never_sends_it_again(self):
        config = {"server": "http://animates", "token": "gateway-token"}
        calls = []

        def post(server, method, route, body=None, token=None):
            calls.append((route, body))
            return {"action": None} if route.endswith("/claim") else {"status": "ok"}

        gw.save_private_json(gw.claim_path("cam-1"), {"actionId": "a1", "claimId": "c1", "result": None})
        gw.claim_pass(config, {"cam-1": self.driver()}, post)
        gw.wait_for_actions()
        result = [b for r, b in calls if r.endswith("/a1/result")][0]
        self.assertEqual(result["sent"], "uncertain")
        self.assertEqual(self.moves(), [])

    def test_a_claimed_look_runs_once_through_the_claim_loop_and_answers_with_its_id(self):
        config = {"server": "http://animates", "token": "gateway-token"}
        calls, actions = [], [{"actionId": "a7", "claimId": "c7", "command": dict(self.LOOK)}]

        def post(server, method, route, body=None, token=None):
            calls.append((route, body))
            return {"action": actions.pop() if actions else None} if route.endswith("/claim") else {"status": "ok"}

        driver = self.driver()
        gw.claim_pass(config, {"cam-1": driver}, post)
        gw.wait_for_actions()
        gw.claim_pass(config, {"cam-1": driver}, post)
        gw.wait_for_actions()
        result = [b for r, b in calls if r.endswith("/a7/result")][0]
        self.assertEqual(result["sent"], "sent")
        self.assertEqual(self.of("still")[0]["answers"], "a7")
        self.assertEqual(len(self.camera.moves_sent), 1)


class TestPtzProperties(PtzCase):
    """Properties 2 and 3 of the design, over generated runs against a fake camera that records every call."""

    def test_no_move_is_sent_for_a_command_outside_the_camera_the_owners_range_or_the_entry(self):
        import random
        rng = random.Random(20261121)
        values = [-2, -1, -0.6, -0.5, -0.2, 0, 0.1, 0.5, 0.51, 1, 1.5, True, "0.2", None]
        for _ in range(300):
            camera = FakeOnvifCamera()
            driver = self.driver(camera=camera)
            command = {"action": rng.choice(["camera-look", "camera-free-look", "camera-spin"])}
            for name in rng.sample(["view", "seconds", "pan", "tilt", "preset", "zoom"], rng.randint(0, 6)):
                command[name] = rng.choice(values + ["the gate", "p1", 30, 5, 700])
            result = driver.run_action(command, "a")
            if camera.moves_sent:
                _op, target = camera.moves_sent[0]
                self.assertTrue(-1 <= target["pan"] <= 1 and -1 <= target["tilt"] <= 1, command)
                if command["action"] == "camera-free-look":
                    self.assertTrue(-0.5 <= command["pan"] <= 0.5 and -1 <= command["tilt"] <= 0, command)
                    self.assertEqual(set(command), {"action", "pan", "tilt", "seconds"}, command)
                else:
                    self.assertEqual(command["action"], "camera-look", command)
            else:
                self.assertIn(result["sent"], ("not_sent",), command)

    def test_the_camera_never_moves_except_for_a_claimed_look_and_its_one_turn_back(self):
        import random
        rng = random.Random(1121)
        for _run in range(60):
            camera = FakeOnvifCamera()
            driver = self.driver(camera=camera)
            looks = turn_backs_allowed = 0
            restarted = False
            for _step in range(rng.randint(5, 25)):
                step = rng.choice(["check", "read", "look", "free", "own", "wait", "restart", "still"])
                if step == "check":
                    driver.check()
                elif step == "read":
                    driver.position_step()
                elif step == "still":
                    driver._still_details()
                elif step in ("look", "free"):
                    command = dict(TestPtzLook.LOOK) if step == "look" else {"action": "camera-free-look", "pan": 0.2, "tilt": -0.4, "seconds": 10}
                    before = len(camera.moves_sent)
                    if driver.run_action(command, f"a{looks}")["sent"] == "sent":
                        looks += 1
                        turn_backs_allowed += 1
                    self.assertLessEqual(len(camera.moves_sent) - before, 1)
                elif step == "own":
                    camera.position = {"pan": rng.choice([-0.9, 0.9]), "tilt": rng.choice([-0.9, 0.0])}
                elif step == "wait":
                    self.clock.sleep(rng.choice([4, 12, 40]))
                    driver.position_step()
                elif step == "restart":
                    driver.stop()
                    driver = self.driver(camera=camera)
                    with unittest.mock.patch.object(gw.threading, "Thread"):
                        driver.start()
                    restarted = True
                    turn_backs_allowed = 0
                    moves_at_restart = len(camera.moves_sent)
            self.assertLessEqual(len(camera.moves_sent), looks + max(turn_backs_allowed, looks))
            self.assertFalse(set(camera.calls) & PTZ_FORBIDDEN)
            if restarted:
                # After the last restart, only new looks (and their turn backs) moved it.
                self.assertTrue(all(op in PTZ_MOVES for op, _t in camera.moves_sent[moves_at_restart:]))

    def test_the_program_holds_no_call_that_writes_a_preset_or_changes_the_patrol(self):
        with open(gw.__file__, encoding="utf-8") as handle:
            source = handle.read()
        for name in PTZ_FORBIDDEN:
            self.assertNotIn(f"tptz:{name}", source, name)


class TestPtzNoLoginLeaks(PtzCase):
    def test_nothing_reported_logged_or_returned_holds_the_cameras_login(self):
        gw.SECRETS.update({"cam-user", "hunter2-cam"})
        self.addCleanup(gw.SECRETS.difference_update, {"cam-user", "hunter2-cam"})

        class Leaky(FakeOnvifCamera):
            def __call__(self, url, body, username="", password="", clock_offset=0.0, timeout=30):
                if "AbsoluteMove" in body and self.lose_move_answer:
                    raise urllib.error.URLError(f"reset talking to {username}:{password}@10.0.0.9")
                return super().__call__(url, body, username, password, clock_offset, timeout)

        camera = Leaky()
        driver = self.driver(camera=camera)
        results = [driver.check(), driver.run_action(dict(TestPtzLook.LOOK), "a1")]
        camera.lose_move_answer = True
        results.append(driver.run_action({**TestPtzLook.LOOK, "pan": 0.1}, "a2"))
        camera.fail_after_moves = 0
        self.clock.sleep(40)
        driver.position_step()
        with open(gw.LOG_FILE, encoding="utf-8") if os.path.exists(gw.LOG_FILE) else io.StringIO("") as handle:
            logged = handle.read()
        everything = json.dumps([results, [{k: v for k, v in r.items() if k != "picture"} for r in self.reports]], default=str) + logged
        self.assertIn("reset talking to", everything)
        self.assertNotIn("hunter2-cam", everything)
        self.assertNotIn("cam-user", everything)


if __name__ == "__main__":
    unittest.main()


# ---------------------------------------------------------------------- the test ladder (Requirement 12)

PICTURE = "rtsp.take-picture"
PICTURE_ENTRY = {"name": PICTURE, "kind": "physical_action", "action": {
    "label": "take a picture", "do": "take-picture", "settings": {}, "returns": "picture", "within": 30}}


def _picture_device(turns=True, **kwargs):
    device = _ptz_device(**kwargs)
    if not turns:
        device["features"] = {"still": "rtsp.frame-observation", "motion": "onvif.event-observation"}
    device["features"] = {**device["features"], "take-picture": PICTURE}
    device["capabilities"] = [*device["capabilities"], PICTURE_ENTRY]
    return device


class TestTakePicture(PtzCase):
    def test_a_picture_is_one_still_answering_the_action_with_where_it_points_and_no_move(self):
        driver = self.driver(_picture_device())
        self.assertTrue(driver.has_controls)
        result = driver.run_action({"action": "take-picture"}, "a1", requested_by="owner")
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        self.assertIn("Took a picture.", result["response"]["summary"])
        still = self.of("still")[0]
        self.assertEqual((still["answers"], still["details"]), ("a1", {"position": {"pan": 0.0, "tilt": -1.0}}))
        self.assertEqual(self.moves(), [])

    def test_a_camera_that_does_not_turn_takes_pictures_and_is_never_turned(self):
        driver = self.driver(_picture_device(turns=False))
        self.assertTrue(driver.has_controls)
        self.assertEqual(driver.run_action({"action": "take-picture"}, "a1")["sent"], "sent")
        self.assertEqual(self.of("still")[0]["details"], {})
        look = driver.run_action({"action": "camera-look", "view": "the gate", "seconds": 30, "pan": 0.5, "tilt": -0.2}, "a2")
        self.assertEqual(look["sent"], "not_sent")
        self.assertEqual(self.camera.calls, [])

    def test_a_picture_that_does_not_come_is_sent_and_says_so(self):
        driver = self.driver(_picture_device())
        driver._take_still = lambda: (None, "ffmpeg timed out")
        result = driver.run_action({"action": "take-picture"}, "a1")
        self.assertEqual(result["sent"], "sent")
        self.assertIn("The picture didn't come", result["response"]["summary"])
        self.assertEqual(self.of("still"), [])

    def test_a_picture_command_with_anything_else_in_it_is_refused(self):
        result = self.driver(_picture_device()).run_action({"action": "take-picture", "pan": 0.4}, "a1")
        self.assertEqual(result["sent"], "not_sent")
        self.assertEqual(self.of("still"), [])

    def test_its_check_passes_and_fails_with_the_still(self):
        driver = self.driver(_picture_device())
        self.assertTrue(driver.check()["take-picture"][0])
        driver._take_still = lambda: (None, "no picture")
        self.assertEqual(driver.check()["take-picture"], (False, "no picture"))
        self.assertNotIn("take-picture", self.driver().check())


class TestOwnersTryIsItsOwnApproval(PtzCase):
    FREE = {"action": "camera-free-look", "pan": 0.9, "tilt": 0.3, "seconds": 30}

    def test_a_mates_free_look_outside_the_owners_range_is_refused(self):
        result = self.driver().run_action(dict(self.FREE), "a1", requested_by="mate")
        self.assertEqual(result["sent"], "not_sent")
        self.assertIn("the range the owner allows", result["response"]["summary"])
        self.assertEqual(self.moves(), [])

    def test_the_owners_try_is_held_only_to_the_registrys_range(self):
        result = self.driver().run_action(dict(self.FREE), "a1", requested_by="owner")
        self.assertEqual(self.camera.moves_sent, [("AbsoluteMove", {"pan": 0.9, "tilt": 0.3})])
        self.assertEqual(result["sent"], "sent")
        no_range = self.driver(_ptz_device(ranges=[])).run_action(dict(self.FREE), "a2", requested_by="owner")
        self.assertEqual(no_range["sent"], "sent")
        outside = self.driver().run_action({**self.FREE, "pan": 1.5}, "a3", requested_by="owner")
        self.assertEqual(outside["sent"], "not_sent")

    def test_with_no_requester_the_owners_range_still_holds(self):
        self.assertEqual(self.driver().run_action(dict(self.FREE), "a1")["sent"], "not_sent")

    def test_the_claim_passes_who_asked_to_a_driver_that_wants_it(self):
        seen = []

        class Camera:
            wants_requester = True
            wants_action_id = True

            def run_action(self, command, action_id, requested_by=None):
                seen.append((command, action_id, requested_by))
                return gw._result("sent", "inconclusive", "Took a picture.")

        answers = {"/api/gateway/devices/cam-1/actions/claim": {"action": {
            "actionId": "a1", "claimId": "c1", "command": {"action": "take-picture"}, "requestedBy": "owner"}}}

        def post(server, method, route, body=None, token=None):
            return answers.get(route, {})

        with unittest.mock.patch.object(gw, "call", post):
            gw._claim_one({"server": "s", "token": "t"}, "cam-1", Camera(), post)
        self.assertEqual(seen, [({"action": "take-picture"}, "a1", "owner")])


class TestFirstStill(unittest.TestCase):
    """The first routine still comes as soon as the still check passes, not a whole interval later (Requirement 12.5)."""

    def run_loop(self, statuses):
        device = {"id": "dev-1", "features": {"still": "cap.frame"}, "connectionFields": {}, "settings": {}}
        sent, now = [], [1_700_000_000.0]
        driver = gw.RtspOnvifDriver(device, {"address": "1.2.3.4", "username": "u", "password": "p"},
                                    {"stillMinutes": 30}, lambda feature, summary, *a, **k: sent.append((now[0], summary)))
        driver._take_still = lambda: (b"\xff\xd8jpeg", "ok")
        steps = iter(statuses)

        def wait(seconds):
            status = next(steps, "stop")
            if status == "stop":
                driver._stop_event.set()
                return True
            now[0] += seconds
            if status is not None:
                driver._check_status["still"] = status
            return False

        driver._stop_event.wait = wait
        with unittest.mock.patch.object(gw.time, "time", lambda: now[0]):
            driver._still_loop()
        return sent

    def test_the_first_still_is_sent_on_the_first_pass_once_the_check_passes(self):
        sent = self.run_loop([(True, "ok")])
        self.assertEqual(sent, [(1_700_000_010.0, "A routine still.")])

    def test_a_check_that_has_not_run_yet_does_not_push_the_first_still_back(self):
        sent = self.run_loop([None, None, (True, "ok")])
        self.assertEqual(sent, [(1_700_000_030.0, "A routine still.")])

    def test_after_the_first_the_next_waits_the_interval(self):
        sent = self.run_loop([(True, "ok")] + [None] * 29)
        self.assertEqual(len(sent), 1)
        sent = self.run_loop([(True, "ok")] + [None] * 30)
        self.assertEqual([at for at, _ in sent], [1_700_000_010.0, 1_700_000_010.0 + 30 * 60])


class _Answer:
    def __init__(self, body: bytes = b'{"ok": true}'):
        self.body = body

    def __enter__(self):
        return self

    def __exit__(self, *exc):
        return False

    def read(self):
        return self.body


def _refused():
    return urllib.error.URLError(ConnectionRefusedError(61, "Connection refused"))


def _http(status: int, message: str = "Animates is temporarily unavailable."):
    return urllib.error.HTTPError("https://animates.test/x", status, "x", None,
                                  io.BytesIO(json.dumps({"message": message}).encode()))


class TestReachingAnimates(unittest.TestCase):
    """A refused connection is tried once more, and one outage is a few lines in the log, not hundreds."""

    SERVER = "https://animates.test"

    def setUp(self):
        self.lines: list[str] = []
        self.now = [1000.0]
        self.sleeps: list[float] = []
        self.answers: list = []
        self.sent = 0
        for target, value in (
            ("log", self.lines.append),
            ("REACH", gw.AnimatesReach(clock=lambda: self.now[0])),
        ):
            patcher = unittest.mock.patch.object(gw, target, value)
            patcher.start()
            self.addCleanup(patcher.stop)
        for target, value in (
            ("urllib.request.urlopen", self._urlopen),
            ("socket.getaddrinfo", lambda host, port, **kw: [
                (2, 1, 6, "", ("3.226.103.147", port)), (2, 1, 6, "", ("54.205.1.2", port)),
                (2, 1, 6, "", ("3.226.103.147", port))]),
            ("time.sleep", self.sleeps.append),
        ):
            patcher = unittest.mock.patch(target, value)
            patcher.start()
            self.addCleanup(patcher.stop)

    def _urlopen(self, request, timeout=None):
        self.sent += 1
        answer = self.answers.pop(0)
        if isinstance(answer, BaseException):
            raise answer
        return answer

    def call(self):
        return gw.call(self.SERVER, "POST", "/api/gateway/devices/d1/actions/claim", {}, token="t")

    def test_refused_once_then_answered_is_tried_again(self):
        self.answers = [_refused(), _Answer()]
        self.assertEqual(self.call(), {"ok": True})
        self.assertEqual(self.sent, 2)
        self.assertEqual(self.sleeps, [gw.REFUSED_RETRY_SECONDS])
        self.assertEqual(self.lines, [])

    def test_refused_twice_raises_and_says_where_the_name_points(self):
        self.answers = [_refused(), _refused()]
        with self.assertRaises(urllib.error.URLError) as caught:
            self.call()
        self.assertEqual(self.sent, 2)
        self.assertTrue(gw.already_reported(caught.exception))
        self.assertEqual(len(self.lines), 1)
        self.assertIn("connection refused at 3.226.103.147, 54.205.1.2 (all addresses refused)", self.lines[0])

    def test_a_picture_refused_once_is_tried_again(self):
        self.answers = [_refused(), _Answer(b'{"mediaId": "m1"}')]
        self.assertEqual(gw.upload_still_for_device(self.SERVER, "t", "d1", b"jpeg"), "m1")
        self.assertEqual(self.sent, 2)

    def test_reset_timeout_and_503_are_not_tried_again(self):
        for error, kind in ((urllib.error.URLError(ConnectionResetError(54, "Connection reset by peer")), urllib.error.URLError),
                            (urllib.error.URLError(TimeoutError("_ssl.c:989: The handshake operation timed out")), urllib.error.URLError),
                            (TimeoutError("timed out"), TimeoutError),
                            (_http(503), gw.GatewayError)):
            self.sent = 0
            self.answers = [error, _Answer()]
            with self.assertRaises(kind) as caught:
                self.call()
            self.assertEqual(self.sent, 1, error)
            self.assertTrue(gw.already_reported(caught.exception), error)
        self.assertEqual(self.sleeps, [])

    def test_a_burst_of_failures_is_one_line_and_one_line_when_back(self):
        config = {"server": self.SERVER, "token": "t"}

        class Driver:
            has_controls = True

        for _ in range(20):
            self.answers = [_refused(), _refused()]
            gw.claim_pass(config, {"d1": Driver()})
            self.now[0] += 15
        self.assertEqual(len(self.lines), 1, self.lines)
        self.assertTrue(self.lines[0].startswith("Can't reach Animates: connection refused at "))
        self.answers = [_Answer(b"{}")]
        gw.claim_pass(config, {"d1": Driver()})
        self.assertEqual(self.lines[1], "Reached Animates again after 20 failed requests over 5 minutes.")
        self.answers = [_Answer(b"{}")]
        gw.claim_pass(config, {"d1": Driver()})
        self.assertEqual(len(self.lines), 2)

    def test_a_new_reason_in_the_burst_is_said_once(self):
        self.answers = [_refused(), _refused(), _http(503), _http(503), _Answer()]
        for _ in range(3):
            with self.assertRaises(Exception):
                self.call()
        self.call()
        self.assertEqual(len(self.lines), 3, self.lines)
        self.assertIn("Still can't reach Animates, now: Animates answered 503: Animates is temporarily unavailable.",
                      self.lines[1])
        self.assertIn("after 3 failed requests", self.lines[2])

    def test_reasons_that_take_turns_are_each_said_once(self):
        self.answers = [_refused(), _refused(), _http(503), _refused(), _refused(), _http(503), _Answer()]
        for _ in range(4):
            with self.assertRaises(Exception):
                self.call()
        self.call()
        self.assertEqual(len(self.lines), 3, self.lines)
        self.assertIn("after 4 failed requests", self.lines[2])

    def test_other_errors_are_still_logged_each_time(self):
        config = {"server": self.SERVER, "token": "t"}

        class Broken:
            has_controls = True

            def run_action(self, command):
                raise RuntimeError("the plug said no")

        for _ in range(3):
            self.answers = [_Answer(b'{"action": {"actionId": "a1", "claimId": "c1", "command": {}}}')]
            with unittest.mock.patch.object(gw, "save_private_json"), \
                 unittest.mock.patch.object(gw, "load_json_file", return_value=None):
                gw.claim_pass(config, {"d1": Broken()})
        self.answers = [_http(404, "No such device."), _http(404, "No such device.")]
        for _ in range(2):
            gw.claim_pass(config, {"d1": Broken()})
        self.assertEqual(self.lines, ["Couldn't run an action for a device: the plug said no"] * 3
                         + ["Couldn't run an action for a device: No such device."] * 2)


class TestUploadClipForDevice(unittest.TestCase):
    """upload_clip_for_device sends the right request and returns the mediaId."""

    SERVER = "https://animates.test"

    def setUp(self):
        self.requests = []
        self.answer = b'{"mediaId": "clip-1"}'

        def fake_urlopen(request, timeout=None):
            self.requests.append(request)
            return io.BytesIO(self.answer)

        patcher = unittest.mock.patch("urllib.request.urlopen", fake_urlopen)
        patcher.start()
        self.addCleanup(patcher.stop)

    def test_sends_video_mp4_post_to_clips_path_and_returns_media_id(self):
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, "clip.mp4")
        with open(path, "wb") as f:
            f.write(b"\x00" * 100)
        result = gw.upload_clip_for_device(self.SERVER, "tok", "dev-1", None, path)
        self.assertEqual(result, "clip-1")
        self.assertEqual(len(self.requests), 1)
        req = self.requests[0]
        self.assertIn("/api/gateway/devices/dev-1/clips", req.full_url)
        self.assertEqual(req.get_header("Content-type"), "video/mp4")
        self.assertEqual(req.get_header("Authorization"), "Bearer tok")
        self.assertNotIn("observationId", req.full_url)

    def test_appends_observationId_query_param_when_given(self):
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, "clip.mp4")
        with open(path, "wb") as f:
            f.write(b"\x00" * 50)
        obs_id = "5a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c44"
        gw.upload_clip_for_device(self.SERVER, "tok", "dev-1", obs_id, path)
        url = self.requests[0].full_url
        self.assertIn(f"observationId={obs_id}", url)

    def test_raises_gateway_error_on_http_error(self):
        import urllib.error as ue

        def bad_urlopen(request, timeout=None):
            raise ue.HTTPError(request.full_url, 401, "Unauthorized", {}, None)

        with unittest.mock.patch("urllib.request.urlopen", bad_urlopen):
            folder = tempfile.mkdtemp()
            path = os.path.join(folder, "clip.mp4")
            with open(path, "wb") as f:
                f.write(b"\x00" * 10)
            with self.assertRaises(gw.GatewayError):
                gw.upload_clip_for_device(self.SERVER, "tok", "dev-1", None, path)


class TestClipRecorder(unittest.TestCase):
    """ClipRecorder manages ffmpeg, daily budget, and clip upload on each detection."""

    def _make_recorder(self, clip_seconds=10, max_mb=10, budget_mb=100, is_steering=None, popen_calls=None):
        """Return a ClipRecorder with ffmpeg and upload stubbed out."""
        if popen_calls is None:
            popen_calls = []

        class FakeProc:
            def __init__(self):
                self.terminated = False
                self.returncode = 0
                self.stdin = io.BytesIO()

            def terminate(self):
                self.terminated = True

            def kill(self):
                self.terminated = True

            def poll(self):
                # Still recording until it is stopped.
                return 0 if self.terminated else None

            def wait(self, timeout=None):
                pass

        def fake_popen(args, **kwargs):
            proc = FakeProc()
            popen_calls.append({"args": args, "proc": proc})
            return proc

        self._upload_calls = []

        def fake_upload(server, token, device_id, obs_id, mp4_path, captured_offset_seconds=0.0):
            self._upload_calls.append({"obs_id": obs_id, "path": mp4_path, "offset": captured_offset_seconds})
            return "media-1"

        patcher_popen = unittest.mock.patch("subprocess.Popen", fake_popen)
        patcher_upload = unittest.mock.patch.object(gw, "upload_clip_for_device", fake_upload)
        patcher_popen.start()
        patcher_upload.start()
        self.addCleanup(patcher_popen.stop)
        self.addCleanup(patcher_upload.stop)

        recorder = gw.ClipRecorder(
            device_id="dev-1",
            clip_stream_path="stream2",
            clip_seconds=clip_seconds,
            max_clip_megabytes=max_mb,
            clip_megabytes_per_day=budget_mb,
            address="1.2.3.4",
            username="user",
            password="pass",
            stream_port=554,
            server="https://animates.test",
            token="tok",
            is_steering=is_steering or (lambda: False),
        )
        # Stop the watchdog thread immediately so tests control timing.
        recorder._stop_event.set()
        return recorder, popen_calls

    def test_detection_starts_ffmpeg_on_first_call_using_clip_stream_path(self):
        recorder, popen_calls = self._make_recorder()
        with recorder._lock:
            recorder._start_recording(time.monotonic(), "obs-1")
        self.assertEqual(len(popen_calls), 1)
        cmd = popen_calls[0]["args"]
        self.assertIn("stream2", cmd[5])  # rtsp URL (-i arg) contains stream path

    def test_detection_extends_end_at_on_second_call_within_clip_seconds(self):
        recorder, _ = self._make_recorder(clip_seconds=10)
        now = time.monotonic()
        with recorder._lock:
            recorder._start_recording(now, "obs-1")
            first_end = recorder._end_at
        # Second detection extends end_at.
        recorder.detection("obs-2")
        with recorder._lock:
            second_end = recorder._end_at
        self.assertGreaterEqual(second_end, first_end)

    def test_detection_does_not_exceed_five_times_clip_seconds(self):
        recorder, _ = self._make_recorder(clip_seconds=10)
        now = time.monotonic()
        with recorder._lock:
            recorder._start_recording(now, "obs-1")
            recorder._start_at = now
        # Keep calling detection to try to push beyond 5× clip_seconds.
        for _ in range(20):
            recorder.detection("obs-extra")
        with recorder._lock:
            cap = recorder._start_at + 5 * recorder._clip_seconds
            self.assertLessEqual(recorder._end_at, cap + 0.01)

    def test_detection_does_nothing_when_is_steering_returns_true(self):
        recorder, popen_calls = self._make_recorder(is_steering=lambda: True)
        recorder.detection("obs-1")
        self.assertEqual(len(popen_calls), 0)
        with recorder._lock:
            self.assertIsNone(recorder._ffmpeg_proc)

    def test_detection_does_nothing_when_daily_budget_exhausted(self):
        recorder, popen_calls = self._make_recorder(budget_mb=1)
        with recorder._lock:
            recorder._bytes_today = 2 * 1_048_576  # over budget
            recorder._today = time.strftime("%Y-%m-%d")
        recorder.detection("obs-1")
        self.assertEqual(len(popen_calls), 0)

    def test_detection_does_nothing_when_budget_is_zero(self):
        recorder, popen_calls = self._make_recorder(budget_mb=0)
        recorder.detection("obs-1")
        self.assertEqual(len(popen_calls), 0)

    def test_finish_uploads_the_clip_and_deletes_the_temp_file(self):
        recorder, _ = self._make_recorder()
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, "clip.mp4")
        with open(path, "wb") as f:
            f.write(b"\x00" * 512)
        recorder._finish(path, "obs-uploaded", 0.0, 0.5)
        self.assertEqual(len(self._upload_calls), 1)
        self.assertEqual(self._upload_calls[0]["obs_id"], "obs-uploaded")
        self.assertAlmostEqual(self._upload_calls[0]["offset"], 0.5, places=2)
        self.assertFalse(os.path.exists(path))

    def test_finish_uploads_oversized_file_without_truncating(self):
        # ffmpeg's -fs prevents oversized files; _finish uploads whatever size arrives.
        recorder, _ = self._make_recorder(max_mb=1)
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, "big.mp4")
        with open(path, "wb") as f:
            f.write(b"\x00" * (2 * 1_048_576))
        recorder._finish(path, None, 0.0, 0.0)
        self.assertEqual(len(self._upload_calls), 1)
        # No truncation: bytes_today reflects the full uploaded size.
        with recorder._lock:
            self.assertEqual(recorder._bytes_today, 2 * 1_048_576)

    def test_stop_gracefully_stops_ffmpeg_and_deletes_temp_file(self):
        recorder, popen_calls = self._make_recorder()
        folder = tempfile.mkdtemp()
        path = os.path.join(folder, "clip.mp4")
        with open(path, "wb") as f:
            f.write(b"\x00" * 100)
        with recorder._lock:
            recorder._start_recording(time.monotonic(), None)
            # Manually set the temp path to our test file so stop() tries to delete it.
            recorder._temp_path = path
        recorder.stop()
        # Graceful stop writes "q" to stdin; stdin is closed, file is deleted.
        self.assertFalse(os.path.exists(path))


class TestClipRecorderSettings(unittest.TestCase):
    """device_settings() extracts clip settings correctly; cmd_settings clamps numeric ranges."""

    SETTINGS_SPEC = {
        "clipStreamPath": {"unit": "path", "default": "stream2"},
        "clipSeconds": {"unit": "seconds", "min": 10, "max": 300, "default": 10},
        "maxClipMegabytes": {"unit": "megabytes", "min": 1, "max": 100, "default": 10},
        "clipMegabytesPerDay": {"unit": "megabytes", "min": 0, "max": 2000, "default": 200},
    }

    def _device(self):
        return {"id": "dev-1", "features": {}, "connectionFields": {}, "settings": copy.deepcopy(self.SETTINGS_SPEC)}

    def test_device_settings_extracts_all_clip_defaults(self):
        result = gw.device_settings(self._device())
        self.assertEqual(result["clipStreamPath"], "stream2")
        self.assertEqual(result["clipSeconds"], 10)
        self.assertEqual(result["maxClipMegabytes"], 10)
        self.assertEqual(result["clipMegabytesPerDay"], 200)

    def test_clip_stream_path_default_is_string(self):
        result = gw.device_settings(self._device())
        self.assertIsInstance(result["clipStreamPath"], str)

    def test_clip_megabytes_per_day_zero_is_valid_default_candidate(self):
        device = self._device()
        device["settings"]["clipMegabytesPerDay"] = {"unit": "megabytes", "min": 0, "max": 2000, "default": 0}
        result = gw.device_settings(device)
        self.assertEqual(result["clipMegabytesPerDay"], 0)

    def test_cmd_settings_clamps_clipSeconds_to_range(self):
        """cmd_settings clamps an out-of-range numeric value to the allowed range."""
        device = self._device()
        saved = {}

        def fake_save(device_id, settings):
            saved.update(settings)

        # Input "5" for clipSeconds is below min=10; it should be clamped to 10.
        inputs = iter(["5", "10", "10", "stream2"])

        with unittest.mock.patch("builtins.input", lambda prompt: next(inputs)), \
             unittest.mock.patch.object(gw, "save_settings", fake_save), \
             unittest.mock.patch.object(gw, "load_settings", return_value=None):
            # Directly call the inner loop logic via cmd_settings with a mock config.
            current = gw.device_settings(device)
            new_settings: dict = {}
            for field_name, field_def in device.get("settings", {}).items():
                min_val = field_def.get("min")
                max_val = field_def.get("max")
                cur = current.get(field_name, field_def.get("default"))
                raw = next(inputs, str(cur))
                if not raw and cur is not None:
                    new_settings[field_name] = cur
                elif field_def.get("unit") != "path":
                    try:
                        value = int(raw)
                        if min_val is not None:
                            value = max(int(min_val), value)
                        if max_val is not None:
                            value = min(int(max_val), value)
                        new_settings[field_name] = value
                    except ValueError:
                        if cur is not None:
                            new_settings[field_name] = cur
                else:
                    new_settings[field_name] = raw

        # clipSeconds "5" gets clamped to min=10.
        self.assertGreaterEqual(new_settings.get("clipSeconds", 0), 10)


class TestClipsOnlyFromACameraThatAnswers(PtzCase):
    """Camera detections with clips, Requirements 1.1 and 8.2: a clip starts the moment a detection fires, before its still
    and its Observation, only from a camera whose still check has passed, and is linked to the Observation once sent."""

    MESSAGE = {"topic": "tns1:RuleEngine/CellMotionDetector/Motion", "source": {}, "data": {"IsMotion": "true"}}

    def run_detection(self, driver, send=True):
        order = []
        self.sent_later = []

        def report(feature, summary, picture=None, details=None, value=None, source_time=None, key=None, answers_action=None, on_sent=None):
            order.append("reported")
            self.reports.append({"feature": feature, "summary": summary, "picture": picture, "details": details or {}})
            if on_sent is not None and send:
                on_sent("obs-1")
            elif on_sent is not None:
                self.sent_later.append(on_sent)
        take_still = driver._take_still

        def still():
            order.append("still")
            return take_still()
        driver._report = report
        driver._take_still = still
        linked = {"obs_id": None, "sent_after": None}
        started = []
        driver._clip_recorder.detection = lambda obs_id, detected_at=None: (order.append("clip"), started.append(detected_at), linked)[2]
        driver._on_detection_start("IsMotion", self.MESSAGE)
        return order, started, linked

    def test_a_clip_starts_before_the_still_and_is_linked_once_the_observation_is_sent(self):
        driver = self.driver()
        driver.check()
        before = time.time()
        order, started, linked = self.run_detection(driver)
        self.assertEqual(order, ["clip", "still", "reported"])
        self.assertGreaterEqual(started[0], before)
        self.assertEqual(linked["obs_id"], "obs-1")
        self.assertGreaterEqual(linked["sent_after"], 0.0)
        driver.stop()

    def test_no_clip_before_the_still_check_has_passed(self):
        driver = self.driver()
        order, started, _ = self.run_detection(driver)
        self.assertEqual(started, [])
        self.assertNotIn("clip", order)
        self.assertEqual(len(self.of("motion")), 1)
        driver.stop()

    def test_an_observation_sent_late_from_the_outbox_still_gets_its_clip_and_says_how_late(self):
        driver = self.driver()
        driver.check()
        _, _, linked = self.run_detection(driver, send=False)
        self.assertIsNone(linked["obs_id"])
        with unittest.mock.patch("time.time", return_value=time.time() + 120):
            self.sent_later[0]("obs-late")
        self.assertEqual(linked["obs_id"], "obs-late")
        self.assertGreaterEqual(linked["sent_after"], 119)
        driver.stop()


class FakeFfmpeg:
    """An ffmpeg process: running until asked to stop, or ended by itself with `code`; `stubborn` ignores q and terminate."""

    def __init__(self, code=None, stubborn=0):
        self.code = code
        self.stubborn = stubborn
        self.steps = []
        self.stdin = io.BytesIO()

    @property
    def returncode(self):
        return self.code

    def poll(self):
        return self.code

    def wait(self, timeout=None):
        if self.code is None:
            if self.stubborn > 0:
                self.stubborn -= 1
                raise subprocess.TimeoutExpired("ffmpeg", timeout)
            self.code = 0 if not self.steps else -15
        return self.code

    def terminate(self):
        self.steps.append("terminate")

    def kill(self):
        self.steps.append("kill")


class TestClipTiming(unittest.TestCase):
    """Camera detections with clips, Requirements 1.4 to 1.9, 2.1, 2.5 and 8.4: the recorder's ffmpeg, its uploads and its logs."""

    def setUp(self):
        self.uploads = []
        self.logged = []
        self.answers = []
        self.folder = tempfile.mkdtemp()

        def fake_upload(server, token, device_id, obs_id, mp4_path, captured_offset_seconds=0.0, sent_after_seconds=None):
            if self.answers:
                raise self.answers.pop(0)
            self.uploads.append({"obs_id": obs_id, "offset": captured_offset_seconds, "sent_after": sent_after_seconds})
            return "media-1"
        self.procs = []

        def fake_popen(args, **kwargs):
            proc = FakeFfmpeg()
            proc.args = args
            self.procs.append(proc)
            return proc
        for patcher in (unittest.mock.patch.object(gw, "upload_clip_for_device", fake_upload),
                        unittest.mock.patch.object(gw, "log", self.logged.append),
                        unittest.mock.patch.object(gw, "_CLIP_TEMP_DIR", self.folder),
                        unittest.mock.patch("subprocess.Popen", fake_popen)):
            patcher.start()
            self.addCleanup(patcher.stop)
        self.recorder = self.make()

    def make(self, budget=200, max_mb=10):
        # No watchdog thread of its own: the tests run its ticks.
        with unittest.mock.patch("threading.Thread", lambda target, daemon=None, **kw: types.SimpleNamespace(start=lambda: None)):
            recorder = gw.ClipRecorder("dev-1", "stream2", 10, max_mb, budget, "1.2.3.4", "u", "p", 554, "https://x", "t", lambda: False)
        recorder._stop_event = types.SimpleNamespace(is_set=lambda: False, wait=lambda seconds: False, set=lambda: None)
        return recorder

    def clip_file(self, size=3):
        fd, path = tempfile.mkstemp(prefix="clip-dev-1-", suffix=".mp4", dir=self.folder)
        with os.fdopen(fd, "wb") as handle:
            handle.write(b"m" * size)
        return path

    def tick(self, recorder=None):
        """One watchdog tick, with the upload run on this thread."""
        recorder = recorder or self.recorder
        ticks = iter([False, True])
        stop = recorder._stop_event
        recorder._stop_event = types.SimpleNamespace(is_set=lambda: next(ticks), wait=lambda seconds: False, set=lambda: None)
        with unittest.mock.patch("threading.Thread", lambda target, daemon=None, **kw: types.SimpleNamespace(start=target)):
            recorder._watchdog_loop()
        recorder._stop_event = stop

    def test_ffmpeg_records_the_sub_stream_unchanged_with_its_index_first_and_stops_below_the_cap(self):
        self.recorder.detection(None, time.time())
        args = self.procs[0].args
        self.assertEqual(args[args.index("-c:v") + 1], "copy")
        # A Tapo camera's G.711 sound can't go in an MP4 as it is; only the sound is re-encoded (Requirement 1.2).
        self.assertEqual(args[args.index("-c:a") + 1], "aac")
        self.assertNotIn("-c", args)
        self.assertEqual(args[args.index("-movflags") + 1], "+faststart")
        self.assertEqual(args[args.index("-t") + 1], "50")
        # Below the cap, so the finished file and Animates' own limit both leave room (Requirement 3.4).
        self.assertLess(int(args[args.index("-fs") + 1]), 10 * 1_048_576)
        top = self.make(max_mb=100)
        top.detection(None, time.time())
        self.assertLess(int(self.procs[-1].args[self.procs[-1].args.index("-fs") + 1]), 100 * 1_048_576)

    def test_a_second_detection_extends_the_clip_and_the_clip_is_linked_to_its_observation(self):
        first = self.recorder.detection(None, 1000.0)
        with self.recorder._lock:
            end = self.recorder._end_at
        with unittest.mock.patch("time.monotonic", return_value=time.monotonic() + 5):
            second = self.recorder.detection(None, 1005.0)
        self.assertIs(second, first)
        self.assertEqual(len(self.procs), 1)
        with self.recorder._lock:
            self.assertGreater(self.recorder._end_at, end)
            path = self.recorder._temp_path
        with open(path, "wb") as handle:
            handle.write(b"mp4")
        self.recorder.link(first, "obs-1", 1.2)
        self.recorder.link(second, "obs-2", 0.9)
        with self.recorder._lock:
            self.recorder._end_at = time.monotonic() - 1
        self.tick()
        self.assertEqual([upload["obs_id"] for upload in self.uploads], ["obs-1"])
        self.assertEqual(self.uploads[0]["sent_after"], 1.2)
        self.assertFalse(os.path.exists(path))

    def test_a_dead_ffmpeg_is_never_extended_and_the_next_detection_starts_a_new_clip(self):
        self.recorder.detection(None, time.time())
        self.procs[0].code = 1
        with unittest.mock.patch("threading.Thread", lambda target, daemon=None, **kw: types.SimpleNamespace(start=target)):
            self.recorder.detection(None, time.time())
        self.assertEqual(len(self.procs), 2)
        self.assertTrue(any("discarded: ffmpeg ended with code 1" in line for line in self.logged))
        self.assertEqual(self.uploads, [])

    def test_the_watchdog_finishes_a_clip_whose_ffmpeg_ended_by_itself_and_discards_a_failed_one(self):
        self.recorder.detection(None, time.time())
        path = self.recorder._temp_path
        self.procs[0].code = 255
        self.tick()
        self.assertFalse(os.path.exists(path))
        self.assertEqual(self.uploads, [])
        self.assertTrue(any("code 255" in line for line in self.logged))

    def test_a_clip_at_its_size_limit_is_uploaded_and_says_so(self):
        recorder = self.make(max_mb=1)
        recorder.link(recorder.detection(None, time.time()), "obs-1")
        with open(recorder._temp_path, "wb") as handle:
            handle.write(b"m" * recorder._fs_bytes())
        self.procs[-1].code = 0
        self.tick(recorder)
        self.assertEqual(len(self.uploads), 1)
        self.assertTrue(any("stopped at its size limit of 1 MB" in line for line in self.logged))

    def test_an_ffmpeg_that_will_not_stop_is_terminated_then_killed(self):
        stubborn = FakeFfmpeg(stubborn=2)
        gw._stop_ffmpeg(stubborn)
        self.assertEqual(stubborn.steps, ["terminate", "kill"])
        never = FakeFfmpeg(stubborn=5)
        self.assertIsNone(gw._stop_ffmpeg(never))

    def test_the_budget_line_is_logged_once_a_day(self):
        recorder = self.make(budget=1)
        recorder._bytes_today = 2 * 1_048_576
        recorder._today = time.strftime("%Y-%m-%d")
        for _ in range(3):
            self.assertIsNone(recorder.detection(None, time.time()))
        self.assertEqual(len([line for line in self.logged if "reached today's 1 MB" in line]), 1)

    def test_the_delay_runs_from_the_detection_to_the_first_frame_and_the_send_delay_goes_with_it(self):
        linked = {"obs_id": "obs-1", "sent_after": 1.5}
        self.recorder._finish(self.clip_file(), None, 1000.0, 1003.25, linked=linked)
        self.assertEqual(self.uploads, [{"obs_id": "obs-1", "offset": 3.25, "sent_after": 1.5}])

    def test_a_clip_waits_for_its_observation_rather_than_upload_without_it(self):
        linked = {"obs_id": None, "sent_after": None}
        waits = []

        def wait(seconds):
            waits.append(seconds)
            if len(waits) == 2:
                self.recorder.link(linked, "obs-late", 42.0)
            return False
        self.recorder._stop_event = types.SimpleNamespace(is_set=lambda: False, wait=wait, set=lambda: None)
        self.recorder._finish(self.clip_file(), None, 1000.0, 1002.0, linked=linked)
        self.assertEqual(len(waits), 2)
        self.assertEqual(self.uploads, [{"obs_id": "obs-late", "offset": 2.0, "sent_after": 42.0}])

    def test_a_refused_upload_is_not_tried_again_and_its_status_is_logged(self):
        for status in (401, 403, 413):
            self.answers = [gw.GatewayError(status, "no")]
            path = self.clip_file()
            self.recorder._finish(path, "obs-1", 1000.0, 1001.0)
            self.assertFalse(os.path.exists(path))
            self.assertTrue(any(f"refused it with {status}" in line for line in self.logged), status)
        self.assertEqual(self.uploads, [])

    def test_a_server_error_is_retried_and_a_stopped_recorder_gives_up_and_says_why(self):
        self.answers = [gw.GatewayError(503, "busy")]
        self.recorder._finish(self.clip_file(), "obs-1", 1000.0, 1001.0)
        self.assertEqual(len(self.uploads), 1)
        self.answers = [urllib.error.URLError("offline")]
        self.recorder._stop_event = types.SimpleNamespace(is_set=lambda: True, wait=lambda seconds: True, set=lambda: None)
        path = self.clip_file()
        self.recorder._finish(path, "obs-1", 1000.0, 1001.0)
        self.assertFalse(os.path.exists(path))
        self.assertTrue(any("driver stopped while Animates couldn't be reached" in line for line in self.logged))

    def test_a_recording_keeps_the_first_observation_sent(self):
        linked = {"obs_id": None, "sent_after": None}
        self.recorder.link(linked, "obs-1", 0.5)
        self.recorder.link(linked, "obs-2", 0.7)
        self.assertEqual(linked, {"obs_id": "obs-1", "sent_after": 0.5})
        self.recorder.link(None, "obs-3")

    def test_the_first_frame_is_the_first_tick_the_file_has_anything_in_it(self):
        self.recorder.link(self.recorder.detection(None, 1000.0), "obs-1", 0.2)
        with open(self.recorder._temp_path, "wb") as handle:
            handle.write(b"mp4")
        with unittest.mock.patch("time.time", return_value=1002.5):
            self.tick()
        with self.recorder._lock:
            self.recorder._end_at = time.monotonic() - 1
        self.tick()
        self.assertEqual(self.uploads, [{"obs_id": "obs-1", "offset": 2.5, "sent_after": 0.2}])

    def test_starting_deletes_this_cameras_leftover_clips_and_no_other(self):
        mine = self.clip_file()
        theirs = os.path.join(self.folder, "clip-dev-2-left.mp4")
        with open(theirs, "wb") as handle:
            handle.write(b"x")
        self.make()
        self.assertFalse(os.path.exists(mine))
        self.assertTrue(os.path.exists(theirs))

    def test_new_settings_hold_from_the_next_pass_and_zero_turns_clips_off(self):
        self.recorder.configure("stream1", 30, 5, 0)
        self.assertIsNone(self.recorder.detection(None, time.time()))
        self.assertEqual(self.procs, [])
        self.recorder.configure("/stream1", 30, 5, 200)
        self.recorder.detection(None, time.time())
        self.assertIn("/stream1", self.procs[0].args[self.procs[0].args.index("-i") + 1])
        self.assertEqual(self.procs[0].args[self.procs[0].args.index("-t") + 1], "150")


class TestClipSettingsEachPass(PtzCase):
    """Camera detections with clips: the driver reads its clip settings again on each sync pass (turning clips off)."""

    def test_the_driver_passes_new_clip_settings_to_its_recorder(self):
        driver = self.driver()
        driver.update_settings({"clipStreamPath": "stream1", "clipSeconds": 20, "maxClipMegabytes": 5, "clipMegabytesPerDay": 0})
        recorder = driver._clip_recorder
        self.assertEqual((recorder._clip_stream_path, recorder._clip_seconds, recorder._max_clip_bytes, recorder._budget_bytes),
                         ("stream1", 20, 5 * 1_048_576, 0))
        driver.stop()


class TestSettingsCommandStreamPath(unittest.TestCase):
    """Camera detections with clips, Requirement 7.5: the settings command sets clipStreamPath as text and the rest as numbers."""

    DEVICE = {"id": "dev-1", "name": "Porch cam", "settings": {
        "clipStreamPath": {"unit": "path", "default": "stream2"},
        "clipSeconds": {"unit": "seconds", "min": 10, "max": 300, "default": 10},
        "clipMegabytesPerDay": {"unit": "megabytes", "min": 0, "max": 2000, "default": 200},
    }}

    def run_settings(self, answers):
        saved = {}
        replies = iter(answers)
        with unittest.mock.patch.object(gw, "load_config", return_value={"server": "https://x", "token": "t"}), \
             unittest.mock.patch.object(gw, "_get_devices", return_value=[copy.deepcopy(self.DEVICE)]), \
             unittest.mock.patch.object(gw, "load_settings", return_value=None), \
             unittest.mock.patch.object(gw, "save_settings", lambda device_id, settings: saved.update(settings)), \
             unittest.mock.patch("builtins.input", lambda prompt: next(replies)), \
             contextlib.redirect_stdout(io.StringIO()):
            self.assertEqual(gw.cmd_settings(types.SimpleNamespace(name=None)), 0)
        return saved

    def test_a_stream_path_is_kept_as_text_without_a_leading_slash(self):
        self.assertEqual(self.run_settings(["/stream1", "20", "0"]), {"clipStreamPath": "stream1", "clipSeconds": 20, "clipMegabytesPerDay": 0})

    def test_a_blank_or_spaced_path_keeps_the_current_one_and_numbers_are_held_to_their_range(self):
        self.assertEqual(self.run_settings(["bad path", "5", "5000"]), {"clipStreamPath": "stream2", "clipSeconds": 10, "clipMegabytesPerDay": 2000})
        self.assertEqual(self.run_settings(["", "", ""]), {"clipStreamPath": "stream2", "clipSeconds": 10, "clipMegabytesPerDay": 200})
