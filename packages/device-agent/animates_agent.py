#!/usr/bin/env python3
"""Animates device agent.

Runs on the board a built device runs from, such as a Raspberry Pi wired into
a Roomba with a camera and a temperature sensor. Everything wired to the board
is one device. The agent finds what is attached, checks each part once, and
reports it to Animates, where the owner confirms it on the device card.

    python3 animates_agent.py pair --server https://... --code CODE
    python3 animates_agent.py run      # report every few minutes (the service)
    python3 animates_agent.py scan     # print what it finds, send nothing

Standard library only, Python 3.7 or later, so it runs on a Pi Zero W.
The registry says how to recognize each part; the drivers below are the code
that talks to them. A new model that speaks a protocol this file knows is a
registry change; a new protocol needs code here.
"""
from __future__ import annotations

import argparse
import glob
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.error
import urllib.request

VERSION = "0.1.0"
REPORT_SECONDS = 300
ROOT = os.environ.get("ANIMATES_ROOT", "")  # lets tests point at a fake /proc, /sys and /dev
CONFIG = os.path.expanduser(os.environ.get("ANIMATES_CONFIG", "~/.animates/config.json"))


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

def call(server: str, method: str, route: str, body: object | None = None, token: str | None = None) -> object:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(server.rstrip("/") + route, data=data, method=method)
    request.add_header("user-agent", f"animates-agent/{VERSION}")
    if data is not None:
        request.add_header("content-type", "application/json")
    if token:
        request.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read().decode("utf-8")).get("message")
        except Exception:  # noqa: BLE001 - any unreadable error body
            message = None
        raise AgentError(error.code, message or f"Animates answered {error.code}.") from None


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
    with tempfile.TemporaryDirectory() as folder:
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
        fcntl.ioctl(self.fd, I2C_SLAVE, address)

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
            if model in I2C_DRIVERS:
                try:
                    celsius = I2C_DRIVERS[model]["check"](bus, address)
                    checks.append(check("i2c.reading.temperature", -40 <= celsius <= 85, f"{celsius:.1f}°C"))
                except OSError as error:
                    checks.append(check("i2c.reading.temperature", False, f"No reading: {error.strerror}"))
            found.append(part("i2c", f"I²C device at 0x{address:02x} on {os.path.basename(bus)}", model,
                              models if model is None and len(models) > 1 else [], checks))
    return found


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
        for rule in rules_for(rules, "serial"):
            probe = SERIAL_PROBES.get(str(rule["match"].get("serial")))
            answer = probe(port) if probe else None
            if answer:
                found.append(part("serial", answer["description"], rule["model"], checks=answer["checks"]))
                break
    return found


# ------------------------------------------------------------- inventory ---

def inventory(rules: list) -> dict:
    board, parts = find_board(rules)
    for finder in (find_cameras, find_usb, find_i2c, find_one_wire, find_serial):
        try:
            parts.extend(finder(rules))
        except Exception as error:  # noqa: BLE001 - one broken bus must not hide the rest
            log(f"{finder.__name__} failed: {error}")
    return {"board": board, "agentVersion": VERSION, "parts": parts[:16]}


def report(config: dict) -> dict:
    rules = call(config["server"], "GET", "/api/controller/recognition", token=config["token"]).get("rules", [])
    found = inventory(rules)
    call(config["server"], "POST", "/api/controller/inventory", found, token=config["token"])
    return found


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
    args = parser.parse_args()

    if args.command == "pair":
        board = read_text("/proc/device-tree/model")
        try:
            paired = call(args.server, "POST", "/api/controller/pair", {"code": args.code, "board": board})
        except (AgentError, urllib.error.URLError) as error:
            log(str(error))
            return 1
        config = {"server": args.server, "token": paired["token"]}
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
    while True:
        try:
            found = report(config)
            log(f"Reported {len(found['parts'])} part(s).")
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
