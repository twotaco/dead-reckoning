"""Tests for animates_gateway.py.

Run with:  python3 -m pytest packages/gateway/test_animates_gateway.py
  or via:  npm run test:gateway
"""
import base64
import hashlib
import json
import os
import sys
import tempfile
import time
import unittest
import unittest.mock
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
        self.driver = gw.RtspOnvifDriver(device, login, {}, lambda *a: self.reports.append(a))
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
            def enqueue(self, device_id, observation_type, fact, picture=None):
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
            def enqueue(self, device_id, observation_type, fact, picture=None):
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
            "protocol": {"slug": "rtsp-onvif", "version": 1},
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
            "protocol": {"slug": "rtsp-onvif", "version": 1},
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
            def enqueue(self, device_id, observation_type, fact, picture=None, **extra):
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


if __name__ == "__main__":
    unittest.main()
