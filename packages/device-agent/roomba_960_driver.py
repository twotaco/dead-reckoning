"""
roomba_960_driver.py — the first Device Driver: iRobot Roomba 960 over USB.

The Roomba's micro-USB port is a USB serial device speaking iRobot's Open
Interface at 115200 baud, 8N1 (see docs/devices/roomba-960-usb-open-interface.md).
This Driver performs the model's mechanisms and returns facts. It decides
nothing: the ReturnSupervisor owns policy, persistence, and Home confirmation.

- Start/Passive for sensors; Safe mode for Drive Direct. Never Full mode, so
  the Roomba's own cliff and wheel-drop protection always applies.
- Safe mode stops charging. On the home base, with nothing moving, the Driver
  returns to Passive (rest_at_home). Off the home base Safe mode is kept,
  because an idle Passive Roomba falls asleep and USB cannot wake it.
- Drive Direct (145) starts motion; a Stop Effect sets both wheels to zero.
- Encoders (43, 44) at 0.4446 mm per tick and a 235 mm wheelbase measure a
  step transiently; only model-neutral distance and turn leave the Driver.
- Guards: bumpers and wheel drops (7), cliffs (9-12), light bumpers (45),
  rear floor sensors (60, 61). The rear sensors see drops, not obstacles.
- Home Contact is packet 34's home-base bit only.
- The cleaning motors (138) are never commanded.

Python 3.7-compatible.  Standard library only.
"""
from __future__ import annotations

import argparse
import json
import math
import os
import select
import sys
import termios
import threading
import time
import tty
from typing import Any, Callable, Dict, List, Optional, Tuple

from device_driver import (
    EFFECT_PROPULSION,
    EFFECT_STOP,
    PURPOSE_RETURN,
    ROUTE_LINEAR_UNIT,
    ROUTE_TURN_UNIT,
    DeviceDriver,
    unavailable,
)

DEVICE_MODEL_ID = "roomba-960"
DRIVER_REVISION = "roomba-960-oi-2"
DEFAULT_PORT = "/dev/ttyACM0"

# Open Interface opcodes.
OP_START = 128
OP_SAFE = 131
OP_LEDS = 139
OP_MOTORS = 138  # sent only as all-off, to end a cleaning run's brushes and vacuum
OP_SONG = 140
OP_PLAY = 141
OP_SEEK_DOCK = 143
OP_DRIVE_DIRECT = 145
OP_QUERY_LIST = 149
OP_STOP_OI = 173

MODE_OFF, MODE_PASSIVE, MODE_SAFE, MODE_FULL = 0, 1, 2, 3

# Reply length per packet on the 960 (it differs from the published 500/600 spec).
PACKET_LENGTHS = {
    7: 1, 9: 1, 10: 1, 11: 1, 12: 1, 17: 1, 21: 1, 22: 2, 25: 2, 26: 2, 34: 1, 35: 1,
    43: 2, 44: 2, 45: 1, 52: 2, 53: 1, 60: 2, 61: 2,
}
SIGNED_PACKETS = {43, 44}

MM_PER_TICK = 0.4446
WHEELBASE_MM = 235.0
MAX_WHEEL_MM_PER_S = 500  # the Open Interface limit
# Seen on the 960: the first query after Start can go unanswered for a moment.
WAKE_SECONDS = 2.0
WAKE_POLL_SECONDS = 0.2
# After entering Safe for a step, wait this long for the floor sensors to wake (they read
# normally about 0.6 s after Safe on the dock).
SENSOR_WAKE_SECONDS = 0.6
# After a wake by Wi-Fi, wait this long before Start (the Roomba boots its Open Interface).
WAKE_BY_OTHER_SECONDS = 6.0
# After Safe, wait this long before a song or LEDs, or the Roomba drops them.
MODE_SETTLE_SECONDS = 0.2
# The Roomba charges only in Passive: entering Safe stops charging at once, and
# Start (Passive) brings it back within seconds (verified on the 960 on
# 2026-11-21, after Safe mode left on the dock drained the battery flat). On the
# home base, once Safe mode has been unused this long, the Driver returns to
# Passive. Long enough for a song to finish playing.
REST_AFTER_SECONDS = 10.0
# After a late reply, wait this long for its remaining bytes before the next query.
RESYNC_SECONDS = 0.1
# Rear floor sensors read about 2,100 over the floor and under 100 with that corner lifted.
REAR_FLOOR_MIN = 500
# One bounded step never travels further than this; larger encoder deltas are implausible.
MAX_STEP_TRAVEL_MM = 4000.0  # above the 3 m forward ceiling (2026-11-25)
# Infrared codes the dock broadcasts (packets 17 and 53). Seen on the 960 on 2026-11-24:
# 161 within about 30 cm of the dock (its force field, bit 0), 164, 168 and 172 (its
# buoys) further out. They flicker, so a reading samples a few times.
DOCK_IR_CODES = range(160, 256)
DOCK_FORCE_FIELD_BIT = 0x01
DOCK_SAMPLES = 5

BATTERY_MIN_MV, BATTERY_MAX_MV = 10000, 18000
CHARGING_FAULT = 5

# The way home: retrace, then dock. Seek Dock (op 143) only finds the dock when its beacon
# is close: it docked every time from within about 1.2 m on 2026-11-24, but from 6 m it
# searched back and forth and gave up 2 to 3 m short, because a Roomba driven over the Open
# Interface keeps no map of where it is. The board does know: every step's measured
# distance and turn. So the way home drives back through the outing's own waypoints, in
# reverse (a path already driven, so clear), facing forward under the forward guards, all the
# way to where the outing began. An outing that began on the dock began with the undock (back
# out, turn round), so it drives to the end of that back-out, in front of the dock, turns to
# face the dock, and only then hands over to Seek Dock. Seek Dock follows the dock's beams,
# which point out of its front: on 2026-11-25 a hand-over 1 m beside the dock searched for
# 5 minutes and never found it.
RETRACE_ARRIVED_MM = 80.0      # a waypoint counts as reached within this distance
RETRACE_MERGE_MM = 50.0        # waypoints closer together than this are one (a turn moves nothing)
RETRACE_SHORTCUT_MM = 600.0    # a waypoint this close may be driven to directly, skipping those before it
UNDOCK_BACK_OUT_MM = 150.0     # an outing that begins backing straight out at least this far,
UNDOCK_TURN_MIN_DEG = 150.0    # then turning round on the spot at least this far, began with the undock
RETURN_LEG_MM = 1000.0         # one bounded return drive at most
TURN_TOLERANCE_DEG = 3.0
RETURN_STRAIGHT_MM_PER_S = 150.0
RETURN_TURN_MM_PER_S = 100.0
SLOW_ZONE_MM = 150.0


# ---------------------------------------------------------------------------
# Transport
# ---------------------------------------------------------------------------


class SerialTransport(object):
    """A raw 115200 8N1 serial link over termios. No extra library is needed."""

    def __init__(self, path: str = DEFAULT_PORT) -> None:
        self._fd = os.open(path, os.O_RDWR | os.O_NOCTTY)
        tty.setraw(self._fd)
        attrs = termios.tcgetattr(self._fd)
        attrs[4] = attrs[5] = termios.B115200  # ispeed, ospeed
        attrs[2] &= ~(termios.PARENB | termios.CSTOPB | termios.CSIZE)
        attrs[2] |= termios.CS8 | termios.CLOCAL | termios.CREAD
        termios.tcsetattr(self._fd, termios.TCSANOW, attrs)

    def write(self, data: bytes) -> None:
        view = memoryview(data)
        while view:
            written = os.write(self._fd, view)
            view = view[written:]

    def read(self, count: int, timeout: float) -> bytes:
        """Up to ``count`` bytes, returning early only when the timeout passes."""
        deadline = time.monotonic() + timeout
        out = b""
        while len(out) < count:
            remaining = deadline - time.monotonic()
            if remaining <= 0:
                break
            ready, _, _ = select.select([self._fd], [], [], remaining)
            if not ready:
                break
            chunk = os.read(self._fd, count - len(out))
            if not chunk:
                break
            out += chunk
        return out

    def discard_input(self) -> None:
        termios.tcflush(self._fd, termios.TCIFLUSH)

    def close(self) -> None:
        try:
            os.close(self._fd)
        except OSError:
            pass


def _serialized(method: Callable[..., Any]) -> Callable[..., Any]:
    """Runs a multi-command Driver operation as one unit on the shared serial link."""
    def run(self: Any, *args: Any, **kwargs: Any) -> Any:
        with self._io:
            return method(self, *args, **kwargs)
    run.__name__ = method.__name__
    run.__doc__ = method.__doc__
    return run


def _signed16(value: int) -> int:
    return value - 0x10000 if value & 0x8000 else value


def _wrap_delta(now: int, then: int) -> int:
    """Encoder counts wrap at 16 bits; the shortest signed difference is the travel."""
    delta = (now - then) & 0xFFFF
    return delta - 0x10000 if delta >= 0x8000 else delta


def _drive_bytes(right: int, left: int) -> bytes:
    return bytes([OP_DRIVE_DIRECT]) + (right & 0xFFFF).to_bytes(2, "big") + (left & 0xFFFF).to_bytes(2, "big")


def route_poses(completions: List[Dict[str, Any]]) -> List[Tuple[float, float, float]]:
    """The pose at the zero origin and after each completion: each turns (degrees, left positive), then drives."""
    x = y = heading = 0.0
    poses = [(x, y, heading)]
    for entry in completions:
        heading += math.radians(float(entry["turn"]["value"]))
        linear = float(entry["linearDistance"]["value"])
        x += linear * math.cos(heading)
        y += linear * math.sin(heading)
        poses.append((x, y, heading))
    return poses


def _segment_distance(point: Tuple[float, float], a: Tuple[float, float], b: Tuple[float, float]) -> float:
    """How far a point is from the straight leg a to b."""
    (px, py), (ax, ay), (bx, by) = point, a, b
    dx, dy = bx - ax, by - ay
    length2 = dx * dx + dy * dy
    t = 0.0 if length2 == 0 else max(0.0, min(1.0, ((px - ax) * dx + (py - ay) * dy) / length2))
    return math.hypot(px - (ax + t * dx), py - (ay + t * dy))


def retrace_path(outward_poses: List[Tuple[float, float, float]]) -> List[Tuple[float, float]]:
    """The outing's waypoints in reverse, ending at the origin, without the point the return starts from."""
    points = []  # type: List[Tuple[float, float]]
    for px, py, _ in outward_poses:
        if not points or math.hypot(px - points[-1][0], py - points[-1][1]) > RETRACE_MERGE_MM:
            points.append((px, py))
    points[0] = (0.0, 0.0)
    return list(reversed(points[:-1])) if len(points) > 1 else [(0.0, 0.0)]


def _undock_first(completions: List[Dict[str, Any]]) -> bool:
    """Whether the outing began with the undock: straight back out of the dock, then a turn round on the spot."""
    try:
        back, turn = completions[0], completions[1]
        return (float(back["linearDistance"]["value"]) <= -UNDOCK_BACK_OUT_MM and abs(float(back["turn"]["value"])) < 10.0
                and abs(float(turn["linearDistance"]["value"])) < RETRACE_MERGE_MM
                and abs(float(turn["turn"]["value"])) >= UNDOCK_TURN_MIN_DEG)
    except (IndexError, KeyError, TypeError, ValueError):
        return False


def _turn_operation(delta: float, turn_guard: str) -> Dict[str, Any]:
    """One bounded return turn on the spot by ``delta`` degrees (left positive)."""
    degrees = min(abs(delta), 180.0)
    speed = max(30.0, min(RETURN_TURN_MM_PER_S, degrees * 2.0))
    arc = math.radians(degrees) * WHEELBASE_MM / 2.0
    return {
        "kind": EFFECT_PROPULSION, "purpose": PURPOSE_RETURN,
        "direction": "left" if delta > 0 else "right",
        "parameters": {"targetTurnDegrees": round(degrees, 1), "speedMmPerS": speed,
                       "maxSeconds": round(arc / speed * 2.0 + 2.0, 1), "guardDirection": turn_guard}}


def integrate(completions: List[Dict[str, Any]]) -> Tuple[float, float, float]:
    """Each completion turns (degrees, left positive) and then drives (mm, forward positive)."""
    x = y = 0.0
    heading = 0.0
    for entry in completions:
        heading += math.radians(entry["turn"]["value"])
        x += entry["linearDistance"]["value"] * math.cos(heading)
        y += entry["linearDistance"]["value"] * math.sin(heading)
    return x, y, heading


# ---------------------------------------------------------------------------
# Driver
# ---------------------------------------------------------------------------


class Roomba960Driver(DeviceDriver):
    """
    Parameters
    ----------
    transport_factory:
        Opens the serial link, e.g. ``lambda: SerialTransport("/dev/ttyACM0")``.
        Opened once and kept, because every Start wakes the Roomba with a beep.
    monotonic:
        Monotonic seconds, for reading ages.
    sleep:
        Waits, for waking the Roomba and letting a late reply drain.
    """

    def __init__(
        self,
        transport_factory: Callable[[], Any],
        monotonic: Callable[[], float] = time.monotonic,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        self._open = transport_factory
        self._monotonic = monotonic
        self._sleep = sleep
        self._link = None  # type: Any
        self._driving = False  # Safe mode was entered for propulsion
        self._resync = False  # a reply came late; its bytes may still arrive
        self._safe_at = None  # type: Optional[float]  # when Safe mode was last entered or used
        self._alert_lights = False  # the missed-return alert's red lights are on
        # Wakes a sleeping Roomba some other way (its Wi-Fi), set by the agent: an idle Roomba off its dock falls
        # asleep, and nothing on USB wakes it. Called without the serial lock held for long: it only queues a command.
        self.wake_by_other = None  # type: Optional[Callable[[], None]]
        # Safe Return Home's supervision and a bounded movement's monitoring run in
        # different threads over one serial link: one query or command at a time.
        self._io = threading.RLock()

    # ------------------------------------------------------------------ link

    def _connection(self) -> Any:
        if self._link is None:
            link = self._open()
            # The port prints its USB state as text first; discard it, then Start.
            link.discard_input()
            link.write(bytes([OP_START]))
            self._link = link
            self._await_wake(link)
        return self._link

    def _await_wake(self, link: Any) -> None:
        """Waits, up to WAKE_SECONDS, for the Roomba to answer a mode query after Start."""
        for _ in range(int(WAKE_SECONDS / WAKE_POLL_SECONDS)):
            link.discard_input()
            link.write(bytes([OP_QUERY_LIST, 1, 35]))
            if len(link.read(1, WAKE_POLL_SECONDS)) == 1:
                return
            self._sleep(WAKE_POLL_SECONDS)
        self._resync = True  # still asleep; a late answer must not be misread

    def _drop_link(self) -> None:
        if self._link is not None:
            self._link.close()
        self._link = None
        self._driving = False

    def _query(self, packets: List[int], timeout: float) -> Optional[Dict[int, int]]:
        """One Query List; None when the reply is short, late, or the link fails."""
        with self._io:
            return self._query_locked(packets, timeout)

    def _query_locked(self, packets: List[int], timeout: float) -> Optional[Dict[int, int]]:
        expected = sum(PACKET_LENGTHS[p] for p in packets)
        try:
            link = self._connection()
            if self._resync:
                # The last reply was late: let its bytes land, then throw them away,
                # so they can't be read as this query's answer.
                self._sleep(RESYNC_SECONDS)
                self._resync = False
            link.discard_input()
            link.write(bytes([OP_QUERY_LIST, len(packets)] + packets))
            reply = link.read(expected, timeout)
        except OSError:
            self._drop_link()
            return None
        if len(reply) != expected:
            self._resync = True
            return None
        values = {}  # type: Dict[int, int]
        offset = 0
        for packet in packets:
            size = PACKET_LENGTHS[packet]
            raw = int.from_bytes(reply[offset:offset + size], "big")
            values[packet] = _signed16(raw) if packet in SIGNED_PACKETS else raw
            offset += size
        return values

    def _write(self, data: bytes) -> bool:
        with self._io:
            return self._write_locked(data)

    def _write_locked(self, data: bytes) -> bool:
        try:
            self._connection().write(data)
            if data[:1] in (bytes([OP_SAFE]), bytes([OP_DRIVE_DIRECT]), bytes([OP_SONG]), bytes([OP_PLAY]), bytes([OP_LEDS])):
                self._safe_at = self._monotonic()
            return True
        except OSError:
            self._drop_link()
            return False

    # ------------------------------------------------------------- protocol

    def manifest(self) -> Dict[str, Any]:
        return {
            "deviceModelId": DEVICE_MODEL_ID,
            "driverRevision": DRIVER_REVISION,
            "movementMethods": ["direct_drive", "wifi_cleaning"],
            "returnMethods": ["drive_direct_return", "seek_dock"],
            "guardDirections": {"forward": "forward", "reverse": "reverse", "left": "turn", "right": "turn"},
            "measurement": {"mmPerTick": MM_PER_TICK, "wheelbaseMm": WHEELBASE_MM},
            "alertOutputs": ["sound", "lights"],
        }

    def read_battery(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        started = self._monotonic()
        values = self._query([21, 22, 25, 26], timeout_seconds)
        if values is None:
            return unavailable("the battery packets did not answer in time")
        charging, voltage, charge, capacity = values[21], values[22], values[25], values[26]
        valid = (capacity > 0 and 0 <= charge <= capacity
                 and BATTERY_MIN_MV <= voltage <= BATTERY_MAX_MV
                 and charging != CHARGING_FAULT)
        return {
            "available": True,
            "valid": valid,
            "percent": round(100.0 * charge / capacity, 2) if capacity > 0 else None,
            "voltageMv": voltage,
            "chargingState": charging,
            "ageSeconds": self._monotonic() - started,
        }

    def read_guards(self, direction: str, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        started = self._monotonic()
        values = self._query([7, 9, 10, 11, 12, 45, 60, 61, 35], timeout_seconds)
        if values is None:
            return dict(unavailable("the guard packets did not answer in time"), direction=direction)
        conditions = []  # type: List[str]
        bumps = values[7]
        if bumps & 0x01:
            conditions.append("bumperContactRight")
        if bumps & 0x02:
            conditions.append("bumperContactLeft")
        if bumps & 0x04:
            conditions.append("wheelDropRight")
        if bumps & 0x08:
            conditions.append("wheelDropLeft")
        for packet, name in ((9, "cliffLeft"), (10, "cliffFrontLeft"), (11, "cliffFrontRight"), (12, "cliffRight")):
            if values[packet]:
                conditions.append(name)
        if values[45]:
            conditions.append("lightBumperAboveThreshold")
        if values[60] < REAR_FLOOR_MIN:
            conditions.append("rearFloorLeft")
        if values[61] < REAR_FLOOR_MIN:
            conditions.append("rearFloorRight")
        mode = values[35]
        # The Roomba drops from Safe to Passive by itself on a cliff or wheel
        # drop. An unexpected Passive while driving is a failed reading.
        valid = mode in (MODE_PASSIVE, MODE_SAFE) and not (self._driving and mode != MODE_SAFE)
        return {
            "available": True,
            "valid": valid,
            "direction": direction,
            "conditions": conditions,
            "mode": mode,
            "ageSeconds": self._monotonic() - started,
        }

    @_serialized
    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        if effect["kind"] == EFFECT_STOP:
            # Drive commands are ignored in Passive, which is where the Roomba's own
            # cleaning or docking runs. Safe mode ends any such run; then zero wheels
            # and switch the brushes and vacuum off. Verified on the 960 on 2026-11-15.
            stopped = (self._write(bytes([OP_SAFE]))
                       and self._write(_drive_bytes(0, 0))
                       and self._write(bytes([OP_MOTORS, 0])))
            self._driving = False
            return {"performed": stopped, "stopped": stopped}
        if effect["kind"] != EFFECT_PROPULSION:
            return {"performed": False, "error": "unknown effect"}
        params = effect.get("parameters", {})
        if effect["direction"] == "self_return" or params.get("dock") is True:
            # The model's own return: Seek Dock works from Passive or Safe.
            self._driving = False
            return {"performed": self._write(bytes([OP_SEEK_DOCK]))}
        speed = params.get("speedMmPerS")
        if isinstance(speed, bool) or not isinstance(speed, (int, float)) or not 0 < speed <= MAX_WHEEL_MM_PER_S:
            return {"performed": False, "error": "a propulsion effect needs 0 < speedMmPerS <= 500"}
        v = int(round(speed))
        wheels = {
            "forward": (v, v),
            "reverse": (-v, -v),
            "left": (v, -v),   # right wheel forward, left back: counter-clockwise
            "right": (-v, v),
        }.get(effect["direction"])
        if wheels is None:
            return {"performed": False, "error": "the Roomba cannot drive %r" % effect["direction"]}
        if not self._enter_safe():
            return {"performed": False, "error": "the Roomba did not enter Safe mode"}
        return {"performed": self._write(_drive_bytes(*wheels))}

    def _enter_safe(self) -> bool:
        if not self._write(bytes([OP_SAFE])):
            return False
        values = self._query([35], 0.05)
        self._driving = values is not None and values[35] == MODE_SAFE
        return self._driving

    @_serialized
    def begin_step_measurement(self, measurement_rule: Dict[str, Any]) -> Dict[str, Any]:
        """
        Starts a step: Safe mode first, because the floor sensors only report while
        awake (on the dock they read as drops until Safe mode wakes them; verified on
        the 960 on 2026-11-15), then the transient encoder baseline.
        """
        if not self._wake_for_movement():
            return {"valid": False, "reason": "the Roomba did not enter Safe mode"}
        values = self._query([43, 44], 0.05)
        if values is None:
            return {"valid": False}
        return {"valid": True, "left": values[43], "right": values[44]}

    def _wake_for_movement(self) -> bool:
        values = self._query([35], 0.05)
        if values is not None and values[35] == MODE_SAFE:
            self._driving = True
            return True
        if not self._write(bytes([OP_SAFE])):
            return False
        self._sleep(SENSOR_WAKE_SECONDS)
        values = self._query([35], 0.05)
        self._driving = values is not None and values[35] == MODE_SAFE
        return self._driving

    def encoder_counts(self) -> Optional[Dict[str, int]]:
        """Raw encoder counts without changing mode, for the supervised validation's sensor check only."""
        values = self._query([43, 44], 0.05)
        return None if values is None else {"left": values[43], "right": values[44]}

    def measure_step_completion(
        self,
        measurement_state: Dict[str, Any],
        measurement_rule: Dict[str, Any],
    ) -> Dict[str, Any]:
        if not isinstance(measurement_state, dict) or measurement_state.get("valid") is not True:
            return {"valid": False, "reason": "no measurement baseline"}
        values = self._query([43, 44], 0.05)
        if values is None:
            return {"valid": False, "reason": "the encoders did not answer"}
        left_mm = _wrap_delta(values[43], measurement_state["left"]) * MM_PER_TICK
        right_mm = _wrap_delta(values[44], measurement_state["right"]) * MM_PER_TICK
        if abs(left_mm) > MAX_STEP_TRAVEL_MM or abs(right_mm) > MAX_STEP_TRAVEL_MM:
            return {"valid": False, "reason": "implausible encoder travel"}
        linear = (left_mm + right_mm) / 2.0
        turn = math.degrees((right_mm - left_mm) / WHEELBASE_MM)
        return {
            "valid": True,
            "linearDistance": {"value": round(linear, 1), "unit": ROUTE_LINEAR_UNIT},
            "turn": {"value": round(turn, 1), "unit": ROUTE_TURN_UNIT},
        }

    def reconstruct_return(
        self,
        departure_point: Dict[str, Any],
        ordered_step_completions: List[Dict[str, Any]],
        policy: Dict[str, Any],
    ) -> Dict[str, Any]:
        """
        Back along the outing's own waypoints, then the Roomba's own Seek Dock. ``policy``
        may give ``outwardSteps``, how many of the completions were the outing (the rest are
        the return so far), and ``guards``, the policy's guard names.
        """
        try:
            poses = route_poses(ordered_step_completions)
        except (KeyError, TypeError, ValueError):
            return {"valid": False, "reason": "the route facts could not be read"}
        x, y, heading = poses[-1]
        outward = policy.get("outwardSteps") if isinstance(policy, dict) else None
        if isinstance(outward, bool) or not isinstance(outward, int) or not 0 <= outward <= len(ordered_step_completions):
            outward = len(ordered_step_completions)
        guards = policy.get("guards") if isinstance(policy, dict) else None
        turn_guard = "turn" if isinstance(guards, (list, tuple)) and "turn" in guards else "forward"
        path = retrace_path(poses[:outward + 1])
        # Began on the dock: the origin is the dock itself. The way home ends where the undock's back-out ended,
        # in front of the dock, facing it (the heading it had on the dock).
        docked_start = _undock_first(ordered_step_completions[:outward])
        if docked_start:
            staging = poses[1][:2]
            path = [p for p in path[:-1] if math.hypot(p[0] - staging[0], p[1] - staging[1]) > RETRACE_MERGE_MM]
            path.append(staging)
        else:
            staging = (0.0, 0.0)
        if math.hypot(x - staging[0], y - staging[1]) <= RETRACE_ARRIVED_MM:
            if docked_start:
                delta = math.degrees(math.atan2(math.sin(-heading), math.cos(-heading)))
                if abs(delta) > TURN_TOLERANCE_DEG:
                    return {"valid": True, "operations": [_turn_operation(delta, turn_guard)]}
            return {"valid": True, "operations": [{
                "kind": EFFECT_PROPULSION, "purpose": PURPOSE_RETURN, "direction": "self_return",
                "parameters": {"dock": True}}]}
        reached = 0
        for px, py, _ in poses[outward:]:
            while reached < len(path) and math.hypot(px - path[reached][0], py - path[reached][1]) <= RETRACE_ARRIVED_MM:
                reached += 1
        # Shortcut: the furthest-along waypoint within RETRACE_SHORTCUT_MM of where it is now. An outing that wandered
        # out and back (2026-11-25: out to 4 m, back to 2.8 m) isn't driven out and back again, and a slight overshoot
        # never turns it round; it never jumps far across floor it hasn't driven.
        # The same for a leg of the route: on (or near) the leg into waypoint i+1, it heads for i+1.
        targets = []  # type: List[int]
        for i in range(reached, len(path)):
            gap = math.hypot(x - path[i][0], y - path[i][1])
            if gap <= RETRACE_SHORTCUT_MM:
                targets.append(i + 1 if gap <= RETRACE_ARRIVED_MM else i)
            if i + 1 < len(path) and _segment_distance((x, y), path[i], path[i + 1]) <= RETRACE_SHORTCUT_MM:
                targets.append(i + 1)
        if targets:
            reached = max(reached, max(targets))
        tx, ty = path[reached] if reached < len(path) else staging
        dx, dy = tx - x, ty - y
        distance = math.hypot(dx, dy)
        bearing = math.atan2(dy, dx)
        delta = math.degrees(math.atan2(math.sin(bearing - heading), math.cos(bearing - heading)))
        if abs(delta) > TURN_TOLERANCE_DEG:
            return {"valid": True, "operations": [_turn_operation(delta, turn_guard)]}
        leg = min(max(distance, 1.0), RETURN_LEG_MM)
        speed = RETURN_STRAIGHT_MM_PER_S if leg > SLOW_ZONE_MM else max(30.0, leg)
        # Driving back along a path it has already driven, under every guard but the light bumper (the turn guard):
        # the light bumper reads furniture, walls and cables beside the path as a blocked way home (2026-11-25, 14 cm
        # into a 2.9 m retrace). A bump, an edge or a lifted wheel still stops it.
        return {"valid": True, "operations": [{
            "kind": EFFECT_PROPULSION, "purpose": PURPOSE_RETURN, "direction": "forward",
            "parameters": {"targetLinearMm": round(leg, 1), "speedMmPerS": speed,
                           "maxSeconds": round(leg / speed * 2.0 + 2.0, 1),
                           **({"guardDirection": turn_guard} if turn_guard != "forward" else {})}}]}

    def _dock_visible(self) -> bool:
        values = self._query([17, 53], 0.05)
        return values is not None and (values[17] in DOCK_IR_CODES or values[53] in DOCK_IR_CODES)

    def read_home_contact(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        started = self._monotonic()
        values = self._query([34], timeout_seconds)
        if values is None:
            return unavailable("packet 34 did not answer in time")
        return {
            "available": True,
            "valid": True,
            # Packet 34 bit 1 is the home base. Bit 0 (internal charger), Wi-Fi
            # dock acknowledgments, and command completion are not Home.
            "atHome": bool(values[34] & 0x02),
            "method": rule.get("method"),
            "bodyId": rule.get("bodyId"),
            "movementSessionId": rule.get("movementSessionId"),
            "ageSeconds": self._monotonic() - started,
        }

    @_serialized
    def play_local_alert(self, pattern: Dict[str, Any], outputs: List[str]) -> Dict[str, Any]:
        # Play and LEDs are ignored in Passive, so enter Safe first. The wheels stay
        # still: Safe mode alone sends no drive. Verified on the 960 on 2026-11-15.
        ok = self._write(bytes([OP_SAFE]))
        # A song sent while the mode is still changing is dropped; give it a moment.
        self._sleep(MODE_SETTLE_SECONDS)
        if "sound" in outputs:
            # Song 0: three short high-low pairs. (MIDI note, 1/64 s units.)
            notes = [84, 16, 72, 16, 84, 16, 72, 16, 84, 16, 72, 32]
            ok = self._write(bytes([OP_SONG, 0, len(notes) // 2] + notes)) and ok
            ok = self._write(bytes([OP_PLAY, 0])) and ok
        if "lights" in outputs:
            # Check-robot LED on, power light full red at full intensity.
            ok = self._write(bytes([OP_LEDS, 0x08, 255, 255])) and ok
            self._alert_lights = True
        return {"played": ok, "outputs": list(outputs)}

    def dock_nearby(self) -> Optional[str]:
        """
        "close" when the dock's force field is seen (within about 30 cm), "in view" when only its
        buoys are, None when neither is, over DOCK_SAMPLES quick reads. Facts for the Mate's look.
        """
        codes = []  # type: List[int]
        for _ in range(DOCK_SAMPLES):
            values = self._query([17, 53], 0.05)
            if values is not None:
                codes.extend(code for code in (values[17], values[53]) if code in DOCK_IR_CODES)
            self._sleep(0.05)
        if not codes:
            return None
        return "close" if any(code & DOCK_FORCE_FIELD_BIT for code in codes) else "in view"

    def dock_code(self) -> bool:
        """One quick read: whether the dock's infrared (buoys or force field) is seen right now. For the rescue."""
        values = self._query([17, 53], 0.05)
        return values is not None and (values[17] in DOCK_IR_CODES or values[53] in DOCK_IR_CODES)

    def infrared(self) -> Optional[List[int]]:
        """The raw infrared characters (packets 17 and 53) right now, for the rescue's log."""
        values = self._query([17, 53], 0.05)
        return None if values is None else [values[17], values[53]]

    @_serialized
    def release(self) -> bool:
        """Back to Passive (Start) with the wheels stopped, so the Roomba's own missions (its Wi-Fi dock) can run."""
        if self._link is None:
            return False
        stopped = self._write(_drive_bytes(0, 0))
        released = self._write(bytes([OP_START]))
        self._driving = False
        self._safe_at = None
        return stopped and released

    def on_home_base(self) -> bool:
        """True when packet 34 says it's on its home base; False when not, or when it doesn't answer."""
        values = self._query([34], 0.1)
        return values is not None and bool(values[34] & 0x02)

    @_serialized
    def settle_away(self) -> Dict[str, Any]:
        """
        Away from the dock with nothing moving or signalling (the caller has checked), the Roomba stays in Safe mode,
        so the board keeps control: an idle Passive Roomba off the dock falls asleep and USB can't wake it. But it
        should not look broken: the alert's red lights go back to the normal green power light. Left as it was on
        2026-11-24, it showed a red ! until someone lifted it. Never opens the link.
        """
        if self._link is None or self._driving:
            return {}
        if self._safe_at is not None and self._monotonic() - self._safe_at < REST_AFTER_SECONDS:
            return {}
        values = self._query([34, 35], 0.1)
        if values is None or values[35] != MODE_SAFE or values[34] & 0x02:
            return {}
        done = {}  # type: Dict[str, Any]
        if self._alert_lights:
            if self._write(bytes([OP_LEDS, 0x00, 0, 255])):  # check-robot off, power light green
                self._alert_lights = False
                done["lights"] = "normal"
            self._safe_at = None  # an LED write is not use of Safe mode for resting
        return done

    def dock_visibility(self) -> Optional[Dict[str, int]]:
        """Raw infrared values, for the supervised validation only."""
        values = self._query([17, 53], 0.05)
        return None if values is None else {"ir17": values[17], "ir53": values[53]}

    @_serialized
    def wake(self) -> Dict[str, Any]:
        """
        Opens the link (Start, then up to WAKE_SECONDS for an answer) if it isn't open yet. If the Roomba doesn't
        answer (asleep away from its dock), wakes it another way when one is set, then Start again and wait.
        """
        try:
            link = self._connection()
            if self._resync or self._query_locked([35], 0.2) is None:
                if self.wake_by_other is None:
                    return {"awake": False}
                self.wake_by_other()
                self._sleep(WAKE_BY_OTHER_SECONDS)
                link.discard_input()
                link.write(bytes([OP_START]))
                self._resync = False
                self._await_wake(link)
                if self._resync:
                    return {"awake": False, "wokenByOther": True}
                return {"awake": True, "wokenByOther": True}
        except OSError:
            self._drop_link()
            return {"awake": False}
        return {"awake": not self._resync}

    @_serialized
    def rest_at_home(self) -> Dict[str, Any]:
        """
        On the home base, with nothing driving and Safe mode unused for
        REST_AFTER_SECONDS, returns the Roomba to Passive so it charges. Never
        opens the link: an unopened link means this Driver has not changed modes.
        """
        if self._link is None or self._driving:
            return {"rested": False}
        if self._safe_at is not None and self._monotonic() - self._safe_at < REST_AFTER_SECONDS:
            return {"rested": False}
        values = self._query([34, 35], 0.1)
        if values is None or not values[34] & 0x02 or values[35] != MODE_SAFE:
            return {"rested": False}
        rested = self._write(bytes([OP_START]))
        self._safe_at = None
        return {"rested": rested}

    @_serialized
    def close(self) -> None:
        """Stops the wheels, then closes the interface."""
        if self._link is not None:
            self._write(_drive_bytes(0, 0))
            self._write(bytes([OP_STOP_OI]))
        self._drop_link()


# ---------------------------------------------------------------------------
# Supervised validation (task 6.5)
# ---------------------------------------------------------------------------

ARMED_MODES = ("stop", "step", "return", "alert", "all")
# "all" runs every armed check in this order; only it can be saved as a passed validation.
ALL_CHECKS = ("stop", "step", "alert", "return")
STEP_MM, STEP_SPEED, STEP_SECONDS = 50.0, 50.0, 3.0
# The alert tune lasts about 1.5 s; the check waits this long before going on.
ALERT_SECONDS = 2.0
# The return check waits this long for Seek Dock to reach the Home Base.
DOCK_SECONDS, DOCK_POLL_SECONDS = 180.0, 1.0


def validate(driver: Roomba960Driver, mode: str, policy: Optional[Dict[str, Any]] = None,
             sleep: Callable[[float], None] = time.sleep) -> Dict[str, Any]:
    """
    Run one supervised check and return machine-readable evidence. ``sensors``
    never moves. Every armed mode is hard-capped and ends with zero wheel speed.
    """
    checks = []  # type: List[Dict[str, Any]]

    def check(name: str, ok: bool, detail: Any) -> None:
        checks.append({"name": name, "ok": bool(ok), "detail": detail})

    battery = driver.read_battery({}, 0.5)
    check("battery", battery.get("available") and battery.get("valid"), battery)
    counts = driver.encoder_counts()
    check("encoders", counts is not None, counts)
    check("infrared", driver.dock_visibility() is not None, driver.dock_visibility())
    home = driver.read_home_contact({"method": "charging_sources_home_base"}, 0.5)
    check("charging sources", home.get("available"), home)
    for direction in ("forward", "reverse"):
        guards = driver.read_guards(direction, {}, 0.05)
        check("%s guards" % direction, guards.get("available") and guards.get("valid"), guards)

    if mode != "none":
        # Sensors alone send nothing that moves or stops: a stop would end a cleaning run.
        try:
            for one in (ALL_CHECKS if mode == "all" else (mode,)):
                _armed_check(driver, one, check, sleep)
        finally:
            driver.perform_effect({"kind": EFFECT_STOP, "reason": "validation finished"})

    evidence = {
        "deviceModelId": DEVICE_MODEL_ID,
        "driverRevision": DRIVER_REVISION,
        "mode": mode,
        "checks": checks,
        "passed": all(c["ok"] for c in checks),
    }
    if policy is not None:
        from return_home import parse_policy, semantic_key

        evidence["validationKey"] = semantic_key(parse_policy(policy), driver)
    return evidence


def _armed_check(driver: Roomba960Driver, mode: str, check: Callable[[str, bool, Any], None],
                 sleep: Callable[[float], None]) -> None:
    if mode == "stop":
        response = driver.perform_effect({"kind": EFFECT_STOP, "reason": "validation"})
        check("stop effect", response.get("stopped"), response)
    elif mode == "step":
        start = driver.begin_step_measurement({})
        effect = {"kind": EFFECT_PROPULSION, "purpose": "movement", "direction": "forward",
                  "parameters": {"speedMmPerS": STEP_SPEED}}
        guard = driver.read_guards("forward", {}, 0.05)
        if guard.get("valid") and not guard.get("conditions"):
            began = time.monotonic()
            driver.perform_effect(effect)
            travelled = None  # type: Any
            while time.monotonic() - began < STEP_SECONDS:
                sleep(0.05)
                guard = driver.read_guards("forward", {}, 0.05)
                travelled = driver.measure_step_completion(start, {})
                if not guard.get("valid") or guard.get("conditions"):
                    break
                if travelled.get("valid") and travelled["linearDistance"]["value"] >= STEP_MM:
                    break
            driver.perform_effect({"kind": EFFECT_STOP, "reason": "validation step done"})
            check("bounded step", travelled is not None and travelled.get("valid"), travelled)
        else:
            check("bounded step", False, "the forward guards were not clear, so nothing moved")
    elif mode == "return":
        response = driver.perform_effect({"kind": EFFECT_PROPULSION, "purpose": PURPOSE_RETURN,
                                          "direction": "self_return", "parameters": {}})
        check("return command", response.get("performed"), response)
        # The return only counts once the Home Base confirms the Roomba is on it.
        home = {}  # type: Dict[str, Any]
        waited = 0.0
        while response.get("performed") and waited < DOCK_SECONDS:
            sleep(DOCK_POLL_SECONDS)
            waited += DOCK_POLL_SECONDS
            home = driver.read_home_contact({"method": "charging_sources_home_base"}, 0.5)
            if home.get("valid") and home.get("atHome"):
                break
        check("reached home", bool(home.get("valid") and home.get("atHome")),
              dict(home, waitedSeconds=waited))
    elif mode == "alert":
        response = driver.play_local_alert({"patternId": "missed_return_alert"}, ["sound", "lights"])
        check("local alert", response.get("played"), response)
        sleep(ALERT_SECONDS)  # let the tune finish before anything else is sent


def main(argv: Optional[List[str]] = None) -> int:
    parser = argparse.ArgumentParser(description="Supervised Roomba 960 validation. Stand by the Roomba.")
    parser.add_argument("mode", choices=("sensors",) + ARMED_MODES)
    parser.add_argument("--port", default=DEFAULT_PORT)
    parser.add_argument("--arm", action="store_true", help="required for any mode that can move or make noise")
    parser.add_argument("--policy", help="registry policy JSON, to report the semantic validation key")
    parser.add_argument("--store", help="Safe Return Home's store (return-home.json): check the policy saved there "
                                        "and save the result. Stop the agent first so the port is free.")
    parser.add_argument("--body", default="this-body", help="the Body ID to record with the result")
    args = parser.parse_args(argv)
    if args.mode != "sensors" and not args.arm:
        print("Refusing: %s can move or signal. Rerun with --arm while watching the Roomba." % args.mode)
        return 2
    policy = None
    store = None
    if args.policy:
        with open(args.policy, encoding="utf-8") as fh:
            policy = json.load(fh)
    if args.store and args.mode != "all":
        print("Refusing: only the full check (all --arm) can be saved as a validation.")
        return 2
    if args.store:
        from return_home import LocalStore

        store = LocalStore(args.store)
        store.load()
        saved = (store.get_state() or {}).get("policySnapshot") or {}
        if policy is None:
            policy = saved.get("policy")
        if policy is None:
            print("Refusing: no policy is saved in %s yet. Save return settings on the device card first." % args.store)
            return 2
    driver = Roomba960Driver(lambda: SerialTransport(args.port))
    try:
        evidence = validate(driver, "none" if args.mode == "sensors" else args.mode, policy)
    except KeyboardInterrupt:
        # Ctrl-C is the immediate local zero-speed control.
        driver.perform_effect({"kind": EFFECT_STOP, "reason": "interrupted"})
        print("Interrupted: wheels set to zero.")
        return 130
    finally:
        driver.close()
    evidence["mode"] = args.mode
    if store is not None:
        from return_home import record_validation

        if not record_validation(store, evidence, args.body, time.time()):
            print("Not saved: a movement is under way, or no validation key was computed.")
            return 1
        evidence["saved"] = args.store
    print(json.dumps(evidence, indent=2))
    return 0 if evidence["passed"] else 1


if __name__ == "__main__":
    sys.exit(main())
