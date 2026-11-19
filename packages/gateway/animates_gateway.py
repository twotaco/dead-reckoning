#!/usr/bin/env python3
"""Animates gateway program.

Runs on a home computer and reaches Wi-Fi devices that can't reach Animates
themselves. Each assigned device keeps its own card, capabilities, and Mate.

    python3 animates_gateway.py pair --server https://... --code CODE
    python3 animates_gateway.py run           # the service
    python3 animates_gateway.py login [name]  # enter device credentials
    python3 animates_gateway.py settings [name]  # change device settings
    python3 animates_gateway.py status        # list devices and reachability
    python3 animates_gateway.py update        # download and restart

Standard library only, Python 3.9 or later.
"""
from __future__ import annotations

import argparse
import base64
import calendar
import getpass
import hashlib
import json
import os
import platform
import queue
import re
import shutil
import signal
import subprocess
import sys
import tempfile
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
import xml.etree.ElementTree as ET

VERSION = "0.1.8"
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

# Every secret field value and every username, once loaded. log() and errors pass through redact().
SECRETS: set[str] = set()


def redact(text: str) -> str:
    for secret in SECRETS:
        if secret:
            text = text.replace(secret, "***")
    return text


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
        with urllib.request.urlopen(request, timeout=30) as response:
            return json.loads(response.read().decode("utf-8") or "{}")
    except urllib.error.HTTPError as error:
        try:
            message = json.loads(error.read().decode("utf-8")).get("message")
        except Exception:  # noqa: BLE001
            message = None
        raise GatewayError(error.code, message or f"Animates answered {error.code}.") from None


def upload_still_for_device(server: str, token: str, device_id: str, jpeg: bytes) -> str:
    request = urllib.request.Request(
        server.rstrip("/") + f"/api/gateway/devices/{device_id}/stills",
        data=jpeg, method="POST")
    request.add_header("user-agent", f"animates-gateway/{VERSION}")
    request.add_header("content-type", "image/jpeg")
    request.add_header("authorization", f"Bearer {token}")
    try:
        with urllib.request.urlopen(request, timeout=60) as response:
            return json.loads(response.read().decode("utf-8"))["mediaId"]
    except urllib.error.HTTPError as error:
        raise GatewayError(error.code, f"Animates answered {error.code} to the picture.") from None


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


def device_settings(device: dict) -> dict:
    """Registry defaults for a device's Protocol_Settings."""
    return {k: v["default"] for k, v in device.get("settings", {}).items() if "default" in v}


def add_to_secrets(device: dict, login: dict) -> None:
    """Record secret field values and usernames so redact() can scrub them."""
    for field_name, field_def in device.get("connectionFields", {}).items():
        value = login.get(field_name)
        if value and isinstance(value, str):
            if field_def.get("secret") or field_name == "username":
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


def detection_summary(name: str) -> str:
    """What a detection's start is called in the Channel, in the camera's own words."""
    if name == "IsMotion":
        return "Motion in view."
    bare = name[2:] if name.startswith("Is") and len(name) > 2 else name
    words = re.sub(r"(?<=[a-z0-9])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", bare).lower()
    return f"The camera's own detection reported: {words}."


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


def cmd_tools(offer: bool, ask=input, which=shutil.which, run=subprocess.run) -> int:
    """Says which programs are missing and, with offer, offers to install each one."""
    missing = missing_tools(which)
    if not missing:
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
    return 0


# --------------------------------------------------- rtsp-onvif driver ---


class RtspOnvifDriver:
    """Speaks RTSP (stills via ffmpeg) and ONVIF events (motion via SOAP 1.2)."""

    protocol = "rtsp-onvif"
    version = 1
    checkable_features = frozenset({"still", "motion"})
    #: Programs this driver needs on the computer, and what for.
    needs = {"ffmpeg": "to take pictures from cameras"}

    def __init__(self, device: dict, login: dict, settings: dict, report) -> None:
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
        return dict(self._check_status)

    def start(self) -> None:
        self._stop_event.clear()
        threading.Thread(target=self._motion_loop, daemon=True).start()
        threading.Thread(target=self._still_loop, daemon=True).start()

    def stop(self) -> None:
        self._stop_event.set()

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
        self._last_motion_at = time.time()
        jpeg, _ = self._take_still()
        summary = detection_summary(name)
        if jpeg is None:
            summary = summary[:-1] + "; the picture didn't come."
        details = {"detection": name, "topic": message["topic"], "source": message["source"], "data": message["data"]}
        self._report("motion", summary, jpeg, details)

    # ------------------------------------------------------------------ routine stills

    def _still_loop(self) -> None:
        still_minutes = int(self._settings.get("stillMinutes", 30))
        interval = still_minutes * 60
        last_still_at = time.time()
        while not self._stop_event.is_set():
            self._stop_event.wait(60)
            now = time.time()
            if not routine_still_due(now, last_still_at, self._last_motion_at, interval):
                continue
            # Only send routine stills while the still check is passing
            if not self._check_status.get("still", (False, ""))[0]:
                last_still_at = now
                continue
            jpeg, _ = self._take_still()
            if jpeg is not None:
                self._report("still", "A routine still.", jpeg)
            last_still_at = now


def routine_still_due(now: float, last_still_at: float, last_motion_at: float, interval: float) -> bool:
    """A routine still is due once the interval has passed since the last picture of either kind.

    Counting from the last motion itself, not from when the loop noticed it, so motion
    seconds before a check doesn't push the still a whole interval later.
    """
    return now >= max(last_still_at, last_motion_at) + interval


# Registry of drivers by (protocol, version).
DRIVERS: dict[tuple[str, int], type] = {
    (RtspOnvifDriver.protocol, RtspOnvifDriver.version): RtspOnvifDriver,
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
                picture: bytes | None = None) -> None:
        with self._lock:
            self._count += 1
            key = f"{int(time.time() * 1000)}-{self._count}"
        item: dict = {
            "device_id": device_id,
            "observationType": observation_type,
            "at": iso_now(),
            "fact": fact,
            "key": key,
            "_still": picture,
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
            delay = 5
            while True:
                try:
                    if picture is not None:
                        try:
                            media_id = upload_still_for_device(
                                self.server, self.token, device_id, picture)
                            item["mediaIds"] = [media_id]
                        except (GatewayError, urllib.error.URLError, OSError) as error:
                            log(f"Couldn't upload picture: {redact(str(error))}. Sending without it.")
                        picture = None
                    call(self.server, "POST",
                         f"/api/gateway/devices/{device_id}/observations",
                         item, token=self.token)
                    log(f"Sent: {item['fact'].get('summary', item['observationType'])}")
                    break
                except GatewayError as error:
                    log(f"Animates refused an observation: {redact(str(error))}")
                    if error.status != 401 and error.status < 500:
                        break
                except (urllib.error.URLError, OSError) as error:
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

    def report(feature: str, summary: str, picture: bytes | None = None, details: dict | None = None) -> None:
        capability = features.get(feature)
        if capability is None:
            return
        fact = {"summary": redact(summary)}
        if details:
            fact.update(json.loads(redact(json.dumps(details))))
        outbox.enqueue(device_id, capability, fact, picture)

    return report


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
        return  # no login yet, skip
    else:
        try:
            check_results = driver.check()
        except Exception as error:  # noqa: BLE001
            log(f"Check failed for {device_id}: {redact(str(error))}")
            check_results = {}
        checks = [
            {"capability": features[feature], "ok": ok, "result": result}
            for feature, (ok, result) in check_results.items()
            if feature in features
        ]

    if not checks:
        return

    try:
        call(config["server"], "POST",
             f"/api/gateway/devices/{device_id}/checks",
             {"agentVersion": VERSION, "checks": checks},
             token=config["token"])
    except (GatewayError, urllib.error.URLError, OSError) as error:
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
                driver = driver_class(device, login, settings, reporter)
                driver.start()
                running[device_id] = driver
                in_use[device_id] = login
                log(f"Driver started for {name}")
            except Exception as error:  # noqa: BLE001
                log(f"Failed to start driver for {device_id}: {redact(str(error))}")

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
    signal.signal(signal.SIGTERM, shutdown)
    signal.signal(signal.SIGINT, shutdown)
    run_device_loop(config, outbox)
    return 0  # never returns normally


def cmd_login(args) -> int:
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
        for field_name, field_def in device.get("connectionFields", {}).items():
            label = field_def.get("label", field_name)
            default = field_def.get("default")
            is_secret = field_def.get("secret", False)
            prompt = f"  {label}"
            if default is not None:
                prompt += f" [{default}]"
            prompt += ": "
            if is_secret:
                value = getpass.getpass(prompt)
            else:
                value = input(prompt).strip()
            if not value and default is not None:
                value = str(default)
            login[field_name] = value
        save_login(device["id"], login)
        print("  Saved. A running gateway reconnects with it within a few seconds.", flush=True)

    return 0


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
            status_parts.append("needs login (run: animates_gateway.py login)")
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

    return 0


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
    if args.command == "tools":
        return cmd_tools(args.offer)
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
