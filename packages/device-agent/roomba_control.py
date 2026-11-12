#!/usr/bin/env python3
"""Control a Roomba over local Wi-Fi (no app, no cloud).

    python3 roomba_control.py state      # battery, phase, bin, etc.
    python3 roomba_control.py find       # robot plays a sound (960: only off the dock)
    python3 roomba_control.py start      # start cleaning
    python3 roomba_control.py pause | resume | stop | dock
    python3 roomba_control.py path 45    # short run: start, log its position, dock after 45 s

Uses the login saved by roomba_wifi_setup.py in ~/.animates/roomba-local.json.
The robot accepts one local connection at a time, so close the iRobot app
and any other controller first. Commands follow dorita980's local protocol:
a QoS 0 PUBLISH to topic "cmd" with {"command", "time", "initiator"}.
"""
import json
import os
import struct
import sys
import time

from roomba_wifi_setup import CREDS, log, mqtt_connect, publish, read_packet

COMMANDS = ("start", "clean", "pause", "resume", "stop", "dock", "find")


def read_reported(sock, seconds: float) -> dict:
    state, end = {}, time.time() + seconds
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
                state.update(json.loads(body[2 + topic_len:]).get("state", {}).get("reported", {}))
            except ValueError:
                pass
    return state


def summary(state: dict) -> str:
    mission = state.get("cleanMissionStatus", {})
    bin_ = state.get("bin", {})
    return (f"battery={state.get('batPct')}% phase={mission.get('phase')!r} "
            f"cycle={mission.get('cycle')!r} error={mission.get('error')} "
            f"bin_full={bin_.get('full')}")


def record_path(seconds: int) -> None:
    """Start a short run, log every pose the robot reports, then send it home."""
    with open(CREDS) as f:
        creds = json.load(f)
    out = os.path.join(os.path.dirname(CREDS), time.strftime("roomba-path-%Y%m%d-%H%M%S.jsonl"))
    sock = mqtt_connect(creds["ip"], creds["blid"], creds["password"])
    points = 0
    try:
        read_reported(sock, 3)
        publish(sock, "cmd", {"command": "start", "time": int(time.time()), "initiator": "localApp"})
        log(f"Started. Recording position for {seconds} seconds into {out}")
        with open(out, "w") as f:
            end, dock_at = time.time() + seconds + 120, time.time() + seconds
            docked_sent, ping_at = False, time.time() + 20
            while time.time() < end:
                if time.time() >= ping_at:
                    sock.sendall(b"\xc0\x00")  # PINGREQ, so the robot keeps the connection open
                    ping_at = time.time() + 20
                if not docked_sent and time.time() >= dock_at:
                    publish(sock, "cmd", {"command": "dock", "time": int(time.time()), "initiator": "localApp"})
                    log("Sent 'dock'. Still recording until it's home (up to 2 minutes).")
                    docked_sent = True
                state = read_reported(sock, 1)
                mission = state.get("cleanMissionStatus", {})
                if "pose" in state or mission:
                    pose = state.get("pose", {})
                    point = pose.get("point", {})
                    row = {"t": round(time.time(), 2), "x": point.get("x"), "y": point.get("y"),
                           "theta": pose.get("theta"), "phase": mission.get("phase"), "error": mission.get("error")}
                    f.write(json.dumps(row) + "\n")
                    f.flush()
                    points += 1
                    if docked_sent and mission.get("phase") == "charge":
                        log("Home and charging.")
                        break
    finally:
        sock.sendall(b"\xe0\x00")
        sock.close()
    log(f"Recorded {points} updates.")


def main() -> None:
    action = (sys.argv[1] if len(sys.argv) > 1 else "state").lower()
    if action == "path":
        record_path(int(sys.argv[2]) if len(sys.argv) > 2 else 45)
        return
    if action not in COMMANDS + ("state",):
        sys.exit(f"Unknown action {action!r}. Use one of: state, {', '.join(COMMANDS)}")
    with open(CREDS) as f:
        creds = json.load(f)
    sock = mqtt_connect(creds["ip"], creds["blid"], creds["password"])
    try:
        before = read_reported(sock, 4)
        log(f"Before: {summary(before)}")
        if action != "state":
            command = "start" if action == "clean" else action
            publish(sock, "cmd", {"command": command, "time": int(time.time()), "initiator": "localApp"})
            log(f"Sent {command!r}. Watching for 6 seconds...")
            after = read_reported(sock, 6)
            log(f"After:  {summary({**before, **after})}")
    finally:
        sock.sendall(b"\xe0\x00")
        sock.close()


if __name__ == "__main__":
    main()
