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

    def test_summaries(self):
        self.assertEqual(gw.detection_summary("IsMotion"), "Motion in view.")
        self.assertEqual(gw.detection_summary("IsPeople"), "The camera's own detection reported: people.")
        self.assertEqual(gw.detection_summary("IsLineCross"), "The camera's own detection reported: line cross.")
        self.assertEqual(gw.detection_summary("IsTPSmartEvent"), "The camera's own detection reported: tp smart event.")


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
                         ["Motion in view.", "The camera's own detection reported: people."])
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
        self.assertEqual(self.reports[0][1], "The camera's own detection reported: people; the picture didn't come.")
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


if __name__ == "__main__":
    unittest.main()
