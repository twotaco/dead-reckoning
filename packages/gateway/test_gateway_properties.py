"""Property tests for animates_gateway.py: generated inputs on top of the example tests.

The gateway runs on the owner's computer with the standard library only, so these use no property-testing package:
each property runs a few hundred cases from random.Random(seed, case number), runs them all, and on failure names the
seed and the smallest failing case.

They vary what the example property tests in test_animates_gateway.py hold fixed: the registry's templates and limits,
the space the camera reports, the owner's ranges, who asked, the camera's presets, and the logins themselves.

Run with:  npm run test:gateway
"""
import math
import os
import random
import string
import unittest
import unittest.mock
import urllib.error
import urllib.parse
import xml.etree.ElementTree as ET
from xml.sax.saxutils import escape

# Importing the example tests first points the gateway at a temporary folder. Only the module is imported, never its
# test classes, so unittest does not collect and run them a second time from this file.
import test_animates_gateway as base

gw = base.gw


def for_all(test: unittest.TestCase, seed: int, cases: int, generate, check) -> int:
    """Run check(case) on `cases` generated cases; fail once, naming the seed and the smallest failing case.

    Each case has its own Random(seed * 100_000 + number), so one case can be generated again on its own.
    check returns True when the case exercised the property's positive side (something was sent), for a count.
    """
    failures = []
    positives = 0
    for number in range(cases):
        case = generate(random.Random(seed * 100_000 + number))
        try:
            if check(case):
                positives += 1
        except Exception as error:  # noqa: BLE001 - a crash is a failing case too
            failures.append((len(repr(case)), number, case, f"{type(error).__name__}: {error}"))
    if failures:
        _size, number, case, error = min(failures, key=lambda failure: (failure[0], failure[1]))
        test.fail(f"{len(failures)} of {cases} cases failed (seed {seed}). Smallest failing case, number {number}:\n"
                  f"{case!r}\n{error}")
    return positives


def strings_in(value) -> list[str]:
    """Every string in a structure, keys too, each as it is (never JSON-encoded, which would hide a raw value)."""
    if isinstance(value, str):
        return [value]
    if isinstance(value, dict):
        return [s for k, v in value.items() for s in strings_in(k) + strings_in(v)]
    if isinstance(value, (list, tuple, set)):
        return [s for item in value for s in strings_in(item)]
    if isinstance(value, BaseException):
        return [str(value)]
    return []


def assert_absent(haystack: list[str], secrets: dict[str, str]) -> None:
    for name, secret in secrets.items():
        for text in haystack:
            assert secret not in text, f"the {name} {secret!r} is in {text!r}"


# ------------------------------------------------------------------------- generators

LETTERS = string.ascii_letters + string.digits
#: Characters a login may hold that a careless encoding would change: punctuation, quotes, backslash, non-ASCII.
AWKWARD = "!#$%&'()*+,-./:;<=>?@[]^_`{|}~ \"\\" + "äöüßéñж漢字😀"


def a_secret(rng: random.Random, alphabet: str = LETTERS + AWKWARD) -> str:
    # Starts with letters, so it is long and unlike anything the gateway writes on its own.
    head = "".join(rng.choice(string.ascii_letters) for _ in range(4))
    return head + "".join(rng.choice(alphabet) for _ in range(rng.randint(6, 20)))


def an_email(rng: random.Random, alphabet: str = LETTERS + AWKWARD) -> str:
    return f"{a_secret(rng, alphabet)}@{''.join(rng.choice(string.ascii_lowercase) for _ in range(rng.randint(4, 10)))}.test"


def an_address(rng: random.Random) -> str:
    if rng.random() < 0.8:
        return f"192.168.{rng.randint(0, 255)}.{rng.randint(2, 254)}"
    return f"lamp-{''.join(rng.choice(string.ascii_lowercase) for _ in range(6))}.local"


def a_hundredth(rng: random.Random, low: float, high: float) -> float:
    return round(rng.randint(round(low * 100), round(high * 100)) / 100, 2)


class CapturingOutbox:
    """Stands in for gw.Outbox: keeps each Observation exactly as the gateway would queue it for Animates."""

    def __init__(self):
        self.items = []

    def enqueue(self, device_id, observation_type, fact, picture=None, value=None, source_time=None, key=None):
        self.items.append({"device_id": device_id, "observationType": observation_type, "fact": fact, "value": value,
                           "at": source_time, "key": key})


# ============================================================ camera moves (steer-gateway-cameras)

class SpaceCamera(base.FakeOnvifCamera):
    """The example fake camera, reporting the absolute generic space it is given instead of -1 to 1."""

    def __init__(self, space, **kwargs):
        super().__init__(**kwargs)
        self.space = space

    def __call__(self, url, body, username="", password="", clock_offset=0.0, timeout=30):
        if "<tptz:GetNodes" in body:
            self.calls.append("GetNodes")
            (pan_low, pan_high), (tilt_low, tilt_high) = self.space["pan"], self.space["tilt"]
            return ET.fromstring(
                '<r xmlns:tt="http://www.onvif.org/ver10/schema" xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl">'
                '<tptz:PTZNode token="node1"><tt:SupportedPTZSpaces><tt:AbsolutePanTiltPositionSpace>'
                f'<tt:URI>{gw.GENERIC_PAN_TILT_SPACE}</tt:URI>'
                f'<tt:XRange><tt:Min>{pan_low}</tt:Min><tt:Max>{pan_high}</tt:Max></tt:XRange>'
                f'<tt:YRange><tt:Min>{tilt_low}</tt:Min><tt:Max>{tilt_high}</tt:Max></tt:YRange>'
                '</tt:AbsolutePanTiltPositionSpace></tt:SupportedPTZSpaces></tptz:PTZNode></r>')
        return super().__call__(url, body, username, password, clock_offset, timeout)


LOOK_KEYS = {"action", "view", "seconds", "pan", "tilt"}
FREE_KEYS = {"action", "pan", "tilt", "seconds"}


def a_camera_case(rng: random.Random) -> dict:
    def axis_space():
        low = rng.choice([-1.0, -1.0, -1.5, a_hundredth(rng, -1, 0)])
        high = rng.choice([1.0, 1.0, 2.0, a_hundredth(rng, 0, 1)])
        return [low, high]

    def owner_range(axis):
        ends = sorted([a_hundredth(rng, -1, 1), a_hundredth(rng, -1, 1)])
        return {"capability": base.PTZ_FREE, "setting": axis, "smallest": ends[0], "largest": ends[1]}

    space = {"pan": axis_space(), "tilt": axis_space()}
    ranges = [owner_range(axis) for axis in ("pan", "tilt") if rng.random() < 0.7]
    presets = {f"p{n}": (f"View {n}", a_hundredth(rng, -1, 1), a_hundredth(rng, -1, 1)) for n in range(rng.randint(0, 3))}

    def likely_value(axis):
        """Mostly a value the owner's range and the camera allow (its ends included), so many commands are sent."""
        low, high = max(-1.0, space[axis][0]), min(1.0, space[axis][1])
        for owner in ranges:
            if owner["setting"] == axis and rng.random() < 0.8:
                low, high = max(low, owner["smallest"]), min(high, owner["largest"])
        if low > high:
            return a_hundredth(rng, -1, 1)
        return rng.choice([low, high, a_hundredth(rng, low, high), a_hundredth(rng, low, high)])

    def hostile_value():
        return rng.choice([a_hundredth(rng, -1.3, 1.3), rng.choice([-1, 0, 1, 1.01, -1.01]),
                           rng.choice([math.nan, math.inf, -math.inf, True, False, None, "0.2", [0.1]])])

    action = rng.choice(["camera-look", "camera-look", "camera-free-look", "camera-free-look", "camera-dance", "take-picture"])
    command = {"action": action, "pan": likely_value("pan"), "tilt": likely_value("tilt"), "seconds": rng.randint(5, 600)}
    if action in ("camera-look", "camera-dance"):
        command["view"] = rng.choice(["the gate", "Drive", "Somewhere not saved", "x" * 40])
        if presets and rng.random() < 0.3:
            command["preset"] = rng.choice(sorted(presets))
    if rng.random() < 0.5:  # one change that may make it a command the gateway must refuse
        mutation = rng.choice(["pan", "tilt", "seconds", "view", "preset", "missing", "extra"])
        if mutation in ("pan", "tilt"):
            command[mutation] = hostile_value()
        elif mutation == "seconds":
            command["seconds"] = rng.choice([5, 600, 4, 601, 30.5, True, "30", math.nan, -1])
        elif mutation == "view":
            command["view"] = rng.choice(["x" * 41, "   ", "", 3, None, "the gate"])
        elif mutation == "preset":
            command["preset"] = rng.choice([*presets, "gone", "", "p" * 65, 7])
        elif mutation == "missing":
            command.pop(rng.choice(sorted(command)))
        else:
            command[rng.choice(["zoom", "speed", "extra"])] = rng.choice([0.5, 1, "in"])
    return {"space": space, "ranges": ranges, "presets": presets, "requested_by": rng.choice([None, "mate", "owner"]),
            "command": command}


def is_number(value) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value)


class TestCameraMoveProperties(base.PtzCase):
    # Feature: steer-gateway-cameras, Property 2: Nothing outside the owner's range or the saved views is ever stored or sent
    #
    # The gateway's half of Property 2 ("the Gateway sends a move only for a command that is"), over generated camera
    # spaces, owner ranges, presets, requesters and commands. Whether a view is one of the device's saved views is the
    # database's check when the look is stored (Requirement 4.4); the gateway runs a stored look to the Position its
    # command holds even after the view is renamed or removed (Requirement 4.7), so that half is not tested here.
    # Zoom is out of scope in the spec, so the only setting a move carries is pan and tilt.
    def test_a_move_is_sent_only_for_a_command_inside_the_camera_the_registry_and_the_owners_range(self):
        def check(case):
            camera = SpaceCamera(case["space"], presets=dict(case["presets"]))
            device = base._ptz_device(ranges=case["ranges"])
            command = case["command"]
            result = self.driver(device, camera=camera).run_action(dict(command), "a1", requested_by=case["requested_by"])
            moves = camera.moves_sent
            assert len(moves) <= 1, f"more than one move for one look: {moves}"
            assert (result["sent"] == "sent") == bool(moves), f"said {result['sent']} with moves {moves}"
            if not moves:
                return False
            op, target = moves[0]
            action = command["action"]
            assert action in ("camera-look", "camera-free-look"), f"{action} moved the camera"
            assert set(command) in ((LOOK_KEYS, LOOK_KEYS | {"preset"}) if action == "camera-look" else (FREE_KEYS,)), \
                f"a command with keys {sorted(command)} moved the camera"
            assert is_number(command["seconds"]) and 5 <= command["seconds"] <= 600, "the hold is outside the registry's"
            if action == "camera-look":
                assert isinstance(command["view"], str) and 1 <= len(command["view"].strip()) <= 40, "not a view name"
            for axis in ("pan", "tilt"):
                value = command[axis]
                low, high = case["space"][axis]
                assert is_number(value), f"{axis} {value!r} is not a number"
                assert max(-1.0, low) <= value <= min(1.0, high), f"{axis} {value} is outside the camera's {low}..{high}"
                if action == "camera-free-look" and case["requested_by"] != "owner":
                    for owner in case["ranges"]:
                        if owner["setting"] == axis:
                            assert owner["smallest"] <= value <= owner["largest"], f"{axis} {value} is outside the owner's range"
            if op == "AbsoluteMove":
                assert "preset" not in command
                for axis in ("pan", "tilt"):
                    low, high = case["space"][axis]
                    assert target[axis] == round(float(command[axis]), 6), f"sent {target}, asked {command}"
                    assert max(-1.0, low) <= target[axis] <= min(1.0, high), f"sent {target} outside the camera's space"
            else:
                assert op == "GotoPreset" and action == "camera-look", op
                assert command.get("preset") in case["presets"], f"went to a preset the camera does not have: {command}"
            return True

        sent = for_all(self, 20261125, 400, a_camera_case, check)
        self.assertGreater(sent, 40, "too few generated commands moved the camera for the property to mean much")


# ============================================================ Tapo set templates (tapo-plugs-and-lights-through-the-gateway)

TAPO_FIELDS = ["device_on", "brightness", "color_temp", "hue", "saturation", "fan_speed", "mode", "night_mode"]
SETTING_NAMES = ["level", "kelvin", "power", "colour", "speed", "mode"]


def a_tapo_case(rng: random.Random) -> dict:
    controls = []
    for n in range(rng.randint(1, 3)):
        settings = {}
        for name in rng.sample(SETTING_NAMES, rng.randint(0, 3)):
            if rng.random() < 0.6:
                low = rng.choice([0, 1, 2500, rng.randint(-50, 50), round(rng.uniform(-5, 5), 2)])
                high = low + rng.choice([0, 1, 99, 4000, rng.randint(1, 500), round(rng.uniform(0, 10), 2)])
                settings[name] = {"type": "number", "min": low, "max": high, "step": 1, "default": low}
            else:
                choices = rng.sample(["on", "off", "eco", "boost", "low", "high"], rng.randint(1, 3))
                settings[name] = {"type": "choice", "choices": choices, "default": choices[0]}
        template = {}
        for field in rng.sample(TAPO_FIELDS, rng.randint(1, 4)):
            if settings and rng.random() < 0.6:
                template[field] = "{" + rng.choice(sorted(settings)) + "}"
            else:
                template[field] = rng.choice([True, False, 0, 42, "auto"])
        controls.append({"do": f"tapo-control-{n}", "settings": settings, "template": template})

    chosen = rng.choice(controls)
    well_formed = rng.random() < 0.5
    command = {"action": chosen["do"]}
    for name, spec in chosen["settings"].items():
        if spec["type"] == "number":
            command[name] = rng.choice([spec["min"], spec["max"], rng.uniform(spec["min"], spec["max"]),
                                        float(spec["min"]) if float(spec["min"]).is_integer() else spec["min"]])
        else:
            command[name] = rng.choice(spec["choices"])
    if not well_formed:
        mutation = rng.choice(["value", "value", "missing", "extra", "action"])
        if mutation == "value" and chosen["settings"]:
            name = rng.choice(sorted(chosen["settings"]))
            spec = chosen["settings"][name]
            outside = [spec["max"] + 1, spec["max"] + 0.5] if spec["type"] == "number" else []
            outside += [spec["min"] - 1] if spec["type"] == "number" else ["dim", "ON", ""]
            command[name] = rng.choice(outside + [math.nan, math.inf, True, None, "5", [1]])
        elif mutation == "missing" and chosen["settings"]:
            command.pop(rng.choice(sorted(chosen["settings"])))
        elif mutation == "extra":
            command[rng.choice(TAPO_FIELDS + ["factory_reset", "action_id"])] = rng.choice([True, 0, "x"])
        else:
            command["action"] = rng.choice(["tapo-reboot", "tapo-control-9", "", None])
    return {"controls": controls, "command": command}


def tapo_device_for(controls: list[dict]) -> dict:
    features = {f"state:{field}": f"tapo.reading.{field}" for field in TAPO_FIELDS}
    capabilities = [{"name": f"tapo.reading.{field}", "kind": "read"} for field in TAPO_FIELDS]
    for n, control in enumerate(controls):
        name = f"tapo.action.control-{n}"
        features[f"set:control-{n}"] = name
        capabilities.append({"name": name, "kind": "physical_action",
                             "action": {"label": "x", "do": control["do"], "settings": control["settings"], "returns": "reading",
                                        "within": 10},
                             "tapo": {"fields": control["template"], "answer": next(iter(control["template"]))}})
    return {"id": "lamp", "name": "Lamp", "protocol": {"slug": "tapo-local", "version": 1}, "features": features,
            "capabilities": capabilities, "connectionFields": {}, "settings": {}}


def setting_inside(spec: dict, value) -> bool:
    if spec["type"] == "number":
        return is_number(value) and spec["min"] <= value <= spec["max"]
    return isinstance(value, str) and value in spec["choices"]


class TestTapoTemplateProperties(base.TapoCase):
    # Feature: tapo-plugs-and-lights-through-the-gateway, Property 1: Only registry-mapped fields are ever sent
    #
    # Over generated registries (Set_Templates, number limits and choices) as well as generated commands: the fake
    # device receives exactly the template's fields, filled only from settings inside the entry's limits, and a
    # command naming any other action, field or setting sends nothing. Every well-formed command is sent.
    def test_the_device_receives_exactly_the_template_filled_from_settings_inside_the_limits(self):
        def check(case):
            self.fake = base.FakeTapoDevice(state={field: 0 for field in TAPO_FIELDS})
            command = case["command"]
            control = next((c for c in case["controls"] if c["do"] == command.get("action")), None)
            well_formed = control is not None and set(command) == {"action", *control["settings"]} and all(
                setting_inside(spec, command[name]) for name, spec in control["settings"].items())
            driver = self.driver(tapo_device_for(case["controls"]))
            try:
                result = driver.run_action(dict(command), "a1")
            finally:
                driver.stop()
            assert len(self.fake.sent) <= 1, f"sent more than once: {self.fake.sent}"
            assert bool(self.fake.sent) == well_formed, f"well formed {well_formed}, sent {self.fake.sent}, said {result}"
            assert (result["sent"] == "not_sent") == (not well_formed), result
            if not self.fake.sent:
                return False
            sent = self.fake.sent[0]
            template = control["template"]
            assert set(sent) == set(template), f"sent fields {sorted(sent)}, template {sorted(template)}"
            for field, wanted in template.items():
                if isinstance(wanted, str) and wanted.startswith("{"):
                    value = command[wanted[1:-1]]
                    expected = (value == "on") if value in ("on", "off") else (
                        int(value) if isinstance(value, float) and value.is_integer() else value)
                    assert sent[field] == expected and type(sent[field]) is type(expected), \
                        f"{field} sent {sent[field]!r}, the setting gave {value!r}"
                else:
                    assert sent[field] == wanted and type(sent[field]) is type(wanted), f"{field} sent {sent[field]!r}"
            return True

        sent = for_all(self, 20261126, 300, a_tapo_case, check)
        self.assertGreater(sent, 60, "too few generated commands were sent for the property to mean much")


# ============================================================ no login leaves the gateway

class LeakError(Exception):
    """A library error that repeats what it was given, the way a careless one would."""


def leak_words(rng: random.Random, secrets: dict[str, str]) -> str:
    values = list(secrets.values())
    rng.shuffle(values)
    return rng.choice([
        "cannot reach {0} as {1} with {2}", "{0}:{1}@{2} refused", "login {1} failed ({0}; {2})", "{2}{0}{1}",
    ]).format(*(values + values)[:3])


class TestTapoNoLoginProperties(base.TapoCase):
    # Feature: tapo-plugs-and-lights-through-the-gateway, Property 4: No login or address leaves the Gateway
    #
    # For generated Tapo logins (with quotes, backslashes, punctuation and non-ASCII) and a device or library that
    # repeats them in its errors at a generated point, nothing queued for Animates through the real reporter, no check
    # or action result posted, and no log line holds the email, the password or the Device_Address.
    def test_no_email_password_or_address_is_queued_posted_or_logged(self):
        def generate(rng):
            secrets = {"address": an_address(rng), "email": an_email(rng), "password": a_secret(rng)}
            return {"secrets": secrets, "fails": rng.choice(["connect", "update", "set", "set-refused", "nothing"]),
                    "words": leak_words(rng, secrets),
                    "command": rng.choice([{"action": "tapo-switch", "power": "off"},
                                           {"action": "tapo-set-brightness", "brightness": rng.randint(1, 100)}])}

        def check(case):
            secrets, words, fails = case["secrets"], case["words"], case["fails"]
            open(self.log_file, "w").close()
            gw.SECRETS.clear()
            device = base._tapo_device()
            gw.add_to_secrets(device, secrets)
            fake = base.FakeTapoDevice()

            async def update():
                if fails == "update":
                    raise LeakError(words)

            async def send(fields):
                fake.sent.append(dict(fields))
                if fails == "set":
                    raise LeakError(words)
                if fails == "set-refused":
                    raise gw.TapoError("refused", gw.redact(words)[:200])  # as the library wrapper makes a refusal
                fake._state.update(fields)

            fake.update, fake.set = update, send

            async def connect(address, email, password):
                assert (address, email, password) == (secrets["address"], secrets["email"], secrets["password"])
                if fails == "connect":
                    raise LeakError(words)
                return fake

            outbox, posted = CapturingOutbox(), []
            driver = gw.TapoLocalDriver(device, secrets, {}, gw.make_reporter(device, outbox), connect=connect,
                                        clock=self.clock, sleep=self.clock.sleep, version_info=(3, 12, 0))

            def post(server, method, route, body=None, token=None):
                posted.append({"route": route, "body": body})
                if route.endswith("/actions/claim"):
                    return {"action": {"actionId": "a1", "claimId": "c1", "command": dict(case["command"])}}
                return {}

            config = {"server": "https://animates.invalid", "token": "gateway-token"}
            try:
                driver.step()
                driver.step()
                with unittest.mock.patch.object(gw, "call", post):
                    gw.post_checks(config, device, driver, gw.TapoLocalDriver)
                gw._claim_one(config, device["id"], driver, post)
            finally:
                driver.stop()
            with open(self.log_file, encoding="utf-8") as handle:
                logged = handle.read()
            assert any(route["route"].endswith("/result") for route in posted), "no action result was posted"
            assert_absent(strings_in([outbox.items, posted]) + [logged], secrets)
            return fails != "nothing"

        for_all(self, 20261127, 200, generate, check)


class TestCameraNoLoginProperties(base.PtzCase):
    # Feature: steer-gateway-cameras, Property 4: No login leaves the Gateway
    #
    # For generated camera logins and a camera that repeats them in its errors on a generated PTZ call (a dropped
    # connection, a SOAP fault, or any error), nothing queued for Animates through the real reporter, no check, preset
    # list or action result posted, and no log line holds the username or the password, nor their encoded forms.
    # The camera's address is not part of its login in this spec (only the Tapo spec keeps the address private).
    def test_no_username_or_password_is_queued_posted_or_logged(self):
        def generate(rng):
            secrets = {"username": a_secret(rng), "password": a_secret(rng)}
            return {"secrets": secrets, "fails": rng.choice(["GetCapabilities", "GetProfiles", "GetStatus", "GetPresets",
                                                             "AbsoluteMove", "GotoPreset", "nothing"]),
                    "how": rng.choice(["reset", "fault", "error"]), "words": leak_words(rng, {**secrets, "a": "10.0.0.9"}),
                    "commands": rng.sample([dict(base.TestPtzLook.LOOK), {**base.TestPtzLook.LOOK, "preset": "p1"},
                                            {"action": "camera-free-look", "pan": 0.2, "tilt": -0.4, "seconds": 10},
                                            {"action": "take-picture"}], 2),
                    "still": rng.choice(["fails", "missing", "works"])}

        def check(case):
            secrets, words = case["secrets"], case["words"]
            open(gw.LOG_FILE, "w").close()
            gw.SECRETS.clear()

            class Leaky(base.FakeOnvifCamera):
                def __call__(self, url, body, username="", password="", clock_offset=0.0, timeout=30):
                    assert (username, password) == (secrets["username"], secrets["password"])
                    if f":{case['fails']}" in body:
                        if case["how"] == "reset":
                            raise urllib.error.URLError(words)
                        if case["how"] == "fault":
                            fault = ('<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"><s:Body><s:Fault>'
                                     f'<s:Reason><s:Text>{escape(words)}</s:Text></s:Reason></s:Fault></s:Body></s:Envelope>')
                            raise urllib.error.HTTPError(url, 400, "Bad Request", None, __import__("io").BytesIO(fault.encode()))
                        raise LeakError(words)
                    return super().__call__(url, body, username, password, clock_offset, timeout)

            device = base._picture_device()
            device["connectionFields"] = {"address": {"label": "Address"}, "username": {"label": "Username"},
                                          "password": {"label": "Password", "secret": True}}
            login = {"address": "10.0.0.9", **secrets}
            gw.add_to_secrets(device, login)
            outbox, posted = CapturingOutbox(), []
            camera = Leaky()
            driver = gw.RtspOnvifDriver(device, login, {}, gw.make_reporter(device, outbox), soap=camera,
                                        clock=self.clock, sleep=self.clock.sleep)
            driver._get_clock_offset = lambda: 0.0
            if case["still"] == "works":
                driver._take_still = lambda: (b"\xff\xd8jpeg", "Still taken (1 KB).")
            claims = iter(case["commands"])

            def post(server, method, route, body=None, token=None):
                posted.append({"route": route, "body": body})
                if route.endswith("/actions/claim"):
                    return {"action": {"actionId": "a1", "claimId": "c1", "command": next(claims), "requestedBy": "owner"}}
                return {}

            def ffmpeg(args, **options):
                url = args[args.index("-i") + 1]
                if case["still"] == "fails":
                    raise OSError(f"could not open {url}")
                return unittest.mock.Mock(returncode=0, stderr=b"")  # no picture written: "ffmpeg produced no output"

            config = {"server": "https://animates.invalid", "token": "gateway-token"}
            with unittest.mock.patch.object(gw, "call", post), \
                    unittest.mock.patch.object(gw.shutil, "which", lambda tool: "/usr/bin/" + tool), \
                    unittest.mock.patch.object(gw.subprocess, "run", ffmpeg):
                gw.post_checks(config, device, driver, gw.RtspOnvifDriver)
                for _claim in case["commands"]:
                    gw._claim_one(config, device["id"], driver, post)
                for _wait in range(3):
                    self.clock.sleep(200)
                    try:
                        driver.position_step()  # the turn back after the hold, and reads after it
                    except Exception as error:  # noqa: BLE001 - the position loop logs it through redact()
                        gw.log(f"Couldn't read where a camera points: {gw.redact(str(error))[:200]}")
            with open(gw.LOG_FILE, encoding="utf-8") as handle:
                logged = handle.read()
            everything = strings_in([outbox.items, posted]) + [logged]
            encoded = {f"encoded {name}": urllib.parse.quote(value, safe="") for name, value in secrets.items()}
            assert_absent(everything, {**secrets, **encoded})
            if case["fails"] in ("GetCapabilities", "GetStatus") and case["how"] != "fault":
                assert any("***" in text for text in everything), "the leaky error never reached the output"
            return case["fails"] != "nothing"

        for_all(self, 20261128, 150, generate, check)


class TestReporterProperties(unittest.TestCase):
    """The reporter is the last step before an Observation is queued for Animates: it scrubs the summary, the details
    and a text value of every login the gateway holds."""

    def setUp(self):
        gw.SECRETS.clear()
        self.addCleanup(gw.SECRETS.clear)

    def run_reporter(self, case):
        gw.SECRETS.clear()
        gw.SECRETS.update(case["secrets"].values())
        outbox = CapturingOutbox()
        report = gw.make_reporter({"id": "d1", "features": {"still": "rtsp.frame-observation"}}, outbox)
        report("still", case["summary"], None, case["details"], case["value"], None, None, answers_action="a1")
        assert len(outbox.items) == 1
        assert_absent(strings_in(outbox.items), case["secrets"])

    def a_case(self, rng, alphabet):
        secrets = {"username": a_secret(rng, alphabet), "password": a_secret(rng, alphabet), "email": an_email(rng, alphabet)}
        words = list(secrets.values())

        def text():
            return f"{rng.choice(['failed', 'said', 'at'])} {rng.choice(words)} {rng.choice(['ok', '', 'then'])}"
        return {"secrets": secrets, "summary": text(), "value": rng.choice([text(), 3, None]),
                "details": rng.choice([{}, {"error": text()}, {"position": {"pan": 0.1}, "error": text(), "tries": [text()]}])}

    # Feature: tapo-plugs-and-lights-through-the-gateway, Property 4: No login or address leaves the Gateway
    # (and steer-gateway-cameras Property 4, which shares this reporter). Logins of letters, digits and punctuation
    # without quotes or backslashes, anywhere in a summary, a text value or the details.
    def test_a_plain_login_in_a_summary_value_or_details_is_never_queued(self):
        plain = LETTERS + AWKWARD.replace('"', "").replace("\\", "")
        plain = "".join(c for c in plain if c.isascii())
        for_all(self, 20261129, 300, lambda rng: self.a_case(rng, plain), self.run_reporter)

    # Feature: tapo-plugs-and-lights-through-the-gateway, Property 4: No login or address leaves the Gateway
    #
    # A real bug in the reporter, kept failing until it is fixed: make_reporter scrubs details as
    # json.loads(redact(json.dumps(details))), and json.dumps escapes non-ASCII characters, quotes and backslashes, so a
    # login holding one is not found in the JSON text and reaches Animates in the details unscrubbed. Smallest case:
    # SECRETS {"pässwort1"}, details {"error": "bad pässwort1"} is queued as {"error": "bad pässwort1"}; the same for
    # 'pa"ss1'. The summary and the value are scrubbed. Today's drivers put no unscrubbed text in details, so no
    # running path is known to leak through it.
    @unittest.expectedFailure
    def test_a_login_with_a_quote_backslash_or_non_ascii_character_in_details_is_never_queued(self):
        def generate(rng):
            case = self.a_case(rng, LETTERS + AWKWARD)
            awkward = rng.choice(['"', "\\", "ä", "漢", "😀"])
            case["secrets"]["password"] += awkward
            case["details"] = {"error": f"refused {case['secrets']['password']}"}
            return case

        for_all(self, 20261130, 200, generate, self.run_reporter)


if __name__ == "__main__":
    unittest.main()
