#!/usr/bin/env python3
"""Animates device agent.

Runs on the board a built device runs from, such as a Raspberry Pi wired into
a Roomba with a camera and a temperature sensor. Everything wired to the board
is one device. The agent finds what is attached, checks each part once, and
reports it to Animates, where the owner confirms it on the device card.

    python3 animates_agent.py pair --server https://... --code CODE
    python3 animates_agent.py run      # report every few minutes (the service)
    python3 animates_agent.py scan     # print what it finds, send nothing
    python3 animates_agent.py roomba   # watch the Roomba on Wi-Fi, print what it would send

A Roomba on the same Wi-Fi is part of the device too, when its local login is
in ~/.animates/roomba-local.json (made by roomba_wifi_setup.py). While the
agent runs it holds the Roomba's one local connection and sends what happens
(started, stuck, errors, bin full, docked, and each run's path) as Observations.

Standard library only, Python 3.7 or later, so it runs on a Pi Zero W.
The registry says how to recognize each part; the drivers below are the code
that talks to them. A new model that speaks a protocol this file knows is a
registry change; a new protocol needs code here.
"""
from __future__ import annotations

import argparse
import glob
import http.client
import json
import os
import re
import queue
import shutil
import socket
import subprocess
import sys
import tempfile
import threading
import time
import ssl
import urllib.error
import urllib.parse
import urllib.request

try:  # Safe Return Home ships as companion modules; an install without them runs as before.
    import return_home
    import roomba_960_driver
except ImportError:
    return_home = None  # type: ignore[assignment]
    roomba_960_driver = None  # type: ignore[assignment]
try:  # Bounded movement from Mates runs through Safe Return Home, so it needs those modules too.
    import bounded_movement
    import movement_loop
except ImportError:
    bounded_movement = None  # type: ignore[assignment]
    movement_loop = None  # type: ignore[assignment]
try:  # Getting a stranded Roomba back onto its dock with nobody there.
    import rescue
except ImportError:
    rescue = None  # type: ignore[assignment]
try:  # A board's voice and sense of motion: speaker, microphones, button, lights and accelerometer, when present.
    import voice_and_motion
except ImportError:
    voice_and_motion = None  # type: ignore[assignment]

VERSION = "0.7.0"
SUPERVISE_SECONDS = 1  # well inside Safe Return Home's 5-second detection and start delays
REST_CHECK_SECONDS = 5  # how often the board lets a Body at home go back to charging
SETTLE_SECONDS = 5  # how often, idle away from home, the board settles the Roomba's lights
RETURN_SYNC_SECONDS = 60  # how often the board fetches the owner's return settings and reports status, while busy
MOVEMENT_SYNC_SECONDS = 60  # how often the board fetches the owner's movement settings and reports status, while busy
QUIET_SYNC_SECONDS = 300  # both, once nothing has moved for QUIET_AFTER_SECONDS (to save power; an owner's change waits)
QUIET_AFTER_SECONDS = 300
# The hard limit on one bounded movement action, the same cap a run has. A sequence's
# Planned Movement Time (at most 30 seconds) never extends or replaces it.
MOVEMENT_HARD_LIMIT_SECONDS = 120
REPORT_SECONDS = 300
ROOT = os.environ.get("ANIMATES_ROOT", "")  # lets tests point at a fake /proc, /sys and /dev
CONFIG = os.path.expanduser(os.environ.get("ANIMATES_CONFIG", "~/.animates/config.json"))
CAMERA_LOCK = threading.Lock()  # one picture at a time: the camera can't take two


def path(p: str) -> str:
    return ROOT + p


def read_text(p: str) -> str | None:
    try:
        with open(path(p), "rb") as handle:
            return handle.read().decode("utf-8", "replace").replace("\x00", "").strip()
    except OSError:
        return None


def log(message: str) -> None:
    print(f"[animates] {message}", file=sys.stderr, flush=True)


# ---------------------------------------------------------------- server ---

# One kept connection per thread and server (2026-11-25, to save power): a new encrypted connection for every
# request cost the Pi Zero CPU and radio time 4 to 5 times a minute. The load balancer keeps a quiet connection
# 60 seconds and a reused one up to an hour.
_LINKS = threading.local()
# Requests that claim or report an action are never sent twice: if their connection drops, the loop asks again later.
_NEVER_RESENT = ("/claim", "/result")


def _link(scheme: str, host: str, timeout: float) -> tuple:
    links = getattr(_LINKS, "links", None)
    if links is None:
        links = _LINKS.links = {}
    key = (scheme, host)
    conn = links.get(key)
    reused = conn is not None
    if conn is None:
        conn = (http.client.HTTPSConnection(host, timeout=timeout, context=ssl.create_default_context())
                if scheme == "https" else http.client.HTTPConnection(host, timeout=timeout))
        links[key] = conn
    conn.timeout = timeout
    if conn.sock is not None:
        conn.sock.settimeout(timeout)
    return key, conn, reused


def _drop_link(key: tuple) -> None:
    conn = getattr(_LINKS, "links", {}).pop(key, None)
    if conn is not None:
        try:
            conn.close()
        except Exception:  # noqa: BLE001 - it is being thrown away
            pass


def call(server: str, method: str, route: str, body: object | None = None, token: str | None = None,
         timeout: float = 30) -> object:
    data = None if body is None else json.dumps(body).encode("utf-8")
    url = urllib.parse.urlsplit(server.rstrip("/") + route)
    path = (url.path or "/") + ("?" + url.query if url.query else "")
    headers = {"user-agent": f"animates-agent/{VERSION}", "connection": "keep-alive"}
    if data is not None:
        headers["content-type"] = "application/json"
    if token:
        headers["authorization"] = f"Bearer {token}"
    resend = not any(part in route for part in _NEVER_RESENT)
    for attempt in (1, 2):
        key, conn, reused = _link(url.scheme, url.netloc, timeout)
        try:
            conn.request(method, path, body=data, headers=headers)
            response = conn.getresponse()
            payload = response.read()
        except (http.client.RemoteDisconnected, ConnectionResetError, BrokenPipeError,
                http.client.CannotSendRequest, http.client.ResponseNotReady) as error:
            _drop_link(key)
            if reused and resend and attempt == 1:
                continue  # a kept connection the far end had closed: once more, on a new one
            raise urllib.error.URLError(error) from None
        except (OSError, http.client.HTTPException) as error:
            _drop_link(key)
            raise urllib.error.URLError(error) from None
        if response.will_close:
            _drop_link(key)
        if response.status >= 400:
            try:
                message = json.loads(payload.decode("utf-8")).get("message")
            except Exception:  # noqa: BLE001 - any unreadable error body
                message = None
            raise AgentError(response.status, message or f"Animates answered {response.status}.")
        return json.loads(payload.decode("utf-8") or "{}")
    raise urllib.error.URLError("no connection")


class AgentError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def load_config() -> dict:
    with open(CONFIG, encoding="utf-8") as handle:
        return json.load(handle)


def save_config(config: dict) -> None:
    os.makedirs(os.path.dirname(CONFIG), exist_ok=True)
    fd = os.open(CONFIG + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(config, handle)
    os.replace(CONFIG + ".tmp", CONFIG)


# -------------------------------------------------------------- matching ---

def rules_for(rules: list, via: str) -> list:
    return [rule for rule in rules if rule.get("via") == via and isinstance(rule.get("match"), dict)]


def part(via: str, description: str, model: str | None = None, candidates: list | None = None, checks: list | None = None) -> dict:
    return {"via": via, "description": description, "model": model,
            "candidates": candidates or [], "checks": checks or []}


def check(capability: str, ok: bool, result: str) -> dict:
    return {"capability": capability, "ok": ok, "result": result}


# ----------------------------------------------------------------- board ---

def find_board(rules: list) -> tuple[str | None, list]:
    name = read_text("/proc/device-tree/model")
    if not name:
        return None, []
    for rule in rules_for(rules, "board"):
        prefix = rule["match"].get("board")
        if isinstance(prefix, str) and name.startswith(prefix):
            return name, [part("board", name, rule["model"])]
    return name, [part("board", name)]


# ---------------------------------------------------------------- camera ---

def find_cameras(rules: list) -> list:
    tool = next((t for t in ("rpicam-still", "libcamera-still") if shutil.which(t)), None)
    names: list = []
    if tool:
        try:
            listing = subprocess.run([tool, "--list-cameras"], capture_output=True, text=True, timeout=20)
            names = re.findall(r"^\s*\d+\s*:\s*(\S+)", listing.stdout + listing.stderr, re.MULTILINE)
        except (OSError, subprocess.SubprocessError):
            names = []
    if not names:
        return []
    models = [rule["model"] for rule in rules_for(rules, "camera")]
    checks = [still_check(tool)] if tool else []
    return [part("camera", f"Camera {name}", models[0] if len(models) == 1 else None,
                 models if len(models) > 1 else [], checks) for name in names[:1]]


def still_check(tool: str) -> dict:
    with CAMERA_LOCK, tempfile.TemporaryDirectory() as folder:
        target = os.path.join(folder, "check.jpg")
        try:
            subprocess.run([tool, "-n", "-t", "1000", "--width", "640", "--height", "480", "-o", target],
                           capture_output=True, timeout=30)
            size = os.path.getsize(target) if os.path.exists(target) else 0
        except (OSError, subprocess.SubprocessError):
            size = 0
    if size > 0:
        return check("pi.camera.frame-observation", True, "Took a 640×480 still.")
    return check("pi.camera.frame-observation", False, "The camera is listed but didn't take a still.")


# ------------------------------------------------------------------- USB ---

def find_usb(rules: list) -> list:
    found = []
    for device in sorted(glob.glob(path("/sys/bus/usb/devices/*"))):
        vendor = read_text(device[len(ROOT):] + "/idVendor")
        product = read_text(device[len(ROOT):] + "/idProduct")
        if not vendor or not product or read_text(device[len(ROOT):] + "/bDeviceClass") == "09":
            continue  # not a device, or a hub
        if glob.glob(device + "/*/tty*") or glob.glob(device + "/*/tty/*"):
            continue  # a serial adapter: what is on the other end is found on its port
        label = " ".join(filter(None, [read_text(device[len(ROOT):] + "/manufacturer"),
                                       read_text(device[len(ROOT):] + "/product")])) or "USB device"
        matches = [rule["model"] for rule in rules_for(rules, "usb")
                   if str(rule["match"].get("vendor", "")).lower() == vendor.lower()
                   and str(rule["match"].get("product", "")).lower() == product.lower()]
        found.append(part("usb", f"{label} ({vendor}:{product})",
                          matches[0] if len(matches) == 1 else None, matches if len(matches) > 1 else []))
    return found


# ------------------------------------------------------------------- I2C ---

I2C_SLAVE = 0x0703


class I2C:
    def __init__(self, bus: str, address: int):
        import fcntl
        self.fd = os.open(bus, os.O_RDWR)
        try:
            fcntl.ioctl(self.fd, I2C_SLAVE, address)
        except OSError:
            # An address a kernel driver holds (a HAT's audio codec, say) refuses I2C_SLAVE. Close the bus here, or
            # every scan of the bus leaks one file per held address until the agent can open no more.
            os.close(self.fd)
            raise

    def read(self, register: int, count: int) -> bytes:
        os.write(self.fd, bytes([register]))
        return os.read(self.fd, count)

    def write(self, register: int, value: int) -> None:
        os.write(self.fd, bytes([register, value]))

    def close(self) -> None:
        os.close(self.fd)


def bosch_chip(bus: str, address: int) -> int | None:
    device = I2C(bus, address)
    try:
        return device.read(0xD0, 1)[0]
    except OSError:
        return None
    finally:
        device.close()


def bosch_temperature(bus: str, address: int) -> float:
    """One forced-mode temperature reading from a BME280 or BMP280, with the datasheet's compensation."""
    device = I2C(bus, address)
    try:
        cal = device.read(0x88, 6)
        t1 = cal[0] | cal[1] << 8
        t2 = int.from_bytes(cal[2:4], "little", signed=True)
        t3 = int.from_bytes(cal[4:6], "little", signed=True)
        device.write(0xF4, 0b00100001)  # temperature x1, pressure skipped, forced mode
        time.sleep(0.05)
        raw = device.read(0xFA, 3)
        adc = (raw[0] << 12) | (raw[1] << 4) | (raw[2] >> 4)
        var1 = (adc / 16384.0 - t1 / 1024.0) * t2
        var2 = ((adc / 131072.0 - t1 / 8192.0) ** 2) * t3
        return (var1 + var2) / 5120.0
    finally:
        device.close()


# Code that knows a chip: tells two models on the same address apart, and checks it.
I2C_DRIVERS = {
    "bme280": {"identify": lambda bus, a: bosch_chip(bus, a) == 0x60, "check": bosch_temperature},
    "bmp280": {"identify": lambda bus, a: bosch_chip(bus, a) == 0x58, "check": bosch_temperature},
}


def find_i2c(rules: list) -> list:
    found = []
    rules = rules_for(rules, "i2c")
    for bus in sorted(glob.glob(path("/dev/i2c-*"))):
        for address in range(0x08, 0x78):
            try:
                device = I2C(bus, address)
            except OSError:
                continue
            try:
                os.read(device.fd, 1)
            except OSError:
                continue  # nothing answered
            finally:
                device.close()
            models = [rule["model"] for rule in rules if address in (rule["match"].get("i2cAddresses") or [])]
            known = [m for m in models if m in I2C_DRIVERS and safe(lambda: I2C_DRIVERS[m]["identify"](bus, address))]
            model = known[0] if len(known) == 1 else (models[0] if len(models) == 1 else None)
            checks = []
            driver = I2C_DRIVERS.get(model) if model is not None else None
            if driver is not None and "checks" in driver:
                checks.extend(driver["checks"](bus, address))  # a driver that checks each of its own capabilities
            elif driver is not None:
                try:
                    celsius = driver["check"](bus, address)
                    checks.append(check("i2c.reading.temperature", -40 <= celsius <= 85, f"{celsius:.1f}°C"))
                except OSError as error:
                    checks.append(check("i2c.reading.temperature", False, f"No reading: {error.strerror}"))
            item = part("i2c", f"I²C device at 0x{address:02x} on {os.path.basename(bus)}", model,
                        models if model is None and len(models) > 1 else [], checks)
            if driver is not None and driver.get("motion"):
                item["_motion"] = {"bus": bus, "address": address}  # for the agent only; not sent
            found.append(item)
    return found


if voice_and_motion is not None:
    # Not at rest while the board moves or speaks, so its accelerometer is not checked then.
    I2C_DRIVERS["adxl345"] = voice_and_motion.adxl345_driver(I2C, busy=lambda: VOICE is not None and VOICE.motion_busy())


def safe(test) -> bool:
    try:
        return bool(test())
    except OSError:
        return False


# -------------------------------------------------------------- 1-Wire ---

def find_one_wire(rules: list) -> list:
    found = []
    for device in sorted(glob.glob(path("/sys/bus/w1/devices/*-*"))):
        name = os.path.basename(device)
        family = name.split("-", 1)[0]
        if family == "00" or name.startswith("w1_bus_master"):
            continue
        models = [rule["model"] for rule in rules_for(rules, "one-wire") if rule["match"].get("oneWireFamily") == family]
        checks = []
        if family == "28":
            raw = read_text(device[len(ROOT):] + "/w1_slave") or ""
            match = re.search(r"t=(-?\d+)", raw)
            if "YES" in raw and match:
                checks.append(check("onewire.reading.temperature", True, f"{int(match.group(1)) / 1000:.1f}°C"))
            else:
                checks.append(check("onewire.reading.temperature", False, "No valid reading."))
        found.append(part("one-wire", f"1-Wire sensor {name}", models[0] if len(models) == 1 else None,
                          models if len(models) > 1 else [], checks))
    return found


# ---------------------------------------------------------------- serial ---

def open_serial(port: str, baud: int) -> int:
    import termios
    fd = os.open(port, os.O_RDWR | os.O_NOCTTY | os.O_NONBLOCK)
    attrs = termios.tcgetattr(fd)
    speed = getattr(termios, f"B{baud}")
    attrs[0] = 0  # iflag
    attrs[1] = 0  # oflag
    attrs[2] = termios.CS8 | termios.CREAD | termios.CLOCAL
    attrs[3] = 0  # lflag
    attrs[4] = attrs[5] = speed
    termios.tcsetattr(fd, termios.TCSANOW, attrs)
    termios.tcflush(fd, termios.TCIOFLUSH)
    return fd


def read_exact(fd: int, count: int, seconds: float) -> bytes:
    data = b""
    deadline = time.time() + seconds
    while len(data) < count and time.time() < deadline:
        try:
            data += os.read(fd, count - len(data))
        except BlockingIOError:
            time.sleep(0.02)
    return data


def irobot_open_interface(port: str) -> dict | None:
    """Asks a Roomba for its battery in iRobot's Open Interface. Read only: Start (passive), one query, Stop."""
    try:
        fd = open_serial(port, 115200)
    except (OSError, AttributeError):
        return None
    try:
        os.write(fd, bytes([128]))  # Start: passive mode, nothing moves
        time.sleep(0.2)
        import termios
        termios.tcflush(fd, termios.TCIFLUSH)
        os.write(fd, bytes([142, 3]))  # sensor group 3: charging, voltage, current, temperature, charge, capacity
        data = read_exact(fd, 10, 1.5)
        os.write(fd, bytes([173]))  # Stop: back to how we found it
    except OSError:
        return None
    finally:
        os.close(fd)
    if len(data) != 10:
        return None
    voltage = int.from_bytes(data[1:3], "big")
    charge = int.from_bytes(data[6:8], "big")
    capacity = int.from_bytes(data[8:10], "big")
    if not (8000 <= voltage <= 20000 and 500 <= capacity <= 10000 and charge <= capacity * 1.1):
        return None
    states = ["not charging", "reconditioning", "charging", "trickle charging", "waiting", "charging fault"]
    state = states[data[0]] if data[0] < len(states) else "unknown charging state"
    battery = round(100 * min(charge, capacity) / capacity)
    return {"description": f"Roomba on {port} (Open Interface)",
            "checks": [check("local.telemetry.robot-state", True, f"Battery {battery}%, {voltage / 1000:.1f} V, {state}.")]}


SERIAL_PROBES = {"irobot-open-interface": irobot_open_interface}

# A port whose USB identity already names the protocol is reported from that
# identity, without opening it. Talking to a Roomba wakes it with a beep, and
# the agent reports every few minutes; the port is opened when it is used.
IROBOT_USB = ("27a6", "0002")  # iRobot Corporation, the Roomba's micro-USB port
SERIAL_BY_USB = {IROBOT_USB: "irobot-open-interface"}


def usb_identity(port: str) -> tuple[str, str] | None:
    """The vendor and product of the USB device behind a tty such as /dev/ttyACM0, read from /sys."""
    name = os.path.basename(os.path.realpath(path(port)))
    interface = os.path.realpath(path(f"/sys/class/tty/{name}/device"))
    device = os.path.dirname(interface)
    vendor = read_text(device[len(ROOT):] + "/idVendor")
    product = read_text(device[len(ROOT):] + "/idProduct")
    return (vendor.lower(), product.lower()) if vendor and product else None


# ---------------------------------------------------------- Roomba Wi-Fi ---
# A Roomba on the same network, reached by iRobot's local MQTT over TLS, the
# way roomba_wifi_setup.py left it. Its address and login live in
# ~/.animates/roomba-local.json on this board, never on the server. The robot
# allows one local connection, so while the agent runs it holds that one.

ROOMBA_LOGIN = os.path.expanduser(os.environ.get("ANIMATES_ROOMBA_LOGIN", "~/.animates/roomba-local.json"))
ROOMBA_STATUS_SECONDS = 1800  # a routine status report while nothing happens
ROOMBA_PATH_POINTS = 300  # the most positions one run's path sends


def mqtt_length(n: int) -> bytes:
    out = bytearray()
    while True:
        byte, n = n % 128, n // 128
        out.append(byte | (0x80 if n else 0))
        if not n:
            return bytes(out)


def mqtt_text(value) -> bytes:
    data = value if isinstance(value, bytes) else value.encode("utf-8")
    return len(data).to_bytes(2, "big") + data


class Roomba:
    """One local connection to a Roomba: read what it reports, send it commands."""

    def __init__(self, login: dict):
        self.login = login
        self.sock = None
        self.state = {}
        self.buffer = b""

    def connect(self) -> None:
        import ssl
        import warnings
        context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
        context.check_hostname = False
        context.verify_mode = ssl.CERT_NONE
        # Its old TLS stack needs legacy renegotiation and weak ciphers.
        context.options |= getattr(ssl, "OP_LEGACY_SERVER_CONNECT", 0x4)
        with warnings.catch_warnings():
            warnings.simplefilter("ignore", DeprecationWarning)
            try:
                context.minimum_version = ssl.TLSVersion.TLSv1
            except (AttributeError, ValueError):
                pass
        context.set_ciphers("DEFAULT:AES128-SHA256:AES256-SHA:AES128-SHA@SECLEVEL=0")
        raw = socket.create_connection((self.login["ip"], 8883), timeout=10)
        try:
            self.sock = context.wrap_socket(raw)
        except Exception:
            raw.close()
            raise
        blid, password = self.login["blid"], self.login["password"]
        body = (mqtt_text("MQTT") + bytes([4, 0xC2]) + (60).to_bytes(2, "big")
                + mqtt_text(blid) + mqtt_text(blid) + mqtt_text(password))
        self.sock.sendall(bytes([0x10]) + mqtt_length(len(body)) + body)
        kind, reply = self.packet(10)
        if kind is None or kind >> 4 != 2 or len(reply) < 2 or reply[1] != 0:
            self.close()
            raise OSError("The Roomba refused the login.")
        self.state = {}

    def packet(self, seconds: float):
        """The next MQTT packet as (type byte, body), or (None, b"") if nothing came in time."""
        deadline = time.time() + seconds
        while True:
            if len(self.buffer) >= 2:
                length, multiplier, index = 0, 1, 1
                while index < len(self.buffer):
                    byte = self.buffer[index]
                    length += (byte & 0x7F) * multiplier
                    multiplier *= 128
                    index += 1
                    if not byte & 0x80:
                        break
                else:
                    index = None
                if index is not None and len(self.buffer) >= index + length:
                    kind, body = self.buffer[0], self.buffer[index:index + length]
                    self.buffer = self.buffer[index + length:]
                    return kind, body
            left = deadline - time.time()
            if left <= 0:
                return None, b""
            self.sock.settimeout(left)
            try:
                chunk = self.sock.recv(4096)
            except socket.timeout:
                return None, b""
            if not chunk:
                raise OSError("The Roomba closed the connection.")
            self.buffer += chunk

    def read(self, seconds: float) -> dict:
        """What the robot reported in the next few seconds, merged into self.state."""
        changed = {}
        deadline = time.time() + seconds
        while time.time() < deadline:
            kind, body = self.packet(deadline - time.time())
            if kind is None:
                break
            if kind >> 4 == 3 and len(body) > 2:
                topic_length = int.from_bytes(body[:2], "big")
                offset = 2 + topic_length + (2 if kind & 0x06 else 0)
                try:
                    reported = json.loads(body[offset:].decode("utf-8")).get("state", {}).get("reported", {})
                except ValueError:
                    continue
                if isinstance(reported, dict):
                    changed.update(reported)
        self.state.update(changed)
        return changed

    def command(self, name: str) -> None:
        payload = json.dumps({"command": name, "time": int(time.time()), "initiator": "localApp"}).encode("utf-8")
        body = mqtt_text("cmd") + payload
        self.sock.sendall(bytes([0x30]) + mqtt_length(len(body)) + body)

    def ping(self) -> None:
        self.sock.sendall(b"\xc0\x00")

    def close(self) -> None:
        if self.sock is not None:
            try:
                self.sock.sendall(b"\xe0\x00")
                self.sock.close()
            except OSError:
                pass
        self.sock = None


def roomba_login() -> dict | None:
    try:
        with open(ROOMBA_LOGIN, encoding="utf-8") as handle:
            login = json.load(handle)
    except (OSError, ValueError):
        return None
    return login if all(isinstance(login.get(k), str) and login.get(k) for k in ("ip", "blid", "password")) else None


def roomba_summary(state: dict) -> dict:
    mission = state.get("cleanMissionStatus") or {}
    pose = state.get("pose") or {}
    point = pose.get("point") or {}
    return {
        "battery": state.get("batPct"),
        "phase": mission.get("phase"),
        "cycle": mission.get("cycle"),
        "error": mission.get("error"),
        "binFull": (state.get("bin") or {}).get("full"),
        "position": {"x": point.get("x"), "y": point.get("y"), "heading": pose.get("theta")} if point else None,
    }


PHASES = {
    "charge": "on the dock, charging",
    "run": "cleaning",
    "stop": "stopped",
    "pause": "paused",
    "stuck": "stuck",
    "hmUsrDock": "heading home",
    "hmMidMsn": "heading home to recharge",
    "hmPostMsn": "heading home after cleaning",
    "evac": "emptying its bin",
    "chargingerror": "having a charging problem",
}


def describe_cleaning(running_seconds: int, error) -> str:
    """What a run did, from the seconds the Roomba itself reported cleaning, not the time allowed."""
    text = (f"Started and cleaned for {running_seconds} seconds" if running_seconds
            else "Started, but the Roomba never reported cleaning")
    if error:
        text += f" (the Roomba stopped with error {error})"
    return text


def describe_roomba(summary: dict) -> str:
    phase = PHASES.get(summary.get("phase") or "", summary.get("phase") or "in an unknown state")
    text = f"The Roomba is {phase}, battery {summary.get('battery')}%"
    if summary.get("error"):
        text += f", error {summary['error']}"
    if summary.get("binFull"):
        text += ", bin full"
    return text + "."


HOME_PHASES = {"hmUsrDock", "hmMidMsn", "hmPostMsn"}


class RoombaWatcher:
    """Holds the Roomba's one local connection and turns what it reports into Observations."""

    def __init__(self, login: dict, send):
        self.login = login
        self.send = send  # send(observation_type, fact)
        self.robot = None
        self.connected = False
        self.path = []
        self.run_started = None
        self.last = {}
        self.status_at = 0.0
        self.commands = queue.Queue()
        self.asked = None  # set while a run someone asked for is going, e.g. "a 30-second run asked for with Try it"

    def send_command(self, name: str) -> None:
        """Asks the watcher's thread to send a command over the one connection."""
        self.commands.put(name)

    def phase(self):
        return roomba_summary(self.robot.state).get("phase") if self.connected and self.robot else None

    def snapshot(self) -> dict | None:
        return roomba_summary(self.robot.state) if self.connected and self.robot and self.robot.state else None

    def forever(self) -> None:
        delay = 10
        while True:
            self.robot = Roomba(self.login)
            try:
                self.robot.connect()
                self.connected = True
                log(f"Connected to the Roomba at {self.login['ip']}.")
                delay = 10
                self.watch()
            except Exception as error:  # noqa: BLE001 - keep trying; the robot may be asleep or busy
                log(f"Roomba connection: {error}")
            finally:
                self.connected = False
                self.robot.close()
            time.sleep(delay)
            delay = min(delay * 2, 300)

    def watch(self) -> None:
        ping_at = time.time() + 30
        self.robot.read(5)
        self.last = roomba_summary(self.robot.state)
        self.report_status()
        while True:
            changed = self.robot.read(1)
            while not self.commands.empty():
                name = self.commands.get_nowait()
                self.robot.command(name)
                log(f"Sent the Roomba '{name}'.")
            if time.time() >= ping_at:
                self.robot.ping()
                ping_at = time.time() + 30
            if changed:
                self.notice(changed)
            if time.time() - self.status_at >= ROOMBA_STATUS_SECONDS:
                self.report_status()

    def notice(self, changed: dict) -> None:
        now = roomba_summary(self.robot.state)
        before, self.last = self.last, now
        if "pose" in changed and self.run_started is not None and now["position"]:
            position = now["position"]
            point = [position["x"], position["y"], position["heading"]]
            if not self.path or self.path[-1] != point:
                self.path.append(point)
                if len(self.path) > ROOMBA_PATH_POINTS * 4:
                    self.path = self.path[::2]
        phase, was = now["phase"], before.get("phase")
        happened, docked = [], False  # one Observation for everything that changed at once
        if phase != was:
            if phase == "run" and was not in ("pause", "stuck") and self.run_started is None:
                self.run_started = iso_now()
                self.path = []
                happened.append(f"Started cleaning: {self.asked}." if self.asked else "Started cleaning.")
            elif phase == "run" and was == "stuck":
                happened.append("Free again and cleaning.")
            elif phase == "stuck":
                happened.append("Stuck.")
            elif phase == "charge" and (self.run_started is not None or was in HOME_PHASES):
                happened.append(f"Back on the dock after {self.asked}." if self.asked else "Back on the dock.")
                docked = True
            elif phase in HOME_PHASES:
                self.report_status(now)
        if now.get("error") and now.get("error") != before.get("error") and phase != "stuck":
            happened.append("An error.")
        if now.get("binFull") and not before.get("binFull"):
            happened.append("Bin full.")
        if happened:
            # A picture only when it's stuck; a run's pictures are taken out on the floor (run_for).
            self.event(" ".join(happened), now, still=phase == "stuck")
        if docked:
            self.finish_run()
            self.asked = None

    def event(self, what: str, summary: dict, still: bool = False) -> None:
        fact = dict(summary, capability="local.telemetry.robot-state",
                    summary=f"{what} {describe_roomba(summary)}")
        if self.asked:
            fact["askedFor"] = self.asked
        # With a picture from the camera riding on it, when there is one worth taking.
        self.send("local.telemetry.robot-state", fact, still=still)
        self.status_at = time.time()

    def report_status(self, summary: dict | None = None) -> None:
        summary = summary or roomba_summary(self.robot.state)
        self.send("local.telemetry.robot-status", dict(summary, summary=describe_roomba(summary)))
        self.status_at = time.time()

    def finish_run(self) -> None:
        points, started = self.path, self.run_started
        self.path, self.run_started = [], None
        if len(points) < 2:
            return
        step = max(1, -(-len(points) // ROOMBA_PATH_POINTS))
        sampled = points[::step]
        if sampled[-1] != points[-1]:
            sampled.append(points[-1])
        travelled = sum(((b[0] - a[0]) ** 2 + (b[1] - a[1]) ** 2) ** 0.5 for a, b in zip(points, points[1:]))
        xs, ys = [p[0] for p in points], [p[1] for p in points]
        self.send("local.telemetry.robot-path", {
            "capability": "local.telemetry.robot-path",
            "summary": f"The run's path: about {travelled / 100:.1f} m across an area "
                       f"{(max(xs) - min(xs)) / 100:.1f} m by {(max(ys) - min(ys)) / 100:.1f} m.",
            "startedAt": started, "endedAt": iso_now(), "unit": "cm",
            "origin": "where the run started, just off the dock", "points": sampled,
        })


def run_shots(seconds: int) -> list[float]:
    """When to take a picture during a run: about one every 15 seconds, at most four, none at the start or end."""
    count = max(1, min(4, round(seconds / 15)))
    return [seconds * index / (count + 1) for index in range(1, count + 1)]


def iso_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


ROOMBA_WATCHER = None  # set while `run` holds the Roomba's connection


def find_wifi(rules: list) -> list:
    login = roomba_login()
    models = [rule["model"] for rule in rules_for(rules, "wifi") if rule["match"].get("wifi") == "irobot-local-mqtt"]
    if login is None or not models:
        return []
    summary = ROOMBA_WATCHER.snapshot() if ROOMBA_WATCHER is not None else None
    if summary is None and ROOMBA_WATCHER is None:
        robot = Roomba(login)
        try:
            robot.connect()
            robot.read(4)
            summary = roomba_summary(robot.state) if robot.state else None
        except Exception:  # noqa: BLE001 - not answering is a finding, not a crash
            summary = None
        finally:
            robot.close()
    if summary is None:
        checks = [check("local.telemetry.robot-state", False, "The Roomba didn't answer on Wi-Fi.")]
    else:
        checks = [check("local.telemetry.robot-state", True, describe_roomba(summary))]
    return [part("wifi", f"Roomba at {login['ip']} (Wi-Fi)", models[0], checks=checks)]


def find_serial(rules: list) -> list:
    ports, seen = [], set()
    for pattern in ("/dev/serial0", "/dev/ttyUSB*", "/dev/ttyACM*"):
        for port in sorted(glob.glob(path(pattern))):
            real = os.path.realpath(port)
            if real not in seen:
                seen.add(real)
                ports.append(port)
    found = []
    for port in ports:
        known = SERIAL_BY_USB.get(usb_identity(port))
        if known is not None:
            models = [rule["model"] for rule in rules_for(rules, "serial") if rule["match"].get("serial") == known]
            if models:
                found.append(part("serial", f"Roomba on {port} (Open Interface, by USB)", models[0]))
            continue
        for rule in rules_for(rules, "serial"):
            probe = SERIAL_PROBES.get(str(rule["match"].get("serial")))
            answer = probe(port) if probe else None
            if answer:
                found.append(part("serial", answer["description"], rule["model"], checks=answer["checks"]))
                break
    return found


# ------------------------------------------------------------- inventory ---

VOICE = None  # the board's voice and motion parts, once `run` has set them up (VoiceAndMotion)
VOICE_CONFIG: dict = {}


def find_audio(rules: list) -> list:
    """The board's sound card, when a registry rule names it (A board's voice and sense of motion)."""
    if voice_and_motion is None:
        return []
    listen, speak, mode = False, False, "button"
    if VOICE is not None:
        if VOICE.settings is None:
            VOICE.read_settings()
        listen, speak, mode = VOICE.listen_enabled(), VOICE.speak_allowed(), VOICE.listening_mode()
    return voice_and_motion.find_audio(rules, part, VOICE_CONFIG, listen_allowed=listen, running=VOICE,
                                       speak_allowed=speak, mode=mode)


def inventory(rules: list, facing: str | None = None) -> dict:
    board, parts = find_board(rules)
    for finder in (find_cameras, find_usb, find_i2c, find_one_wire, find_serial, find_wifi, find_audio):
        try:
            parts.extend(finder(rules))
        except Exception as error:  # noqa: BLE001 - one broken bus must not hide the rest
            log(f"{finder.__name__} failed: {error}")
    if facing is not None:
        # The camera's facing comes from this Body's configuration; the board cannot see it.
        for found in parts:
            if found.get("via") == "camera":
                found["facing"] = facing
    return {"board": board, "agentVersion": VERSION, "parts": parts[:16]}


def sendable(found: dict) -> dict:
    """The inventory as Animates gets it: without what only the agent uses (keys starting with _)."""
    return {**found, "parts": [{k: v for k, v in item.items() if not k.startswith("_")} for item in found["parts"]]}


def report(config: dict) -> dict:
    rules = call(config["server"], "GET", "/api/controller/recognition", token=config["token"]).get("rules", [])
    found = inventory(rules, camera_facing(config))
    call(config["server"], "POST", "/api/controller/inventory", sendable(found), token=config["token"])
    return found


class ObservationSender:
    """Sends Observations in the background, so the Roomba's connection never waits on the internet."""

    def __init__(self, config: dict):
        self.config = config
        self.outbox = queue.Queue(maxsize=200)
        self.count = 0

    def send(self, observation_type: str, fact: dict, still: bool = False) -> None:
        self.count += 1
        item = {"key": f"{int(time.time() * 1000)}-{self.count}", "observationType": observation_type,
                "at": iso_now(), "fact": fact}
        if still:
            # Taken now, so the picture is of the moment; uploaded with the Observation.
            jpeg = take_still()
            if jpeg is not None:
                item["_still"] = jpeg
        try:
            self.outbox.put_nowait(item)
        except queue.Full:
            log("Too many unsent Observations; dropping the oldest.")
            try:
                self.outbox.get_nowait()
                self.outbox.put_nowait(item)
            except (queue.Empty, queue.Full):
                pass

    def forever(self) -> None:
        while True:
            item = self.outbox.get()
            delay = 5
            while True:
                try:
                    jpeg = item.pop("_still", None)
                    if jpeg is not None:
                        try:
                            media_id = upload_still(self.config, jpeg)
                            item["mediaIds"] = [media_id]
                        except (AgentError, urllib.error.URLError, OSError) as error:
                            log(f"Couldn't send the picture; sending the Observation without it: {error}")
                    call(self.config["server"], "POST", "/api/controller/observations", item, token=self.config["token"])
                    log(f"Sent: {item['fact'].get('summary', item['observationType'])}")
                    break
                except AgentError as error:
                    log(f"Animates refused an Observation: {error}")
                    if error.status != 401 and error.status < 500:
                        break  # it won't get better by sending it again
                except (urllib.error.URLError, OSError) as error:
                    log(f"Couldn't send an Observation yet: {error}")
                time.sleep(delay)
                delay = min(delay * 2, 300)


def login_name() -> str | None:
    try:
        import getpass
        return getpass.getuser()
    except Exception:  # noqa: BLE001 - only a hint for the device card
        return None


def wait_until_chosen(config: dict, minutes: int = 15) -> bool:
    """While the owner decides on the device card: True once this board is chosen, False if it isn't."""
    deadline = time.time() + minutes * 60
    while time.time() < deadline:
        try:
            state = call(config["server"], "GET", "/api/controller/state", token=config["token"]).get("state")
        except (AgentError, urllib.error.URLError, OSError) as error:
            log(f"Couldn't ask Animates yet: {error}")
            state = "held"
        if state == "active":
            return True
        if state != "held":
            return False
        time.sleep(5)
    return False


ACTION_LEDGER = os.path.join(os.path.dirname(CONFIG), "action-ledger.json")
#: Single commands a restart reports as uncertain and never sends again, with what the owner is told.
SENT_ONCE_ON_RESTART = {
    "find": "The agent restarted while asking the Roomba to play its sound. It isn't asked again.",
    "dock": "The agent restarted while sending the Roomba home. It isn't sent again; check it's on the dock.",
    "take-picture": "The agent restarted while taking the picture. It isn't taken again.",
}
ACTION_POLL_SECONDS = 5
#: A Mate knows its Body: while idle, a claim waits on the server this long for an action (a long poll), so a line said
#: aloud is claimed within about half a second of being queued. A server that ignores it answers at once, and the board
#: then waits ACTION_POLL_SECONDS as before.
CLAIM_WAIT_SECONDS = 50  # the server holds a claim this long (it caps it); the load balancer allows 60
#: The verbs that move the Body, during which (and for a few seconds after) the accelerometer reports nothing.
MOVING_VERBS = ("bounded-run", "bounded-movement-sequence", "dock", "find", "end-movement-loop")


def usb_open_interface_port() -> str | None:
    """The tty of a Roomba wired by USB, found by its USB ID without opening it (opening wakes it)."""
    for port in sorted(glob.glob(path("/dev/ttyACM*"))):
        if SERIAL_BY_USB.get(usb_identity(port)) == "irobot-open-interface":
            return port
    return None


class SafeReturnHome:
    """
    Safe Return Home in this agent: one atomic store, one Driver, and at most
    one ReturnSupervisor for the Body. It applies the owner's settings from
    Animates only through local validation, reports what it holds, and runs
    supervision from this process. It governs movement only once the owner
    has saved return settings for the device; until then nothing changes.
    """

    def __init__(self, config: dict, driver, store_path: str | None = None, clock=time):
        self.config = config
        self.driver = driver
        self.clock = clock
        self.store = return_home.LocalStore(store_path or return_home.store_path_from_config(CONFIG))
        self.supervisor = None
        self.snapshot = None  # the active PolicySnapshot, when Safe Return Home governs this Body
        self.unreadable = False
        self.problem: str | None = None

    def start(self) -> None:
        """Loads the store; any recovery's Safe Stop comes before anything else moves or is written."""
        try:
            self.store.load()
        except ValueError:
            self.unreadable = True
            log("Safe Return Home's saved state is unreadable. Stopping the wheels; nothing may move until it's fixed.")
            self.driver.perform_effect({"kind": "stop", "reason": "unreadable safety state"})
            return
        self._build()
        if self.supervisor is not None:
            return_home.recover_after_restart(self.supervisor)

    def _build(self) -> None:
        state = self.store.get_state() or {}
        snapshot = return_home.snapshot_from_state(state, self.driver)
        self.snapshot = snapshot
        if snapshot is None:
            if (state.get("activeSession") or {}).get("phase") not in (None, "returned", "alerted"):
                log("A movement was under way but no valid policy is saved. Stopping the wheels.")
                self.driver.perform_effect({"kind": "stop", "reason": "no valid policy for a movement in progress"})
            self.supervisor = None
            return
        self.supervisor = return_home.ReturnSupervisor(
            self.config.get("bodyId") or "this-body", snapshot, self.store, self.driver,
            wall_clock=self.clock.time, monotonic=self.clock.monotonic, sleep=self.clock.sleep,
            alert_sender=return_home.controller_alert_sender(self._post))

    def _post(self, route: str, body: object) -> object:
        return call(self.config["server"], "POST", route, body, token=self.config["token"])

    def sync(self) -> None:
        """Fetches the owner's request, applies it locally if it can, and reports the result."""
        if self.unreadable:
            return
        try:
            configuration = call(self.config["server"], "GET", "/api/controller/return-policy",
                                 token=self.config["token"]).get("returnPolicy") or {}
        except (AgentError, urllib.error.URLError, OSError) as error:
            log(f"Couldn't fetch the return settings yet: {error}")
            return
        outcome = return_home.apply_policy_request(self.store, configuration, self.clock.time())
        self.problem = outcome["problem"]
        if outcome["changed"]:
            log("Safe Return Home applied new return settings.")
            self._build()
        if outcome["applied"] or (configuration.get("revision") or 0) > 0:
            self.report()

    def report(self) -> None:
        body = return_home.return_status_report(self.store, self.driver, self.clock.time(), self.problem)
        try:
            call(self.config["server"], "PUT", "/api/controller/return-policy/status", body, token=self.config["token"])
        except (AgentError, urllib.error.URLError, OSError) as error:
            log(f"Couldn't report return safety yet: {error}")

    def rest(self) -> None:
        """
        With nothing moving, the Driver puts the Body back in its own hands: on the dock it charges; away from it,
        once no Movement Session runs and any alert has finished signalling, its buttons work and the red lights clear.
        """
        try:
            if self.driver.rest_at_home().get("rested"):
                log("Back on the dock with nothing moving: the Roomba can charge again.")
        except Exception as error:  # noqa: BLE001 - resting is best effort; supervision goes on
            log(f"Couldn't let the Body rest at home: {error}")

    def idle_away(self) -> bool:
        """No Movement Session runs and no alert is still signalling: the Body is idle, wherever it is."""
        state = self.store.get_state() or {}
        active = state.get("activeSession")
        if isinstance(active, dict) and active.get("phase") not in ("returned", "alerted"):
            return False
        return not any((alert.get("localSignal") or {}).get("reservedRepetitions", 0) < (alert.get("localSignal") or {}).get("cap", 0)
                       for alert in state.get("pendingAlerts") or [])

    def settle(self) -> None:
        """Idle away from home: the alert's red lights go back to normal (see the Driver's settle_away)."""
        settle_away = getattr(self.driver, "settle_away", None)
        if settle_away is None or self.supervisor is None or not self.idle_away():
            return
        try:
            done = settle_away()
        except Exception as error:  # noqa: BLE001 - best effort; supervision goes on
            log(f"Couldn't settle the Body: {error}")
            return
        if done.get("lights"):
            log("Idle away from home: the alert's red lights are off.")

    def quiet(self) -> bool:
        """Nothing has moved or signalled for QUIET_AFTER_SECONDS: the board can check in less often."""
        now = self.clock.monotonic()
        if not self.idle_away():
            self._busy_at = now
            return False
        busy_at = getattr(self, "_busy_at", None)
        return busy_at is None or now - busy_at >= QUIET_AFTER_SECONDS

    def settle_forever(self) -> None:
        """While idle away from home, puts the Body's lights back to normal once its alert has finished."""
        while True:
            self.settle()
            self.clock.sleep(SETTLE_SECONDS)

    def forever(self) -> None:
        last_sync = last_rest = None
        while True:
            now = self.clock.monotonic()
            if last_sync is None or now - last_sync >= (QUIET_SYNC_SECONDS if self.quiet() else RETURN_SYNC_SECONDS):
                last_sync = now
                self.sync()
            if self.supervisor is not None:
                try:
                    return_home.supervise(self.supervisor)
                except Exception as error:  # noqa: BLE001 - keep supervising; the store keeps the last good state
                    log(f"Safe Return Home: {error}")
            if last_rest is None or now - last_rest >= REST_CHECK_SECONDS:
                last_rest = now
                self.rest()
            self.clock.sleep(SUPERVISE_SECONDS)


# The Roomba's own missions: while one runs it is awake, and a Wi-Fi "stop" would end it (its docking, say).
ROOMBA_MISSION_PHASES = ("run", "hmUsrDock", "hmMidMsn", "hmPostMsn", "evac")


def wake_roomba_by_wifi() -> None:
    """
    Wakes a sleeping Roomba over its Wi-Fi with "stop", which moves nothing. Asleep away from its dock, it answers
    nothing on USB, not even Start; one Wi-Fi "stop" woke it and Start then worked (verified on 2026-11-24, with
    nobody near it). Never sent while the Roomba runs a mission of its own.
    """
    watcher = ROOMBA_WATCHER
    if watcher is not None and watcher.connected:
        if watcher.phase() in ROOMBA_MISSION_PHASES:
            return
        log("The Roomba didn't answer over USB: waking it over Wi-Fi.")
        watcher.send_command("stop")
        return
    login = roomba_login()
    if login is None:
        return
    robot = Roomba(login)
    try:
        robot.connect()
        robot.read(2)
        if ((robot.state.get("cleanMissionStatus") or {}).get("phase")) in ROOMBA_MISSION_PHASES:
            return
        log("The Roomba didn't answer over USB: waking it over Wi-Fi.")
        robot.command("stop")
        robot.read(2)
    except Exception as error:  # noqa: BLE001 - best effort: the caller still finds it asleep and says so
        log(f"Couldn't wake the Roomba over Wi-Fi: {error}")
    finally:
        robot.close()


def start_safe_return_home(config: dict, port: str | None = None, driver=None, store_path: str | None = None):
    """Safe Return Home for a Roomba wired by USB, started and recovered; None when it can't run here."""
    if return_home is None or roomba_960_driver is None:
        return None
    if driver is None:
        port = port or usb_open_interface_port()
        if port is None:
            return None
        # Looked up again on every reconnect: unplugged and plugged back in, the
        # Roomba can come back under another name (ttyACM1 while ttyACM0 is held).
        wired = port
        driver = roomba_960_driver.Roomba960Driver(
            lambda: roomba_960_driver.SerialTransport(usb_open_interface_port() or wired))
        driver.wake_by_other = wake_roomba_by_wifi
    safety = SafeReturnHome(config, driver, store_path)
    safety.start()
    return safety


def start_return_supervisor(config: dict, port: str | None = None, driver=None, store_path: str | None = None):
    """The current ReturnSupervisor, or None while Safe Return Home doesn't govern this Body."""
    safety = start_safe_return_home(config, port, driver, store_path)
    return None if safety is None else safety.supervisor


class BoundedMovement:
    """
    Bounded movement from Mates on this board: it applies the owner's movement
    settings only after checking them locally, works out readiness from them,
    the Driver, and Safe Return Home, and reports both. Execution runs through
    the ActionRunner and Safe Return Home's supervisor in this same process.
    """

    def __init__(self, config: dict, safety, store_path: str | None = None, clock=time):
        self.config = config
        self.safety = safety
        self.clock = clock
        self.store = bounded_movement.MovementPolicyStore(
            store_path or os.path.join(os.path.dirname(CONFIG), "movement-policy.json"))
        self.store.load()
        if self.store.unreadable:
            log("The board's movement settings file is unreadable; bounded movement stays off until it's fixed.")
        self.problem: str | None = None
        self.execution: dict | None = None

    def local(self):
        """What this board holds now, and whether bounded movement may run."""
        snapshot = self.safety.snapshot if self.safety.supervisor is not None else None
        return bounded_movement.movement_state(self.store, self.safety.driver, snapshot)

    def sync(self) -> None:
        """Fetches the owner's movement request, applies it locally if it can, and reports."""
        try:
            configuration = call(self.config["server"], "GET", "/api/controller/movement-capability",
                                 token=self.config["token"]).get("movementCapability") or {}
        except AgentError as error:
            if error.status not in (400, 404):  # 400: the owner hasn't set up movement for this device
                log(f"Couldn't fetch the movement settings yet: {error}")
            return
        except (urllib.error.URLError, OSError) as error:
            log(f"Couldn't fetch the movement settings yet: {error}")
            return
        outcome = bounded_movement.apply_movement_configuration(self.store, configuration, self.clock.time())
        self.problem = outcome["problem"]
        if outcome["changed"]:
            log("Bounded movement applied new settings.")
        if configuration.get("configured"):
            self.report()

    def report(self) -> None:
        body = bounded_movement.movement_status_report(self.local(), self.execution, self.problem)
        try:
            call(self.config["server"], "PUT", "/api/controller/movement-capability/status", body, token=self.config["token"])
        except (AgentError, urllib.error.URLError, OSError) as error:
            log(f"Couldn't report bounded movement yet: {error}")

    def phase(self, session: str | None) -> str | None:
        """The saved phase of a Movement Session, as Safe Return Home holds it."""
        return return_home.session_phase(self.safety.supervisor, session) if session else None

    def executor(self, local, interrupted=None):
        return bounded_movement.BoundedSequenceExecutor(
            self.safety.supervisor, self.safety.driver, self.safety.snapshot.parsed_policy, local,
            monotonic=self.clock.monotonic, wall_clock=self.clock.time, sleep=self.clock.sleep,
            interrupted=interrupted)

    def forever(self) -> None:
        while True:
            self.sync()
            quiet = getattr(self.safety, "quiet", None)
            self.clock.sleep(QUIET_SYNC_SECONDS if quiet is not None and quiet() else MOVEMENT_SYNC_SECONDS)


def movement_check(config: dict, safety, movement, clock=time) -> dict:
    """
    The supervised Movement Validation: drives a short sequence (back out, turn,
    forward) through the same executor and Safe Return Home supervisor a Mate's
    movement uses, waits for Safe Return Home to bring it Home, and records the
    result for the active semantic key. Run with the agent stopped and someone
    beside the Roomba.
    """
    local = movement.local()
    if local.failures:
        return {"passed": False, "refused": local.failures}
    sequence = bounded_movement.validation_sequence(local.policy, local.settings)
    steps, problems = bounded_movement.plan_sequence(local.policy, local.settings, sequence)
    if problems:
        return {"passed": False, "refused": problems}
    supervisor = safety.supervisor
    executor = movement.executor(local)
    result = executor.execute("movement-check-%d" % int(clock.time()),
                              bounded_movement.Verification([], binding={}, steps=steps),
                              clock.monotonic() + MOVEMENT_HARD_LIMIT_SECONDS)
    session_id = result.get("movementSessionId")
    deadline = clock.monotonic() + 330  # the return deadline's ceiling, plus a little
    while session_id and clock.monotonic() < deadline:
        if return_home.session_phase(supervisor, session_id) in ("returned", "alerted"):
            break
        return_home.supervise(supervisor)
        clock.sleep(SUPERVISE_SECONDS)
    session = (safety.store.get_state() or {}).get("activeSession")
    if not isinstance(session, dict) or session.get("sessionId") != session_id:
        session = None
    checks = bounded_movement.movement_check_results(steps, result, session, local, safety.snapshot.parsed_policy)
    passed = all(c["ok"] for c in checks)
    bounded_movement.record_movement_validation(movement.store, local.validation_key, passed, checks,
                                                bounded_movement.CHECK_LIMITATIONS,
                                                config.get("bodyId") or "this-body", clock.time())
    return {"passed": passed, "validationKey": local.validation_key, "checks": checks,
            "sequence": sequence, "terminalReason": result.get("terminalReason")}


class ActionRunner:
    """
    Runs approved actions for this board's device, each at most once. Before
    a run starts it is written to a ledger on disk; if the agent restarts
    mid-run, it sends the device home (a Safe Stop) before anything else and
    reports that it can't be sure how it went. Sending it home can cut a run
    short: the runner keeps checking for that while a run goes on.
    """

    def __init__(self, config: dict, watcher, supervisor=None, safety=None, movement=None):
        self.config = config
        self.watcher = watcher
        # Bounded movement from Mates, when this board offers it (see BoundedMovement).
        self.movement = movement
        # Safe Return Home, when it governs this Body: movement is admitted
        # through it and every way a run ends hands the return to it. With
        # ``safety`` the current supervisor is read each time, since new
        # settings rebuild it.
        self._supervisor = supervisor
        self._safety = safety
        # A Mate knows its Body: true once the speech loop claims lines said aloud on its own, so the main loop leaves them.
        self.speech_loop = False

    @property
    def supervisor(self):
        return self._supervisor if self._safety is None else self._safety.supervisor

    def forever(self) -> None:
        self.recover()
        while True:
            asked = time.monotonic()
            claimed = self.claim_main(CLAIM_WAIT_SECONDS)
            if claimed:
                self.run(claimed)
            # A line is handed to the speaker at once, so whatever waits behind it is claimed now, not five seconds later.
            if claimed and (claimed.get("command") or {}).get("action") == "speak":
                continue
            # The server waited with nothing to claim: ask again at once. One that answered at once (an older server, or
            # an error) is asked again after the usual pause, as before.
            if not claimed and time.monotonic() - asked >= ACTION_POLL_SECONDS:
                continue
            time.sleep(ACTION_POLL_SECONDS)

    def claim_main(self, wait: int = 0) -> dict | None:
        """What the main loop claims: everything, or everything but lines said aloud while the speech loop takes those."""
        return self.claim(wait, only="other") if self.speech_loop else self.claim(wait) if wait > 0 else self.claim()

    def speech_claim_supported(self) -> bool:
        """The server claims lines said aloud on their own: its voice settings say so (servers before 0.6.0 do not)."""
        settings = getattr(VOICE, "settings", None) if VOICE is not None else None
        return isinstance(settings, dict) and settings.get("speechClaim") is True

    def speech_forever(self) -> None:
        """A Mate knows its Body: a second loop, in its own thread, that claims only lines said aloud and hands them to the
        speaker, so a line is said while the main loop runs a long action. It never touches the Roomba or the ledger, and
        runs only against a server that claims lines on their own."""
        while True:
            try:
                if not self.speech_claim_supported():
                    self.speech_loop = False
                    time.sleep(ACTION_POLL_SECONDS)
                    continue
                self.speech_loop = True
                asked = time.monotonic()
                claimed = self.claim(CLAIM_WAIT_SECONDS, only="speak")
                if claimed:
                    if (claimed.get("command") or {}).get("action") == "speak":
                        self.speak(claimed)
                    else:
                        self.finish(claimed, "not_sent", "failed", "This board's speech loop takes only lines said aloud.", keep_ledger=True)
                    continue
                if time.monotonic() - asked < ACTION_POLL_SECONDS:
                    time.sleep(ACTION_POLL_SECONDS)
            except Exception as error:  # noqa: BLE001 - the speech loop never stops the board
                log(f"The speech loop stopped for a moment: {error}")
                time.sleep(ACTION_POLL_SECONDS)

    def claim(self, wait: int = 0, only: str | None = None) -> dict | None:
        """The next action, if any; with `wait`, the server may hold the request up to that many seconds for one; with
        `only` ("speak" or "other"), only lines said aloud or everything else."""
        try:
            body = {"wait": wait} if wait > 0 else {}
            if only is not None:
                body["only"] = only
            return call(self.config["server"], "POST", "/api/controller/actions/claim", body, token=self.config["token"],
                        timeout=wait + 20).get("action")
        except (AgentError, urllib.error.URLError, OSError) as error:
            if not isinstance(error, AgentError) or error.status != 401:
                log(f"Couldn't check for actions: {error}")
            return None

    def run(self, claimed: dict) -> None:
        command = claimed.get("command") or {}
        log(f"Running action {claimed['actionId']}: {command.get('action')}")
        handler = self.handlers().get(command.get("action"))
        if handler is None:
            return self.finish(claimed, "not_sent", "failed", "This board doesn't know that action.")
        if command.get("action") in MOVING_VERBS:
            if RESCUING.is_set():
                return self.finish(claimed, "not_sent", "failed",
                                   "It's being rescued back to its dock right now; ask again once it's home.")
            MOVING_NOW.set()
            try:
                return self._run_handler(claimed, command, handler)
            finally:
                MOVING_NOW.clear()
        return self._run_handler(claimed, command, handler)

    def _run_handler(self, claimed: dict, command: dict, handler) -> None:
        # The board's own movement shakes its accelerometer: no motion is reported meanwhile, or for a few seconds after.
        moving = VOICE is not None and command.get("action") in MOVING_VERBS
        if moving:
            VOICE.moving(True)
        # Another action of its Mate's during an outing (a picture between moves) is the Mate at work, not idle:
        # Safe Return Home's Idle_Timeout counts from when it ends.
        busy = command.get("action") not in MOVING_VERBS and self.supervisor is not None and return_home is not None
        if busy:
            return_home.note_movement(self.supervisor)
        try:
            return handler(claimed, command)
        finally:
            if moving:
                VOICE.moving(False)
            if busy:
                return_home.note_movement(self.supervisor)

    def handlers(self) -> dict:
        """What this board can do, by the verb a registry entry stores in a command (its `do`)."""
        def on_roomba(run):
            # These need the Roomba itself, over Wi-Fi.
            def checked(claimed: dict, command: dict) -> None:
                if self.watcher is None or not self.watcher.connected:
                    return self.finish(claimed, "not_sent", "failed", "The Roomba wasn't connected, so nothing was sent.")
                return run(claimed, command)
            return checked

        return {
            # Driven over USB through Safe Return Home, so the Wi-Fi link doesn't matter here.
            "bounded-movement-sequence": lambda claimed, command: self.bounded_movement_run(claimed),
            "end-movement-loop": lambda claimed, command: self.end_movement_loop(claimed),
            "find": on_roomba(lambda claimed, command: self.find(claimed)),
            "dock": on_roomba(lambda claimed, command: self.send_home(claimed)),
            "bounded-run": on_roomba(lambda claimed, command: self.bounded_run(claimed, command)),
            "take-picture": lambda claimed, command: self.take_picture(claimed),
            # A board's voice: a Mate's line said aloud, and the owner's Try it of the lights.
            "speak": lambda claimed, command: self.speak(claimed),
            "show-light": lambda claimed, command: self.show_light(claimed, command),
        }

    def voice_report(self, claimed: dict, sent: str, outcome: str, summary: str, evidence: dict | None = None,
                     started: str | None = None) -> None:
        # A line plays beside whatever else runs, so its result never touches another action's ledger entry.
        response = {"summary": summary} if evidence is None else {"summary": summary, "evidence": evidence}
        # A Mate knows its Body: when the speaker started to play it, for the server's latency line.
        if started is not None:
            response["startedAt"] = started
        self.finish(claimed, sent, outcome, summary, keep_ledger=True, response=response)

    def speak(self, claimed: dict) -> None:
        """A Mate's line said aloud: handed to the speaker, which plays it in its own thread and reports how it went."""
        if VOICE is None:
            return self.voice_report(claimed, "not_sent", "failed", "This board has no speaker.")
        return VOICE.speak(claimed, self.voice_report)

    def show_light(self, claimed: dict, command: dict) -> None:
        if VOICE is None:
            return self.finish(claimed, "not_sent", "failed", "This board has no lights.")
        return VOICE.show_light(claimed, str(command.get("colour") or ""), self.voice_report)

    def take_picture(self, claimed: dict) -> None:
        """Takes one still now, sends it as the answer to this action, and reports how that went."""
        # Ledgered before the camera is touched: a restart from here reports it uncertain and never takes it again.
        self.write_ledger({"claimed": claimed, "startedAt": iso_now(), "verb": "take-picture"})
        jpeg = take_still()
        if jpeg is None:
            return self.finish(claimed, "not_sent", "failed", "The camera didn't take a picture.")
        item = {"key": f"answer-{claimed['actionId']}", "observationType": "pi.camera.frame-observation", "at": iso_now(),
                "fact": {"capability": "pi.camera.frame-observation", "summary": "A picture taken when asked.",
                         "answersAction": claimed["actionId"]}}
        try:
            item["mediaIds"] = [upload_still(self.config, jpeg)]
            # Posted now, not queued, so the picture is in Animates before the result is.
            call(self.config["server"], "POST", "/api/controller/observations", item, token=self.config["token"])
        except (AgentError, urllib.error.URLError, OSError) as error:
            return self.finish(claimed, "sent", "inconclusive", f"It took a picture, but it couldn't be sent: {error}")
        return self.finish(claimed, "sent", "successful", "Took a picture and sent it.")

    def find(self, claimed: dict) -> None:
        if self.watcher.phase() == "charge":
            return self.finish(claimed, "not_sent", "failed", "It's on the dock, where a Roomba 960 doesn't play its sound.")
        # Ledgered before the command is sent: a restart from here reports it uncertain and never sends it again.
        self.write_ledger({"claimed": claimed, "startedAt": iso_now(), "verb": "find"})
        self.watcher.send_command("find")
        # The Roomba never says whether it played the sound, and sending isn't evidence that it did.
        return self.finish(claimed, "sent", "inconclusive",
                           "Asked it to play its sound. A Roomba doesn't report whether it did, so only someone nearby can tell.")

    def send_home(self, claimed: dict, keep_ledger: bool = False) -> bool:
        """Sends the Roomba to its dock and reports how that went; True once it's there."""
        if self.watcher.phase() == "charge":
            self.finish(claimed, "not_sent", "successful", "It was already on the dock.", keep_ledger)
            return True
        returning = self._returning_session()
        if not keep_ledger and returning is not None:
            # Safe Return Home is already taking it home: nothing to send, and nothing to wait for here, so the Mate's
            # other actions aren't held up for 4 minutes (2026-11-24).
            self.finish(claimed, "not_sent", "inconclusive",
                        "It's already on its way home: Safe Return Home is taking it, and gives up within 5 minutes if it can't get there.")
            return False
        if (not keep_ledger and self.supervisor is not None and return_home is not None
                and return_home.waiting_session(self.supervisor) is not None):
            # Away in a Movement_Loop: Safe Return Home ends the wait and takes it home with Seek Dock.
            return_home.end_waiting(self.supervisor, "loop_ended")
            if self.wait_for(lambda phase: phase == "charge", 240):
                self.finish(claimed, "sent", "successful", "It went back to the dock.")
                return True
            self.finish(claimed, "sent", "inconclusive",
                        f"Safe Return Home is taking it home, but it wasn't on the dock after 4 minutes (it was {self.describe_phase()}).")
            return False
        self.watcher.asked = None
        # Ledgered before the command is sent, unless it ends a run whose own entry is still open (keep_ledger):
        # a restart from here reports it uncertain and never sends it again.
        if not keep_ledger:
            self.write_ledger({"claimed": claimed, "startedAt": iso_now(), "verb": "dock"})
        self.watcher.send_command("dock")
        if self.wait_for(lambda phase: phase == "charge", 240):
            self.finish(claimed, "sent", "successful", "It went back to the dock.", keep_ledger)
            return True
        self.finish(claimed, "sent", "inconclusive",
                    f"It was sent home, but wasn't on the dock after 4 minutes (it was {self.describe_phase()}).", keep_ledger)
        return False

    def _returning_session(self) -> str | None:
        """The Movement Session Safe Return Home is taking home right now, if any."""
        if self.supervisor is None or return_home is None:
            return None
        return return_home.returning_session(self.supervisor)

    def run_for(self, seconds: int, each_second=None) -> dict | None:
        """Lets a run go on for its time unless someone sends it home first; returns that request.

        Takes a few pictures out on the floor on the way, each reported as it's taken."""
        began = time.time()
        end, check_at = began + seconds, began + ACTION_POLL_SECONDS
        shots = run_shots(seconds)
        while time.time() < end:
            if shots and time.time() >= began + shots[0]:
                shots.pop(0)
                state = self.watcher.snapshot()
                if state is not None and state.get("phase") == "run":
                    self.watcher.event(f"{int(time.time() - began)} seconds into the run.", state, still=True)
            if time.time() >= check_at:
                check_at = time.time() + ACTION_POLL_SECONDS
                claimed = self.claim_main()
                # A Mate's line plays while the run goes on, and whatever waits behind it is claimed at once.
                while claimed and (claimed.get("command") or {}).get("action") == "speak":
                    self.speak(claimed)
                    claimed = self.claim_main()
                if claimed and (claimed.get("command") or {}).get("action") == "dock":
                    return claimed
                if claimed:
                    self.finish(claimed, "not_sent", "failed", "It was busy with another action.", keep_ledger=True)
            if each_second is not None:
                each_second()
            time.sleep(1)
        return None

    def bounded_run(self, claimed: dict, command: dict) -> None:
        seconds = max(10, min(120, int(command.get("seconds") or 45)))
        session = None
        if self.supervisor is not None:
            try:
                session = self.supervisor.admit({"actionId": claimed["actionId"]}, "wifi_cleaning", "seek_dock")
            except return_home.AdmissionRefused as refused:
                return self.finish(claimed, "not_sent", "failed", f"Safe Return Home didn't allow it: {refused.reason}.")
        if session is not None:
            return self.supervised_run(claimed, seconds, session)
        self.write_ledger({"claimed": claimed, "startedAt": iso_now()})
        self.watcher.asked = (f"a {seconds}-second run {claimed.get('mateName') or 'its Mate'} asked for, approved in the Channel"
                              if claimed.get("requestedBy") == "mate"
                              else f"a {seconds}-second run asked for with Try it on the device card")
        self.watcher.send_command("start")
        started = self.wait_for(lambda phase: phase == "run", 25)
        if not started:
            self.watcher.asked = None
            self.watcher.send_command("dock")
            return self.finish(claimed, "sent", "failed", f"It didn't start (it was {self.describe_phase()}), so it was sent home.")
        began = time.time()
        recall = self.run_for(seconds)
        if recall is not None:
            ran = int(time.time() - began)
            docked = self.send_home(recall, keep_ledger=True)
            return self.finish(claimed, "sent", "successful" if docked else "inconclusive",
                               f"Started and cleaned for {ran} seconds, then was sent home early"
                               + ("." if docked else f", and wasn't on the dock after 4 minutes (it was {self.describe_phase()})."))
        self.watcher.send_command("dock")
        docked = self.wait_for(lambda phase: phase == "charge", 240)
        if docked:
            return self.finish(claimed, "sent", "successful", f"Started, cleaned for {seconds} seconds, then went back to the dock.")
        return self.finish(claimed, "sent", "inconclusive",
                           f"Started and cleaned for {seconds} seconds, but it wasn't back on the dock after 4 minutes (it was {self.describe_phase()}).")

    def supervised_run(self, claimed: dict, seconds: int, session: str) -> None:
        """A Wi-Fi run under Safe Return Home: it, not the run, decides how the Roomba gets home."""
        self.write_ledger({"claimed": claimed, "startedAt": iso_now(), "movementSessionId": session})
        self.watcher.asked = (f"a {seconds}-second run {claimed.get('mateName') or 'its Mate'} asked for, approved in the Channel"
                              if claimed.get("requestedBy") == "mate"
                              else f"a {seconds}-second run asked for with Try it on the device card")
        self.supervisor.append_state_transition(session, {"phase": "moving", "reason": "wifi run starting"})
        self.watcher.send_command("start")
        if not self.wait_for(lambda phase: phase == "run", 25):
            home, said = self.hand_back(session, "failure")
            return self.finish(claimed, "sent", "failed", f"It didn't start (it was {self.describe_phase()}); {said}")
        seen = {"running": 0, "error": None}

        def still_running() -> None:
            # The Roomba's own run is movement, not idleness (memory only; nothing is written).
            if self.watcher.phase() == "run":
                seen["running"] += 1
                return_home.note_movement(self.supervisor)
            state = self.watcher.snapshot()
            if state is not None and state.get("error"):
                seen["error"] = state["error"]

        recall = self.run_for(seconds, still_running)
        home, said = self.hand_back(session, "recalled" if recall is not None else "complete")
        outcome = "successful" if home else "inconclusive"
        if recall is not None:
            self.finish(recall, "sent", outcome, f"Safe Return Home took it home: {said}", keep_ledger=True)
        return self.finish(claimed, "sent", outcome, f"{describe_cleaning(seen['running'], seen['error'])}; {said}")

    def bounded_movement_run(self, claimed: dict) -> None:
        """
        A Mate's approved movement sequence: verified byte for byte and against this
        board's own limits, then run step by step through Safe Return Home. The
        result is factual; it never says the Body got anywhere.
        """
        movement = self.movement
        if movement is None or self.supervisor is None or bounded_movement is None:
            return self.finish(claimed, "not_sent", "failed",
                               "This board can't run bounded movement: Safe Return Home or its movement settings aren't set up here.")
        local = movement.local()
        verification = bounded_movement.verify_claim(claimed, local)
        holder: dict = {}

        def interrupted() -> bool:
            # Safe Return Home ended the session by itself (battery, idle): stop the sequence.
            session = holder["executor"].status.get("movementSessionId")
            return session is not None and movement.phase(session) not in ("admitted", "moving")

        executor = movement.executor(local, interrupted)
        holder["executor"] = executor
        if not verification.ok:
            result = executor.execute(claimed["actionId"], verification, time.monotonic())
            summary = bounded_movement.describe_result(result, 0)
            return self.finish(claimed, "not_sent", "failed", summary,
                               response=bounded_movement.result_response(result, summary))
        # Claim-once: the ledger is durable before anything can move.
        self.write_ledger({"claimed": claimed, "startedAt": iso_now(), "boundedMovement": True})
        movement.execution = {"at": iso_now(), "actionId": claimed["actionId"], "state": "starting", "movementSessionId": None,
                              "activeStep": None, "stopState": None, "terminalReason": None, "returnState": None}
        if movement_loop.loop_of(claimed.get("command")):
            return self.loop_sequence(claimed, verification, executor)
        result = executor.execute(claimed["actionId"], verification, time.monotonic() + MOVEMENT_HARD_LIMIT_SECONDS)
        session = result.get("movementSessionId")
        movement.execution = {
            "at": iso_now(), "movementSessionId": session, "actionId": claimed["actionId"], "state": executor.status.get("state"),
            "activeStep": executor.status.get("activeStep"), "stopState": executor.status.get("stopState"),
            "terminalReason": result.get("terminalReason"),
            "returnState": movement.phase(session),
        }
        start_background(movement.report)
        summary = bounded_movement.describe_result(result, len(verification.steps))
        sent = "sent" if executor.propelled else "not_sent"
        outcome = "inconclusive" if executor.propelled else "failed"
        return self.finish(claimed, sent, outcome, summary, response=bounded_movement.result_response(result, summary))

    def loop_helper(self):
        """This Body's Movement_Loop helper: its camera, and Look_Agains sent straight to Animates."""
        facing = camera_facing(self.config)
        driver = getattr(self._safety, "driver", None)
        return movement_loop.MovementLoop(self.supervisor, take_still if camera_present() else None,
                                          self.deliver_observation, facing, getattr(driver, "dock_nearby", None))

    def loop_sequence(self, claimed: dict, verification, executor) -> None:
        """One sequence in a Movement_Loop: stale check, the moves, the action's result, then its Look_Again."""
        movement = self.movement

        def execute(continues, intent, look):
            # The Home zone: a continuation in a session that began on the Home Base carries its route so far.
            home_route = None
            waiting = return_home.waiting_session(self.supervisor) if continues else None
            if waiting is not None:
                try:
                    route = return_home.route_so_far(self.supervisor, waiting[0])
                    home_route = route["completions"] if route["departedHome"] else None
                except ValueError:
                    home_route = None
            result = executor.execute(claimed["actionId"], verification, time.monotonic() + MOVEMENT_HARD_LIMIT_SECONDS,
                                      continues_action_id=continues, loop=intent, look_again=look, home_route=home_route)
            if result.get("undock") and result.get("movementSessionId"):
                try:
                    return_home.note_departed_home(self.supervisor, result["movementSessionId"])
                except (ValueError, OSError):
                    pass  # the session has already ended: there is no next sequence to keep clear
            return result

        def finish(sent, outcome, result):
            session = result.get("movementSessionId")
            movement.execution = {
                "at": iso_now(), "movementSessionId": session, "actionId": claimed["actionId"], "state": executor.status.get("state"),
                "activeStep": executor.status.get("activeStep"), "stopState": executor.status.get("stopState"),
                "terminalReason": result.get("terminalReason"), "returnState": movement.phase(session) if session else None,
            }
            start_background(movement.report)
            summary = bounded_movement.describe_loop_result(result, len(verification.steps), movement.phase(session) if session else None)
            self.finish(claimed, sent, outcome, summary, response=bounded_movement.result_response(result, summary))

        self.loop_helper().run_sequence(claimed["actionId"], claimed.get("command") or {}, execute, finish)

    def end_movement_loop(self, claimed: dict) -> None:
        """A Mate ended its loop: no movement; Safe Return Home takes the Body home."""
        if self.supervisor is None or movement_loop is None:
            return self.finish(claimed, "not_sent", "failed", "This board can't run movement loops: Safe Return Home isn't set up here.")
        if self.loop_helper().end_loop():
            return self.finish(claimed, "sent", "successful", "The loop ended. Safe Return Home is taking it home.")
        return self.finish(claimed, "not_sent", "inconclusive", "Nothing was waiting away from Home, so there was no loop to end.")

    def deliver_observation(self, observation_type: str, fact: dict, jpeg: bytes | None) -> bool:
        """One Observation posted now, with its picture when there is one: a Look_Again must not wait in the queue."""
        item = {"key": f"look-{fact.get('askedFor')}-{int(time.time() * 1000)}", "observationType": observation_type,
                "at": iso_now(), "fact": fact}
        if jpeg is not None:
            try:
                item["mediaIds"] = [upload_still(self.config, jpeg)]
            except (AgentError, urllib.error.URLError, OSError) as error:
                log(f"Couldn't send the Look_Again's picture: {error}")
                fact["lookFailed"] = True
                fact["summary"] = (fact.get("summary", "") + " The picture could not be sent.")[:300]
        try:
            call(self.config["server"], "POST", "/api/controller/observations", item, token=self.config["token"])
            return "mediaIds" in item or jpeg is None
        except (AgentError, urllib.error.URLError, OSError) as error:
            log(f"Couldn't send the Look_Again: {error}")
            return False

    def hand_back(self, session: str, reason: str) -> tuple[bool, str]:
        """Ends the movement through Safe Return Home and waits for a factual Home or alert."""
        self.supervisor.movement_ended(session, reason)
        deadline = time.time() + 330  # the return deadline's ceiling, plus a little
        while time.time() < deadline:
            phase = return_home.session_phase(self.supervisor, session)
            if phase == "returned":
                return True, "its Home Contact confirmed it's on the dock."
            if phase == "alerted":
                return False, "it didn't get home, and Safe Return Home raised a missed-return alert."
            time.sleep(1)
        return False, "it wasn't confirmed home yet."

    def recover(self) -> None:
        """A ledger entry without a result means the agent stopped mid-action: send the device home first."""
        entry = self.read_ledger()
        if not entry:
            return
        claimed = entry.get("claimed") or {}
        if entry.get("boundedMovement"):
            # Safe Return Home's restart recovery has already stopped it and taken over the return.
            log("Found a bounded movement that was running when the agent stopped; Safe Return Home has taken it home.")
            if claimed.get("actionId") and claimed.get("claimId"):
                self.finish(claimed, "uncertain", "inconclusive",
                            "The agent restarted during the movement. Safe Return Home stopped it and is taking it home; it isn't repeated.")
            else:
                self.clear_ledger()
            return
        once = SENT_ONCE_ON_RESTART.get(entry.get("verb") or "")
        if once is not None:
            # A single command, not a run: nothing is moving because of it, and sending anything now would repeat it.
            log(f"Found a {entry.get('verb')} that was running when the agent stopped; it isn't repeated.")
            if claimed.get("actionId") and claimed.get("claimId"):
                self.finish(claimed, "uncertain", "inconclusive", once)
            else:
                self.clear_ledger()
            return
        log("Found an action that was running when the agent stopped; sending the Roomba home first.")
        if self.watcher is not None:
            self.wait_for(lambda phase: phase is not None, 60)
            self.watcher.send_command("dock")
        if claimed.get("actionId") and claimed.get("claimId"):
            self.finish(claimed, "uncertain", "inconclusive",
                        "The agent restarted during the action. It sent the Roomba home; check it's on the dock.")
        else:
            self.clear_ledger()

    def wait_for(self, test, seconds: int) -> bool:
        deadline = time.time() + seconds
        while time.time() < deadline:
            if self.watcher is not None and test(self.watcher.phase()):
                return True
            time.sleep(1)
        return False

    def describe_phase(self) -> str:
        phase = self.watcher.phase() if self.watcher is not None else None
        return PHASES.get(phase or "", phase or "not answering")

    def finish(self, claimed: dict, sent: str, outcome: str, summary: str, keep_ledger: bool = False,
               response: dict | None = None) -> None:
        body = {"claimId": claimed["claimId"], "sent": sent, "outcome": outcome,
                "response": response if response is not None else {"summary": summary}}
        for attempt in range(20):
            try:
                call(self.config["server"], "POST", f"/api/controller/actions/{claimed['actionId']}/result", body, token=self.config["token"])
                log(f"Action {claimed['actionId']}: {summary}")
                break
            except AgentError as error:
                if error.status < 500 and error.status != 429:
                    log(f"Animates refused the action's result: {error}")
                    break  # already finished, or not ours: nothing to retry
                # "Temporarily unavailable" and other server-side errors pass, like a
                # dropped network: retry, or a run that happened is never recorded.
                log(f"Couldn't report the action's result yet: {error}")
                time.sleep(min(60, 5 * (attempt + 1)))
            except (urllib.error.URLError, OSError) as error:
                log(f"Couldn't report the action's result yet: {error}")
                time.sleep(min(60, 5 * (attempt + 1)))
        if not keep_ledger:
            self.clear_ledger()

    def read_ledger(self) -> dict | None:
        try:
            with open(ACTION_LEDGER, encoding="utf-8") as handle:
                return json.load(handle)
        except (OSError, ValueError):
            return None

    def write_ledger(self, entry: dict) -> None:
        fd = os.open(ACTION_LEDGER + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        with os.fdopen(fd, "w", encoding="utf-8") as handle:
            json.dump(entry, handle)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(ACTION_LEDGER + ".tmp", ACTION_LEDGER)

    def clear_ledger(self) -> None:
        try:
            os.remove(ACTION_LEDGER)
        except OSError:
            pass


def camera_present() -> bool:
    return any(shutil.which(t) for t in ("rpicam-still", "libcamera-still"))


CAMERA_FACINGS = ("forward", "rear", "left", "right", "up", "down")


def camera_facing(config: dict) -> str | None:
    """Which way the Body's camera points relative to its front, from the board's configuration (cameraFacing)."""
    facing = config.get("cameraFacing") if isinstance(config, dict) else None
    return facing if facing in CAMERA_FACINGS else None


def camera_rotation(config: dict) -> int:
    """
    How far the camera is turned in its mount, from the board's configuration (cameraRotation): 180 for a camera fitted
    upside down, so its pictures are turned the right way up before anyone sees them. 0 otherwise.
    """
    rotation = config.get("cameraRotation") if isinstance(config, dict) else None
    return 180 if rotation == 180 else 0


def still_command(tool: str, target: str, rotation: int) -> list:
    """The camera tool's arguments for one still, turned the right way up when the camera is mounted upside down."""
    return [tool, "-n", "-t", "800", "--width", "1024", "--height", "768", "-q", "80",
            *(["--rotation", "180"] if rotation == 180 else []), "-o", target]


def take_still() -> bytes | None:
    """One JPEG from the board's camera, the right way up, or None if there is no camera or it didn't work."""
    tool = next((t for t in ("rpicam-still", "libcamera-still") if shutil.which(t)), None)
    if tool is None:
        return None
    try:
        rotation = camera_rotation(load_config())
    except (OSError, ValueError):
        rotation = 0
    with CAMERA_LOCK, tempfile.TemporaryDirectory() as folder:
        target = os.path.join(folder, "still.jpg")
        try:
            subprocess.run(still_command(tool, target, rotation), capture_output=True, timeout=30)
            with open(target, "rb") as handle:
                data = handle.read()
        except (OSError, subprocess.SubprocessError):
            return None
    return data if 100 < len(data) <= 1_500_000 else None


def upload_still(config: dict, jpeg: bytes) -> str:
    request = urllib.request.Request(config["server"].rstrip("/") + "/api/controller/stills", data=jpeg, method="POST")
    request.add_header("user-agent", f"animates-agent/{VERSION}")
    request.add_header("content-type", "image/jpeg")
    request.add_header("authorization", f"Bearer {config['token']}")
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))["mediaId"]
    except urllib.error.HTTPError as error:
        raise AgentError(error.code, f"Animates answered {error.code} to the picture.") from None


def roomba_moving() -> bool:
    """Whether the Roomba this board rides on is running or on its way home, by what it last said on Wi-Fi."""
    phase = ROOMBA_WATCHER.phase() if ROOMBA_WATCHER is not None else None
    return phase == "run" or phase in HOME_PHASES


# A rescue and a Mate's movement never run at once: each checks the other's flag.
MOVING_NOW = threading.Event()
RESCUING = threading.Event()
RESCUE_FLAG = os.path.expanduser(os.environ.get("ANIMATES_RESCUE_FLAG", "~/.animates/rescue-now"))
RESCUE_TICK_SECONDS = 5
# Steering from afar: a maintainer writes moves to DRIVE_FILE over ssh; the result and a photo appear beside it.
DRIVE_FILE = os.path.expanduser(os.environ.get("ANIMATES_DRIVE_FILE", "~/.animates/drive.json"))
DRIVE_RESULT = os.path.join(os.path.dirname(DRIVE_FILE), "drive-result.json")
DRIVE_STILL = os.path.join(os.path.dirname(DRIVE_FILE), "drive-still.jpg")


def start_rescue(safety) -> None:
    """
    Rescue rounds for a Roomba stranded off its dock (see rescue.py): by themselves after a missed-return alert, and
    whenever RESCUE_FLAG appears (``touch ~/.animates/rescue-now`` over ssh starts one; no password needed).
    """
    if rescue is None or safety is None or getattr(safety.driver, "dock_code", None) is None:
        return
    watcher = ROOMBA_WATCHER

    def wifi_dock() -> None:
        if watcher is None or not watcher.connected:
            raise AgentError(0, "the Roomba's Wi-Fi isn't connected")
        watcher.send_command("dock")

    worker = rescue.Rescue(safety.driver, log, wifi_dock=wifi_dock if watcher is not None else None,
                           wifi_phase=(lambda: watcher.phase()) if watcher is not None else None)

    class Guarded(object):
        def round(self) -> str:
            RESCUING.set()
            try:
                if MOVING_NOW.is_set():
                    return rescue.NOT_HOME
                if VOICE is not None:
                    VOICE.moving(True)
                try:
                    return worker.round()
                finally:
                    if VOICE is not None:
                        VOICE.moving(False)
            finally:
                RESCUING.clear()

    def stranded() -> bool:
        if safety.supervisor is None:
            return False
        state = safety.store.get_state() or {}
        if not safety.idle_away():
            return False
        # A missed-return alert, or the Roomba itself saying it's stuck (any error of its own, such as Error 6 at an
        # edge) while nothing of ours moves it: both are a Body stranded off its dock.
        stuck = watcher is not None and watcher.connected and watcher.phase() == "stuck"
        return bool(state.get("pendingAlerts")) or stuck

    def clear_flag() -> None:
        try:
            os.remove(RESCUE_FLAG)
        except OSError:
            pass

    keeper = rescue.Keeper(Guarded(), stranded, busy=lambda: MOVING_NOW.is_set() or roomba_moving(),
                           flag_present=lambda: os.path.exists(RESCUE_FLAG), clear_flag=clear_flag, log=log)

    def steer() -> None:
        """Runs the moves in DRIVE_FILE, if any, and writes what happened and a photo beside it."""
        try:
            with open(DRIVE_FILE, encoding="utf-8") as handle:
                asked = json.load(handle)
        except FileNotFoundError:
            return
        except (OSError, ValueError) as error:
            asked = {"unreadable": str(error)}
        try:
            os.remove(DRIVE_FILE)
        except OSError:
            pass
        if "unreadable" in asked or not isinstance(asked, dict):
            result = {"refused": "the drive file isn't JSON like {\"moves\": [{\"forward\": 500}], \"then\": null}"}
        elif MOVING_NOW.is_set() or roomba_moving() or RESCUING.is_set() or not safety.idle_away():
            result = {"refused": "something else is moving it (a Mate's outing, its own run, or a rescue)"}
        else:
            log(f"Steering from afar: {json.dumps(asked)[:200]}")
            RESCUING.set()
            try:
                if MOVING_NOW.is_set():
                    result = {"refused": "a Mate's move started first"}
                else:
                    result = worker.drive(asked.get("moves"), asked.get("then"))
            finally:
                RESCUING.clear()
            log(f"Steering: {json.dumps(result)[:300]}")
        result["at"] = iso_now()
        jpeg = take_still()
        if jpeg is not None:
            try:
                with open(DRIVE_STILL, "wb") as handle:
                    handle.write(jpeg)
                result["photo"] = DRIVE_STILL
            except OSError:
                pass
        try:
            with open(DRIVE_RESULT, "w", encoding="utf-8") as handle:
                json.dump(result, handle, indent=1)
        except OSError as error:
            log(f"Steering: couldn't write the result: {error}")

    def forever() -> None:
        while True:
            try:
                steer()
            except Exception as error:  # noqa: BLE001 - a failed steer is logged and stopped; the keeper carries on
                log(f"Steering: {type(error).__name__}: {error}")
                try:
                    safety.driver.perform_effect({"kind": "stop", "reason": "steering failed"})
                except Exception:  # noqa: BLE001
                    pass
            try:
                keeper.tick()
            except Exception as error:  # noqa: BLE001 - a failed round is logged; the keeper carries on
                log(f"Rescue: {type(error).__name__}: {error}")
                try:
                    safety.driver.perform_effect({"kind": "stop", "reason": "the rescue failed"})
                except Exception:  # noqa: BLE001
                    pass
            time.sleep(RESCUE_TICK_SECONDS)

    start_background(forever)
    log("Rescue is ready: it starts by itself if the Roomba is stranded off its dock.")


def start_background(target) -> None:
    threading.Thread(target=target, daemon=True).start()


def describe(found: dict) -> str:
    lines = []
    for item in found["parts"]:
        result = "; ".join(c["result"] for c in item["checks"])
        lines.append(f"  {'✓' if item['model'] else '?'} {item['description']}" + (f" — {result}" if result else ""))
    return "\n".join(lines) or "  (nothing found yet)"


# ------------------------------------------------------------------ main ---

def main() -> int:
    parser = argparse.ArgumentParser(description="Animates device agent")
    commands = parser.add_subparsers(dest="command", required=True)
    pair = commands.add_parser("pair", help="pair this board with a one-time code")
    pair.add_argument("--server", required=True)
    pair.add_argument("--code", required=True)
    commands.add_parser("run", help="report what is attached every few minutes")
    scan = commands.add_parser("scan", help="print what is attached, send nothing")
    scan.add_argument("--server")
    commands.add_parser("roomba", help="watch the Roomba on Wi-Fi and print the Observations it would send")
    check = commands.add_parser("movement-check",
                                help="supervised bounded-movement check: drives a short sequence and back; stop the agent first")
    check.add_argument("--arm", action="store_true", help="required: the Roomba moves, so stand beside it")
    args = parser.parse_args()

    if args.command == "movement-check":
        if not args.arm:
            print("Refusing: the check drives the Roomba. Stop the agent, stand beside it, and rerun with --arm.")
            return 2
        if bounded_movement is None:
            print("Refusing: this install has no bounded movement module.")
            return 2
        config = load_config()
        safety = start_safe_return_home(config)
        if safety is None or safety.supervisor is None:
            print("Refusing: Safe Return Home doesn't govern this Roomba yet (save return settings and pass its check first).")
            return 2
        movement = BoundedMovement(config, safety)
        movement.sync()  # apply the owner's latest movement settings first
        evidence = movement_check(config, safety, movement)
        movement.report()
        print(json.dumps(evidence, indent=2))
        return 0 if evidence.get("passed") else 1

    if args.command == "roomba":
        login = roomba_login()
        if login is None:
            log(f"No Roomba login at {ROOMBA_LOGIN}. Copy it from the computer that set the Roomba up.")
            return 1
        RoombaWatcher(login, lambda kind, fact, still=False: print(json.dumps(
            {"observationType": kind, "fact": fact, "withPicture": still}, ensure_ascii=False), flush=True)).forever()

    if args.command == "pair":
        board = read_text("/proc/device-tree/model")
        try:
            paired = call(args.server, "POST", "/api/controller/pair", {
                "code": args.code, "board": board,
                # So the device card can show the line that opens this board's terminal.
                "host": socket.gethostname().split(".")[0], "login": login_name(),
            })
        except (AgentError, urllib.error.URLError) as error:
            log(str(error))
            return 1
        config = {"server": args.server, "token": paired["token"]}
        if paired.get("held"):
            print(f"{paired['deviceAlias']} in {paired['worldName']} already runs from another board that's online.", flush=True)
            print("Choose on its device card whether this board replaces it. Waiting…", flush=True)
            if not wait_until_chosen(config):
                print("The device card kept the other board, so this one isn't paired.", flush=True)
                return 1
        save_config(config)
        print(f"Paired with {paired['deviceAlias']} in {paired['worldName']}. Looking for parts…", flush=True)
        try:
            print(describe(report(config)), flush=True)
            print("Open the device card to confirm what was found.", flush=True)
        except (AgentError, urllib.error.URLError) as error:
            log(f"Couldn't report yet: {error}")
        return 0

    if args.command == "scan":
        rules = []
        if args.server or os.path.exists(CONFIG):
            config = load_config() if os.path.exists(CONFIG) else {"server": args.server, "token": None}
            try:
                rules = call(args.server or config["server"], "GET", "/api/controller/recognition", token=config.get("token")).get("rules", [])
            except (AgentError, urllib.error.URLError) as error:
                log(f"No recognition rules ({error}); showing raw finds.")
        print(json.dumps(inventory(rules), indent=2, ensure_ascii=False))
        return 0

    config = load_config()
    login = roomba_login()
    sender = None
    if login is not None:
        global ROOMBA_WATCHER
        sender = ObservationSender(config)
        ROOMBA_WATCHER = RoombaWatcher(login, sender.send)
        start_background(sender.forever)
        start_background(ROOMBA_WATCHER.forever)
        time.sleep(8)  # let it connect, so the first inventory includes the Roomba
    if voice_and_motion is not None:
        # Nothing starts until a part is found: a board without these parts runs none of it.
        global VOICE, VOICE_CONFIG
        if sender is None:
            sender = ObservationSender(config)
            start_background(sender.forever)
        VOICE_CONFIG = config
        VOICE = voice_and_motion.VoiceAndMotion(config, sender.send, call, roomba_moving=roomba_moving, i2c=I2C)
    safety = start_safe_return_home(config)
    if safety is not None:
        log("Safe Return Home is running" + (" and governing movement." if safety.supervisor is not None else
                                             "; it governs movement once the owner saves return settings."))
        start_background(safety.forever)
        start_background(safety.settle_forever)
        start_rescue(safety)
    movement = None
    if safety is not None and bounded_movement is not None:
        movement = BoundedMovement(config, safety)
        start_background(movement.forever)
    runner = ActionRunner(config, ROOMBA_WATCHER, safety=safety, movement=movement)
    start_background(runner.forever)
    if VOICE is not None:
        # Lines said aloud are claimed on their own, so they play while a long action runs.
        start_background(runner.speech_forever)
    while True:
        try:
            found = report(config)
            log(f"Reported {len(found['parts'])} part(s).")
            if VOICE is not None:
                VOICE.update(found)
        except AgentError as error:
            log(str(error))
            if error.status == 401:
                time.sleep(REPORT_SECONDS * 2)  # unpaired: wait for the owner to reconnect
                config = load_config()
                continue
        except (urllib.error.URLError, OSError) as error:
            log(f"Couldn't reach Animates: {error}")
        time.sleep(REPORT_SECONDS)


if __name__ == "__main__":
    sys.exit(main())
