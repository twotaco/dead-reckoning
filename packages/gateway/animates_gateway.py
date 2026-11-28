#!/usr/bin/env python3
"""Animates gateway program.

Runs on a home computer and reaches Wi-Fi devices that can't reach Animates
themselves. Each assigned device keeps its own card, capabilities, and Mate.

    python3 animates_gateway.py pair --server https://... --code CODE
    python3 animates_gateway.py run           # the service
    python3 animates_gateway.py login [name]  # enter device credentials
    python3 animates_gateway.py settings [name]  # change device settings
    python3 animates_gateway.py tuya-codes [name]  # list a Tuya device's own codes
    python3 animates_gateway.py status        # list devices and reachability
    python3 animates_gateway.py update        # download and restart

Standard library only, Python 3.9 or later. A Tapo device also needs Python 3.11 or later and the
Tapo library, installed into ~/.animates-gateway/lib by `tools --offer`.
"""
from __future__ import annotations

import argparse
import asyncio
import base64
import calendar
import concurrent.futures
import getpass
import hashlib
import hmac
import json
import logging
import math
import os
import platform
import queue
import re
import shlex
import shutil
import signal
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

VERSION = "0.5.10"
DEVICE_LOOP_SECONDS = 300
# How often the gateway looks for a changed login between passes, so rerunning
# `login` (say, after a camera moves to a new address) reconnects it in seconds.
LOGIN_POLL_SECONDS = 5

CONFIG_DIR = os.path.expanduser(os.environ.get("ANIMATES_GATEWAY_DIR", "~/.animates-gateway"))
CONFIG_FILE = os.path.join(CONFIG_DIR, "config.json")
LOGINS_DIR = os.path.join(CONFIG_DIR, "logins")
SETTINGS_DIR = os.path.join(CONFIG_DIR, "settings")
LOG_FILE = os.path.join(CONFIG_DIR, "gateway.log")
# Every event a camera sends, one JSON line each, kept to learn what each camera reports.
EVENTS_FILE = os.path.join(CONFIG_DIR, "camera-events.jsonl")
EVENTS_FILE_MAX_BYTES = 20 * 1024 * 1024
# What a Tuya device needs to remember across a restart: how far its Event_Log was read,
# and the action it was running. Never a login.
STATE_DIR = os.path.join(CONFIG_DIR, "state")

# Every secret field value and every username, once loaded. log() and errors pass through redact().
SECRETS: set[str] = set()


def redact(text: str) -> str:
    for secret in SECRETS:
        if secret:
            text = text.replace(secret, "***")
    return text


def redact_all(value: object) -> object:
    """Every string inside a value (keys too), with each login removed.

    The strings are scrubbed as they are, never as JSON text: JSON escapes quotes, backslashes
    and non-ASCII characters, so a login holding one would not be found in it.
    """
    if isinstance(value, str):
        return redact(value)
    if isinstance(value, dict):
        return {redact_all(key): redact_all(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)):
        return [redact_all(item) for item in value]
    return value


def log(message: str) -> None:
    """One timestamped line in the log file, and on the terminal when someone is watching.

    The service's own output also goes to the log file (for crashes), so printing every
    line there as well would write it twice.
    """
    line = f"{time.strftime('%Y-%m-%d %H:%M:%S')} [animates-gateway] {redact(message)}"
    if sys.stderr.isatty():
        print(line, file=sys.stderr, flush=True)
    try:
        with open(LOG_FILE, "a", encoding="utf-8") as handle:
            handle.write(line + "\n")
    except OSError:
        print(line, file=sys.stderr, flush=True)


def iso_now() -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())


# ---------------------------------------------------------------- http ---

class GatewayError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


#: How long to wait before trying once more when Animates refused the connection.
REFUSED_RETRY_SECONDS = 2.0


def _connection_problem(error: BaseException) -> str | None:
    """What went wrong reaching Animates when the request never got an answer, or None for anything else."""
    if isinstance(error, urllib.error.HTTPError):
        return None
    reason = error.reason if isinstance(error, urllib.error.URLError) else error
    if isinstance(reason, ConnectionRefusedError):
        return "connection refused"
    if isinstance(reason, ConnectionResetError):
        return "connection reset"
    if isinstance(reason, (TimeoutError, socket.timeout)):
        return "timed out"
    if isinstance(reason, socket.gaierror):
        return "its name didn't resolve"
    if isinstance(reason, OSError):
        return f"connection failed ({reason.strerror or reason})"
    return None


def _refused(error: BaseException) -> bool:
    return isinstance(error, urllib.error.URLError) and isinstance(error.reason, ConnectionRefusedError)


def _addresses(server: str) -> str:
    """The addresses Animates' host name resolves to right now, for a line in the log."""
    parts = urllib.parse.urlsplit(server)
    host = parts.hostname or server
    try:
        port = parts.port or (443 if parts.scheme == "https" else 80)
        found = socket.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    except (OSError, ValueError) as error:
        return f"{host} does not resolve right now ({error})"
    addresses: list[str] = []
    for info in found:
        if info[4][0] not in addresses:
            addresses.append(info[4][0])
    return ", ".join(addresses) if addresses else f"{host} resolves to no address"


class AnimatesReach:
    """Whether requests to Animates get through, so one outage is a few lines in the log, not hundreds.

    The first failure of a burst says why and where the server's name points; each other reason in the
    same burst says so once; the first success after it says how many requests failed and for how long.
    """

    def __init__(self, clock=time.time):
        self._clock = clock
        self._lock = threading.Lock()
        self._failures = 0
        self._since: float | None = None
        self._reasons: set[str] = set()

    def failed(self, server: str, reason: str, detail: str = "") -> None:
        with self._lock:
            self._failures += 1
            if self._since is None:
                self._since = self._clock()
            first, new = not self._reasons, reason not in self._reasons
            self._reasons.add(reason)
        if not new:
            return
        where = _addresses(server)
        if reason == "connection refused":
            said = f"connection refused at {where} (all addresses refused)"
        else:
            said = f"{reason}{detail} (the server's addresses: {where})"
        if first:
            log(f"Can't reach Animates: {said}. Holding on; next report when it's back.")
        else:
            log(f"Still can't reach Animates, now: {said}.")

    def reached(self) -> None:
        with self._lock:
            if not self._reasons:
                return
            count, since = self._failures, self._since or self._clock()
            self._failures, self._since = 0, None
            self._reasons.clear()
        minutes = max(1, round((self._clock() - since) / 60))
        log(f"Reached Animates again after {count} failed request{'s' if count != 1 else ''} "
            f"over {minutes} minute{'s' if minutes != 1 else ''}.")


REACH = AnimatesReach()


def already_reported(error: BaseException) -> bool:
    """True when the error is Animates being out of reach, which REACH has already put in the log."""
    return getattr(error, "animates_unreachable", False) is True


def _open_animates(server: str, request: urllib.request.Request, timeout: int) -> bytes:
    """The body of Animates' answer. A refused connection never sent the request, so it is tried once more."""
    for attempt in (1, 2):
        try:
            with urllib.request.urlopen(request, timeout=timeout) as response:
                body = response.read()
        except urllib.error.HTTPError as error:
            if error.code < 500:
                REACH.reached()
            raise
        except Exception as error:
            if attempt == 1 and _refused(error):
                time.sleep(REFUSED_RETRY_SECONDS)
                continue
            problem = _connection_problem(error)
            if problem is not None:
                REACH.failed(server, problem)
                error.animates_unreachable = True  # type: ignore[attr-defined]
            raise
        REACH.reached()
        return body
    raise AssertionError("unreachable")  # pragma: no cover


def _answered_with(server: str, status: int, message: str) -> GatewayError:
    error = GatewayError(status, message)
    if status >= 500:
        REACH.failed(server, f"Animates answered {status}", f": {message}")
        error.animates_unreachable = True  # type: ignore[attr-defined]
    return error


def call(server: str, method: str, route: str, body: object | None = None,
         token: str | None = None) -> object:
    data = None if body is None else json.dumps(body).encode("utf-8")
    request = urllib.request.Request(server.rstrip("/") + route, data=data, method=method)
    request.add_header("user-agent", f"animates-gateway/{VERSION}")
    if data is not None:
        request.add_header("content-type", "application/json")
    if token:
        request.add_header("authorization", f"Bearer {token}")
    try:
        return json.loads(_open_animates(server, request, 30).decode("utf-8") or "{}")
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read().decode("utf-8")).get("message")
        except Exception:  # noqa: BLE001
            message = None
        raise _answered_with(server, error.code, message or f"Animates answered {error.code}.") from None


def upload_still_for_device(server: str, token: str, device_id: str, jpeg: bytes) -> str:
    request = urllib.request.Request(
        server.rstrip("/") + f"/api/gateway/devices/{device_id}/stills",
        data=jpeg, method="POST")
    request.add_header("user-agent", f"animates-gateway/{VERSION}")
    request.add_header("content-type", "image/jpeg")
    request.add_header("authorization", f"Bearer {token}")
    try:
        return json.loads(_open_animates(server, request, 60).decode("utf-8"))["mediaId"]
    except urllib.error.HTTPError as error:
        raise _answered_with(server, error.code, f"Animates answered {error.code} to the picture.") from None


def upload_clip_for_device(server: str, token: str, device_id: str, obs_id: str | None, mp4_path: str, captured_offset_seconds: float = 0.0,
                           sent_after_seconds: float | None = None) -> str:
    """Uploads a clip. captured_offset_seconds: from the detection to the clip's first frame. sent_after_seconds: from the
    detection to when Animates had its Observation, so Animates can date the clip by its own clock."""
    with open(mp4_path, "rb") as f:
        mp4 = f.read()
    route = f"/api/gateway/devices/{device_id}/clips"
    if obs_id:
        route += f"?observationId={urllib.parse.quote(obs_id)}&capturedOffsetSeconds={captured_offset_seconds}"
    else:
        route += f"?capturedOffsetSeconds={captured_offset_seconds}"
    if sent_after_seconds is not None:
        route += f"&sentAfterSeconds={round(max(0.0, sent_after_seconds), 2)}"
    request = urllib.request.Request(server.rstrip("/") + route, data=mp4, method="POST")
    request.add_header("user-agent", f"animates-gateway/{VERSION}")
    request.add_header("content-type", "video/mp4")
    request.add_header("authorization", f"Bearer {token}")
    try:
        return json.loads(_open_animates(server, request, 120).decode("utf-8"))["mediaId"]
    except urllib.error.HTTPError as error:
        raise _answered_with(server, error.code, f"Animates answered {error.code} to the clip.") from None


# -------------------------------------------------------------- config ---

def load_config() -> dict:
    with open(CONFIG_FILE, encoding="utf-8") as handle:
        return json.load(handle)


def save_config(config: dict) -> None:
    os.makedirs(CONFIG_DIR, exist_ok=True)
    fd = os.open(CONFIG_FILE + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(config, handle)
    os.replace(CONFIG_FILE + ".tmp", CONFIG_FILE)


def load_login(device_id: str) -> dict | None:
    path = os.path.join(LOGINS_DIR, f"{device_id}.json")
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def save_login(device_id: str, login: dict) -> None:
    os.makedirs(LOGINS_DIR, exist_ok=True)
    path = os.path.join(LOGINS_DIR, f"{device_id}.json")
    fd = os.open(path + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(login, handle)
    os.replace(path + ".tmp", path)


def delete_login(device_id: str) -> None:
    try:
        os.remove(os.path.join(LOGINS_DIR, f"{device_id}.json"))
    except OSError:
        pass


def load_settings(device_id: str) -> dict | None:
    path = os.path.join(SETTINGS_DIR, f"{device_id}.json")
    try:
        with open(path, encoding="utf-8") as handle:
            return json.load(handle)
    except (OSError, ValueError):
        return None


def save_settings(device_id: str, settings: dict) -> None:
    os.makedirs(SETTINGS_DIR, exist_ok=True)
    path = os.path.join(SETTINGS_DIR, f"{device_id}.json")
    fd = os.open(path + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(settings, handle)
    os.replace(path + ".tmp", path)


def save_private_json(path: str, data: object) -> None:
    os.makedirs(os.path.dirname(path), exist_ok=True)
    fd = os.open(path + ".tmp", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(fd, "w", encoding="utf-8") as handle:
        json.dump(data, handle)
    os.replace(path + ".tmp", path)


def load_json_file(path: str) -> dict | None:
    try:
        with open(path, encoding="utf-8") as handle:
            data = json.load(handle)
        return data if isinstance(data, dict) else None
    except (OSError, ValueError):
        return None


def device_settings(device: dict) -> dict:
    """Registry defaults for a device's Protocol_Settings."""
    return {k: v["default"] for k, v in device.get("settings", {}).items() if "default" in v}


def add_to_secrets(device: dict, login: dict) -> None:
    """Record secret field values and usernames so redact() can scrub them."""
    tuya = device.get("protocol", {}).get("slug") in ("tuya-cloud", "tapo-local")
    for field_name, field_def in device.get("connectionFields", {}).items():
        value = login.get(field_name)
        if value and isinstance(value, str):
            # Every Tuya or Tapo value but a choice from a list (the data center) is private to the owner:
            # for Tapo that includes the device's address, which says where in the home it is.
            if field_def.get("secret") or field_name == "username" or (tuya and "choices" not in field_def):
                SECRETS.add(value)


# ---------------------------------------------------------- Episodes ---

#: The longest one visit lasts. Motion that never stops (wind in the trees) still
#: brings a new picture this often, so it can't keep its device quiet for good.
EPISODE_MAX_SECONDS = 300


class Episodes:
    """Turns a stream of motion reports into episode starts."""

    def __init__(self, gap_seconds: int, clock=None, max_seconds: int = EPISODE_MAX_SECONDS):
        self._clock = clock or time.time
        self._open = False
        self._started_at: float = 0.0
        self._last_true_at: float = 0.0
        self._gap = gap_seconds
        self._max = max_seconds

    def report(self, motion: bool) -> str | None:
        """Process a report; returns 'start' when a new episode opens.

        A "motion stopped" report doesn't end an episode: cameras send one between
        moments of the same visit. Only the gap without motion does (check_timeout),
        or the visit reaching its longest, when the motion starts a new one.
        """
        if not motion:
            return None
        now = self._clock()
        if not self._open or now - self._started_at >= self._max:
            self._open = True
            self._started_at = now
            self._last_true_at = now
            return "start"
        self._last_true_at = now
        return None

    def check_timeout(self) -> None:
        """Close the episode if silent for longer than the gap."""
        if self._open and self._clock() - self._last_true_at >= self._gap:
            self._open = False


# ---------------------------------------------------- SOAP WS-Security ---

def _ws_digest(nonce_bytes: bytes, created: str, password: str) -> str:
    """PasswordDigest = Base64(SHA1(nonce + created + password))."""
    raw = hashlib.sha1(
        nonce_bytes + created.encode("utf-8") + password.encode("utf-8")
    ).digest()
    return base64.b64encode(raw).decode("ascii")


def _ws_security_header(username: str, password: str, clock_offset: float = 0.0) -> str:
    nonce_bytes = os.urandom(16)
    created = time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(time.time() + clock_offset))
    nonce_b64 = base64.b64encode(nonce_bytes).decode("ascii")
    digest = _ws_digest(nonce_bytes, created, password)
    return (
        "<s:Header>"
        '<wsse:Security xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"'
        ' xmlns:wsu="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-utility-1.0.xsd">'
        "<wsse:UsernameToken>"
        f"<wsse:Username>{username}</wsse:Username>"
        '<wsse:Password Type="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-username-token-profile-1.0#PasswordDigest">'
        f"{digest}</wsse:Password>"
        '<wsse:Nonce EncodingType="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-soap-message-security-1.0#Base64Binary">'
        f"{nonce_b64}</wsse:Nonce>"
        f"<wsu:Created>{created}</wsu:Created>"
        "</wsse:UsernameToken>"
        "</wsse:Security>"
        "</s:Header>"
    )


def _soap_envelope(body_xml: str, username: str = "", password: str = "",
                   clock_offset: float = 0.0) -> bytes:
    header = _ws_security_header(username, password, clock_offset) if username else "<s:Header/>"
    return (
        '<?xml version="1.0" encoding="utf-8"?>'
        '<s:Envelope xmlns:s="http://www.w3.org/2003/05/soap-envelope"'
        ' xmlns:wsse="http://docs.oasis-open.org/wss/2004/01/oasis-200401-wss-wssecurity-secext-1.0.xsd"'
        ' xmlns:tds="http://www.onvif.org/ver10/device/wsdl"'
        ' xmlns:tev="http://www.onvif.org/ver10/events/wsdl"'
        ' xmlns:wsnt="http://docs.oasis-open.org/wsn/b-2"'
        ' xmlns:tptz="http://www.onvif.org/ver20/ptz/wsdl"'
        ' xmlns:trt="http://www.onvif.org/ver10/media/wsdl"'
        ' xmlns:tt="http://www.onvif.org/ver10/schema">'
        f"{header}"
        f"<s:Body>{body_xml}</s:Body>"
        "</s:Envelope>"
    ).encode("utf-8")


def _soap_post(url: str, body_xml: str, username: str = "", password: str = "",
               clock_offset: float = 0.0, timeout: int = 30) -> ET.Element:
    data = _soap_envelope(body_xml, username, password, clock_offset)
    req = urllib.request.Request(url, data=data, method="POST")
    req.add_header("content-type", "application/soap+xml; charset=utf-8")
    req.add_header("user-agent", f"animates-gateway/{VERSION}")
    with urllib.request.urlopen(req, timeout=timeout) as resp:
        return ET.fromstring(resp.read().decode("utf-8"))


def _local(el: ET.Element) -> str:
    return el.tag.split("}")[-1] if "}" in el.tag else el.tag


def _find_local(root: ET.Element, tag: str) -> ET.Element | None:
    for el in root.iter():
        if _local(el) == tag:
            return el
    return None


def parse_event_messages(root: ET.Element) -> list[dict]:
    """Every notification in a PullMessages response, whatever its kind.

    Each is its topic, the camera's time and operation, and its SimpleItems,
    grouped by where they sit (source, key, data), plus the notification as sent.
    """
    messages = []
    for note in root.iter():
        if _local(note) != "NotificationMessage":
            continue
        topic_el = _find_local(note, "Topic")
        inner = next((el for el in note.iter() if _local(el) == "Message" and el.get("UtcTime")), None)
        groups: dict[str, dict[str, str]] = {}
        for el in note.iter():
            if _local(el) in ("Source", "Key", "Data"):
                groups[_local(el).lower()] = {
                    item.get("Name", ""): item.get("Value", "") for item in el.iter() if _local(item) == "SimpleItem"}
        messages.append({
            "topic": (topic_el.text or "").strip() if topic_el is not None else "",
            "utcTime": inner.get("UtcTime", "") if inner is not None else "",
            "operation": inner.get("PropertyOperation", "") if inner is not None else "",
            "source": groups.get("source", {}),
            "key": groups.get("key", {}),
            "data": groups.get("data", {}),
            "raw": ET.tostring(note, encoding="unicode")[:4000],
        })
    return messages


def detections(message: dict) -> list[tuple[str, bool]]:
    """The yes-or-no detections in one message's data, such as ("IsMotion", True)."""
    return [(name, value.lower() == "true") for name, value in message.get("data", {}).items()
            if value.lower() in ("true", "false")]


def detection_summary(message: dict, name: str) -> str:
    """A detection's start as the camera sent it: its event and the value that turned on, with no wording of ours."""
    topic = message.get("topic", "").split(":")[-1].split("/")[-1]
    return f"{topic + ': ' if topic else ''}{name} {message.get('data', {}).get(name, 'true')}."


#: How long a motion subscription lives without renewal. Short, so one a crash
#: or a kill leaves behind frees the camera's slot within minutes.
SUBSCRIPTION_LIFETIME = "PT2M"
SUBSCRIPTION_SECONDS = 120
#: Renew this long before a subscription would end.
RENEW_MARGIN_SECONDS = 45


def renew_deadline(root: ET.Element, now: float | None = None) -> float:
    """When to renew, on this computer's clock, from a subscribe or renew reply.

    Measured as the camera's own TerminationTime minus its CurrentTime, so a camera
    whose clock is off still gets renewed in time.
    """
    now = time.time() if now is None else now
    lifetime = float(SUBSCRIPTION_SECONDS)
    term_el = _find_local(root, "TerminationTime")
    current_el = _find_local(root, "CurrentTime")
    if term_el is not None and term_el.text and current_el is not None and current_el.text:
        lifetime = _parse_iso_ts(term_el.text) - _parse_iso_ts(current_el.text)
    return now + max(lifetime - RENEW_MARGIN_SECONDS, 10.0)


def _parse_iso_ts(s: str) -> float:
    s = s.rstrip("Z").split(".")[0]
    try:
        t = time.strptime(s, "%Y-%m-%dT%H:%M:%S")
        return float(calendar.timegm(t))
    except ValueError:
        return time.time() + 600


# ------------------------------------------------------ tools it needs ---

#: How to install a program this gateway needs, on each kind of computer: the command,
#: and the program that must already be there to run it. The first that can run is offered.
INSTALLERS: dict[str, dict[str, list[tuple[list[str], str]]]] = {
    "ffmpeg": {
        "Darwin": [(["brew", "install", "ffmpeg"], "brew")],
        "Linux": [(["sudo", "apt-get", "install", "-y", "ffmpeg"], "apt-get"),
                  (["sudo", "dnf", "install", "-y", "ffmpeg"], "dnf")],
    },
}


def install_command(tool: str, system: str | None = None, which=shutil.which) -> list[str] | None:
    """The command that installs tool on this computer, or None when none can run here."""
    for command, needs in INSTALLERS.get(tool, {}).get(system or platform.system(), []):
        if which(needs) is not None:
            return command
    return None


def install_hint(tool: str, system: str | None = None, which=shutil.which) -> str:
    """How the owner installs tool here, in words they can follow."""
    command = install_command(tool, system, which)
    if command is not None:
        return " ".join(command)
    if (system or platform.system()) == "Darwin":
        return f"install Homebrew from https://brew.sh, then run: brew install {tool}"
    return f"install {tool} with this computer's package manager"


def tool_missing_message(tool: str, system: str | None = None, which=shutil.which) -> str:
    return f"{tool} isn't installed on this computer. Install it with: {install_hint(tool, system, which)}"


def missing_tools(which=shutil.which) -> dict[str, str]:
    """Each program a driver needs that this computer lacks, with what it's for."""
    missing: dict[str, str] = {}
    for driver_class in DRIVERS.values():
        for tool, purpose in getattr(driver_class, "needs", {}).items():
            if which(tool) is None:
                missing.setdefault(tool, purpose)
    return missing


def tapo_library_missing(devices: list | None, import_kasa=None) -> bool:
    """True when a Tapo device is assigned to this gateway and its library can't be imported."""
    if not any(d.get("protocol", {}).get("slug") == "tapo-local" for d in devices or []):
        return False
    try:
        (import_kasa or _import_kasa)()
        return False
    except TapoError:
        return True


def tapo_install_command() -> list[str]:
    """Installs the pinned Tapo library into the gateway's own folder, with the Python that runs the gateway."""
    return [sys.executable or "python3", "-m", "pip", "install", "--target", TAPO_LIB_DIR, TAPO_LIBRARY]


def cmd_tapo_tools(offer: bool, ask, run, version_info=None) -> None:
    print("This gateway needs the Tapo library for its Tapo devices, and it isn't installed.", flush=True)
    if tuple(version_info or python_version())[:2] < TAPO_MIN_PYTHON:
        print(tapo_python_message(version_info), flush=True)
        return
    command = tapo_install_command()
    if offer:
        try:
            answer = ask(f"Install it now with: {' '.join(command)} ? [Y/n] ").strip().lower()
        except EOFError:
            answer = "n"
        if answer in ("", "y", "yes"):
            if run(command).returncode == 0:
                print("Installed the Tapo library.", flush=True)
                return
            print("Installing the Tapo library didn't finish.", flush=True)
    print(f"To install it later: {' '.join(command)}", flush=True)


def cmd_tools(offer: bool, ask=input, which=shutil.which, run=subprocess.run, devices: list | None = None,
              import_kasa=None, version_info=None) -> int:
    """Says which programs are missing and, with offer, offers to install each one."""
    missing = missing_tools(which)
    tapo_missing = tapo_library_missing(devices, import_kasa)
    if not missing and not tapo_missing:
        print("Everything this gateway needs is installed.", flush=True)
        return 0
    for tool, purpose in missing.items():
        command = install_command(tool, which=which)
        print(f"This gateway needs {tool} {purpose}, and it isn't installed.", flush=True)
        if offer and command is not None:
            try:
                answer = ask(f"Install it now with: {' '.join(command)} ? [Y/n] ").strip().lower()
            except EOFError:
                answer = "n"
            if answer in ("", "y", "yes"):
                if run(command).returncode == 0 and which(tool) is not None:
                    print(f"Installed {tool}.", flush=True)
                    continue
                print(f"Installing {tool} didn't finish.", flush=True)
        print(f"To install it later: {install_hint(tool, which=which)}", flush=True)
    if tapo_missing:
        cmd_tapo_tools(offer, ask, run, version_info)
    return 0


# ------------------------------------------------------ clip recorder ---

_CLIP_TEMP_DIR = os.path.join(CONFIG_DIR, "clips")


class ClipRecorder:
    """Records one mp4 clip per detection from the camera's sub-stream and uploads it."""

    _WATCHDOG_INTERVAL = 1.0

    def __init__(self, device_id: str, clip_stream_path: str, clip_seconds: int,
                 max_clip_megabytes: int, clip_megabytes_per_day: int,
                 address: str, username: str, password: str, stream_port: int,
                 server: str, token: str, is_steering) -> None:
        self._device_id = device_id
        self._lock = threading.Lock()
        self.configure(clip_stream_path, clip_seconds, max_clip_megabytes, clip_megabytes_per_day)
        self._address = address
        self._username = username
        self._password = password
        self._stream_port = stream_port
        self._server = server
        self._token = token
        self._is_steering = is_steering

        self._ffmpeg_proc: subprocess.Popen | None = None
        self._start_at: float = 0.0
        self._end_at: float = 0.0
        self._detection_wall_time: float = 0.0
        self._ffmpeg_wall_start: float = 0.0
        self._obs_id: str | None = None
        # The open recording's link to its detection Observation, filled in when the Observation is sent.
        self._linked: dict | None = None
        self._first_frame_wall: float | None = None
        self._temp_path: str | None = None
        self._bytes_today: int = 0
        self._today: str = ""
        self._stop_event = threading.Event()
        self._budget_logged_day = ""

        os.makedirs(_CLIP_TEMP_DIR, exist_ok=True)
        self._sweep()
        threading.Thread(target=self._watchdog_loop, daemon=True).start()

    def configure(self, clip_stream_path: str, clip_seconds: int, max_clip_megabytes: int, clip_megabytes_per_day: int) -> None:
        """Its clip settings, read when it starts and again on each sync pass; a recording already open keeps its own."""
        with self._lock:
            self._clip_stream_path = str(clip_stream_path).lstrip("/") or "stream2"
            self._clip_seconds = min(300, max(10, int(clip_seconds)))
            self._max_clip_bytes = min(100, max(1, int(max_clip_megabytes))) * 1_048_576
            self._budget_bytes = min(2000, max(0, int(clip_megabytes_per_day))) * 1_048_576

    def _sweep(self) -> None:
        """Deletes this camera's clips left in the working folder by a Gateway that stopped (Requirement 1.6)."""
        try:
            names = os.listdir(_CLIP_TEMP_DIR)
        except OSError:
            return
        for name in names:
            if name.startswith(self._prefix()) and name.endswith(".mp4"):
                try:
                    os.unlink(os.path.join(_CLIP_TEMP_DIR, name))
                except OSError:
                    pass

    def _prefix(self) -> str:
        return f"clip-{re.sub(r'[^A-Za-z0-9-]', '', self._device_id)}-"

    def _fs_bytes(self) -> int:
        """Where ffmpeg stops: under the size cap, leaving room for the end of the file and below Animates' own limit."""
        return max(512 * 1024, int(self._max_clip_bytes * 0.95))

    def detection(self, obs_id: str | None, detected_at: float | None = None) -> dict | None:
        """Called the moment a detection fires (detected_at, wall time), before its still is taken and its Observation
        sent, so the clip starts as soon as it can. Starts a clip recording, or extends the current one if already
        running. Returns the recording's link, for link() once the Observation is sent; None when no clip records."""
        if self._budget_bytes == 0:
            return None
        if self._is_steering():
            return None
        with self._lock:
            today = time.strftime("%Y-%m-%d")
            if today != self._today:
                self._today = today
                self._bytes_today = 0
            if self._bytes_today >= self._budget_bytes:
                if self._budget_logged_day != today:
                    self._budget_logged_day = today
                    log(f"Clips for device {self._device_id} reached today's {self._budget_bytes // 1_048_576} MB; no more until tomorrow.")
                return None
            now = time.monotonic()
            if self._ffmpeg_proc is not None and self._ffmpeg_proc.poll() is not None:
                # ffmpeg already ended by itself: that recording is finished, never extended; this detection starts a new one.
                self._hand_over(self._take_recording())
            if self._ffmpeg_proc is None:
                self._detection_wall_time = detected_at if detected_at is not None else time.time()
                self._start_recording(now, obs_id)
            else:
                # Extend the clip, capped at 5× clip_seconds from start.
                cap = self._start_at + 5 * self._clip_seconds
                self._end_at = min(now + self._clip_seconds, cap)
                if obs_id and self._linked is not None and self._linked["obs_id"] is None:
                    self._linked["obs_id"] = obs_id
            return self._linked if self._ffmpeg_proc is not None else None

    def link(self, linked: dict | None, obs_id: str | None, sent_after_seconds: float | None = None) -> None:
        """The detection's Observation was sent: the clip it started (or extended) belongs to it, unless an earlier one
        of the same recording was sent first."""
        if linked is None or not obs_id:
            return
        with self._lock:
            if linked["obs_id"] is None:
                linked["obs_id"] = obs_id
                linked["sent_after"] = sent_after_seconds

    def stop(self) -> None:
        """Shut down the recorder; called when the driver stops. Its open recording and any waiting upload are dropped."""
        self._stop_event.set()
        with self._lock:
            proc = self._ffmpeg_proc
            temp = self._temp_path
            self._ffmpeg_proc = None
            self._temp_path = None
            self._linked = None
        if proc is not None:
            _stop_ffmpeg(proc)
        if temp is not None:
            try:
                os.unlink(temp)
            except OSError:
                pass

    def _start_recording(self, now: float, obs_id: str | None) -> None:
        """Must be called with self._lock held."""
        fd, path = tempfile.mkstemp(prefix=self._prefix(), suffix=".mp4", dir=_CLIP_TEMP_DIR)
        os.close(fd)
        rtsp_url = (f"rtsp://{urllib.parse.quote(self._username, safe='')}:"
                    f"{urllib.parse.quote(self._password, safe='')}@"
                    f"{self._address}:{self._stream_port}/{self._clip_stream_path}")
        try:
            proc = subprocess.Popen(
                ["ffmpeg", "-y", "-rtsp_transport", "tcp",
                 "-i", rtsp_url, "-t", str(5 * self._clip_seconds),
                 "-fs", str(self._fs_bytes()),
                 # The picture is copied unchanged. Network cameras often send their sound as G.711 (A-law or
                 # mu-law), which an MP4 can't hold, so ffmpeg would refuse the whole clip: the sound alone is
                 # re-encoded to AAC, which costs little at a camera's 8 kHz.
                 "-c:v", "copy", "-c:a", "aac", "-movflags", "+faststart", path],
                stdin=subprocess.PIPE,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
        except OSError:
            try:
                os.unlink(path)
            except OSError:
                pass
            return
        self._ffmpeg_proc = proc
        self._ffmpeg_wall_start = time.time()
        self._first_frame_wall = None
        self._temp_path = path
        self._obs_id = obs_id
        self._linked = {"obs_id": obs_id, "sent_after": None}
        self._start_at = now
        self._end_at = now + self._clip_seconds

    def _take_recording(self) -> dict | None:
        """Takes the open recording out of the recorder, to be stopped and finished. Must be called with self._lock held."""
        if self._ffmpeg_proc is None:
            return None
        taken = {
            "proc": self._ffmpeg_proc, "path": self._temp_path, "obs_id": self._obs_id, "linked": self._linked,
            "detected": self._detection_wall_time,
            "first_frame": self._first_frame_wall if self._first_frame_wall is not None else self._ffmpeg_wall_start,
            "early": time.monotonic() < self._end_at,
        }
        self._ffmpeg_proc = None
        self._temp_path = None
        self._obs_id = None
        self._linked = None
        return taken

    def _hand_over(self, taken: dict | None) -> None:
        """Stops a taken recording's ffmpeg if it still runs, then uploads it on a thread of its own, or discards it."""
        if taken is None:
            return

        def finish() -> None:
            code = _stop_ffmpeg(taken["proc"])
            path = taken["path"]
            if path is None:
                return
            if code != 0:
                # A clip whose ffmpeg failed may not play: it is discarded, never uploaded.
                log(f"Clip for device {self._device_id} discarded: ffmpeg ended with code {code}.")
                try:
                    os.unlink(path)
                except OSError:
                    pass
                return
            try:
                size = os.path.getsize(path)
            except OSError:
                size = 0
            if taken["early"] and size >= self._fs_bytes() * 0.9:
                log(f"Clip for device {self._device_id} stopped at its size limit of {self._max_clip_bytes // 1_048_576} MB; uploading what it has.")
            self._finish(path, taken["obs_id"], taken["detected"], taken["first_frame"], linked=taken["linked"])
        threading.Thread(target=finish, daemon=True).start()

    def _watchdog_loop(self) -> None:
        while not self._stop_event.is_set():
            self._stop_event.wait(self._WATCHDOG_INTERVAL)
            with self._lock:
                if self._ffmpeg_proc is None:
                    continue
                # Its first frame: the first tick the file has anything in it (within a second), after ffmpeg connected.
                if self._first_frame_wall is None and self._temp_path is not None:
                    try:
                        if os.path.getsize(self._temp_path) > 0:
                            self._first_frame_wall = time.time()
                    except OSError:
                        pass
                # Its time is up, or ffmpeg ended by itself (the size limit, the longest clip, or a failure).
                if time.monotonic() < self._end_at and self._ffmpeg_proc.poll() is None:
                    continue
                taken = self._take_recording()
            self._hand_over(taken)

    def _finish(self, temp_path: str, obs_id: str | None, detection_wall_time: float, ffmpeg_wall_start: float,
                linked: dict | None = None) -> None:
        """Upload the clip, retrying for up to 6 hours, then clean up. With linked, it waits within those 6 hours for its
        detection's Observation to be sent, so a clip is never uploaded without the Observation it belongs to. It stops
        when the recorder stops (the device was unassigned or the Gateway is stopping), and never retries a refusal."""
        try:
            size = os.path.getsize(temp_path)
        except OSError:
            return
        if size == 0:
            log(f"Clip for device {self._device_id} discarded: ffmpeg wrote nothing.")
            try:
                os.unlink(temp_path)
            except OSError:
                pass
            return
        captured_offset_seconds = round(max(0.0, ffmpeg_wall_start - detection_wall_time), 2)

        deadline = time.monotonic() + 6 * 3600
        delay = 5
        gave_up: str | None = None
        while True:
            with self._lock:
                current = linked["obs_id"] if linked is not None else obs_id
                sent_after = linked.get("sent_after") if linked is not None else None
            if linked is None or current is not None:
                try:
                    upload_clip_for_device(self._server, self._token, self._device_id, current, temp_path, captured_offset_seconds,
                                           **({} if sent_after is None else {"sent_after_seconds": sent_after}))
                    with self._lock:
                        self._bytes_today += size
                    break
                except GatewayError as error:
                    if error.status < 500:
                        # Refused (the device was unassigned, the token is gone, or the clip itself): trying again won't help.
                        gave_up = f"Animates refused it with {error.status}"
                        break
                    reason = f"Animates answered {error.status}"
                except (urllib.error.URLError, OSError) as error:
                    reason = f"Animates couldn't be reached ({redact(str(error))})"
            else:
                reason = "its Observation hasn't been sent yet"
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                gave_up = f"6 hours passed and {reason}"
                break
            # Waits as the outbox does; the recorder stopping (unassigned, or the Gateway stopping) ends the wait.
            if self._stop_event.wait(min(delay, remaining)):
                gave_up = f"the device's driver stopped while {reason}"
                break
            delay = min(delay * 2, 300)
        if gave_up is not None:
            log(f"Clip upload for device {self._device_id} gave up: {gave_up}. Deleting its temp file.")

        try:
            os.unlink(temp_path)
        except OSError:
            pass


def _stop_ffmpeg(proc) -> int | None:
    """Asks ffmpeg to finish its file (q), then terminates and at last kills it; its exit code, or None if it won't end."""
    try:
        if proc.poll() is None and proc.stdin:
            proc.stdin.write(b"q\n")
            proc.stdin.flush()
    except OSError:
        pass
    try:
        if proc.stdin:
            proc.stdin.close()
    except OSError:
        pass
    for step in (None, "terminate", "kill"):
        try:
            if step is not None:
                getattr(proc, step)()
            proc.wait(timeout=10 if step is None else 5)
            return proc.returncode
        except subprocess.TimeoutExpired:
            continue
        except OSError:
            return proc.returncode
    return None


# --------------------------------------------------- rtsp-onvif driver ---


class RtspOnvifDriver:
    """Speaks RTSP (stills via ffmpeg), ONVIF events (motion via SOAP 1.2) and, for a camera that turns, ONVIF PTZ."""

    protocol = "rtsp-onvif"
    version = 2
    checkable_features = frozenset({"still", "motion", "position", "pan-tilt", "free-pan-tilt", "take-picture"})
    #: Programs this driver needs on the computer, and what for.
    needs = {"ffmpeg": "to take pictures from cameras"}
    #: _claim_one passes the claimed look's id, so its still can answer it.
    wants_action_id = True
    #: A look takes a while (a move, a still): claim_pass runs it on a thread of its own per device.
    background_actions = True
    #: _claim_one passes who asked for it: the owner's own Try it is held to the registry's range, not the owner's.
    wants_requester = True

    def __init__(self, device: dict, login: dict, settings: dict, report,
                 soap=None, clock=None, sleep=None, server: str = "", token: str = "") -> None:
        self._device = device
        self._login = login
        self._settings = settings
        self._report = report  # report(feature, summary, picture=None)
        self._stop_event = threading.Event()
        # The open motion subscription, so release() can give it back on shutdown.
        self._subscription: tuple | None = None
        self._subscription_lock = threading.Lock()
        self._check_status: dict[str, tuple[bool, str]] = {}
        self._last_motion_at: float = 0.0
        self._subscribed = False
        self._motion_failed = False
        self._ffmpeg_warned = False
        # Pan and tilt (Steer gateway cameras): only for a way that maps a turning feature or the position reading.
        self._soap = soap
        self._clock = clock or time.time
        self._sleep = sleep or self._stop_event.wait
        features = device.get("features", {}) or {}
        definitions = {d.get("name"): d for d in device.get("capabilities", []) or [] if isinstance(d, dict)}
        self._turning: dict[str, dict] = {feature: definitions.get(features[feature], {"name": features[feature]})
                                          for feature in ("pan-tilt", "free-pan-tilt") if feature in features}
        self._reads_position = "position" in features
        # Take a picture (Steer gateway cameras, Requirement 12): any camera that maps it, whether or not it turns.
        self._picture: dict | None = (definitions.get(features["take-picture"], {"name": features["take-picture"]})
                                      if "take-picture" in features else None)
        self._ptz_lock = threading.RLock()
        self._ptz: dict | None = None
        self._clock_offset: float | None = None
        self._position: dict | None = None
        self._sent_position: dict | None = None
        self._sent_at = float("-inf")
        self._own_move_at: float | None = None
        self._last_presets: list[dict] | None = None
        self._hold: dict | None = None
        self._hold_lock = threading.Lock()
        self._quiet_until = 0.0
        self._wake = threading.Event()
        self._clip_recorder = ClipRecorder(
            device_id=device["id"],
            clip_stream_path=str(settings.get("clipStreamPath", "stream2")),
            clip_seconds=int(settings.get("clipSeconds", 10)),
            max_clip_megabytes=int(settings.get("maxClipMegabytes", 10)),
            clip_megabytes_per_day=int(settings.get("clipMegabytesPerDay", 200)),
            address=str(login.get("address", "")),
            username=str(login.get("username", "")),
            password=str(login.get("password", "")),
            stream_port=int(login.get("streamPort", 554)),
            server=server,
            token=token,
            is_steering=lambda: self._hold is not None,
        )

    def update_settings(self, settings: dict) -> None:
        """The device's settings again, from this computer's settings file or the registry: clips follow them at once."""
        self._clip_recorder.configure(
            clip_stream_path=str(settings.get("clipStreamPath", "stream2")),
            clip_seconds=int(settings.get("clipSeconds", 10)),
            max_clip_megabytes=int(settings.get("maxClipMegabytes", 10)),
            clip_megabytes_per_day=int(settings.get("clipMegabytesPerDay", 200)),
        )

    # ------------------------------------------------------------------ login helpers

    def _login_val(self, key: str, default=None):
        return self._login.get(key, default)

    def _stream_url(self) -> str:
        u = str(self._login_val("username", ""))
        p = str(self._login_val("password", ""))
        addr = self._login_val("address", "")
        port = self._login_val("streamPort", 554)
        path = self._login_val("streamPath", "stream1")
        u_enc = urllib.parse.quote(u, safe="")
        p_enc = urllib.parse.quote(p, safe="")
        if u_enc != u:
            SECRETS.add(u_enc)
        if p_enc != p:
            SECRETS.add(p_enc)
        return f"rtsp://{u_enc}:{p_enc}@{addr}:{port}/{path}"

    def _device_url(self) -> str:
        addr = self._login_val("address", "")
        port = self._login_val("eventPort", 80)
        return f"http://{addr}:{port}/onvif/device_service"

    # ------------------------------------------------------------------ still

    def _take_still(self) -> tuple[bytes | None, str]:
        if shutil.which("ffmpeg") is None:
            message = tool_missing_message("ffmpeg")
            if not self._ffmpeg_warned:
                log(message)
                self._ffmpeg_warned = True
            return None, message
        url = self._stream_url()
        with tempfile.TemporaryDirectory() as folder:
            target = os.path.join(folder, "still.jpg")
            try:
                result = subprocess.run(
                    ["ffmpeg", "-rtsp_transport", "tcp", "-i", url,
                     "-frames:v", "1", "-q:v", "3", "-loglevel", "error", "-y", target],
                    capture_output=True, timeout=15)
                if result.returncode != 0:
                    err = redact(result.stderr.decode("utf-8", "replace").strip()[:200])
                    return None, f"ffmpeg failed: {err}"
                if not os.path.exists(target):
                    return None, "ffmpeg produced no output."
                size = os.path.getsize(target)
                with open(target, "rb") as handle:
                    data = handle.read()
                return data, f"Still taken ({size // 1024} KB)."
            except subprocess.TimeoutExpired:
                return None, "Still timed out after 15 seconds."
            except (OSError, subprocess.SubprocessError) as error:
                return None, f"Still failed: {redact(str(error))}"

    # ------------------------------------------------------------------ clock

    def _get_clock_offset(self) -> float:
        try:
            root = _soap_post(self._device_url(), "<tds:GetSystemDateAndTime/>", timeout=10)
            utc = _find_local(root, "UTCDateTime")
            if utc is None:
                return 0.0
            time_el = _find_local(utc, "Time")
            date_el = _find_local(utc, "Date")
            if time_el is None or date_el is None:
                return 0.0
            hour = int(_find_local(time_el, "Hour").text or 0)  # type: ignore[union-attr]
            minute = int(_find_local(time_el, "Minute").text or 0)  # type: ignore[union-attr]
            second = int(_find_local(time_el, "Second").text or 0)  # type: ignore[union-attr]
            year = int(_find_local(date_el, "Year").text or 0)  # type: ignore[union-attr]
            month = int(_find_local(date_el, "Month").text or 1)  # type: ignore[union-attr]
            day = int(_find_local(date_el, "Day").text or 1)  # type: ignore[union-attr]
            ts = calendar.timegm((year, month, day, hour, minute, second, 0, 0, 0))
            return float(ts) - time.time()
        except Exception:  # noqa: BLE001 - clock sync is best-effort
            return 0.0

    # ------------------------------------------------------------------ check / start / stop

    def check(self) -> dict[str, tuple[bool, str]]:
        jpeg, msg = self._take_still()
        self._check_status["still"] = (jpeg is not None, msg)
        if "motion" not in self._check_status:
            self._check_status["motion"] = (False, "Motion listener not started yet.")
        results = dict(self._check_status)
        if self._picture is not None:
            # Taking a picture on request uses the same stream as the still check, so it passes and fails with it.
            results["take-picture"] = (jpeg is not None, "The camera's stream gave a picture." if jpeg is not None else msg)
        self._check_ptz(results)
        return results

    def reach_reason(self, result: str) -> str | None:
        """Why a failed check failed when the cause was not the feature: the login, or reaching the camera."""
        text = result.lower()
        if "refused the login" in text or re.search(r"\bhttp(?: error)? 401\b", text):
            return "login"
        if any(phrase in text for phrase in ("timed out", "connection refused", "no route", "unreachable", "name or service", "connection reset")):
            return "unreachable"
        return None

    def start(self) -> None:
        self._stop_event.clear()
        # A hold lives only in memory, so a restart forgets it: the camera stays where it is (Requirement 7.6).
        threading.Thread(target=self._motion_loop, daemon=True).start()
        threading.Thread(target=self._still_loop, daemon=True).start()
        if self._reads_position:
            threading.Thread(target=self._position_loop, daemon=True).start()

    def stop(self) -> None:
        """Stops the loops. A hold's turn back is cancelled with them, and the camera is not moved."""
        self._stop_event.set()
        self._wake.set()
        self._clip_recorder.stop()

    # ------------------------------------------------------------------ motion

    def _motion_loop(self) -> None:
        delay = 5
        while not self._stop_event.is_set():
            self._motion_step = "starting"
            self._subscribed = False
            try:
                self._run_subscription()
                delay = 5
            except Exception as error:  # noqa: BLE001
                msg = redact(str(error))[:200]
                self._check_status["motion"] = (False, msg)
                self._motion_failed = True
                if self._subscribed:
                    delay = 5  # it was working: a new drop starts the waits again
                if not self._stop_event.is_set():
                    log(f"Motion listener failed while {self._motion_step}: {msg}. Retrying in {delay}s.")
                    self._stop_event.wait(delay)
                    delay = min(delay * 2, 300)

    def _run_subscription(self) -> None:
        self._motion_step = "reading the camera's clock"
        offset = self._get_clock_offset()
        u = str(self._login_val("username", ""))
        p = str(self._login_val("password", ""))

        # GetCapabilities → event service XAddr
        self._motion_step = "finding the event service"
        try:
            root = _soap_post(self._device_url(),
                "<tds:GetCapabilities><tds:Category>Events</tds:Category></tds:GetCapabilities>",
                u, p, offset)
        except urllib.error.HTTPError as error:
            if error.code == 401:
                raise RuntimeError("The camera refused the login.") from error
            raise
        events_el = _find_local(root, "Events")
        event_url = None
        if events_el is not None:
            xaddr = _find_local(events_el, "XAddr")
            if xaddr is not None:
                event_url = xaddr.text
        if not event_url:
            addr = self._login_val("address", "")
            port = self._login_val("eventPort", 80)
            event_url = f"http://{addr}:{port}/onvif/events"

        # CreatePullPointSubscription. A camera holds only a few at once, so ask
        # for a short one: one left behind by a crash or a kill clears quickly.
        self._motion_step = "subscribing to motion events"
        try:
            root = _soap_post(event_url,
                "<tev:CreatePullPointSubscription>"
                f"<tev:InitialTerminationTime>{SUBSCRIPTION_LIFETIME}</tev:InitialTerminationTime>"
                "</tev:CreatePullPointSubscription>",
                u, p, offset)
        except urllib.error.HTTPError as error:
            if error.code == 401:
                raise RuntimeError("The camera refused the login.") from error
            raise
        sub_ref = _find_local(root, "SubscriptionReference")
        sub_url = None
        if sub_ref is not None:
            addr_el = _find_local(sub_ref, "Address")
            if addr_el is not None:
                sub_url = addr_el.text
        if not sub_url:
            raise RuntimeError("No subscription address in CreatePullPointSubscription response.")

        # From here on the camera holds a subscription for us: always give it back,
        # however this ends. A camera may serve only one listener at a time, so one
        # left open blocks every new one until it expires.
        with self._subscription_lock:
            self._subscription = (sub_url, u, p, offset)
        try:
            renew_at = renew_deadline(root)
            self._on_subscribed()
            gap = int(self._settings.get("episodeGapSeconds", 60))
            episodes: dict[str, Episodes] = {}

            while not self._stop_event.is_set():
                if time.time() >= renew_at:
                    self._motion_step = "renewing the subscription"
                    root = _soap_post(sub_url,
                        f"<wsnt:Renew><wsnt:TerminationTime>{SUBSCRIPTION_LIFETIME}</wsnt:TerminationTime></wsnt:Renew>",
                        u, p, offset)
                    renew_at = renew_deadline(root)

                self._motion_step = "waiting for motion events"
                try:
                    root = _soap_post(sub_url,
                        "<tev:PullMessages>"
                        "<tev:Timeout>PT20S</tev:Timeout>"
                        "<tev:MessageLimit>10</tev:MessageLimit>"
                        "</tev:PullMessages>",
                        u, p, offset, timeout=25)
                except urllib.error.HTTPError as error:
                    if error.code == 401:
                        raise RuntimeError("The camera refused the login.") from error
                    raise

                for message in parse_event_messages(root):
                    record_event(self._device.get("id", ""), message)
                    for name, value in detections(message):
                        # Each kind of detection has its own visits, so a motion
                        # visit doesn't hide a person or an animal arriving in it.
                        tracker = episodes.setdefault(name, Episodes(gap))
                        if tracker.report(value) == "start":
                            self._on_detection_start(name, message)

                for tracker in episodes.values():
                    tracker.check_timeout()
        finally:
            self.release(timeout=10)

    def _on_subscribed(self) -> None:
        self._check_status["motion"] = (True, "Event subscription is open.")
        self._subscribed = True
        if self._motion_failed:
            self._motion_failed = False
            log("Motion listener is back.")

    def release(self, timeout: int = 5) -> None:
        """Give back the open motion subscription, if any. Safe to call twice or from another thread."""
        with self._subscription_lock:
            held, self._subscription = self._subscription, None
        if held is None:
            return
        sub_url, u, p, offset = held
        try:
            _soap_post(sub_url, "<wsnt:Unsubscribe/>", u, p, offset, timeout=timeout)
        except Exception:  # noqa: BLE001 - best effort; a short lifetime covers a miss
            pass

    def _on_detection_start(self, name: str, message: dict) -> None:
        if self._clock() < self._quiet_until:
            # The camera's own turn sets off its motion detection: kept in the event log (record_event), not reported.
            return
        detected_at = time.time()
        self._last_motion_at = detected_at
        # The clip starts at once, before the still is taken and the Observation sent (Requirement 1.1), and only from a
        # camera whose still check has passed (Requirement 8.2). It is linked to the Observation once that is sent.
        linked = self._clip_recorder.detection(None, detected_at) if self._check_status.get("still", (False, ""))[0] else None
        position = self._still_details()
        jpeg, _ = self._take_still()
        summary = detection_summary(message, name)
        if jpeg is None:
            summary += " The picture didn't come."
        details = {"detection": name, "topic": message["topic"], "source": message["source"], "data": message["data"], **position}
        self._report("motion", summary, jpeg, details,
                     on_sent=lambda obs_id: self._clip_recorder.link(linked, obs_id, time.time() - detected_at))

    # ------------------------------------------------------------------ routine stills

    def _still_loop(self) -> None:
        still_minutes = int(self._settings.get("stillMinutes", 30))
        interval = still_minutes * 60
        # The first still is due at once, so a camera just plugged in shows a picture as soon as its still check passes
        # (Steer gateway cameras, Requirement 12.5); after that, one every interval.
        last_still_at = time.time() - interval
        sent_one = False
        while not self._stop_event.is_set():
            self._stop_event.wait(60 if sent_one else 10)
            now = time.time()
            if not routine_still_due(now, last_still_at, self._last_motion_at, interval):
                continue
            # Only send routine stills while the still check is passing. A check that has not passed yet does not push
            # the first still a whole interval back; a failing one waits an interval before the next try.
            passing = self._check_status.get("still")
            if passing is None:
                continue
            if not passing[0]:
                last_still_at = now
                continue
            position = self._still_details()
            jpeg, _ = self._take_still()
            if jpeg is not None:
                if position:
                    self._report("still", "A routine still.", jpeg, position)
                else:
                    self._report("still", "A routine still.", jpeg)
                sent_one = True
            last_still_at = now

    # ------------------------------------------------------------------ pan and tilt (Steer gateway cameras)
    #
    # Only for a device whose registry way maps a turning feature (`pan-tilt`, `free-pan-tilt`) and `position`.
    # The camera is moved only to run a claimed look and to turn it back after the look's hold; checks, position
    # reads and stills never move it, a restart never moves it, and no call that writes a preset, a home position
    # or the camera's patrol, nor a continuous or relative move, is in this program.

    @property
    def has_controls(self) -> bool:
        """A camera is claimed for when it takes pictures on request, or when it turns and its position can be read back."""
        return self._picture is not None or (bool(self._turning) and self._reads_position)

    def update_device(self, device: dict) -> None:
        """The device list was read again: keep its views and the owner's ranges current, nothing else."""
        if device.get("id") == self._device.get("id"):
            self._device = {**self._device, "views": device.get("views", []), "ranges": device.get("ranges", [])}

    def _ptz_setting(self, name: str, default: float) -> float:
        try:
            return float(self._settings.get(name, default))
        except (TypeError, ValueError):
            return float(default)

    def _tolerance(self) -> float:
        for definition in self._turning.values():
            tolerance = ((definition.get("action") or {}).get("expect") or {}).get("tolerance")
            if isinstance(tolerance, (int, float)) and not isinstance(tolerance, bool) and tolerance >= 0:
                return float(tolerance)
        return 0.0

    def _far(self, a: dict | None, b: dict | None) -> bool:
        """Two positions differ by more than the registry's tolerance (an unknown one is never far)."""
        if a is None or b is None:
            return False
        tolerance = self._tolerance() + 1e-9
        return abs(a["pan"] - b["pan"]) > tolerance or abs(a["tilt"] - b["tilt"]) > tolerance

    def _soap_call(self, url: str, body: str, timeout: int = 10) -> ET.Element:
        if self._clock_offset is None:
            self._clock_offset = self._get_clock_offset()
        post = self._soap or _soap_post
        return post(url, body, str(self._login_val("username", "")), str(self._login_val("password", "")),
                    self._clock_offset, timeout=timeout)

    def _discover(self, fresh: bool = False) -> dict:
        """The PTZ service, the profile that turns, and its absolute generic space; read once and kept."""
        with self._ptz_lock:
            if self._ptz is not None and not fresh:
                return self._ptz
            root = self._soap_call(self._device_url(), "<tds:GetCapabilities><tds:Category>All</tds:Category></tds:GetCapabilities>")
            ptz_el, media_el = _find_local(root, "PTZ"), _find_local(root, "Media")
            ptz_url = _find_local(ptz_el, "XAddr") if ptz_el is not None else None
            media_url = _find_local(media_el, "XAddr") if media_el is not None else None
            if ptz_url is None or not (ptz_url.text or "").strip():
                raise PtzUnavailable("this camera reports no pan or tilt")
            ptz = (ptz_url.text or "").strip()
            media = (media_url.text or "").strip() if media_url is not None and media_url.text else self._device_url()
            profiles = self._soap_call(media, "<trt:GetProfiles/>")
            token, node = None, None
            for profile in _all_local(profiles, "Profiles"):
                config = next((el for el in profile.iter() if _local(el) == "PTZConfiguration"), None)
                if config is not None and profile.get("token"):
                    token = profile.get("token")
                    node_el = _find_local(config, "NodeToken")
                    node = (node_el.text or "").strip() if node_el is not None else None
                    break
            if token is None:
                raise PtzUnavailable("this camera has no profile that pans or tilts")
            space = None
            nodes = self._soap_call(ptz, "<tptz:GetNodes/>")
            for each in _all_local(nodes, "PTZNode"):
                if node and each.get("token") not in (None, node):
                    continue
                for absolute in _all_local(each, "AbsolutePanTiltPositionSpace"):
                    uri = _find_local(absolute, "URI")
                    if uri is not None and (uri.text or "").strip() == GENERIC_PAN_TILT_SPACE:
                        space = {"pan": _range_of(absolute, "XRange"), "tilt": _range_of(absolute, "YRange")}
                        break
                if space is not None:
                    break
            self._ptz = {"url": ptz, "profile": token, "space": space}
            return self._ptz

    def _status(self) -> tuple[dict | None, bool]:
        """Where the camera points ({pan, tilt}, or None when it does not say), and whether it is still moving."""
        with self._ptz_lock:
            ptz = self._discover()
            root = self._soap_call(ptz["url"], f"<tptz:GetStatus><tptz:ProfileToken>{_xml(ptz['profile'])}</tptz:ProfileToken></tptz:GetStatus>")
        position_el = _find_local(root, "Position")
        pan_tilt = _find_local(position_el, "PanTilt") if position_el is not None else None
        position = None
        if pan_tilt is not None:
            try:
                position = {"pan": round(float(pan_tilt.get("x")), 6), "tilt": round(float(pan_tilt.get("y")), 6)}
                if not all(math.isfinite(value) for value in position.values()):
                    position = None
            except (TypeError, ValueError):
                position = None
        move = _find_local(root, "MoveStatus")
        moving_el = _find_local(move, "PanTilt") if move is not None else None
        moving = moving_el is not None and (moving_el.text or "").strip().upper() == "MOVING"
        return position, moving

    def _read_position(self) -> dict | None:
        position, _moving = self._status()
        return position

    def _read_presets(self) -> list[dict]:
        """The camera's own presets: its token, its name, and its position when it gives one. Never written."""
        with self._ptz_lock:
            ptz = self._discover()
            root = self._soap_call(ptz["url"], f"<tptz:GetPresets><tptz:ProfileToken>{_xml(ptz['profile'])}</tptz:ProfileToken></tptz:GetPresets>")
        presets = []
        for preset in _all_local(root, "Preset"):
            token = preset.get("token")
            if not token or len(token) > 64:
                continue
            name_el = _find_local(preset, "Name")
            spot = _find_local(preset, "PTZPosition")
            pan_tilt = _find_local(spot, "PanTilt") if spot is not None else None
            pan = tilt = None
            if pan_tilt is not None:
                try:
                    pan, tilt = round(float(pan_tilt.get("x")), 6), round(float(pan_tilt.get("y")), 6)
                except (TypeError, ValueError):
                    pan = tilt = None
                if pan is not None and not (math.isfinite(pan) and math.isfinite(tilt) and -1 <= pan <= 1 and -1 <= tilt <= 1):
                    pan = tilt = None
            presets.append({"token": token, "name": ((name_el.text or "") if name_el is not None else "")[:80], "pan": pan, "tilt": tilt})
        return presets[:16]

    def presets_report(self) -> list[dict] | None:
        """The presets read with the last check, for post_checks to send; None for a camera that does not turn to views."""
        return self._last_presets if "pan-tilt" in self._turning else None

    def _absolute_move(self, position: dict) -> None:
        ptz = self._discover()
        self._soap_call(ptz["url"],
                        f"<tptz:AbsoluteMove><tptz:ProfileToken>{_xml(ptz['profile'])}</tptz:ProfileToken>"
                        f"<tptz:Position><tt:PanTilt x=\"{position['pan']}\" y=\"{position['tilt']}\" space=\"{GENERIC_PAN_TILT_SPACE}\"/>"
                        "</tptz:Position></tptz:AbsoluteMove>")

    def _goto_preset(self, token: str) -> None:
        ptz = self._discover()
        self._soap_call(ptz["url"],
                        f"<tptz:GotoPreset><tptz:ProfileToken>{_xml(ptz['profile'])}</tptz:ProfileToken>"
                        f"<tptz:PresetToken>{_xml(token)}</tptz:PresetToken></tptz:GotoPreset>")

    def _wait_until_stopped(self, target: dict | None = None) -> None:
        """Until the camera has got where it was sent, or stopped on the way, or moveSeconds pass.

        Some cameras (the Tapo C200 and C520WS) say IDLE while they are still turning, so "not moving" alone is not
        trusted when the camera reports its position: it has arrived when it is within the tolerance of the target, and
        stopped when two reads in a row agree after it moved. One that never starts moving is waited for only
        MOVE_START_SECONDS. A camera that reports no position is waited for by its move status alone.
        """
        start = self._clock()
        deadline = start + self._ptz_setting("moveSeconds", 15)
        last: dict | None = None
        moved = False
        still = 0
        while self._clock() < deadline and not self._stop_event.is_set():
            self._sleep(MOVE_POLL_SECONDS)
            if self._stop_event.is_set():
                return  # stopping: the read after the move says where it got to
            try:
                position, moving = self._status()
            except Exception:  # noqa: BLE001 - the read after the move says what came of it
                return
            if position is None:
                if not moving:
                    return
                continue
            if target is not None and not self._far(position, target):
                return
            if last is not None and _distance(position, last) > MOVE_STILL_DISTANCE:
                moved, still = True, 0
            elif last is not None:
                still += 1
            last = position
            if moving:
                continue
            if moved and still >= 2:
                return
            if not moved and target is None and still >= 2:
                return
            if not moved and self._clock() - start >= MOVE_START_SECONDS:
                return

    def _moving_now(self) -> None:
        """Motion detections are kept in the event log and not reported while the Gateway turns the camera."""
        self._quiet_until = float("inf")

    def _settling(self) -> None:
        self._quiet_until = self._clock() + self._ptz_setting("settleSeconds", 5)

    def _check_ptz(self, results: dict[str, tuple[bool, str]]) -> None:
        mapped = (["position"] if self._reads_position else []) + list(self._turning)
        if not mapped:
            return
        try:
            ptz = self._discover(fresh=True)
            position = self._read_position()
            if self._reads_position:
                results["position"] = (True, self._position_words(position)) if position is not None else (
                    False, "the camera does not report where it points")
            for feature in self._turning:
                results[feature] = (True, "The camera can make an absolute move in its generic pan and tilt space. No move was sent to find out.") \
                    if ptz["space"] is not None else (False, "this camera offers no absolute move in a generic pan and tilt space")
            if "pan-tilt" in self._turning:
                try:
                    self._last_presets = self._read_presets()
                except Exception as error:  # noqa: BLE001 - presets are optional: views saved from stills still work
                    log(f"Couldn't read a camera's presets: {redact(str(error))[:200]}")
                    self._last_presets = None
        except PtzUnavailable as error:
            for feature in mapped:
                results[feature] = (False, str(error))
        except urllib.error.HTTPError as error:
            said = "The camera refused the login." if error.code == 401 else f"The camera's control answered HTTP {error.code}."
            for feature in mapped:
                results[feature] = (False, said)
        except Exception as error:  # noqa: BLE001 - a check never stops the gateway
            for feature in mapped:
                results[feature] = (False, redact(str(error))[:200])

    # ------------------------------------------------------------------ where it points

    def _view_at(self, position: dict | None) -> str | None:
        """The name of the owner's saved view this position is, when it is within the tolerance of one. Words only."""
        if position is None:
            return None
        for view in self._device.get("views") or []:
            try:
                if not self._far(position, {"pan": float(view["pan"]), "tilt": float(view["tilt"])}):
                    return str(view["name"])[:40]
            except (KeyError, TypeError, ValueError):
                continue
        return None

    def _position_words(self, position: dict | None) -> str:
        if position is None:
            return "Where it points could not be read."
        view = self._view_at(position)
        if view is not None:
            return f"Pointing at {view}."
        return f"Pointing at pan {position['pan']:.2f}, tilt {position['tilt']:.2f}, not at a saved view."

    def _send_position(self, position: dict, extra: str = "", details: dict | None = None) -> None:
        summary = self._position_words(position) + (f" {extra}" if extra else "")
        self._report("position", summary, None, details or {}, dict(position))
        self._sent_position, self._sent_at = dict(position), self._clock()

    def _still_details(self) -> dict:
        """A still's details: the position read just before it was taken, for a camera whose position is read."""
        if not self._reads_position:
            return {}
        try:
            position = self._read_position()
        except Exception:  # noqa: BLE001 - a still is sent without its position rather than not at all
            return {}
        return {} if position is None else {"position": position}

    def position_step(self) -> None:
        """One read of where the camera points: report a change or a routine reading, and look after a hold."""
        with self._ptz_lock:
            position = self._read_position()
            if position is None:
                return
            now = self._clock()
            with self._hold_lock:
                hold = self._hold
            if hold is not None:
                if self._far(position, hold["leftAt"]):
                    # Something else is steering it (its patrol, tracking, the maker's app): the hold ends, no turn back.
                    self._end_hold()
                    self._position, self._own_move_at = position, now
                    self._send_position(position, f"Moved on its own while holding after {hold.get('label', 'a look')}, so it was not turned back.",
                                        {"movedBy": "itself"})
                    return
                if now >= hold["until"]:
                    self._turn_back(hold)
                    return
            last, self._position = self._position, position
            if last is not None and self._far(position, last):
                self._own_move_at = now
                self._send_position(position, "Moved on its own.", {"movedBy": "itself"})
            elif self._sent_position is None or self._far(position, self._sent_position) \
                    or now - self._sent_at >= self._ptz_setting("routinePositionMinutes", 120) * 60:
                self._send_position(position)

    def _position_loop(self) -> None:
        failing = False
        while not self._stop_event.is_set():
            try:
                self.position_step()
                if failing:
                    log("Reading where a camera points works again.")
                failing = False
            except Exception as error:  # noqa: BLE001 - one bad read never stops the loop
                if not failing:
                    log(f"Couldn't read where a camera points: {redact(str(error))[:200]}")
                failing = True
            wait = HOLD_POLL_SECONDS if self._hold is not None else self._ptz_setting("positionSeconds", 60)
            self._wake.wait(wait)
            self._wake.clear()

    # ------------------------------------------------------------------ a look and its hold

    def _start_hold(self, hold: dict) -> None:
        """Holds in memory only: nothing on disk, so a restart can never turn the camera back."""
        with self._hold_lock:
            self._hold = hold
        self._wake.set()

    def _end_hold(self) -> None:
        with self._hold_lock:
            self._hold = None

    def _turn_back(self, hold: dict) -> None:
        """At the end of a hold: one move back to where the camera was before the look, then where it now points."""
        label = hold.get("label", "a look")
        details: dict = {"returnedAfter": hold.get("actionId"), "movedBy": "gateway"}
        self._end_hold()
        self._moving_now()
        try:
            self._absolute_move(hold["returnTo"])
            self._wait_until_stopped(hold["returnTo"])
            position = self._read_position()
        except Exception as error:  # noqa: BLE001 - said once, and never tried again
            self._settling()
            reason = redact(str(error))[:200]
            log(f"Couldn't turn a camera back after {label}: {reason}")
            position = None
            try:
                position = self._read_position()
            except Exception:  # noqa: BLE001
                position = None
            if position is not None:
                self._position = position
                self._send_position(position, f"Couldn't turn back after {label}: {reason}", {**details, "error": reason})
            return
        self._settling()
        if position is None:
            log(f"Turned a camera back after {label}, but where it points could not be read.")
            return
        self._position = position
        back = not self._far(position, hold["returnTo"])
        self._send_position(position, f"Turned back after {label}." if back else f"Turned back after {label}, but it did not get there.",
                            details if back else {**details, "error": "it did not get back to where it was"})

    def _control_for(self, command: dict) -> tuple[str, dict] | tuple[None, None]:
        picture = self._picture
        if picture is not None and command.get("action") == (picture.get("action") or {}).get("do"):
            return "take-picture", picture
        if not self._reads_position:
            return None, None  # a camera whose position can't be read is never turned
        for feature, definition in self._turning.items():
            if (definition.get("action") or {}).get("do") == command.get("action"):
                return feature, definition
        return None, None

    def _refusal(self, command: dict, feature: str, definition: dict, requested_by: str | None = None) -> str | None:
        """Why a claimed command is not one this camera may run, or None. Nothing is moved before this says None."""
        entry = definition.get("action") or {}
        settings = entry.get("settings") or {}
        if not isinstance(settings, dict):
            return "that is not a command the registry maps to this camera"
        views = [name for name, spec in settings.items() if isinstance(spec, dict) and spec.get("type") == "view"]
        required = {"action", *settings} | ({"pan", "tilt"} if views else set())
        allowed = required | ({"preset"} if views else set())
        if not required <= set(command) <= allowed:
            return "that is not a command the registry maps to this camera"
        for name, spec in settings.items():
            value = command[name]
            if spec.get("type") == "view":
                if not isinstance(value, str) or not 1 <= len(value.strip()) <= 40:
                    return "that is not a command the registry maps to this camera"
            elif spec.get("type") == "number":
                if not _is_number(value) or not spec.get("min", float("-inf")) <= value <= spec.get("max", float("inf")):
                    return f"{name} is outside what the registry allows"
            elif value not in (spec.get("choices") or []):
                return "that is not a command the registry maps to this camera"
        if "preset" in command and (not isinstance(command["preset"], str) or not 1 <= len(command["preset"]) <= 64):
            return "that is not a command the registry maps to this camera"
        space = (self._ptz or {}).get("space") or {"pan": (-1.0, 1.0), "tilt": (-1.0, 1.0)}
        for axis in ("pan", "tilt"):
            low, high = space.get(axis) or (-1.0, 1.0)
            if not _is_number(command[axis]) or not max(-1.0, low) <= command[axis] <= min(1.0, high):
                return f"{axis} is outside what the camera can turn to"
        capability = definition.get("name")
        for name, spec in settings.items():
            # The owner's range limits Mates; the owner's own Try it is held to the registry's range above (Requirement 12.6).
            if spec.get("type") == "number" and spec.get("ownerRange") is True and requested_by != "owner":
                bounds = next((r for r in self._device.get("ranges") or []
                               if r.get("capability") == capability and r.get("setting") == name), None)
                if bounds is None:
                    continue  # No range saved: the registry's range, checked above, is the whole limit (Requirement 4.5).
                if not bounds.get("smallest") <= command[name] <= bounds.get("largest"):
                    return f"{name} must be from {bounds.get('smallest')} to {bounds.get('largest')} here, the range the owner allows"
        return None

    def _take_picture(self, command: dict, definition: dict, action_id: str | None) -> dict:
        """One still on request: where it points when that can be read, the picture answering the action. No move."""
        settings = (definition.get("action") or {}).get("settings") or {}
        if set(command) != {"action", *settings}:
            return _result("not_sent", "failed", "The gateway refused it: that is not a command the registry maps to this camera.")
        details = self._still_details()
        jpeg, said = self._take_still()
        if jpeg is None:
            return _result("sent", "inconclusive", f"The picture didn't come: {redact(str(said))[:160]}")
        self._report("still", "A picture, taken when asked.", jpeg, details, answers_action=action_id)
        words = "Took a picture."
        if "position" in details:
            words += f" {self._position_words(details['position'])}"
        return _result("sent", "inconclusive", words)

    def run_action(self, command: dict, action_id: str | None = None, requested_by: str | None = None) -> dict:
        """Run one claimed action: a picture, or a look (read, one move, wait, read, a still, then hold). Says how far
        it got; never the outcome."""
        feature, definition = self._control_for(command)
        if definition is None:
            return _result("not_sent", "failed", "The gateway refused it: that is not a command the registry maps to this camera.")
        if feature == "take-picture":
            return self._take_picture(command, definition, action_id)
        try:
            self._discover()
        except PtzUnavailable as error:
            return _result("not_sent", "failed", f"The gateway refused it: {error}. Nothing was sent.")
        except Exception as error:  # noqa: BLE001
            return _result("not_sent", "failed", f"Couldn't reach the camera's control: {redact(str(error))[:200]}. Nothing was sent.")
        refusal = self._refusal(command, feature, definition, requested_by)
        if refusal is not None:
            return _result("not_sent", "failed", f"The gateway refused it: {refusal}. Nothing was sent.")
        wanted = {"pan": round(float(command["pan"]), 6), "tilt": round(float(command["tilt"]), 6)}
        label = _look_label(definition, command)
        seconds = command.get("seconds")
        hold_seconds = float(seconds) if _is_number(seconds) else 30.0
        longest = self._ptz_setting("holdSeconds", 120)
        clamped = hold_seconds > longest
        hold_seconds = min(hold_seconds, longest)
        capability = self._device.get("features", {}).get("position", "")
        with self._ptz_lock:
            try:
                before = self._read_position()
                if "preset" in command and command["preset"] not in {p["token"] for p in self._read_presets()}:
                    return _result("not_sent", "failed", "The gateway refused it: the camera no longer has that preset. Nothing was sent.")
            except urllib.error.HTTPError as error:
                return _result("not_sent", "failed", f"The camera refused to say where it points (HTTP {error.code}). Nothing was sent.")
            except Exception as error:  # noqa: BLE001
                return _result("not_sent", "failed", f"Couldn't reach the camera's control: {redact(str(error))[:200]}. Nothing was sent.")
            with self._hold_lock:
                holding = self._hold
            # A look while still holding keeps the first look's way back, unless the camera has moved since.
            return_to = holding["returnTo"] if holding is not None and before is not None and not self._far(before, holding["leftAt"]) else before
            self._moving_now()
            try:
                if "preset" in command:
                    self._goto_preset(command["preset"])
                else:
                    self._absolute_move(wanted)
            except urllib.error.HTTPError as error:
                self._settling()
                return _result("not_sent", "failed", f"The camera refused the move: HTTP {error.code}{_fault_words(error)}.")
            except Exception as error:  # noqa: BLE001 - it may have arrived: never sent again
                self._settling()
                # Where it points is not known now, so an earlier look's hold cannot judge it or turn it back.
                self._end_hold()
                return _result("uncertain", "inconclusive",
                               f"The camera did not answer after the move was sent ({redact(str(error))[:120]}), so the gateway cannot say whether it turned.")
            self._wait_until_stopped(wanted)
            try:
                after = self._read_position()
            except Exception:  # noqa: BLE001
                after = None
            self._settling()
            if after is not None:
                self._position = after
            # The hold is set before the lock is let go, so the position loop never judges the new position against an
            # earlier look's hold (Requirement 7.3). Without a position read before the move, nothing can be turned
            # back to, and an earlier hold ends with it.
            if return_to is not None:
                self._start_hold({"returnTo": return_to, "leftAt": after if after is not None else wanted,
                                  "until": self._clock() + hold_seconds, "actionId": action_id, "label": label})
            else:
                self._end_hold()
            jpeg, said = self._take_still()
        if jpeg is not None and "still" in self._device.get("features", {}):
            details = {} if after is None else {"position": after}
            self._report("still", f"{label[:1].upper()}{label[1:]}: the view after turning.", jpeg, details, answers_action=action_id)
        if after is not None:
            self._send_position(after, "", {"forAction": action_id, "movedBy": "gateway"})
        words = [f"Turned for {label}."]
        if after is None:
            words.append("Where it points afterwards could not be read.")
        else:
            words.append(self._position_words(after))
        if jpeg is None:
            words.append("The picture didn't come.")
        if clamped:
            words.append(f"It holds {int(hold_seconds)} seconds, the longest this camera may hold.")
        if return_to is None:
            words.append("Where it pointed before could not be read, so it will not be turned back.")
        evidence = None
        if after is not None and capability:
            evidence = {"capability": capability, "value": after, "wanted": wanted, "at": iso_now(),
                        **({"before": before} if before is not None else {})}
        return _result("sent", "inconclusive", " ".join(words), evidence)


# -------------------------------------------------- pan and tilt helpers ---

#: ONVIF's generic absolute pan and tilt space: -1 to 1 on each axis.
GENERIC_PAN_TILT_SPACE = "http://www.onvif.org/ver10/tptz/PanTiltSpaces/PositionGenericSpace"
#: How often a moving camera is asked whether it has stopped.
MOVE_POLL_SECONDS = 0.5
# How far apart two position reads are before the camera counts as moving between them (generic units).
MOVE_STILL_DISTANCE = 0.005
# How long a camera that has not started moving is waited for before its move counts as not happening.
MOVE_START_SECONDS = 4.0


def _distance(a: dict, b: dict) -> float:
    """The larger of the pan and tilt differences between two positions."""
    return max(abs(a["pan"] - b["pan"]), abs(a["tilt"] - b["tilt"]))
#: How often a holding camera's position is read, to see an own move and the end of the hold.
HOLD_POLL_SECONDS = 5


class PtzUnavailable(Exception):
    """The camera does not offer what turning needs; its words are the check's result."""


def _all_local(root: ET.Element | None, tag: str) -> list[ET.Element]:
    return [] if root is None else [el for el in root.iter() if _local(el) == tag]


def _range_of(space: ET.Element, tag: str) -> tuple[float, float]:
    """An axis's Min and Max in a PTZ space, or -1 to 1 when the camera does not say."""
    axis = _find_local(space, tag)
    try:
        low, high = _find_local(axis, "Min"), _find_local(axis, "Max")  # type: ignore[arg-type]
        return float(low.text), float(high.text)  # type: ignore[union-attr, arg-type]
    except (AttributeError, TypeError, ValueError):
        return -1.0, 1.0


def _xml(text: str) -> str:
    """A token or name the camera gave, safe inside an element."""
    return str(text).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;")


def _is_number(value: object) -> bool:
    return isinstance(value, (int, float)) and not isinstance(value, bool)


def _fault_words(error: urllib.error.HTTPError) -> str:
    """The reason in a refused call's SOAP fault, short and redacted, or nothing."""
    try:
        body = error.read().decode("utf-8", "replace")
        text = _find_local(ET.fromstring(body), "Text")
    except Exception:  # noqa: BLE001 - a fault with no readable reason is still a refusal
        return ""
    finally:
        error.close()
    words = (text.text or "").strip() if text is not None else ""
    return f" ({redact(words)[:120]})" if words else ""


def _look_label(definition: dict, command: dict) -> str:
    """The action's label with its settings filled from the command, as Animates names it."""
    entry = definition.get("action") or {}
    label = str(entry.get("label") or definition.get("summary") or "a look")
    return re.sub(r"\{(\w+)\}", lambda m: str(command.get(m.group(1), m.group(0))), label)


def routine_still_due(now: float, last_still_at: float, last_motion_at: float, interval: float) -> bool:
    """A routine still is due once the interval has passed since the last picture of either kind.

    Counting from the last motion itself, not from when the loop noticed it, so motion
    seconds before a check doesn't push the still a whole interval later.
    """
    return now >= max(last_still_at, last_motion_at) + interval


# ------------------------------------------------------ tuya-cloud driver ---

#: The address Tuya's cloud answers on, for each data center the registry offers.
TUYA_BASES = {
    "us": "https://openapi.tuyaus.com",
    "eu": "https://openapi.tuyaeu.com",
    "cn": "https://openapi.tuyacn.com",
    "in": "https://openapi.tuyain.com",
    "sg": "https://openapi-sg.iotbing.com",
}
#: Tuya's answers that mean the cloud project's service ended, or the login was refused.
TUYA_ENDED_CODES = {28841002, 28841105, 28841107}
TUYA_LOGIN_CODES = {1004, 1005}
TUYA_TOKEN_CODES = {1010, 1011}
#: How long after the command a lock may take to show its unlock in the Event_Log.
UNLOCK_WAIT_SECONDS = 15
UNLOCK_POLL_SECONDS = 3
#: How far Tuya's event times may run behind the gateway's clock and still count as after the command.
CLOCK_SLACK_MS = 5000
TOKEN_RENEW_MARGIN_SECONDS = 300
#: Event_Log pages read per request, and how far back before the Read_Point each pass reads again.
LOG_PAGES = 5
EVENT_OVERLAP_MS = 300000
#: How far back the report log is read for a State's own report time.
#: shortcut: a State last reported longer ago than this has its time unknown; widen it if a sleepy device needs it.
STATE_LOOKBACK_MS = 24 * 3600 * 1000
EVENT_NARROWINGS = 6

MSG_LOGIN_REFUSED = "The Tuya login was refused. Check the Access ID, Access secret and data center, then run login again."
MSG_ENDED = ("Your Tuya cloud project's service has ended or been suspended. Renew it in the Tuya developer "
             "console (the free trial must be renewed every few months).")
MSG_TOKEN = "Tuya would not accept its sign-in token, even after signing in again. Trying again soon."
MSG_NETWORK = "Couldn't reach Tuya's cloud. Trying again soon."
MSG_OFFLINE = "The device is offline in Tuya."
MSG_ASLEEP = "did not reach the lock, which may be asleep"


#: What a TuyaError says about a failed check: the login was refused, or Tuya or the device could not be reached.
TUYA_REACH_REASONS = {"login": "login", "network": "unreachable", "ended": "unreachable", "offline": "unreachable"}


class TuyaError(Exception):
    """Something Tuya's cloud said or didn't. The message never holds the login."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


def tuya_sign(secret: str, client_id: str, token: str, t: str, nonce: str,
              method: str, path_with_query: str, body: bytes = b"") -> str:
    """Tuya's request signature: HMAC-SHA256 over client id, token, time, nonce and the request."""
    string_to_sign = f"{method}\n{hashlib.sha256(body).hexdigest()}\n\n{path_with_query}"
    message = client_id + token + t + nonce + string_to_sign
    return hmac.new(secret.encode(), message.encode(), hashlib.sha256).hexdigest().upper()


def tuya_path(path: str, query: dict | None = None) -> str:
    """The path as it is both signed and sent: query parameters sorted by name, or Tuya answers 1004."""
    if not query:
        return path
    return path + "?" + urllib.parse.urlencode(sorted(query.items()), quote_via=urllib.parse.quote, safe=",")


def _tuya_http(method: str, url: str, headers: dict, body: bytes | None, timeout: int = 20) -> tuple:
    request = urllib.request.Request(url, data=body, method=method, headers=headers)
    try:
        with urllib.request.urlopen(request, timeout=timeout) as response:
            return response.status, json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as error:
        try:
            return error.code, json.loads(error.read().decode("utf-8"))
        except ValueError:
            return error.code, {}
    except (urllib.error.URLError, OSError, ValueError) as error:
        raise OSError("no answer") from error


class TuyaClient:
    """Signs in to one Tuya cloud project and makes its signed requests. Standard library only."""

    def __init__(self, login: dict, http=None, clock=None):
        self._login = login
        self._http = http or _tuya_http
        self._clock = clock or time.time
        self._lock = threading.Lock()
        self._token = ""
        self._expires = 0.0

    def _base(self) -> str:
        base = TUYA_BASES.get(str(self._login.get("dataCenter", "us")))
        if base is None:
            raise TuyaError("login", "The Tuya data center in the login is not one this gateway knows. Run login again.")
        return base

    def request(self, method: str, path: str, query: dict | None = None, body: object | None = None,
                _again: bool = True) -> object:
        """One signed request; returns Tuya's result. Signs in first, and again if the token went stale."""
        signed_in = path.startswith("/v1.0/token")
        token = "" if signed_in else self._access_token()
        data = b"" if body is None else json.dumps(body, separators=(",", ":")).encode("utf-8")
        target = tuya_path(path, query)
        t = str(int(self._clock() * 1000))
        nonce = os.urandom(8).hex()
        client_id = str(self._login.get("accessId", ""))
        headers = {
            "client_id": client_id, "t": t, "nonce": nonce, "sign_method": "HMAC-SHA256",
            "sign": tuya_sign(str(self._login.get("accessSecret", "")), client_id, token, t, nonce, method, target, data),
            "content-type": "application/json", "user-agent": f"animates-gateway/{VERSION}",
        }
        if token:
            headers["access_token"] = token
        try:
            _status, answer = self._http(method, self._base() + target, headers, data or None)
        except OSError:
            raise TuyaError("network", MSG_NETWORK) from None
        answer = answer if isinstance(answer, dict) else {}
        if answer.get("success") is True:
            return answer.get("result")
        code = answer.get("code")
        if code in TUYA_TOKEN_CODES and _again and not signed_in:
            self._token = ""
            return self.request(method, path, query, body, _again=False)
        raise self._failure(code, str(answer.get("msg") or "no reason given"), signed_in)

    def _failure(self, code: object, reason: str, signed_in: bool) -> TuyaError:
        if code in TUYA_TOKEN_CODES:
            return TuyaError("refused", MSG_TOKEN)  # a stale token, not an ended project, whatever its reason says
        if code in TUYA_ENDED_CODES or "expire" in reason.lower() or "suspend" in reason.lower():
            return TuyaError("ended", MSG_ENDED)
        if signed_in or code in TUYA_LOGIN_CODES:
            return TuyaError("login", MSG_LOGIN_REFUSED)
        return TuyaError("refused", f"Tuya refused: {reason}"[:300])

    def _access_token(self) -> str:
        with self._lock:
            if self._token and self._clock() < self._expires - TOKEN_RENEW_MARGIN_SECONDS:
                return self._token
            result = self.request("GET", "/v1.0/token", {"grant_type": 1})
            if not isinstance(result, dict) or not result.get("access_token"):
                raise TuyaError("login", MSG_LOGIN_REFUSED)
            self._token = str(result["access_token"])
            SECRETS.add(self._token)
            self._expires = self._clock() + float(result.get("expire_time", 7200))
            return self._token


def parse_spec(result: object) -> dict[str, dict[str, dict]]:
    """A device's own capability list: {"status": {code: info}, "functions": {code: info}}.

    Each info holds its type and, where Tuya gives them, scale, unit, range, min and max.
    """
    parsed: dict[str, dict[str, dict]] = {"status": {}, "functions": {}}
    if not isinstance(result, dict):
        return parsed
    for group in ("status", "functions"):
        for entry in result.get(group) or []:
            if not isinstance(entry, dict) or not isinstance(entry.get("code"), str):
                continue
            try:
                values = json.loads(entry.get("values") or "{}")
            except ValueError:
                values = {}
            info = {"type": entry.get("type", "")}
            info.update(values if isinstance(values, dict) else {})
            parsed[group][entry["code"]] = info
    return parsed


def scaled(value: object, info: dict) -> tuple[object, str | None]:
    """A reported value converted by its scale (256 at scale 1 is 25.6), with its unit."""
    unit = info.get("unit") or None
    scale = info.get("scale", 0)
    if isinstance(value, (int, float)) and not isinstance(value, bool) and isinstance(scale, int) and scale > 0:
        return round(value / (10 ** scale), scale), unit
    return value, unit


def value_offered(info: dict, value: object) -> bool:
    """Whether a device's own list accepts this value for a command."""
    kind = info.get("type")
    if kind == "Boolean":
        return isinstance(value, bool)
    if kind == "Enum":
        return value in (info.get("range") or [])
    if kind == "Integer":
        return (isinstance(value, (int, float)) and not isinstance(value, bool)
                and info.get("min", value) <= value <= info.get("max", value))
    return True


def same_value(a: object, b: object) -> bool:
    """Equal and of the same kind, so true is not 1."""
    return type(a) is type(b) and a == b


def iso_from_ms(ms: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime(ms / 1000))


def pretty_code(code: str) -> str:
    return code.replace("_", " ")


def format_codes(name: str, spec: dict) -> list[str]:
    """Lines listing a device's own Status_Codes and Command_Codes. Nothing of the login or the device's private details."""
    lines = [f"Device: {name}", "Status codes:"]
    for code, info in sorted(spec["status"].items()):
        lines.append("  " + _describe(code, info))
    lines.append("Command codes:")
    for code, info in sorted(spec["functions"].items()):
        lines.append("  " + _describe(code, info))
    return lines


def _describe(code: str, info: dict) -> str:
    parts = [code, str(info.get("type", "?"))]
    if "scale" in info:
        parts.append(f"scale {info['scale']}")
    if info.get("unit"):
        parts.append(f"unit {info['unit']}")
    if "range" in info:
        parts.append("values " + "/".join(str(v) for v in info["range"]))
    if "min" in info and "max" in info:
        parts.append(f"{info['min']} to {info['max']}")
    return ", ".join(parts)


class TuyaCloudDriver:
    """Reads a Tuya device's status codes and event log, and runs its approved Controls.

    It deals only in Status_Codes and Command_Codes: the registry says what they mean.
    """

    protocol = "tuya-cloud"
    version = 1
    #: The Door_Lock_Operations this driver knows, by name.
    operations = ("door-lock-remote-unlock",)

    def __init__(self, device: dict, login: dict, settings: dict, report, http=None, clock=None, sleep=None) -> None:
        self._device = device
        self._login = login
        self._settings = settings
        self._report = report  # report(feature, summary, picture, details, value, source_time, key)
        self._clock = clock or time.time
        self._stop_event = threading.Event()
        self._sleep = sleep or self._stop_event.wait
        self._client = TuyaClient(login, http, self._clock)
        self._tuya_id = urllib.parse.quote(str(login.get("deviceId", "")), safe="")
        definitions = {d.get("name"): d for d in device.get("capabilities", []) if isinstance(d, dict)}
        self._states: dict[str, str] = {}   # Status_Code -> feature
        self._events: dict[str, str] = {}
        self._controls: dict[str, dict] = {}  # feature -> the capability definition
        self._reading_names: dict[str, str] = {}  # Status_Code -> the read capability it is reported as
        for feature, capability in device.get("features", {}).items():
            definition = definitions.get(capability, {})
            if feature.startswith("status:"):
                code = feature[len("status:"):]
                (self._events if definition.get("reports") == "event" else self._states)[code] = feature
                self._reading_names[code] = str(capability)
            elif feature.startswith(("command:", "operation:")):
                self._controls[feature] = definition
        self._last_sent: dict[str, tuple[object, float]] = {}
        self._spec_cache: tuple[float, dict] | None = None
        self._state_file = os.path.join(STATE_DIR, f"{device.get('id', '')}.json")

    @property
    def has_controls(self) -> bool:
        return bool(self._controls)

    def _setting(self, name: str, default: int) -> float:
        return float(self._settings.get(name, default))

    # ------------------------------------------------------------------ cloud reads

    def _spec(self) -> dict:
        now = self._clock()
        if self._spec_cache is None or now - self._spec_cache[0] > 1800:
            result = self._client.request("GET", f"/v1.0/iot-03/devices/{self._tuya_id}/specification")
            self._spec_cache = (now, parse_spec(result))
        return self._spec_cache[1]

    def _status(self) -> dict[str, object]:
        result = self._client.request("GET", f"/v1.0/iot-03/devices/{self._tuya_id}/status")
        return {e["code"]: e.get("value") for e in result or [] if isinstance(e, dict) and "code" in e}

    def _check_online(self) -> None:
        """Raises when Tuya says the device is offline.

        Tuya's answer for one device also carries its local key, address and location: only `is_online` is
        read, and nothing else is kept. Its `update_time` is when the device was paired, not when it last
        reported, so it is never a reading's time.
        """
        result = self._client.request("GET", f"/v2.0/cloud/thing/{self._tuya_id}")
        if isinstance(result, dict) and result.get("is_online") is False:
            raise TuyaError("offline", MSG_OFFLINE)

    def _state_times(self, codes: list[str], now_ms: float) -> dict[str, int]:
        """Each State code's newest report time, in ms, from the device's own report log. A code with no entry
        in the look-back is left out, so its time is unknown."""
        if not codes:
            return {}
        entries, _cut = self._logs(sorted(codes), now_ms - STATE_LOOKBACK_MS, now_ms)
        return {entry["code"]: entry["time"] for entry in entries}  # oldest first, so the newest wins

    def _logs(self, codes: list[str], start_ms: float, end_ms: float, size: int = 100) -> tuple[list[dict], bool]:
        """The device's own Event_Log entries for these codes, oldest first, and whether the page cap cut them short.

        Tuya may answer newest first, so a cut-short list is missing its OLDEST entries: the caller must not
        trust it as everything since the start.
        """
        found: list[dict] = []
        row_key = None
        truncated = False
        for _page in range(LOG_PAGES):
            query = {"codes": ",".join(codes), "start_time": int(start_ms), "end_time": int(end_ms), "size": size}
            if row_key:
                query["last_row_key"] = row_key
            result = self._client.request("GET", f"/v2.0/cloud/thing/{self._tuya_id}/report-logs", query)
            result = result if isinstance(result, dict) else {}
            for entry in result.get("logs") or []:
                if isinstance(entry, dict) and isinstance(entry.get("code"), str) and "event_time" in entry:
                    found.append({"code": entry["code"], "time": int(entry["event_time"]), "value": entry.get("value")})
            row_key = result.get("next_row_key")
            if not (result.get("has_next") and row_key):
                break
        else:
            truncated = True
        return sorted(found, key=lambda e: e["time"]), truncated

    # ------------------------------------------------------------------ reading

    def read_pass(self) -> None:
        """One reading of every mapped State and Event. Raises TuyaError when Tuya can't be reached."""
        now_ms = self._clock() * 1000
        spec = self._spec()
        status = self._status()
        self._check_online()
        times = self._state_times([code for code in self._states if code in status], now_ms)
        routine = self._setting("routineMinutes", 120) * 60
        for code, feature in self._states.items():
            if code not in status:
                continue  # never invent a reading
            value, unit = scaled(status[code], spec["status"].get(code, {}))
            last = self._last_sent.get(code)
            if last is not None and last[0] == value and self._clock() - last[1] < routine:
                continue
            self._last_sent[code] = (value, self._clock())
            shown = f"{value} {unit}" if unit else f"{value}"
            summary = f"{pretty_code(code)}: {shown}."
            device_ms = times.get(code)
            details: dict = {"code": code, "deviceTime": "reported" if device_ms else "unknown"}
            if unit:
                details["unit"] = unit
            if not device_ms:
                summary += " The device's own time was not available."
            self._report(feature, summary, None, details, value, iso_from_ms(device_ms or now_ms),
                         f"tuya-{code}-{int(now_ms)}")
        self._read_events(now_ms)

    def _read_events(self, now_ms: float) -> None:
        """Send each Event since the Read_Point once. Each pass re-reads a short overlap before the point, so an
        Event Tuya logs late is still found, and the Events already sent in that overlap are skipped by identity.

        shortcut: an Event logged more than EVENT_OVERLAP_MS late is missed; widen the overlap if that is seen.
        """
        if not self._events:
            return
        state = load_json_file(self._state_file) or {}
        point = state.get("readPoint")
        if not isinstance(point, (int, float)):
            # A device just added has no past to read: start from now.
            save_private_json(self._state_file, {"readPoint": int(now_ms), "sent": {}})
            return
        sent = {m: n for m, n in (state.get("sent") or {}).items() if isinstance(m, str) and isinstance(n, int)}
        lookback = self._setting("eventLookbackMinutes", 120) * 60000
        if now_ms - point > lookback:
            # After a long absence only the look-back is read.
            log("Tuya events older than the look-back limit were not read.")
            point, sent = now_ms - lookback, {}
        # The overlap is read on its own, so Events already sent there never use up the page cap of the new part.
        codes = list(self._events)
        late, _cut = self._logs(codes, point - EVENT_OVERLAP_MS, point)
        end = now_ms
        for _narrowing in range(EVENT_NARROWINGS + 1):
            fresh, truncated = self._logs(codes, point, end)
            if not truncated:
                break
            end = point + (end - point) / 2  # read the oldest part first, so no unread Event is passed
        else:
            log("Tuya had too many events to read at once. The read point was not moved past unread events.")
            return
        if end < now_ms:
            log("Tuya had many events, so they are being read in parts.")
        entries = [e for e in late if e["time"] < point] + [e for e in fresh if e["time"] >= point]
        seen: dict[str, int] = {}
        for entry in entries:
            marker = f"{entry['code']}|{entry['time']}|{entry['value']}"
            number = seen[marker] = seen.get(marker, 0) + 1
            if number <= sent.get(marker, 0):
                continue  # already sent
            # The value is sent as Tuya gave it: a member number such as "007" keeps its zeros.
            key = re.sub(r"[^A-Za-z0-9._-]", "-", f"tuya-{entry['code']}-{entry['time']}-{entry['value']}")[:120]
            self._report(self._events[entry["code"]], f"{pretty_code(entry['code'])}: {entry['value']}.", None,
                         {"code": entry["code"], "deviceTime": "reported"}, entry["value"], iso_from_ms(entry["time"]), key)
        # Remembered while still inside the next pass's overlap. Written after the Observations are queued, so a
        # crash sends one twice (the ingest drops it), never none.
        keep = end - EVENT_OVERLAP_MS
        merged = {m: max(n, seen.get(m, 0)) for m, n in {**sent, **seen}.items()}
        kept = {m: n for m, n in merged.items() if int(m.split("|")[1]) >= keep}
        save_private_json(self._state_file, {"readPoint": int(end), "sent": kept})

    # ------------------------------------------------------------------ checks

    def reach_reason(self, result: str) -> str | None:
        """Set only when the whole last round failed to reach Tuya or the device, never for one missing feature."""
        return getattr(self, "_reason", None)

    def check(self) -> dict[str, tuple[bool, str]]:
        """Each mapped feature's check. A Control is never sent a command to find out."""
        features = [*(f for f in self._states.values()), *self._events.values(), *self._controls]
        self._reason = None
        try:
            spec = self._spec()
            status = self._status()
            self._check_online()
            if self._events:
                now_ms = self._clock() * 1000
                self._logs(list(self._events), now_ms - 600000, now_ms, size=1)
            lock_ok = None
            if any(f.startswith("operation:") for f in self._controls):
                self._client.request("GET", f"/v1.0/devices/{self._tuya_id}/door-lock/remote-unlocks")
                lock_ok = True
        except TuyaError as error:
            self._reason = TUYA_REACH_REASONS.get(error.kind)
            return {feature: (False, str(error)) for feature in features}
        results: dict[str, tuple[bool, str]] = {}
        for code, feature in self._states.items():
            results[feature] = ((True, f"Read {pretty_code(code)}.") if code in status
                                else (False, f"The device did not report {code}."))
        for code, feature in self._events.items():
            results[feature] = (True, f"The event log answered for {pretty_code(code)}.")
        for feature, definition in self._controls.items():
            if feature.startswith("operation:"):
                results[feature] = (bool(lock_ok), "Tuya's door-lock service answered. A command is not sent to find out.")
                continue
            command = definition.get("command") or {}
            info = spec["functions"].get(command.get("code"))
            if info is None:
                results[feature] = (False, f"The device does not offer the code {command.get('code')}.")
            elif not value_offered(info, command.get("value")):
                results[feature] = (False, f"The device does not accept that value for {command.get('code')}.")
            else:
                results[feature] = (True, "The device lists this command.")
        return results

    # ------------------------------------------------------------------ running an action

    def _allowed(self, command: dict) -> bool:
        """Whether this is exactly the command one of this device's Controls maps: nothing more, nothing else."""
        for feature, definition in self._controls.items():
            if feature.startswith("operation:"):
                name = feature[len("operation:"):]
                if name in self.operations and command == {"action": "tuya-operation", "operation": name}:
                    return True
                continue
            mapped = definition.get("command")
            if (isinstance(mapped, dict) and set(command) == {"action", "code", "value"}
                    and command["action"] == "tuya-command" and command["code"] == mapped.get("code")
                    and same_value(mapped.get("value"), command["value"])):
                return True
        return False

    def run_action(self, command: dict) -> dict:
        """Send the one claimed command and say how it went: {sent, outcome, response}."""
        if not self._allowed(command):
            return _result("not_sent", "failed", "The gateway refused it: that is not a command the registry maps to this device.")
        try:
            if command["action"] == "tuya-operation":
                return self._remote_unlock()
            return self._send_command(str(command["code"]), command.get("value"))
        except TuyaError as error:
            return _result("not_sent", "failed", str(error))

    def _evidence_name(self, code: str, control: str) -> str:
        """The capability a before-and-after reading of this code is evidence of: its read capability when the registry
        maps one, else the control's own capability (the setting the command changes)."""
        if code in self._reading_names:
            return self._reading_names[code]
        for feature, definition in self._controls.items():
            if feature in (f"command:{control}", f"operation:{control}"):
                return str(definition.get("name") or self._device.get("features", {}).get(feature, ""))
        return ""

    def _send_command(self, code: str, value: object) -> dict:
        try:
            before = self._status()
        except TuyaError:
            before = None
        try:
            self._client.request("POST", f"/v1.0/iot-03/devices/{self._tuya_id}/commands",
                                 body={"commands": [{"code": code, "value": value}]})
        except TuyaError as error:
            if error.kind == "network":
                return _result("uncertain", "inconclusive", "Couldn't tell whether Tuya received the command.")
            raise
        self._sleep(3)
        try:
            status = self._status()
        except TuyaError:
            status = {}
        # The device's own before-and-after, for the server's classifier; none when either reading is missing.
        evidence = _evidence(self._evidence_name(code, code), before.get(code) if before is not None else None,
                             status.get(code), value) if before is not None and code in before and code in status else None
        if code in status and same_value(status[code], value):
            if before is None:
                return _result("sent", "inconclusive", "Tuya accepted the command, but there is no proof the device acted: "
                               "its reading before the command could not be read to compare.")
            if code in before and same_value(before[code], value):
                return _result("sent", "inconclusive", "Tuya accepted the command, but there is no proof the device acted: "
                               f"it already reported {code} as {value} before the command.", evidence)
            return _result("sent", "successful", f"Tuya accepted the command and the device now reports {code} as {value}.", evidence)
        return _result("sent", "inconclusive",
                       "Tuya accepted the command, but there is no proof the device acted: its new reading did not show the change.", evidence)

    def _remote_unlock(self) -> dict:
        started = self._clock() * 1000 - CLOCK_SLACK_MS
        ticket = self._client.request("POST", f"/v1.0/devices/{self._tuya_id}/door-lock/password-ticket", body={})
        ticket_id = ticket.get("ticket_id") if isinstance(ticket, dict) else None
        if not ticket_id:
            return _result("not_sent", "failed", "Tuya gave no ticket for the unlock.")
        try:
            self._client.request("POST", f"/v1.0/devices/{self._tuya_id}/door-lock/password-free/open-door",
                                 body={"ticket_id": ticket_id})
        except TuyaError as error:
            if error.kind == "network":
                return _result("uncertain", "inconclusive", "Couldn't tell whether Tuya received the unlock.")
            raise
        # Tuya answers success even when a sleeping lock dropped the command: only the log shows it.
        deadline = self._clock() + UNLOCK_WAIT_SECONDS
        reached = unlocked = read = False
        while True:
            try:
                entries, _cut = self._logs(["remote_no_dp_key", "unlock_app"], started, self._clock() * 1000 + 60000)
                read = True
            except TuyaError:
                entries = []
            keys = [e["time"] for e in entries if e["code"] == "remote_no_dp_key" and e["time"] >= started]
            reached = bool(keys)
            unlocked = reached and any(e["code"] == "unlock_app" and e["time"] >= min(keys) for e in entries)
            if unlocked or self._clock() >= deadline:
                break
            self._sleep(UNLOCK_POLL_SECONDS)
        # The lock's own log, before and after the command reached it: no unlock before, and whether one followed.
        # None when the log could never be read.
        evidence = _evidence(self._evidence_name("unlock_app", "door-lock-remote-unlock"), False, unlocked, True) if read else None
        if unlocked:
            return _result("sent", "successful", "The lock logged the command, then the unlock.", evidence)
        if reached:
            return _result("sent", "inconclusive", "The command reached the lock, but no unlock was logged.", evidence)
        return _result("sent", "inconclusive", f"Tuya accepted the command, but it {MSG_ASLEEP}.", evidence)

    # ------------------------------------------------------------------ start / stop

    def start(self) -> None:
        self._stop_event.clear()
        threading.Thread(target=self._loop, daemon=True).start()

    def stop(self) -> None:
        self._stop_event.set()

    def _loop(self) -> None:
        retry = 30
        while not self._stop_event.is_set():
            try:
                self.read_pass()
                retry, wait = 30, self._setting("readMinutes", 10) * 60
            except TuyaError as error:
                log(f"Tuya read failed ({error.kind}): {error}. Retrying in {retry}s.")
                wait, retry = retry, min(retry * 2, 900)
            except Exception as error:  # noqa: BLE001 - one device never stops the others
                log(f"Tuya read failed: {redact(str(error))[:200]}. Retrying in {retry}s.")
                wait, retry = retry, min(retry * 2, 900)
            self._stop_event.wait(wait)


def _result(sent: str, outcome: str, summary: str, evidence: dict | None = None) -> dict:
    """A claimed action's result. `outcome` is this program's own word, kept for older servers; the server decides the
    outcome from the evidence. `evidence`, when given, is the device's own before-and-after reading."""
    response: dict = {"summary": redact(summary)[:500]}
    if evidence is not None:
        response["evidence"] = evidence
    return {"sent": sent, "outcome": outcome, "response": response}


def _evidence(capability: str, before: object, value: object, wanted: object) -> dict | None:
    """A before-and-after reading the server can read ({capability, value, before, wanted, at}): the reading before the
    command, after it, and the value the command asked for. None when a value is not a plain one (text, a number,
    true or false, or nothing) or the capability has no name."""
    plain = (str, int, float, bool, type(None))
    if not capability or not all(isinstance(item, plain) for item in (before, value, wanted)):
        return None
    if any(isinstance(item, str) and len(item) > 200 for item in (before, value, wanted)):
        return None
    return {"capability": capability, "value": value, "before": before, "wanted": wanted, "at": iso_now()}


# ------------------------------------------------------- tapo-local driver ---

#: Where the Tapo library is installed: a folder of its own, so a Gateway with no Tapo device needs nothing.
TAPO_LIB_DIR = os.path.join(CONFIG_DIR, "lib")
#: The library the registry's State_Fields were read from (docs/devices/tapo-local.md). Pinned, so an update never changes the Gateway by itself.
TAPO_LIBRARY = "python-kasa>=0.12,<0.13"
TAPO_MIN_PYTHON = (3, 11)
#: A problem that stays the same is said again only this often.
TAPO_NOTICE_SECONDS = 3600
TAPO_CALL_SECONDS = 20
TAPO_BACKOFF_LIMIT_SECONDS = 900
#: The unit a State_Field is read in, for the reading's words.
TAPO_UNITS = {"brightness": "percent", "saturation": "percent", "hue": "degrees", "color_temp": "K"}

MSG_TAPO_LOGIN = ("The Tapo login was refused. Check the Tapo account's email and password, and turn on Third-Party Compatibility "
                  "in the Tapo app if newer firmware asks for it, then run login again.")
MSG_TAPO_SILENT = "The device did not answer. A firmware update or a changed address are the usual causes."
MSG_TAPO_TPAP = ("This device uses an encryption the gateway can't speak yet. In the Tapo app, turn on Me -> Third-Party Services -> "
                 "Third-Party Compatibility, with the device online. If it is already on, turn it off and on again.")
MSG_TAPO_ABSENT = "this device does not report that"
MSG_TAPO_MAYBE_SENT = ("The command may have reached the device: it did not answer in time, so the gateway cannot say whether it acted. "
                       "It will not be sent again.")


def python_version() -> tuple:
    """The Python this gateway runs on. One place, so a test can say it is old on any Python."""
    return tuple(sys.version_info[:3])


def tapo_python_message(version_info=None) -> str:
    major, minor = tuple(version_info or python_version())[:2]
    return (f"Tapo devices need Python {TAPO_MIN_PYTHON[0]}.{TAPO_MIN_PYTHON[1]} or later, and this computer's gateway runs Python "
            f"{major}.{minor}. Install a newer Python (on a Mac, from python.org), start the gateway with it, then run: "
            "python3 ~/.animates-gateway/animates_gateway.py tools --offer. Cameras and Tuya devices are not affected.")


def tapo_library_message() -> str:
    return ("The Tapo library isn't installed on this computer. Install it with: "
            "python3 ~/.animates-gateway/animates_gateway.py tools --offer")


class TapoError(Exception):
    """kind: login, unreachable, refused (the device said no), python (too old) or library (not installed)."""

    def __init__(self, kind: str, message: str):
        super().__init__(message)
        self.kind = kind


def _import_kasa():
    """The Tapo library, from the Gateway's own folder. Only a Tapo device ever calls this."""
    if TAPO_LIB_DIR not in sys.path:
        sys.path.insert(0, TAPO_LIB_DIR)
    try:
        import kasa  # type: ignore  # noqa: PLC0415
    except Exception as error:  # noqa: BLE001 - a broken install (a wrong build, a bad file) is as good as none
        detail = "" if isinstance(error, ImportError) else f" It would not load ({type(error).__name__})."
        raise TapoError("library", tapo_library_message() + detail) from None
    guard_library_logging()
    return kasa


class _LibraryLogHandler(logging.Handler):
    """Sends the Tapo library's own warnings to the Gateway's log, through redact(): they can name the device's address."""

    def emit(self, record: logging.LogRecord) -> None:
        try:
            log(f"[{record.name}] {self.format(record)}")
        except Exception:  # noqa: BLE001 - logging never fails the caller
            pass


def guard_library_logging() -> None:
    """Make the library's log records pass through redact() and stop them reaching any other handler. Safe to call twice."""
    library = logging.getLogger("kasa")
    if not any(isinstance(h, _LibraryLogHandler) for h in library.handlers):
        library.addHandler(_LibraryLogHandler(logging.WARNING))
    library.setLevel(logging.WARNING)
    library.propagate = False


class _KasaDevice:
    """The one place the Tapo library is touched: update(), state() and set(fields), and its errors as TapoError."""

    def __init__(self, kasa, device) -> None:
        self._kasa = kasa
        self._device = device

    def _error(self, error: Exception, refusing: bool) -> TapoError:
        kasa = self._kasa
        if isinstance(error, TapoError):
            return error
        if isinstance(error, getattr(kasa, "AuthenticationError", ())):
            return TapoError("login", MSG_TAPO_LOGIN)
        if any(c.__name__ == "UnsupportedDeviceError" for c in type(error).__mro__) and "TPAP" in str(error):
            return TapoError("unreachable", MSG_TAPO_TPAP)
        timed_out = getattr(getattr(kasa, "exceptions", None), "TimeoutError", ())
        if refusing and isinstance(error, getattr(kasa, "DeviceError", ())) and not isinstance(error, timed_out):
            return TapoError("refused", redact(str(error))[:200])
        return TapoError("unreachable", MSG_TAPO_SILENT)

    async def update(self) -> None:
        try:
            await self._device.update()
        except Exception as error:  # noqa: BLE001
            raise self._error(error, False) from None

    def state(self) -> dict:
        return dict(self._device.sys_info)

    async def set(self, fields: dict) -> None:
        try:
            await self._device.protocol.query({"set_device_info": dict(fields)})
        except Exception as error:  # noqa: BLE001
            raise self._error(error, True) from None

    async def disconnect(self) -> None:
        try:
            await self._device.disconnect()
        except Exception:  # noqa: BLE001 - closing never fails the caller
            pass


def _kasa_connector(import_kasa):
    async def connect(address: str, email: str, password: str):
        kasa = import_kasa()
        try:
            device = await kasa.Discover.discover_single(address, credentials=kasa.Credentials(email, password), timeout=15)
        except Exception as error:  # noqa: BLE001
            raise _KasaDevice(kasa, None)._error(error, False) from None
        if device is None:
            raise TapoError("unreachable", MSG_TAPO_SILENT)
        wrapped = _KasaDevice(kasa, device)
        await wrapped.update()
        return wrapped
    return connect


class TapoLocalDriver:
    """Reads a Tapo plug's or bulb's State_Fields and runs its approved controls over the home network.

    It deals only in State_Fields and Set_Templates: the registry says what they mean. The library is
    reached through one `connect(address, email, password)` function, which tests replace. The device
    it returns has `async update()`, `state()` (a dict) and `async set(fields)`.
    """

    protocol = "tapo-local"
    version = 1
    #: _claim_one passes the claimed action's id to a driver that asks for it.
    wants_action_id = True
    #: An action can take a minute (connect, send, settle, read): claim_pass runs it on a thread of its own per device.
    background_actions = True

    def __init__(self, device: dict, login: dict, settings: dict, report, connect=None, clock=None, sleep=None,
                 version_info=None, import_kasa=None) -> None:
        self._device = device
        self._login = login
        self._settings = settings
        self._report = report
        self._clock = clock or time.time
        self._stop_event = threading.Event()
        self._sleep = sleep or self._stop_event.wait
        self._version_info = version_info or python_version()
        self._connect = connect or _kasa_connector(import_kasa or _import_kasa)
        definitions = {d.get("name"): d for d in device.get("capabilities", []) if isinstance(d, dict)}
        self._reads: dict[str, str] = {}      # State_Field -> feature
        self._controls: dict[str, dict] = {}  # feature -> the capability definition
        for feature, capability in device.get("features", {}).items():
            if feature.startswith("state:"):
                self._reads[feature[len("state:"):]] = feature
            elif feature.startswith("set:"):
                self._controls[feature] = definitions.get(capability, {})
        self._lock = threading.Lock()
        self._last_call = float("-inf")
        self._dev = None
        self._loop = None
        self._loop_lock = threading.Lock()
        self._stopped = False
        self._last: dict[str, tuple[object, float]] = {}
        self._reason: str | None = None
        self._failures = 0
        self._noticed: dict[str, float] = {}

    @property
    def has_controls(self) -> bool:
        return bool(self._controls)

    def _setting(self, name: str, default: float) -> float:
        return float(self._settings.get(name, default))

    # ------------------------------------------------------------------ calling the device

    def _ensure_loop(self):
        with self._loop_lock:
            if self._stopped:
                raise TapoError("unreachable", "This driver was stopped.")
            if self._loop is None:
                self._loop = asyncio.new_event_loop()
                threading.Thread(target=self._run_loop, args=(self._loop,), daemon=True).start()
            return self._loop

    @staticmethod
    def _run_loop(loop) -> None:
        try:
            loop.run_forever()
        finally:
            loop.close()

    def _call(self, make, seconds: float = TAPO_CALL_SECONDS):
        """Run one coroutine on this driver's loop, with a time limit on it."""
        future = asyncio.run_coroutine_threadsafe(make(), self._ensure_loop())
        try:
            return future.result(seconds)
        except (concurrent.futures.TimeoutError, asyncio.TimeoutError):
            future.cancel()
            raise TapoError("unreachable", MSG_TAPO_SILENT) from None
        except TapoError:
            raise
        except OSError:
            raise TapoError("unreachable", MSG_TAPO_SILENT) from None
        except Exception as error:  # noqa: BLE001 - the library's own errors are mapped by its wrapper
            raise TapoError("unreachable", redact(str(error))[:200] or MSG_TAPO_SILENT) from None

    def _exclusive(self, work):
        """One call to this device at a time, never closer together than minGapMillis."""
        with self._lock:
            wait = self._setting("minGapMillis", 500) / 1000 - (self._clock() - self._last_call)
            if wait > 0:
                self._sleep(wait)
            try:
                return work()
            finally:
                self._last_call = self._clock()

    def _check_runtime(self) -> None:
        if tuple(self._version_info)[:2] < TAPO_MIN_PYTHON:
            raise TapoError("python", tapo_python_message(self._version_info))

    def _connected(self):
        if self._stopped:
            raise TapoError("unreachable", "This driver was stopped.")
        if self._dev is None:
            self._dev = self._call(lambda: self._connect(
                str(self._login.get("address", "")), str(self._login.get("email", "")), str(self._login.get("password", ""))), 30)
        return self._dev

    def _read_now(self) -> dict:
        """The device's State_Fields, read once. Holds the device lock. Drops a connection that failed."""
        self._check_runtime()
        try:
            fresh = self._dev is None
            dev = self._connected()
            if not fresh:
                self._call(dev.update)
            return dict(dev.state())
        except TapoError:
            self._dev = None
            raise

    def _read(self) -> dict:
        return self._exclusive(self._read_now)

    # ------------------------------------------------------------------ readings

    def _words(self, field: str, value: object) -> str:
        capability = self._device.get("features", {}).get(f"state:{field}", field)
        label = str(capability).split(".")[-1].replace("-", " ").capitalize()
        if isinstance(value, bool):
            return f"{label} is {'on' if value else 'off'}"
        if field == "color_temp" and value == 0:
            # A bulb in colour mode reports color_temp 0. "0 K" reads like a fault; the value itself is still sent.
            return f"{label} off: the light is in colour mode"
        unit = TAPO_UNITS.get(field)
        return f"{label} {value}{' ' + unit if unit else ''}"

    def _send(self, field: str, value: object, answers_action: str | None = None, extra: str = "") -> None:
        details = {"deviceTime": "unknown", **({"unit": TAPO_UNITS[field]} if field in TAPO_UNITS else {})}
        summary = self._words(field, value) + (f". {extra}" if extra else "")
        extras = {"answers_action": answers_action} if answers_action is not None else {}
        self._report(self._reads[field], summary, None, details, value, iso_from_ms(self._clock() * 1000), None, **extras)
        self._last[field] = (value, self._clock())

    def read_pass(self) -> None:
        state = self._read()
        now = self._clock()
        routine = self._setting("routineMinutes", 120) * 60
        for field in self._reads:
            if field not in state:
                continue  # never invent a reading
            value = state[field]
            last = self._last.get(field)
            if last is None or last[0] != value or now - last[1] >= routine:
                self._send(field, value)

    def step(self) -> float:
        """One read, and how many seconds to wait before the next: the read interval, or a growing wait when the device is silent."""
        base = max(self._setting("readSeconds", 60), 1)
        try:
            self.read_pass()
            self._reason, self._failures = None, 0
            return base
        except TapoError as error:
            self._reason = "login" if error.kind == "login" else "unreachable"
            self._failures += 1
            if self._notice_due(error.kind):
                log(f"Tapo read failed ({error.kind}): {redact(str(error))[:200]}")
        except Exception as error:  # noqa: BLE001 - one device never stops the others
            self._reason = "unreachable"
            self._failures += 1
            log(f"Tapo read failed: {redact(str(error))[:200]}")
        return min(base * (2 ** self._failures), TAPO_BACKOFF_LIMIT_SECONDS)

    def _notice_due(self, kind: str) -> bool:
        """A setup problem that stays the same is said once an hour; a login or a silent device is said each time."""
        if kind not in ("python", "library"):
            return True
        now = self._clock()
        if now - self._noticed.get(kind, float("-inf")) >= TAPO_NOTICE_SECONDS:
            self._noticed[kind] = now
            return True
        return False

    # ------------------------------------------------------------------ checks

    def reach_reason(self, result: str) -> str | None:
        """Set only when the whole last round failed to reach the device, never for one missing field."""
        return self._reason

    def check(self) -> dict[str, tuple[bool, str]]:
        """Each mapped feature's check. A control is never sent a command to find out."""
        features = [*self._reads.values(), *self._controls]
        try:
            state = self._read()
        except TapoError as error:
            self._reason = "login" if error.kind == "login" else "unreachable"
            if not self._notice_due(error.kind):
                return {}
            return {feature: (False, str(error)) for feature in features}
        self._reason = None
        results: dict[str, tuple[bool, str]] = {}
        for field, feature in self._reads.items():
            results[feature] = (True, self._words(field, state[field])) if field in state else (False, MSG_TAPO_ABSENT)
        for feature, definition in self._controls.items():
            fields = (definition.get("tapo") or {}).get("fields", {})
            missing = [name for name in fields if name not in state]
            results[feature] = (False, MSG_TAPO_ABSENT) if missing else (
                True, "The device reports the fields this control sets. A command is not sent to find out.")
        return results

    # ------------------------------------------------------------------ running an action

    def _control_for(self, command: dict) -> dict | None:
        for definition in self._controls.values():
            if (definition.get("action") or {}).get("do") == command.get("action"):
                return definition
        return None

    @staticmethod
    def _setting_ok(spec: dict, value: object) -> bool:
        if spec.get("type") == "number":
            return (isinstance(value, (int, float)) and not isinstance(value, bool)
                    and spec.get("min") <= value <= spec.get("max"))
        return spec.get("type") == "choice" and value in (spec.get("choices") or [])

    def _fields_for(self, definition: dict, command: dict) -> dict | None:
        """The exact fields to send, or None when the command is not what the registry maps for this control."""
        specs = (definition.get("action") or {}).get("settings") or {}
        template = (definition.get("tapo") or {}).get("fields")
        if not isinstance(template, dict) or set(command) != {"action", *specs}:
            return None
        if not all(self._setting_ok(spec, command[name]) for name, spec in specs.items()):
            return None
        fields: dict = {}
        for name, wanted in template.items():
            match = re.fullmatch(r"\{(\w+)\}", wanted) if isinstance(wanted, str) else None
            if match is None:
                fields[name] = wanted
                continue
            value = command[match.group(1)]
            if isinstance(value, str) and value in ("on", "off"):
                value = value == "on"  # the device reports a switch as true or false
            elif isinstance(value, float) and value.is_integer():
                value = int(value)
            fields[name] = value
        return fields

    @staticmethod
    def _same(wanted: object, got: object) -> bool:
        if isinstance(wanted, bool) or isinstance(got, bool):
            return wanted is got
        if isinstance(wanted, (int, float)) and isinstance(got, (int, float)):
            # shortcut: a fixed tolerance of 1; a model that rounds wider needs its own, when a unit shows one
            return abs(wanted - got) <= 1
        return wanted == got

    def run_action(self, command: dict, action_id: str | None = None) -> dict:
        """Send the one claimed command and say how it went: {sent, outcome, response}."""
        definition = self._control_for(command)
        fields = self._fields_for(definition, command) if definition is not None else None
        if fields is None:
            return _result("not_sent", "failed", "The gateway refused it: that is not a command the registry maps to this device.")

        stage = ["before"]

        def send() -> None:
            self._check_runtime()
            dev = self._connected()
            stage[0] = "sending"
            self._call(lambda: dev.set(fields))

        try:
            self._exclusive(send)
        except TapoError as error:
            self._dev = None
            if stage[0] == "sending" and error.kind not in ("refused", "login"):
                return _result("uncertain", "inconclusive", MSG_TAPO_MAYBE_SENT)
            if error.kind in ("refused", "login", "python", "library"):
                return _result("not_sent", "failed", str(error))
            return _result("not_sent", "failed", f"{MSG_TAPO_SILENT} Nothing was sent.")
        self._sleep(self._setting("settleSeconds", 2))
        try:
            state = self._read()
        except TapoError:
            return _result("uncertain", "inconclusive", MSG_TAPO_MAYBE_SENT)
        answer = (definition.get("tapo") or {}).get("answer")
        if action_id is not None and answer in self._reads and answer in state:
            others = ", ".join(self._words(name, state[name]) for name in fields if name != answer and name in self._reads and name in state)
            self._send(answer, state[answer], answers_action=action_id, extra=others)
        if all(name in state and self._same(wanted, state[name]) for name, wanted in fields.items()):
            return _result("sent", "successful", "The device's fresh reading shows the change.")
        return _result("sent", "inconclusive",
                       "The device took the command, but its fresh reading does not show the change, so there is no proof it acted.")

    # ------------------------------------------------------------------ start / stop

    def start(self) -> None:
        self._stopped = False
        self._stop_event.clear()
        threading.Thread(target=self._run, daemon=True).start()

    def stop(self) -> None:
        """Disconnect the device on the loop, stop and close the loop, and refuse to start another connection."""
        self._stop_event.set()
        with self._loop_lock:
            self._stopped = True  # a step already on its way finds this and cannot open a new connection
            loop, dev, self._loop, self._dev = self._loop, self._dev, None, None
        if loop is None:
            return
        disconnect = getattr(dev, "disconnect", None)
        if disconnect is not None:
            try:
                asyncio.run_coroutine_threadsafe(disconnect(), loop).result(5)
            except Exception:  # noqa: BLE001 - stopping never raises
                pass
        loop.call_soon_threadsafe(loop.stop)  # _run_loop closes it once it has stopped

    def _run(self) -> None:
        while not self._stop_event.is_set() and not self._stopped:
            self._stop_event.wait(self.step())


# ------------------------------------------------------ running actions ---

def claim_path(device_id: str) -> str:
    return os.path.join(STATE_DIR, f"{device_id}.claim.json")


#: device_id -> the thread running that device's claim, for a driver whose actions take a while.
ACTION_THREADS: dict[str, threading.Thread] = {}


def _claim_safely(config: dict, device_id: str, driver, post) -> None:
    try:
        _claim_one(config, device_id, driver, post)
    except Exception as error:  # noqa: BLE001 - one device never stops the others
        if not already_reported(error):
            log(f"Couldn't run an action for a device: {redact(str(error))[:200]}")


def claim_pass(config: dict, running: dict, post=call) -> None:
    """One look at each running device for an approved action: claim it, run it once, report how it went.

    A driver whose actions take a while (`background_actions`) does this on a thread of its own, one
    at a time per device, so it never holds up another device's claim.
    """
    for device_id, driver in list(running.items()):
        if not getattr(driver, "has_controls", False):
            continue
        if getattr(driver, "background_actions", False) is True:
            busy = ACTION_THREADS.get(device_id)
            if busy is not None and busy.is_alive():
                continue
            thread = threading.Thread(target=_claim_safely, args=(config, device_id, driver, post), daemon=True)
            ACTION_THREADS[device_id] = thread
            thread.start()
        else:
            _claim_safely(config, device_id, driver, post)


def wait_for_actions(seconds: float = 30) -> None:
    """Wait for the claims running on their own threads (used by tests and by a clean shutdown)."""
    for thread in list(ACTION_THREADS.values()):
        thread.join(seconds)


def _report_result(config: dict, device_id: str, held: dict, post) -> None:
    try:
        post(config["server"], "POST", f"/api/gateway/devices/{device_id}/actions/{held['actionId']}/result",
             {"claimId": held["claimId"], **held["result"]}, token=config["token"])
    except GatewayError as error:
        if error.status == 401 or error.status >= 500:
            raise  # kept, and reported on the next pass
        log(f"Animates did not take an action's result: {redact(str(error))}")  # it will never take it
    try:
        os.remove(claim_path(device_id))
    except OSError:
        pass


def _claim_one(config: dict, device_id: str, driver, post) -> None:
    held = load_json_file(claim_path(device_id))
    if held is not None:
        # A claim left over: the gateway restarted or couldn't report. It is never sent again.
        if not isinstance(held.get("result"), dict):
            held["result"] = _result("uncertain", "inconclusive",
                                     "The gateway restarted after claiming this action, so it cannot say whether it was sent.")
            save_private_json(claim_path(device_id), held)
        _report_result(config, device_id, held, post)
        return
    answer = post(config["server"], "POST", f"/api/gateway/devices/{device_id}/actions/claim", {}, token=config["token"])
    action = answer.get("action") if isinstance(answer, dict) else None
    if not isinstance(action, dict):
        return
    held = {"actionId": action["actionId"], "claimId": action["claimId"], "result": None}
    save_private_json(claim_path(device_id), held)  # before sending, so a restart cannot send it twice
    # Only a driver that says it wants the id gets it; the camera and Tuya drivers are called as before.
    if getattr(driver, "wants_requester", False) is True:
        held["result"] = driver.run_action(action.get("command") or {}, action["actionId"],
                                           requested_by=action.get("requestedBy"))
    elif getattr(driver, "wants_action_id", False) is True:
        held["result"] = driver.run_action(action.get("command") or {}, action["actionId"])
    else:
        held["result"] = driver.run_action(action.get("command") or {})
    save_private_json(claim_path(device_id), held)
    log(f"Ran an approved action: {held['result']['response']['summary']}")
    _report_result(config, device_id, held, post)


def claim_loop(config: dict) -> None:
    while True:
        claim_pass(config, RUNNING)
        time.sleep(5)


# Registry of drivers by (protocol, version).
DRIVERS: dict[tuple[str, int], type] = {
    (RtspOnvifDriver.protocol, RtspOnvifDriver.version): RtspOnvifDriver,
    (TuyaCloudDriver.protocol, TuyaCloudDriver.version): TuyaCloudDriver,
    (TapoLocalDriver.protocol, TapoLocalDriver.version): TapoLocalDriver,
}


def _speaks_param() -> str:
    return ",".join(f"{slug}@{ver}" for (slug, ver) in DRIVERS)


# ------------------------------------------------------------- Outbox ---

class Outbox:
    """Sends Observations in a background thread, holding them while Animates is unreachable."""

    def __init__(self, server: str, token: str):
        self.server = server
        self.token = token
        self._queue: queue.Queue = queue.Queue(maxsize=200)
        self._count = 0
        self._lock = threading.Lock()

    def enqueue(self, device_id: str, observation_type: str, fact: dict,
                picture: bytes | None = None, value: object = None,
                source_time: str | None = None, key: str | None = None,
                on_sent=None) -> None:
        """Queue one Observation. value, source_time and key are for devices that know their own.
        on_sent(obs_id) is called after the observation POST succeeds, with the server-assigned id."""
        with self._lock:
            self._count += 1
            made_key = f"{int(time.time() * 1000)}-{self._count}"
        if value is not None:
            fact = {**fact, "value": value}
        item: dict = {
            "device_id": device_id,
            "observationType": observation_type,
            "at": source_time or iso_now(),
            "fact": fact,
            "key": key or made_key,
            "_still": picture,
            "_on_sent": on_sent,
        }
        try:
            self._queue.put_nowait(item)
        except queue.Full:
            log("Too many unsent observations; dropping the oldest.")
            try:
                self._queue.get_nowait()
                self._queue.put_nowait(item)
            except (queue.Empty, queue.Full):
                pass

    def forever(self) -> None:
        while True:
            item = self._queue.get()
            device_id = item.pop("device_id")
            picture = item.pop("_still", None)
            on_sent = item.pop("_on_sent", None)
            delay = 5
            while True:
                try:
                    if picture is not None:
                        try:
                            media_id = upload_still_for_device(
                                self.server, self.token, device_id, picture)
                            item["mediaIds"] = [media_id]
                        except (GatewayError, urllib.error.URLError, OSError) as error:
                            if not already_reported(error):
                                log(f"Couldn't upload picture: {redact(str(error))}. Sending without it.")
                        picture = None
                    response = call(self.server, "POST",
                                    f"/api/gateway/devices/{device_id}/observations",
                                    item, token=self.token)
                    log(f"Sent: {item['fact'].get('summary', item['observationType'])}")
                    if on_sent is not None:
                        obs_id = response.get("observationId") if isinstance(response, dict) else None
                        if obs_id is not None:
                            try:
                                on_sent(obs_id)
                            except Exception:  # noqa: BLE001
                                pass
                    break
                except GatewayError as error:
                    if not already_reported(error):
                        log(f"Animates refused an observation: {redact(str(error))}")
                    if error.status != 401 and error.status < 500:
                        break
                except (urllib.error.URLError, OSError) as error:
                    if not already_reported(error):
                        log(f"Couldn't send observation: {redact(str(error))}")
                time.sleep(delay)
                delay = min(delay * 2, 300)


def record_event(device_id: str, message: dict) -> None:
    """Keeps one camera event as a JSON line, starting the file over when it grows too large."""
    line = json.dumps({"receivedAt": iso_now(), "device": device_id, **message})
    try:
        if os.path.exists(EVENTS_FILE) and os.path.getsize(EVENTS_FILE) > EVENTS_FILE_MAX_BYTES:
            os.replace(EVENTS_FILE, EVENTS_FILE + ".1")
        with open(EVENTS_FILE, "a", encoding="utf-8") as handle:
            handle.write(redact(line) + "\n")
    except OSError as error:
        log(f"Couldn't keep a camera event: {error}")


# -------------------------------------------------------- run loop ---

def make_reporter(device: dict, outbox: Outbox):
    features = device.get("features", {})
    device_id = device["id"]

    def report(feature: str, summary: str, picture: bytes | None = None, details: dict | None = None,
               value: object = None, source_time: str | None = None, key: str | None = None,
               answers_action: str | None = None, on_sent=None) -> None:
        capability = features.get(feature)
        if capability is None:
            return
        fact = {"summary": redact(summary)}
        if details:
            fact.update(redact_all(details))
        if answers_action is not None:
            fact["answersAction"] = answers_action
        # Only a device that knows its own value, time or key passes them.
        extra = {name: given for name, given in (("value", redact(value) if isinstance(value, str) else value),
                                                 ("source_time", source_time), ("key", key)) if given is not None}
        outbox.enqueue(device_id, capability, fact, picture, on_sent=on_sent, **extra)

    return report


#: What a device's checks say while this gateway has no login for it.
MSG_NO_LOGIN = "This gateway has no login for it yet."


def login_command(name: str) -> str:
    """The exact command that asks for one device's login on this computer."""
    return f"python3 ~/.animates-gateway/animates_gateway.py login {shlex.quote(name)}"


def reach_reason_of(driver, result: str) -> str | None:
    """Why a failed check failed when it was not the feature's fault: `login` or `unreachable`, else None."""
    reason = getattr(driver, "reach_reason", lambda _result: None)(result)
    return reason if reason in ("login", "unreachable") else None


def post_checks(config: dict, device: dict, driver, driver_class) -> None:
    device_id = device["id"]
    features = device.get("features", {})

    if driver_class is None:
        checks = [
            {"capability": cap, "ok": False,
             "result": "This gateway needs updating to reach this kind of device."}
            for cap in features.values()
        ]
    elif driver is None:
        if load_login(device_id) is not None:
            return  # it has a login but its driver could not start: the log says why
        # No login on this computer yet. Saying so replaces any checks another gateway reported before the device
        # moved here, so Mission Control shows the login command again instead of the old gateway's results.
        checks = [{"capability": cap, "ok": False, "reason": "login", "result": MSG_NO_LOGIN}
                  for cap in features.values()]
    else:
        try:
            check_results = driver.check()
        except Exception as error:  # noqa: BLE001
            log(f"Check failed for {device_id}: {redact(str(error))}")
            check_results = {}
        checks = [
            {"capability": features[feature], "ok": ok, "result": redact(result),
             **({"reason": reason} if not ok and (reason := reach_reason_of(driver, result)) else {})}
            for feature, (ok, result) in check_results.items()
            if feature in features
        ]

    if not checks:
        return

    body: dict = {"agentVersion": VERSION, "checks": checks}
    # A camera that turns to saved views sends the presets it read with its checks (Steer gateway cameras).
    presets = getattr(driver, "presets_report", lambda: None)() if driver is not None else None
    if isinstance(presets, list):
        body["presets"] = presets
    try:
        call(config["server"], "POST",
             f"/api/gateway/devices/{device_id}/checks",
             body,
             token=config["token"])
    except (GatewayError, urllib.error.URLError, OSError) as error:
        if not already_reported(error):
            log(f"Couldn't post checks for {device.get('name', device_id)}: {redact(str(error))}")


#: device_id -> running Driver instance, so shutdown can release what they hold.
RUNNING: dict[str, object] = {}


#: device_id -> the login a running Driver was started with, to notice a new one.
LOGINS_IN_USE: dict[str, dict] = {}


def stop_driver(driver) -> None:
    """Stop a driver and give back what it holds on its device; never raises."""
    try:
        driver.stop()  # type: ignore[union-attr]
        release = getattr(driver, "release", None)
        if release is not None:
            release()
    except Exception:  # noqa: BLE001
        pass


def shutdown(signum=None, frame=None) -> None:
    """Stop every driver and give back what it holds on its device, then exit.

    A restart or an update stops the gateway this way; without it a camera's only
    motion listener stays taken until it expires.
    """
    for driver in list(RUNNING.values()):
        stop_driver(driver)
    RUNNING.clear()
    LOGINS_IN_USE.clear()
    sys.exit(0)


def login_signature() -> dict[str, tuple[int, int]]:
    """Each saved login file's change time and size: enough to notice a new login."""
    try:
        names = os.listdir(LOGINS_DIR)
    except OSError:
        return {}
    signature = {}
    for name in names:
        if name.endswith(".json"):
            try:
                stat = os.stat(os.path.join(LOGINS_DIR, name))
            except OSError:
                continue
            signature[name] = (stat.st_mtime_ns, stat.st_size)
    return signature


def wait_for_next_pass(seconds: float, sleep=time.sleep, signature=login_signature,
                       step: float = LOGIN_POLL_SECONDS) -> bool:
    """Wait up to ``seconds``, returning early (True) as soon as a login changes."""
    before = signature()
    waited = 0.0
    while waited < seconds:
        sleep(step)
        waited += step
        if signature() != before:
            return True
    return False


def sync_drivers(config: dict, devices: list, outbox: Outbox,
                 running: dict | None = None, in_use: dict | None = None) -> None:
    """One pass over the World's devices: stop removed ones, (re)start the rest, post checks."""
    running = RUNNING if running is None else running
    in_use = LOGINS_IN_USE if in_use is None else in_use
    current_ids = {d["id"] for d in devices}

    # Stop drivers for devices that have left; delete their logins
    for device_id in list(running.keys()):
        if device_id not in current_ids:
            stop_driver(running.pop(device_id))
            in_use.pop(device_id, None)
            delete_login(device_id)
            log(f"Device removed and login deleted: {device_id}")

    for device in devices:
        device_id = device["id"]
        name = device.get("name", device_id)
        proto = device.get("protocol", {})
        driver_class = DRIVERS.get((proto.get("slug"), proto.get("version")))
        login = load_login(device_id)

        # A new login (rerunning `login`, say after the device moved) replaces the
        # running driver; a login that was removed stops it.
        if device_id in running and login != in_use.get(device_id):
            stop_driver(running.pop(device_id))
            in_use.pop(device_id, None)
            log(f"Login changed for {name}: reconnecting" if login is not None
                else f"Login removed for {name}: stopped")

        # Start a driver if we have a login and the protocol is known
        if device_id not in running and driver_class is not None and login is not None:
            add_to_secrets(device, login)
            settings = load_settings(device_id) or device_settings(device)
            reporter = make_reporter(device, outbox)
            try:
                extra = ({"server": config.get("server", ""), "token": config.get("token", "")}
                         if driver_class is RtspOnvifDriver else {})
                driver = driver_class(device, login, settings, reporter, **extra)
                driver.start()
                running[device_id] = driver
                in_use[device_id] = login
                log(f"Driver started for {name}")
            except Exception as error:  # noqa: BLE001
                log(f"Failed to start driver for {device_id}: {redact(str(error))}")

        # A running driver that keeps parts of the device list (a camera's views and its owner's ranges) gets them again.
        update = getattr(running.get(device_id), "update_device", None)
        if callable(update):
            update(device)
        # And one that reads its settings as it goes (a camera's clip settings) reads them again, so a change made with
        # the settings command, such as turning clips off, holds from this pass without a restart.
        reread = getattr(running.get(device_id), "update_settings", None)
        if callable(reread):
            reread(load_settings(device_id) or device_settings(device))

        # Post checks for this device (one failing device never stops the others)
        try:
            post_checks(config, device, running.get(device_id), driver_class)
        except Exception as error:  # noqa: BLE001
            log(f"Unexpected check error for {device_id}: {redact(str(error))}")


def run_device_loop(config: dict, outbox: Outbox) -> None:
    while True:
        try:
            result = call(config["server"], "GET",
                          f"/api/gateway/devices?speaks={_speaks_param()}",
                          token=config["token"])
            devices: list = result.get("devices", [])  # type: ignore[union-attr]
        except (GatewayError, urllib.error.URLError, OSError) as error:
            if not already_reported(error):
                log(f"Couldn't get device list: {redact(str(error))}")
            wait_for_next_pass(DEVICE_LOOP_SECONDS)
            continue
        sync_drivers(config, devices, outbox)
        wait_for_next_pass(DEVICE_LOOP_SECONDS)


# --------------------------------------------------------- commands ---

def _get_devices(config: dict) -> list:
    try:
        result = call(config["server"], "GET",
                      f"/api/gateway/devices?speaks={_speaks_param()}",
                      token=config["token"])
        return result.get("devices", [])  # type: ignore[union-attr]
    except (GatewayError, urllib.error.URLError, OSError) as error:
        print(f"Couldn't reach Animates: {error}", file=sys.stderr, flush=True)
        return []


def computer_description(system: str | None = None, run=subprocess.run) -> str:
    """The computer's own name and what it runs, as its owner would recognise it: "Study Mac · macOS 15.6"."""
    system = system or platform.system()
    name = ""
    if system == "Darwin":
        try:
            name = run(["scutil", "--get", "ComputerName"], capture_output=True, text=True, timeout=5).stdout.strip()
        except (OSError, subprocess.SubprocessError):
            name = ""
        version = platform.mac_ver()[0]
        kind = f"macOS {version}" if version else "macOS"
    elif system == "Linux":
        kind = "Linux"
        try:
            with open("/etc/os-release", encoding="utf-8") as handle:
                for line in handle:
                    if line.startswith("PRETTY_NAME="):
                        kind = line.split("=", 1)[1].strip().strip('"') or kind
        except OSError:
            pass
    else:
        kind = f"{system} {platform.release()}".strip()
    name = name or platform.node().removesuffix(".local")
    return (f"{name} · {kind}" if name else kind)[:120]


def cmd_pair(args) -> int:
    try:
        result = call(args.server, "POST", "/api/gateway/pair", {
            "code": args.code,
            "computer": computer_description(),
            "speaks": [{"protocol": slug, "version": ver} for (slug, ver) in DRIVERS],
        })
    except (GatewayError, urllib.error.URLError, OSError) as error:
        print(f"Pairing failed: {error}", file=sys.stderr, flush=True)
        return 1
    config = {"server": args.server, "token": result["token"]}
    save_config(config)
    print(f"Paired with {result['gatewayName']} in {result['worldName']}.", flush=True)
    return 0


def cmd_run() -> int:
    config = load_config()
    outbox = Outbox(config["server"], config["token"])
    threading.Thread(target=outbox.forever, daemon=True).start()
    threading.Thread(target=claim_loop, args=(config,), daemon=True).start()
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    run_device_loop(config, outbox)
    return 0  # never returns normally


def cmd_login(args, tuya_client_factory=None) -> int:
    config = load_config()
    devices = _get_devices(config)
    if not devices:
        print("No devices assigned yet. Add devices in Mission Control first.", flush=True)
        return 0

    name = getattr(args, "name", None)
    if name:
        targets = [d for d in devices if d["name"].lower() == name.lower()]
        if not targets:
            names = ", ".join(d["name"] for d in devices)
            print(f"No device named '{name}'. Devices: {names}", file=sys.stderr, flush=True)
            return 1
    elif getattr(args, "missing", False):
        # The installer asks only for logins this computer doesn't have yet
        targets = [d for d in devices if load_login(d["id"]) is None]
        if not targets:
            print("Every device already has its login on this computer.", flush=True)
            return 0
    else:
        targets = [d for d in devices if load_login(d["id"]) is None] or devices

    for device in targets:
        print(f"\nDevice: {device['name']}", flush=True)
        login: dict = {}
        project = tuya_project_to_reuse(device, devices)
        if project is not None and input(
                f"  Use the same Tuya project as {project[0]}? [Y/n] ").strip().lower() in ("", "y", "yes"):
            login.update(project[1])
        account = tapo_account_to_reuse(device, devices)
        if account is not None and input(
                f"  Use the same Tapo account as {account[0]}? [Y/n] ").strip().lower() in ("", "y", "yes"):
            login.update(account[1])
        tuya = device.get("protocol", {}).get("slug") == "tuya-cloud"
        fields = list(device.get("connectionFields", {}).items())
        if tuya:  # the device is picked from the project's own list, so the project's login is asked first
            fields.sort(key=lambda item: item[0] == "deviceId")
        for field_name, field_def in fields:
            if field_name in login:
                continue
            if tuya and field_name == "deviceId":
                picked = pick_tuya_device(login, device, devices, tuya_client_factory or TuyaClient)
                if picked:
                    login[field_name] = picked
                    continue
            label = field_def.get("label", field_name)
            default = field_def.get("default")
            is_secret = field_def.get("secret", False)
            choices = field_def.get("choices")
            prompt = f"  {label}"
            if choices:
                prompt += f" ({', '.join(str(c) for c in choices)})"
            if default is not None:
                prompt += f" [{default}]"
            prompt += ": "
            while True:
                value = getpass.getpass(prompt) if is_secret else input(prompt).strip()
                if not value and default is not None:
                    value = str(default)
                if not choices or value in choices:
                    break
                print(f"  Choose one of: {', '.join(str(c) for c in choices)}.", flush=True)
            login[field_name] = value
        save_login(device["id"], login)
        print("  Saved. A running gateway reconnects with it within a few seconds.", flush=True)

    return 0


TUYA_PROJECT_FIELDS = ("dataCenter", "accessId", "accessSecret")


def tuya_project_to_reuse(device: dict, devices: list) -> tuple[str, dict] | None:
    """Another Tuya device's saved project login (never its device id), to offer for this one."""
    if device.get("protocol", {}).get("slug") != "tuya-cloud":
        return None
    for other in devices:
        if other["id"] == device["id"] or other.get("protocol", {}).get("slug") != "tuya-cloud":
            continue
        saved = load_login(other["id"])
        if saved and all(saved.get(name) for name in TUYA_PROJECT_FIELDS):
            return other["name"], {name: saved[name] for name in TUYA_PROJECT_FIELDS}
    return None


#: The most devices a Tuya project's list is read for, page by page.
TUYA_LIST_PAGES = 20


def tuya_project_devices(project: dict, client_factory=TuyaClient) -> list:
    """The devices in the app accounts linked to a Tuya project: only each one's name, id and whether it is online.

    Tuya's answer also carries each device's local key, address and location, which are never kept or shown.
    """
    client = client_factory({name: project[name] for name in TUYA_PROJECT_FIELDS})
    listed: list = []
    last_row_key = ""
    for _ in range(TUYA_LIST_PAGES):
        query = {"size": "50", **({"last_row_key": last_row_key} if last_row_key else {})}
        result = client.request("GET", "/v1.0/iot-01/associated-users/devices", query)
        result = result if isinstance(result, dict) else {}
        for item in result.get("devices") or []:
            if isinstance(item, dict) and item.get("id"):
                listed.append({"id": str(item["id"]), "name": str(item.get("name") or "").strip() or "A device with no name",
                               "online": bool(item.get("online"))})
        last_row_key = str(result.get("last_row_key") or "")
        if not result.get("has_more") or not last_row_key:
            break
    return listed


def pick_tuya_device(login: dict, device: dict, devices: list, client_factory=TuyaClient) -> str | None:
    """Lets the owner pick this device from their Tuya project's list, by its name in the Smart Life app.

    Returns its Tuya device id, or None when the list can't be read or holds nothing new, so the id is typed instead.
    Devices another device on this gateway already uses are left out.
    """
    if not all(login.get(name) for name in TUYA_PROJECT_FIELDS):
        return None
    try:
        listed = tuya_project_devices(login, client_factory)
    except TuyaError as error:
        print(f"  Couldn't list your Tuya project's devices, so type the device id instead. ({error})", flush=True)
        return None
    taken = set()
    for other in devices:
        saved = load_login(other["id"]) if other["id"] != device["id"] else None
        if saved and saved.get("deviceId"):
            taken.add(saved["deviceId"])
    choices = [item for item in listed if item["id"] not in taken]
    if not choices:
        print("  Your Tuya project lists no device that isn't set up already. Check that your Smart Life account is "
              "linked to the project, or type the device id.", flush=True)
        return None
    print("  Devices in your Smart Life account:", flush=True)
    for number, item in enumerate(choices, 1):
        print(f"    {number}. {item['name']}{'' if item['online'] else ' (offline)'}", flush=True)
    only = len(choices) == 1
    while True:
        answer = input(f"  Which one is {device['name']}? (1-{len(choices)}, or type a Tuya device id)"
                       f"{' [1]' if only else ''}: ").strip()
        if not answer and only:
            return choices[0]["id"]
        if answer.isdigit() and 1 <= int(answer) <= len(choices):
            return choices[int(answer) - 1]["id"]
        if answer and not answer.isdigit():
            return answer
        print(f"  Choose a number from 1 to {len(choices)}.", flush=True)


TAPO_ACCOUNT_FIELDS = ("email", "password")


def tapo_account_to_reuse(device: dict, devices: list) -> tuple[str, dict] | None:
    """Another Tapo device's saved account (never its address), to offer for this one."""
    if device.get("protocol", {}).get("slug") != "tapo-local":
        return None
    for other in devices:
        if other["id"] == device["id"] or other.get("protocol", {}).get("slug") != "tapo-local":
            continue
        saved = load_login(other["id"])
        if saved and all(saved.get(name) for name in TAPO_ACCOUNT_FIELDS):
            return other["name"], {name: saved[name] for name in TAPO_ACCOUNT_FIELDS}
    return None


def cmd_tuya_codes(args, client_factory=TuyaClient) -> int:
    """Prints each linked Tuya device's own capability list. Sends nothing to the device."""
    config = load_config()
    devices = [d for d in _get_devices(config) if d.get("protocol", {}).get("slug") == "tuya-cloud"]
    name = getattr(args, "name", None)
    if name:
        devices = [d for d in devices if d["name"].lower() == name.lower()]
    if not devices:
        print("No Tuya device found. Add one in Mission Control and run login first.", file=sys.stderr, flush=True)
        return 1
    status = 0
    for device in devices:
        login = load_login(device["id"])
        if login is None:
            print(f"{device['name']}: needs login (run: {login_command(device['name'])})", flush=True)
            status = 1
            continue
        add_to_secrets(device, login)
        try:
            result = client_factory(login).request(
                "GET", f"/v1.0/iot-03/devices/{urllib.parse.quote(str(login.get('deviceId', '')), safe='')}/specification")
        except TuyaError as error:
            print(f"{device['name']}: {redact(str(error))}", file=sys.stderr, flush=True)
            status = 1
            continue
        print("\n".join(format_codes(device["name"], parse_spec(result))), flush=True)
    return status


def cmd_settings(args) -> int:
    config = load_config()
    devices = _get_devices(config)
    if not devices:
        print("No devices assigned yet.", flush=True)
        return 0

    name = getattr(args, "name", None)
    if name:
        targets = [d for d in devices if d["name"].lower() == name.lower()]
        if not targets:
            names = ", ".join(d["name"] for d in devices)
            print(f"No device named '{name}'. Devices: {names}", file=sys.stderr, flush=True)
            return 1
    else:
        targets = devices

    for device in targets:
        print(f"\nDevice: {device['name']}", flush=True)
        current = load_settings(device["id"]) or device_settings(device)
        new_settings: dict = {}
        for field_name, field_def in device.get("settings", {}).items():
            label = field_def.get("label", field_name)
            unit = field_def.get("unit", "")
            min_val = field_def.get("min")
            max_val = field_def.get("max")
            cur = current.get(field_name, field_def.get("default"))
            prompt = f"  {label}"
            if min_val is not None and max_val is not None:
                prompt += f" ({min_val}–{max_val} {unit})"
            if cur is not None:
                prompt += f" [{cur}]"
            prompt += ": "
            raw = input(prompt).strip()
            if not raw and cur is not None:
                new_settings[field_name] = cur
            elif unit == "path":
                # A stream path (clipStreamPath) is text: any non-empty path, without spaces or the stream's own slash.
                if raw and not any(ch.isspace() for ch in raw):
                    new_settings[field_name] = raw.lstrip("/")
                else:
                    print(f"  Invalid; keeping {cur}.", flush=True)
                    if cur is not None:
                        new_settings[field_name] = cur
            else:
                try:
                    value = int(raw)
                    if min_val is not None:
                        value = max(int(min_val), value)
                    if max_val is not None:
                        value = min(int(max_val), value)
                    new_settings[field_name] = value
                except ValueError:
                    print(f"  Invalid; keeping {cur}.", flush=True)
                    if cur is not None:
                        new_settings[field_name] = cur
        save_settings(device["id"], new_settings)
        print("  Saved.", flush=True)

    return 0


def cmd_status() -> int:
    config = load_config()
    devices = _get_devices(config)
    if not devices:
        print("No devices assigned.", flush=True)
        return 0
    for device in devices:
        has_login = load_login(device["id"]) is not None
        proto = device.get("protocol", {})
        known = (proto.get("slug"), proto.get("version")) in DRIVERS
        status_parts = []
        if not has_login:
            status_parts.append(f"needs login (run: {login_command(device['name'])})")
        if not known:
            status_parts.append("protocol unknown (run: animates_gateway.py update)")
        status = ", ".join(status_parts) if status_parts else "login saved"
        print(f"  {device['name']}: {status}", flush=True)
    return 0


def cmd_update(config: dict) -> int:
    server = config["server"]
    url = server.rstrip("/") + "/api/gateway/gateway.py"
    try:
        req = urllib.request.Request(url, headers={"user-agent": f"animates-gateway/{VERSION}"})
        with urllib.request.urlopen(req, timeout=30) as resp:
            new_code = resp.read()
    except (urllib.error.URLError, OSError) as error:
        print(f"Couldn't download update: {error}", file=sys.stderr, flush=True)
        return 1

    with tempfile.NamedTemporaryFile(delete=False, suffix=".py") as f:
        f.write(new_code)
        temp_path = f.name

    try:
        result = subprocess.run(
            ["python3", "-m", "py_compile", temp_path],
            capture_output=True, timeout=10)
        if result.returncode != 0:
            print("The downloaded program has syntax errors; not installing.", file=sys.stderr, flush=True)
            return 1
    except (OSError, subprocess.SubprocessError) as error:
        print(f"Couldn't check the program: {error}", file=sys.stderr, flush=True)
        return 1
    finally:
        try:
            os.unlink(temp_path)
        except OSError:
            pass

    # Write atomically beside the current script
    current = os.path.abspath(sys.argv[0])
    fd = os.open(current + ".new", os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o755)
    with os.fdopen(fd, "wb") as handle:
        handle.write(new_code)
    os.replace(current + ".new", current)
    print("Updated. Restarting…", flush=True)

    system = platform.system()
    if system == "Darwin":
        subprocess.run(
            ["launchctl", "kickstart", "-k",
             f"gui/{os.getuid()}/world.animates.gateway"],
            capture_output=True)
    elif system == "Linux":
        subprocess.run(
            ["systemctl", "--user", "restart", "animates-gateway"],
            capture_output=True)

    ask_for_missing_logins(current)
    return 0


def ask_for_missing_logins(program: str, run=subprocess.run, interactive: bool | None = None) -> None:
    """After an update, the new program asks for each device that has no login here, so a device that moved to this
    gateway is never left waiting unseen. Without a terminal to type into, it lists them with their commands instead."""
    if interactive is None:
        interactive = sys.stdin.isatty()
    command = "login" if interactive else "status"
    try:
        # The owner may take their time typing a login, so only the listing has a time limit.
        run([sys.executable, program, command, *(["--missing"] if interactive else [])],
            **({} if interactive else {"timeout": 120}))
    except (OSError, subprocess.SubprocessError) as error:
        print(f"Couldn't check for devices that need a login: {error}", file=sys.stderr, flush=True)


# ---------------------------------------------------------------- main ---

def main() -> int:
    parser = argparse.ArgumentParser(description="Animates gateway")
    commands = parser.add_subparsers(dest="command", required=True)

    pair_p = commands.add_parser("pair", help="pair with a one-time code")
    pair_p.add_argument("--server", required=True)
    pair_p.add_argument("--code", required=True)

    commands.add_parser("run", help="run the gateway service")

    login_p = commands.add_parser("login", help="enter device credentials")
    login_p.add_argument("name", nargs="?", help="device name (all without login if omitted)")
    login_p.add_argument("--missing", action="store_true", help="only devices without a login here")

    settings_p = commands.add_parser("settings", help="change device settings")
    settings_p.add_argument("name", nargs="?", help="device name (all if omitted)")

    codes_p = commands.add_parser("tuya-codes", help="list a Tuya device's own status and command codes")
    codes_p.add_argument("name", nargs="?", help="device name (all Tuya devices if omitted)")

    commands.add_parser("status", help="list devices and reachability")
    commands.add_parser("update", help="download and restart with the latest version")
    tools_p = commands.add_parser("tools", help="check for programs this gateway needs")
    tools_p.add_argument("--offer", action="store_true", help="offer to install what's missing")

    args = parser.parse_args()

    if args.command == "pair":
        return cmd_pair(args)
    if args.command == "run":
        return cmd_run()
    if args.command == "login":
        return cmd_login(args)
    if args.command == "settings":
        return cmd_settings(args)
    if args.command == "status":
        return cmd_status()
    if args.command == "tuya-codes":
        return cmd_tuya_codes(args)
    if args.command == "tools":
        try:
            assigned = _get_devices(load_config())
        except Exception:  # noqa: BLE001 - no pairing yet: nothing is assigned
            assigned = []
        return cmd_tools(args.offer, devices=assigned)
    if args.command == "update":
        try:
            config = load_config()
        except (OSError, ValueError) as error:
            print(f"No config found: {error}. Run pair first.", file=sys.stderr, flush=True)
            return 1
        return cmd_update(config)

    return 1


if __name__ == "__main__":
    sys.exit(main())
