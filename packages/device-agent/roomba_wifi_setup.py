#!/usr/bin/env python3
"""Puts a Roomba (tested: 960, R960060, firmware v2.4.6-3) on home Wi-Fi without the iRobot app,
then checks local control works. Nothing here moves the robot.

Run it yourself in Terminal (it asks for the Wi-Fi password without showing it):
    1. Robot on its dock; hold HOME + SPOT until it chimes (its setup network Roomba-<robot id> appears).
    2. python3 roomba_wifi_setup.py --plain
    3. Join the Mac to Roomba-<robot id> when asked; after "Done on the setup network", rejoin home Wi-Fi.

Steps: ask the robot who it is (broadcast "irobotmcs" to UDP 5678), set its local password over its
setup network (192.168.10.1:8883, MQTT Authentication Exchange 0xf0 + efcc3b2900 + password), log in
over MQTT with the robot id as client id and username, send the Wi-Fi details, tell it to join, then
find it on the home network and log in locally. Based on kumy/roomba-wifi-initial-provisioning and
v6ak/Roomba980-Python-WiFi-only.

What this 960 needed (2026-11-11):
- TLS with OpenSSL 3 only works with OP_LEGACY_SERVER_CONNECT and SECLEVEL=0 (it negotiated
  TLSv1.2 DHE-RSA-AES256-SHA256). Without them the handshake fails, and the immediate retry is
  refused because the robot takes one connection at a time.
- The Wi-Fi name hex-encoded, the Wi-Fi password as plain text (--plain), even though discovery
  reports protocol "3". Hex password: the robot tries, fails, and its Wi-Fi light flashes red.
- 2.4 GHz WPA2 network. The iRobot app's own setup failed at its cloud step on two routers.
- Once set, the robot won't take a new local password in setup mode (it answers 7 bytes), so the
  saved one is reused. --new-password sets a fresh one (may need a reset first).

The robot login (robot id, password, address) is saved to ~/.animates/roomba-local.json (mode 600)
and the log to ~/.animates/roomba_wifi_setup.log. Secrets are never printed.
"""
import getpass
import json
import os
import random
import socket
import ssl
import string
import struct
import sys
import time
import warnings

HERE = os.path.expanduser("~/.animates")
os.makedirs(HERE, mode=0o700, exist_ok=True)
LOG = os.path.join(HERE, "roomba_wifi_setup.log")
CREDS = os.path.join(HERE, "roomba-local.json")
AP_HOST, PORT = "192.168.10.1", 8883
DEFAULT_BLID = "3117440C10925780"
DEFAULT_SSID = "OishiiRamen-A"


def log(message: str) -> None:
    line = time.strftime("%H:%M:%S ") + message
    print(line, flush=True)
    with open(LOG, "a") as f:
        f.write(line + "\n")


def robot_context() -> ssl.SSLContext:
    """TLS the way these robots need it with OpenSSL 3: their old TLS stack lacks secure renegotiation
    (RFC 5746), which OpenSSL 3 refuses unless OP_LEGACY_SERVER_CONNECT is set; old ciphers need SECLEVEL=0."""
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    ctx.check_hostname = False
    ctx.verify_mode = ssl.CERT_NONE  # the robot's certificate is self-signed
    ctx.options |= getattr(ssl, "OP_LEGACY_SERVER_CONNECT", 0x4)
    with warnings.catch_warnings():
        warnings.simplefilter("ignore", DeprecationWarning)
        ctx.minimum_version = ssl.TLSVersion.TLSv1  # in case its firmware predates TLS 1.2
    ctx.set_ciphers("DEFAULT:AES128-SHA256:AES256-SHA:AES128-SHA@SECLEVEL=0")
    return ctx


def tls(host: str, timeout: float = 10, patience: float = 120) -> ssl.SSLSocket:
    """One connection at a time; after any failure, give the robot time to free its single slot."""
    end = time.time() + patience
    while True:
        try:
            raw = socket.create_connection((host, PORT), timeout=timeout)
        except OSError as error:
            log(f"  connect: {error.__class__.__name__}: {error}")
            if time.time() > end:
                raise
            if host == AP_HOST:
                robot_protocol()
            else:
                time.sleep(3)
            continue
        try:
            sock = robot_context().wrap_socket(raw)
            log(f"  secure connection made ({sock.version()}, {sock.cipher()[0]})")
            return sock
        except (OSError, ssl.SSLError) as error:
            raw.close()
            log(f"  handshake failed: {error.__class__.__name__}: {error}")
            if time.time() > end:
                raise
            time.sleep(8)  # let the robot free its one connection before trying again


def remaining_length(n: int) -> bytes:
    out = b""
    while True:
        byte, n = n % 128, n // 128
        out += bytes([byte | (0x80 if n else 0)])
        if not n:
            return out


def text(s) -> bytes:
    b = s if isinstance(s, bytes) else s.encode()
    return struct.pack("!H", len(b)) + b


def read_packet(sock, timeout: float):
    sock.settimeout(timeout)
    head = sock.recv(1)
    if not head:
        return None, b""
    mult, length = 1, 0
    while True:
        byte = sock.recv(1)[0]
        length += (byte & 0x7F) * mult
        if not byte & 0x80:
            break
        mult *= 128
    body = b""
    while len(body) < length:
        chunk = sock.recv(length - len(body))
        if not chunk:
            break
        body += chunk
    return head[0], body


def mqtt_connect(host: str, blid: str, password: str) -> ssl.SSLSocket:
    sock = tls(host)
    var = text("MQTT") + bytes([4, 0xC2]) + struct.pack("!H", 60)
    payload = text(blid) + text(blid) + text(password)
    body = var + payload
    sock.sendall(bytes([0x10]) + remaining_length(len(body)) + body)
    kind, ack = read_packet(sock, 10)
    if kind != 0x20 or len(ack) < 2 or ack[1] != 0:
        raise RuntimeError(f"robot refused the login (reply {kind}, {ack.hex()})")
    return sock


def publish(sock, topic: str, payload: dict) -> None:
    body = text(topic) + json.dumps(payload).encode()
    sock.sendall(bytes([0x30]) + remaining_length(len(body)) + body)


def on_setup_network() -> bool:
    """True once this Mac has an address on the robot's network. Sends nothing to the robot."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    try:
        s.connect((AP_HOST, 9))
        return s.getsockname()[0].startswith("192.168.10.")
    except OSError:
        return False
    finally:
        s.close()


def wait_for_setup_network(seconds: int) -> bool:
    log(f"Waiting up to {seconds // 60} min for the Roomba's setup network...")
    end = time.time() + seconds
    while time.time() < end:
        if on_setup_network():
            time.sleep(5)  # let the robot settle before the first connection
            return True
        time.sleep(2)
    return False


def set_robot_password(password: str) -> bool:
    payload = b"\xef\xcc\x3b\x29\x00" + password.encode()
    sock = tls(AP_HOST)
    sock.sendall(b"\xf0" + bytes([len(payload)]) + payload)
    data = b""
    sock.settimeout(10)
    try:
        while len(data) < len(payload) + 2:
            chunk = sock.recv(1024)
            if not chunk:
                break
            data += chunk
    except OSError:
        pass
    sock.close()
    log(f"Robot answered the password packet with {len(data)} bytes.")
    return len(data) > 7


def robot_protocol() -> str:
    """Wakes the robot exactly as roomba_ap_check.py does (the only sequence that found port 8883 open):
    broadcast iRobot discovery, then touch the other ports one second apart. Returns its protocol version."""
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    s.settimeout(1)
    version = None
    for _ in range(6):
        for target in (AP_HOST, "192.168.10.255", "255.255.255.255"):
            try:
                s.sendto(b"irobotmcs", (target, 5678))
            except OSError:
                pass
        try:
            data, _ = s.recvfrom(4096)
            if data != b"irobotmcs":
                version = str(json.loads(data).get("ver", "3"))
                break
        except (OSError, ValueError):
            pass
    s.close()
    log(f"  discovery: {'robot answered, protocol ' + version if version else 'no answer'}")
    for port in (80, 443, 1883, 8080, 8443):
        try:
            socket.create_connection((AP_HOST, port), timeout=3).close()
        except OSError:
            pass
        time.sleep(1)
    return version or "3"


def find_on_home_network(seconds: int = 120):
    log("Looking for the Roomba on the home network (iRobot discovery)...")
    s = socket.socket(socket.AF_INET, socket.SOCK_DGRAM)
    s.setsockopt(socket.SOL_SOCKET, socket.SO_BROADCAST, 1)
    s.settimeout(1)
    end = time.time() + seconds
    while time.time() < end:
        for target in ("255.255.255.255", "192.168.11.255"):
            try:
                s.sendto(b"irobotmcs", (target, 5678))
            except OSError:
                pass
        try:
            data, (ip, _) = s.recvfrom(4096)
        except OSError:
            continue
        if data == b"irobotmcs":
            continue
        try:
            info = json.loads(data)
        except ValueError:
            info = {}
        log(f"Found it at {ip}: {info.get('robotname')} {info.get('sku')} firmware {info.get('sw')}")
        return ip
    return None


def read_state(ip: str, blid: str, password: str) -> None:
    sock = mqtt_connect(ip, blid, password)
    log("Logged in to the Roomba locally. Reading its state for 8 seconds...")
    state, end = {}, time.time() + 8
    while time.time() < end:
        try:
            kind, body = read_packet(sock, max(0.1, end - time.time()))
        except (OSError, IndexError):
            break
        if kind is None:
            break
        if kind >> 4 == 3:
            topic_len = struct.unpack("!H", body[:2])[0]
            try:
                reported = json.loads(body[2 + topic_len:]).get("state", {}).get("reported", {})
                state.update(reported)
            except ValueError:
                pass
    sock.sendall(b"\xe0\x00")
    sock.close()
    mission = state.get("cleanMissionStatus", {})
    log(f"State: name={state.get('name')!r} battery={state.get('batPct')}% "
        f"phase={mission.get('phase')!r} firmware={state.get('softwareVer')!r} "
        f"({len(state)} fields)")


def main() -> None:
    blid = input(f"Robot ID [{DEFAULT_BLID}]: ").strip() or DEFAULT_BLID
    ssid = input(f"Home Wi-Fi name, 2.4 GHz [{DEFAULT_SSID}]: ").strip() or DEFAULT_SSID
    wifi_password = getpass.getpass("Home Wi-Fi password (hidden): ")
    if not wifi_password:
        sys.exit("No password given.")

    robot_password = None
    try:
        with open(CREDS) as f:
            saved = json.load(f)
        if saved.get("blid") == blid and saved.get("password") and "--new-password" not in sys.argv:
            robot_password = saved["password"]  # the robot already has this one; keep it
    except (OSError, ValueError):
        pass
    reused = robot_password is not None
    robot_password = robot_password or f":1:{int(time.time())}:" + "".join(
        random.SystemRandom().choice(string.ascii_letters + string.digits) for _ in range(16))
    with open(os.open(CREDS, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600), "w") as f:
        json.dump({"blid": blid, "password": robot_password, "ip": None}, f)

    print(f"\nNow open the Wi-Fi menu and join  Roomba-{blid}  (the Mac will lose internet for a few minutes).")
    if not wait_for_setup_network(600):
        sys.exit("Never reached the Roomba's setup network. Is it still in setup mode (HOME + SPOT)?")

    # Ask the robot who it is first, as the iRobot app and v6ak's tool do.
    protocol = robot_protocol()
    log(f"On the Roomba's setup network. Robot protocol version: {protocol}")
    if reused:
        log("Using the local password the robot already has (saved from an earlier run).")
    else:
        log("Setting its local password...")
        try:
            accepted = set_robot_password(robot_password)
        except OSError as error:
            sys.exit(f"Couldn't reach the robot on its setup network ({error}). "
                     "Put it back in setup mode (HOME + SPOT) and run this again.")
        if not accepted:
            sys.exit("The robot didn't accept the password. Reboot it (hold CLEAN until all lights flash, then release), "
                     "hold HOME + SPOT until it chimes, and run this again.")
        time.sleep(2)

    # v6ak/kFYatek: protocol "ver" 2 takes the password as text, later ones (an i3) as hex.
    # kumy's 960 took it as text. --plain forces text; --hex forces hex.
    plain = "--plain" in sys.argv or ("--hex" not in sys.argv and protocol == "2")
    secret = wifi_password if plain else wifi_password.encode().hex()
    log(f"Sending Wi-Fi details for {ssid!r} (password as {'plain text' if plain else 'hex'}) and asking it to join...")
    try:
        sock = mqtt_connect(AP_HOST, blid, robot_password)
    except RuntimeError as error:
        sys.exit(f"Login to the robot failed: {error}. Run again with --new-password to set a fresh one.")
    time.sleep(1)
    steps = [
        ("wifictl", {"state": {"wactivate": False}}),
        ("wifictl", {"state": {"utctime": int(time.time())}}),
        ("wifictl", {"state": {"localtimeoffset": -time.timezone // 60}}),
        ("delta", {"state": {"timezone": "Asia/Tokyo"}}),
        ("wifictl", {"state": {"wlcfg": {"pass": secret, "sec": 7, "ssid": ssid.encode().hex()}}}),
        ("wifictl", {"state": {"chkssid": True}}),
        ("wifictl", {"state": {"wactivate": True}}),
        ("wifictl", {"state": {"get": "netinfo"}}),
        ("wifictl", {"state": {"uap": False}}),
    ]
    for topic, payload in steps:
        name = next(iter(payload["state"]))
        log(f"  {topic} {name}")
        publish(sock, topic, payload)
        time.sleep(1.5)
    try:
        sock.sendall(b"\xe0\x00")
        sock.close()
    except OSError:
        pass
    wifi_password = secret = None

    print("\nDone on the setup network. The Roomba's Wi-Fi light should turn solid white within a minute.")
    print("Rejoin your home Wi-Fi now if the Mac doesn't do it by itself.")
    time.sleep(20)
    ip = find_on_home_network(180)
    if not ip:
        log("Didn't find the Roomba on the home network. Tell Claude; the log is in roomba_wifi_setup.log.")
        return
    with open(CREDS, "w") as f:
        json.dump({"blid": blid, "password": robot_password, "ip": ip}, f)
    try:
        read_state(ip, blid, robot_password)
    except Exception as error:  # report, don't crash
        log(f"Found it, but the local login failed: {error}")
        return
    log("Success: the Roomba is on Wi-Fi and answers locally. Tell Claude.")


if __name__ == "__main__":
    main()
