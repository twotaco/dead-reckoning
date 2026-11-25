"""
Tests for the Roomba 960 Driver — Safe Return Home task 6.4.

A byte-level simulated Roomba stands in for the serial port: it parses the
Open Interface bytes the Driver writes, answers Query List with correctly
sized packets, integrates wheel speeds into encoder ticks over fake time, and
logs every command. No serial port, Wi-Fi, cloud, or hardware is touched.
"""
from __future__ import annotations

import copy
import json
import math
import unittest
from typing import Any, Dict, List

import pytest

pytest.importorskip("hypothesis")

import roomba_960_driver as rd  # noqa: E402
from return_home import (  # noqa: E402
    PHASE_RETURN_IN_PROGRESS,
    PHASE_RETURNED,
    parse_policy,
    supervise,
)
from roomba_960_driver import Roomba960Driver, integrate  # noqa: E402
from test_return_home_properties import ROOMBA_RAW  # noqa: E402
from test_return_supervisor import ROUTE, Clock, Rig, completion  # noqa: E402

OP_FULL = 132
OP_MOTORS = 138


class SimulatedRoomba(object):
    """Speaks just enough Open Interface to exercise the Driver."""

    def __init__(self, clock: Clock) -> None:
        self.clock = clock
        self.log = []  # type: List[List[int]]
        self.mode = rd.MODE_OFF
        self.refuse_safe = False
        self.silent = False
        self.short = False
        self.values = {7: 0, 9: 0, 10: 0, 11: 0, 12: 0, 17: 0, 21: 0, 22: 15700, 25: 3280, 26: 3414,
                       34: 0, 45: 0, 52: 0, 53: 0, 60: 2100, 61: 2100}
        self.ticks = [0.0, 0.0]  # left, right (float ticks; reported wrapped)
        self.speeds = [0, 0]  # right, left mm/s
        self.since = clock.mono
        self.queue = b""
        self.pending = b""
        self.asleep = 0  # queries left unanswered right after Start
        self.late = False  # the next reply arrives after the read gives up
        self.late_bytes = b""
        self.late_until = 0.0
        self.dock_at = None  # Seek Dock reaches the Home Base at this monotonic time
        self.asleep_on_dock = False  # floor sensors read as drops until Safe mode wakes them
        self.cleaning = False  # the Roomba's own run: it ignores Drive Direct in Passive
        self.played = False  # Play and LEDs, like Drive Direct, only take effect in Safe or Full
        self.lit = False
        self.mode_since = clock.mono  # songs and LEDs sent right after a mode change are dropped

    # -- physics
    def _advance(self) -> None:
        dt = self.clock.mono - self.since
        self.since = self.clock.mono
        self.ticks[0] += self.speeds[1] * dt / rd.MM_PER_TICK
        self.ticks[1] += self.speeds[0] * dt / rd.MM_PER_TICK

    def packet(self, pid: int) -> int:
        self._advance()
        if pid == 35:
            return self.mode
        if pid == 34 and self.dock_at is not None and self.clock.mono >= self.dock_at:
            return 0x02
        # On the dock the floor sensors wake about half a second after Safe mode (seen on the 960).
        if self.asleep_on_dock and (self.mode != rd.MODE_SAFE or self.clock.mono - self.mode_since < 0.5):
            if pid in (9, 10, 11, 12):
                return 1
            if pid in (60, 61):
                return 2
        if pid == 43:
            return int(round(self.ticks[0])) & 0xFFFF
        if pid == 44:
            return int(round(self.ticks[1])) & 0xFFFF
        return self.values[pid]

    # -- transport interface
    def discard_input(self) -> None:
        if self.late_bytes and self.clock.mono >= self.late_until:
            self.late_bytes = b""  # it landed while we waited, and is thrown away
        self.queue = b""

    def close(self) -> None:
        self.log.append(["close"])

    def read(self, count: int, timeout: float) -> bytes:
        if self.silent:
            return b""
        if self.late_bytes:
            # A reply that was late lands now, ahead of the answer just asked for.
            self.queue, self.late_bytes = self.late_bytes + self.queue, b""
        if self.late:
            self.late = False
            self.late_bytes, self.queue = self.queue, b""
            self.late_until = self.clock.mono + 0.05
            return b""
        out, self.queue = self.queue[:count], self.queue[count:]
        return out[:-1] if self.short and out else out

    def write(self, data: bytes) -> None:
        self.pending += bytes(data)
        while self.pending:
            consumed = self._command(self.pending)
            if consumed == 0:
                break
            self.pending = self.pending[consumed:]

    def _command(self, buf: bytes) -> int:
        op = buf[0]
        sizes = {rd.OP_START: 1, rd.OP_SAFE: 1, OP_FULL: 1, rd.OP_SEEK_DOCK: 1, rd.OP_STOP_OI: 1,
                 rd.OP_DRIVE_DIRECT: 5, rd.OP_LEDS: 4, rd.OP_PLAY: 2, OP_MOTORS: 2}
        if op == rd.OP_QUERY_LIST:
            if len(buf) < 2 or len(buf) < 2 + buf[1]:
                return 0
            ids = list(buf[2:2 + buf[1]])
            self.log.append([op, buf[1]] + ids)
            if self.asleep:
                self.asleep -= 1
                return 2 + buf[1]
            for pid in ids:
                size = rd.PACKET_LENGTHS[pid]
                self.queue += (self.packet(pid) & ((1 << (8 * size)) - 1)).to_bytes(size, "big")
            return 2 + buf[1]
        if op == rd.OP_SONG:
            if len(buf) < 3 or len(buf) < 3 + 2 * buf[2]:
                return 0
            size = 3 + 2 * buf[2]
            self.log.append(list(buf[:size]))
            return size
        size = sizes.get(op)
        if size is None or len(buf) < size:
            return 0 if size else 1
        self.log.append(list(buf[:size]))
        if op == rd.OP_START:
            self.mode = rd.MODE_PASSIVE
        elif op == rd.OP_SAFE and not self.refuse_safe:
            self.mode = rd.MODE_SAFE
            self.mode_since = self.clock.mono
            self.cleaning = False  # Safe mode ends the Roomba's own run
        elif op == rd.OP_DRIVE_DIRECT and self.mode in (rd.MODE_SAFE, rd.MODE_FULL):
            self._advance()
            right = int.from_bytes(buf[1:3], "big", signed=True)
            left = int.from_bytes(buf[3:5], "big", signed=True)
            self.speeds = [right, left]
        elif op == rd.OP_PLAY and self._settled():
            self.played = True
        elif op == rd.OP_LEDS and self._settled():
            self.lit = True
        elif op == rd.OP_STOP_OI:
            self.mode = rd.MODE_OFF
            self.speeds = [0, 0]
        return size

    def _settled(self) -> bool:
        return self.mode in (rd.MODE_SAFE, rd.MODE_FULL) and self.clock.mono - self.mode_since >= 0.1

    def sent(self, op: int) -> List[List[int]]:
        return [c for c in self.log if c and c[0] == op]


def make(clock: Clock = None):
    clock = clock or Clock()
    roomba = SimulatedRoomba(clock)
    driver = Roomba960Driver(lambda: roomba, monotonic=clock.monotonic, sleep=clock_sleep(clock))
    return driver, roomba, clock


def clock_sleep(clock: Clock):
    def sleep(seconds: float) -> None:
        clock.mono += seconds
    return sleep


def never_full_or_motors(test: unittest.TestCase, roomba: SimulatedRoomba) -> None:
    """Never Full mode, and the cleaning motors only ever switched off."""
    test.assertEqual(roomba.sent(OP_FULL), [])
    test.assertTrue(all(c == [OP_MOTORS, 0] for c in roomba.sent(OP_MOTORS)), roomba.sent(OP_MOTORS))


class TestPacketsAndModes(unittest.TestCase):
    def test_start_once_then_query_list_with_exact_lengths(self):
        driver, roomba, _ = make()
        driver.read_battery({}, 0.5)
        driver.read_battery({}, 0.5)
        self.assertEqual(len(roomba.sent(rd.OP_START)), 1)  # every Start beeps; open once
        # The first query is the wake check after Start, then the battery packets.
        self.assertEqual(roomba.sent(rd.OP_QUERY_LIST)[:2], [[149, 1, 35], [149, 4, 21, 22, 25, 26]])

    def test_short_or_missing_reply_is_unavailable(self):
        for flag in ("silent", "short"):
            driver, roomba, _ = make()
            setattr(roomba, flag, True)
            self.assertFalse(driver.read_battery({}, 0.5)["available"], flag)
            self.assertFalse(driver.read_guards("forward", {}, 0.05)["available"], flag)
            self.assertFalse(driver.read_home_contact({}, 0.5)["available"], flag)
            self.assertFalse(driver.begin_step_measurement({})["valid"], flag)

    def test_battery_validity(self):
        cases = [
            ({}, True),
            ({25: 3500}, False),          # charge above capacity
            ({26: 0}, False),             # no capacity
            ({22: 9000}, False),          # implausible voltage
            ({22: 19000}, False),
            ({21: rd.CHARGING_FAULT}, False),
        ]
        for change, valid in cases:
            driver, roomba, _ = make()
            roomba.values.update(change)
            reading = driver.read_battery({}, 0.5)
            self.assertEqual(reading["valid"], valid, change)
        driver, roomba, _ = make()
        self.assertAlmostEqual(driver.read_battery({}, 0.5)["percent"], 96.07, places=2)

    def test_front_guards(self):
        cases = {
            (7, 0x01): "bumperContactRight", (7, 0x02): "bumperContactLeft",
            (7, 0x04): "wheelDropRight", (7, 0x08): "wheelDropLeft",
            (9, 1): "cliffLeft", (10, 1): "cliffFrontLeft", (11, 1): "cliffFrontRight", (12, 1): "cliffRight",
            (45, 0x04): "lightBumperAboveThreshold",
        }
        for (pid, value), name in cases.items():
            driver, roomba, _ = make()
            roomba.values[pid] = value
            reading = driver.read_guards("forward", {}, 0.05)
            self.assertEqual(reading["conditions"], [name], name)
            self.assertTrue(reading["valid"])

    def test_rear_floor_guards_see_drops_only(self):
        driver, roomba, _ = make()
        roomba.values[60] = 80
        self.assertEqual(driver.read_guards("reverse", {}, 0.05)["conditions"], ["rearFloorLeft"])
        roomba.values[60], roomba.values[61] = 2100, rd.REAR_FLOOR_MIN - 1
        self.assertEqual(driver.read_guards("reverse", {}, 0.05)["conditions"], ["rearFloorRight"])
        roomba.values[61] = rd.REAR_FLOOR_MIN
        self.assertEqual(driver.read_guards("reverse", {}, 0.05)["conditions"], [])

    def test_propulsion_enters_safe_and_drives_each_wheel(self):
        expected = {"forward": (150, 150), "reverse": (-150, -150), "left": (150, -150), "right": (-150, 150)}
        for direction, (right, left) in expected.items():
            driver, roomba, _ = make()
            response = driver.perform_effect({"kind": "propulsion", "purpose": "movement",
                                              "direction": direction, "parameters": {"speedMmPerS": 150}})
            self.assertTrue(response["performed"])
            self.assertEqual(roomba.sent(rd.OP_SAFE), [[131]])
            self.assertEqual(roomba.speeds, [right, left], direction)
            never_full_or_motors(self, roomba)

    def test_no_drive_when_safe_mode_does_not_take(self):
        driver, roomba, _ = make()
        roomba.refuse_safe = True
        response = driver.perform_effect({"kind": "propulsion", "purpose": "movement", "direction": "forward",
                                          "parameters": {"speedMmPerS": 100}})
        self.assertFalse(response["performed"])
        self.assertEqual(roomba.sent(rd.OP_DRIVE_DIRECT), [])

    def test_bad_speeds_and_directions_are_refused(self):
        for params, direction in (({"speedMmPerS": 0}, "forward"), ({"speedMmPerS": 501}, "forward"),
                                  ({}, "forward"), ({"speedMmPerS": True}, "forward"),
                                  ({"speedMmPerS": 100}, "sideways")):
            driver, roomba, _ = make()
            response = driver.perform_effect({"kind": "propulsion", "purpose": "movement",
                                              "direction": direction, "parameters": params})
            self.assertFalse(response["performed"], (params, direction))
            self.assertEqual(roomba.sent(rd.OP_DRIVE_DIRECT), [])

    def test_a_step_wakes_the_floor_sensors_first_so_it_can_start_on_the_dock(self):
        driver, roomba, _ = make()
        roomba.asleep_on_dock = True
        self.assertEqual(len(driver.read_guards("reverse", {}, 0.05)["conditions"]), 6)  # asleep: all "drops"
        self.assertTrue(driver.begin_step_measurement({})["valid"])
        self.assertEqual(roomba.mode, rd.MODE_SAFE)
        self.assertEqual(driver.read_guards("reverse", {}, 0.05)["conditions"], [])
        self.assertTrue(driver.read_guards("reverse", {}, 0.05)["valid"])
        self.assertEqual(roomba.speeds, [0, 0])  # waking moves nothing
        roomba.refuse_safe = True
        roomba.mode = rd.MODE_PASSIVE
        self.assertFalse(driver.begin_step_measurement({})["valid"])

    def test_unexpected_passive_while_driving_fails_the_guard_reading(self):
        driver, roomba, _ = make()
        driver.perform_effect({"kind": "propulsion", "purpose": "movement", "direction": "forward",
                               "parameters": {"speedMmPerS": 100}})
        roomba.mode = rd.MODE_PASSIVE  # the Roomba protected itself
        self.assertFalse(driver.read_guards("forward", {}, 0.05)["valid"])

    def test_stop_is_safe_mode_then_zero_wheels_then_motors_off(self):
        driver, roomba, _ = make()
        roomba.cleaning = True  # the Roomba's own Wi-Fi run, in Passive
        response = driver.perform_effect({"kind": "stop", "reason": "x"})
        self.assertEqual(response, {"performed": True, "stopped": True})
        commands = [c for c in roomba.log if c[0] in (rd.OP_SAFE, rd.OP_DRIVE_DIRECT, OP_MOTORS)]
        self.assertEqual(commands, [[131], [145, 0, 0, 0, 0], [138, 0]])
        self.assertFalse(roomba.cleaning)
        never_full_or_motors(self, roomba)

    def test_waits_for_the_roomba_to_wake_after_start(self):
        driver, roomba, _ = make()
        roomba.asleep = 3
        reading = driver.read_battery({}, 0.5)
        self.assertTrue(reading["available"])
        self.assertEqual(len(roomba.sent(rd.OP_START)), 1)

    def test_a_late_reply_is_never_read_as_the_next_answer(self):
        driver, roomba, _ = make()
        roomba.values[34] = 0x02  # on the Home Base
        driver.read_guards("forward", {}, 0.05)  # opens and wakes the link
        roomba.late = True
        self.assertFalse(driver.read_battery({}, 0.5)["available"])
        evidence = driver.read_home_contact({}, 0.5)
        self.assertTrue(evidence["atHome"])  # not a stray battery byte
        roomba.late = True
        driver.read_guards("forward", {}, 0.05)
        self.assertEqual(driver.read_battery({}, 0.5)["voltageMv"], 15700)

    def test_self_return_is_seek_dock(self):
        driver, roomba, _ = make()
        driver.perform_effect({"kind": "propulsion", "purpose": "return", "direction": "self_return",
                               "parameters": {}})
        self.assertEqual(roomba.sent(rd.OP_SEEK_DOCK), [[143]])

    def test_home_contact_is_the_home_base_bit_only(self):
        rule = {"method": "charging_sources_home_base", "bodyId": "b", "movementSessionId": "s"}
        for value, home in ((0x02, True), (0x03, True), (0x01, False), (0x00, False)):
            driver, roomba, _ = make()
            roomba.values[34] = value
            evidence = driver.read_home_contact(rule, 0.5)
            self.assertEqual(evidence["atHome"], home, value)
            self.assertEqual((evidence["bodyId"], evidence["movementSessionId"]), ("b", "s"))

    def test_dock_beacon_visibility(self):
        for ir17, ir53, seen in ((0, 0, False), (168, 0, True), (0, 172, True), (100, 0, False)):
            driver, roomba, _ = make()
            roomba.values[17], roomba.values[53] = ir17, ir53
            self.assertEqual(driver._dock_visible(), seen)  # noqa: SLF001

    def test_songs_and_leds(self):
        for outputs, song, leds in ((["sound", "lights"], True, True), (["sound"], True, False),
                                    (["lights"], False, True)):
            driver, roomba, _ = make()
            self.assertTrue(driver.play_local_alert({"patternId": "p"}, outputs)["played"])
            self.assertEqual(bool(roomba.sent(rd.OP_SONG)) and bool(roomba.sent(rd.OP_PLAY)), song)
            self.assertEqual(roomba.sent(rd.OP_LEDS) == [[139, 0x08, 255, 255]], leds)
            # The Roomba ignores Play and LEDs in Passive: the alert must have taken effect.
            self.assertEqual((roomba.played, roomba.lit), (song, leds), outputs)
            self.assertEqual(roomba.speeds, [0, 0])
            self.assertEqual(roomba.sent(rd.OP_DRIVE_DIRECT), [])
            never_full_or_motors(self, roomba)


class TestRestAtHome(unittest.TestCase):
    """Safe mode stops charging (seen on the 960 on 2026-11-21): at home and idle, back to Passive."""

    FORWARD = {"kind": "propulsion", "purpose": "movement", "direction": "forward",
               "parameters": {"speedMmPerS": 100}}

    def test_never_opens_the_link(self):
        driver, roomba, _ = make()
        self.assertFalse(driver.rest_at_home()["rested"])
        self.assertEqual(roomba.log, [])  # opening wakes the Roomba with a beep

    def test_back_to_passive_on_the_home_base_once_safe_mode_is_quiet(self):
        driver, roomba, clock = make()
        roomba.values[34] = 0x02
        driver.play_local_alert({}, ["sound"])
        self.assertEqual(roomba.mode, rd.MODE_SAFE)
        self.assertFalse(driver.rest_at_home()["rested"])  # the song may still be playing
        self.assertEqual(roomba.mode, rd.MODE_SAFE)
        clock.mono += rd.REST_AFTER_SECONDS
        self.assertTrue(driver.rest_at_home()["rested"])
        self.assertEqual(roomba.mode, rd.MODE_PASSIVE)
        starts = len(roomba.sent(rd.OP_START))
        self.assertFalse(driver.rest_at_home()["rested"])  # already resting: no extra Start (it beeps)
        self.assertEqual(len(roomba.sent(rd.OP_START)), starts)

    def test_after_a_stop_on_the_home_base(self):
        driver, roomba, clock = make()
        roomba.values[34] = 0x02
        driver.perform_effect({"kind": "stop", "reason": "test"})
        clock.mono += rd.REST_AFTER_SECONDS
        self.assertTrue(driver.rest_at_home()["rested"])
        self.assertEqual(roomba.mode, rd.MODE_PASSIVE)

    def test_safe_mode_kept_off_the_home_base(self):
        # An idle Passive Roomba off the dock falls asleep and USB can't wake it.
        driver, roomba, clock = make()
        driver.perform_effect({"kind": "stop", "reason": "test"})
        clock.mono += 60
        self.assertFalse(driver.rest_at_home()["rested"])
        self.assertEqual(roomba.mode, rd.MODE_SAFE)

    def test_never_while_driving(self):
        driver, roomba, clock = make()
        roomba.values[34] = 0x02
        driver.perform_effect(self.FORWARD)
        clock.mono += 60
        self.assertFalse(driver.rest_at_home()["rested"])
        self.assertEqual(roomba.mode, rd.MODE_SAFE)
        driver.perform_effect({"kind": "stop", "reason": "done"})
        clock.mono += rd.REST_AFTER_SECONDS
        self.assertTrue(driver.rest_at_home()["rested"])

    def test_the_default_driver_does_nothing(self):
        from device_driver import DeviceDriver
        self.assertEqual(DeviceDriver().rest_at_home(), {"rested": False})


class TestMeasurement(unittest.TestCase):
    def test_signed_encoders_and_wrap(self):
        self.assertEqual(rd._signed16(0xFFFF), -1)  # noqa: SLF001
        self.assertEqual(rd._wrap_delta(5, 0xFFF0), 21)  # noqa: SLF001
        self.assertEqual(rd._wrap_delta(0xFFF0, 5), -21)  # noqa: SLF001
        driver, roomba, clock = make()
        roomba.ticks = [32760.0, 32760.0]
        start = driver.begin_step_measurement({})
        roomba.ticks = [32780.0, 32790.0]  # crosses the signed boundary
        measured = driver.measure_step_completion(start, {})
        self.assertTrue(measured["valid"])
        self.assertAlmostEqual(measured["linearDistance"]["value"], 25 * rd.MM_PER_TICK, places=1)
        self.assertAlmostEqual(measured["turn"]["value"],
                               math.degrees(10 * rd.MM_PER_TICK / rd.WHEELBASE_MM), places=1)

    def test_driven_step_measures_distance_and_turn(self):
        driver, roomba, clock = make()
        start = driver.begin_step_measurement({})
        driver.perform_effect({"kind": "propulsion", "purpose": "movement", "direction": "forward",
                               "parameters": {"speedMmPerS": 100}})
        clock.mono += 2.0
        driver.perform_effect({"kind": "stop", "reason": "x"})
        measured = driver.measure_step_completion(start, {})
        self.assertAlmostEqual(measured["linearDistance"]["value"], 200.0, delta=1.0)
        self.assertAlmostEqual(measured["turn"]["value"], 0.0, delta=0.5)
        self.assertEqual(sorted(measured), ["linearDistance", "turn", "valid"])  # nothing raw leaves

    def test_implausible_travel_is_invalid(self):
        driver, roomba, _ = make()
        start = driver.begin_step_measurement({})
        roomba.ticks = [10000.0, 10000.0]  # about 4.4 m in one step: more than any step may travel
        self.assertFalse(driver.measure_step_completion(start, {})["valid"])

    def test_at_its_start_the_way_home_is_seek_dock(self):
        driver, roomba, _ = make()
        for out in ([completion(1, 10.0, 0.0)], []):
            plan = driver.reconstruct_return({}, out, {"outwardSteps": len(out)})
            self.assertEqual([op["direction"] for op in plan["operations"]], ["self_return"])

    def test_near_its_start_it_still_drives_back_to_it_first(self):
        # 2026-11-25: a hand-over 1 m from the start, beside the dock, searched 5 minutes and never docked.
        driver, roomba, _ = make()
        out = [completion(1, 600.0, 0.0), completion(2, 300.0, 90.0)]
        done = drive_home(self, driver, out, {})
        x, y, _ = rd.route_poses(done)[-1]
        self.assertLessEqual(math.hypot(x, y), rd.RETRACE_ARRIVED_MM)

    def test_far_out_it_retraces_the_outing_through_its_own_waypoints_then_docks(self):
        # From 6 m Seek Dock searched blind and gave up 2 to 3 m short: the board retraces the path it drove.
        driver, roomba, _ = make()
        out = [completion(1, 1500.0, 0.0), completion(2, 0.0, 90.0), completion(3, 1500.0, 0.0)]  # out, left, out
        done = list(out)
        visited = []
        for _ in range(20):
            plan = driver.reconstruct_return({}, done, {"outwardSteps": len(out), "guards": ["forward", "reverse", "turn"]})
            op = plan["operations"][0]
            if op["direction"] == "self_return":
                break
            params = op["parameters"]
            if op["direction"] == "forward":
                done.append(completion(len(done) + 1, params["targetLinearMm"], 0.0))
                visited.append(rd.route_poses(done)[-1][:2])
            else:
                self.assertEqual(params["guardDirection"], "turn")
                sign = 1.0 if op["direction"] == "left" else -1.0
                done.append(completion(len(done) + 1, 0.0, sign * params["targetTurnDegrees"]))
        else:
            self.fail("it never handed over to Seek Dock")
        # It went back by the corner it drove, cutting it by no more than the shortcut allows, not straight across
        # the room, and handed over at the start.
        self.assertTrue(any(math.hypot(x - 1500.0, y) <= rd.RETRACE_SHORTCUT_MM for x, y in visited), visited)
        x, y, _ = rd.route_poses(done)[-1]
        self.assertLessEqual(math.hypot(x, y), rd.RETRACE_ARRIVED_MM)

    def test_unreadable_route_facts_are_not_planned(self):
        driver, _, _ = make()
        self.assertFalse(driver.reconstruct_return({}, [{"turn": "x"}], {})["valid"])

    def test_dock_nearby_and_home_base(self):
        for ir17, ir53, said in ((0, 0, None), (168, 0, "in view"), (0, 172, "in view"), (161, 168, "close"), (100, 0, None)):
            driver, roomba, _ = make()
            roomba.values[17], roomba.values[53] = ir17, ir53
            self.assertEqual(driver.dock_nearby(), said)
        for value, home in ((0x02, True), (0x00, False)):
            driver, roomba, _ = make()
            roomba.values[34] = value
            self.assertEqual(driver.on_home_base(), home)


class TestThroughTheSupervisor(unittest.TestCase):
    def rig(self) -> Rig:
        rig = Rig()
        roomba = SimulatedRoomba(rig.clock)
        rig.driver = Roomba960Driver(lambda: roomba, monotonic=rig.clock.monotonic)
        rig.sup._driver = rig.driver  # noqa: SLF001
        rig.roomba = roomba
        return rig

    def test_the_way_home_drives_back_to_the_start_then_seek_dock(self):
        rig = self.rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        # Drive out one step through the supervisor, as Bounded Movement will.
        start = rig.driver.begin_step_measurement({})
        self.assertTrue(rig.sup.authorize_effect(sid, {"kind": "propulsion", "purpose": "movement",
                                                       "direction": "forward",
                                                       "parameters": {"speedMmPerS": 150}})["performed"])
        rig.clock.mono += 4.0
        rig.sup.authorize_effect(sid, {"kind": "stop", "reason": "step done"})
        out = rig.driver.measure_step_completion(start, {})
        rig.sup.append_step_completion(sid, {"sequence": 1, "linearDistance": out["linearDistance"],
                                             "turn": out["turn"]})
        drives = len(rig.roomba.sent(rd.OP_DRIVE_DIRECT))
        rig.sup.movement_ended(sid, "complete")
        for _ in range(30):
            rig.clock.wall += 1.0
            rig.clock.mono += 1.0
            supervise(rig.sup)
            if rig.roomba.sent(rd.OP_SEEK_DOCK):
                break
        self.assertEqual(len(rig.roomba.sent(rd.OP_SEEK_DOCK)), 1)
        # It drove back to where it started (turned round, then forward) before handing over to Seek Dock.
        self.assertTrue(any(c != [145, 0, 0, 0, 0] for c in rig.roomba.sent(rd.OP_DRIVE_DIRECT)[drives:]))
        x, y, _ = rd.route_poses(rig.session()["stepCompletions"])[-1]
        self.assertLessEqual(math.hypot(x, y), rd.RETRACE_ARRIVED_MM)
        # Home only when packet 34 says so.
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        rig.roomba.values[34] = 0x02
        rig.clock.wall += 1.0
        supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_RETURNED)
        never_full_or_motors(self, rig.roomba)
        text = json.dumps(rig.saved())
        for raw in ("ticks", "left", "right", "voltage", "mode"):
            self.assertNotIn('"%s"' % raw, text)

    def test_waking_the_link_is_not_counted_against_the_battery_reading(self):
        # Seen 2026-11-23: after a Pi reboot the first admission opened the link,
        # Start took a moment to answer, and the move was refused as "late".
        rig = Rig()
        roomba = SimulatedRoomba(rig.clock)
        roomba.asleep = 4  # four wake checks go unanswered: about 0.8 s
        rig.driver = Roomba960Driver(lambda: roomba, monotonic=rig.clock.monotonic, sleep=clock_sleep(rig.clock))
        rig.sup._driver = rig.driver  # noqa: SLF001
        self.assertIsNotNone(rig.sup.admit({"actionId": "a"}, *ROUTE))

    def test_a_failed_wake_is_judged_by_the_reading(self):
        rig = self.rig()

        def broken():
            raise OSError("gone")
        rig.driver.wake = broken
        self.assertIsNotNone(rig.sup.admit({"actionId": "a"}, *ROUTE))
    def test_a_light_bumper_lit_by_the_dock_does_not_block_the_way_home(self):
        # Moulder's failed movement check, replayed: ended 6 cm from the dock, turned,
        # beacon 161 in view and the right light bumper (bit 5) seeing the dock.
        rig = self.rig()
        rig.roomba.values[17], rig.roomba.values[45] = 161, 0x20
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        for entry in (completion(1, -106.9, 0.1), completion(2, 1.1, 33.1), completion(3, 107.6, 0.2)):
            rig.sup.append_step_completion(sid, entry)
        rig.sup.movement_ended(sid, "complete")
        for _ in range(5):
            rig.clock.wall += 1.0
            rig.clock.mono += 1.0
            supervise(rig.sup)
        self.assertEqual(len(rig.roomba.sent(rd.OP_SEEK_DOCK)), 1)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.session()["causalReadings"], [])
        rig.roomba.values[34] = 0x02
        rig.clock.wall += 1.0
        supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_RETURNED)

    def test_the_way_home_resends_seek_dock_on_the_fixed_retries(self):
        rig = self.rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.sup.append_step_completion(sid, completion(1, 800.0, 90.0))  # far out, the dock out of sight
        rig.sup.movement_ended(sid, "complete")
        sent_at = []
        for second in range(130):
            if len(rig.roomba.sent(rd.OP_SEEK_DOCK)) > len(sent_at):
                sent_at.append(second)
            rig.clock.wall += 1.0
            rig.clock.mono += 1.0
            supervise(rig.sup)
        # The first Seek Dock, then 3 retries 30 s apart, and no more; never halted for want of a guard.
        self.assertEqual(len(rig.roomba.sent(rd.OP_SEEK_DOCK)), 4)
        self.assertEqual([b - a for a, b in zip(sent_at, sent_at[1:])], [30, 30, 30])
        self.assertIsNone(rig.sup._return_halted_reason)  # noqa: SLF001
        rig.roomba.values[34] = 0x02
        rig.clock.wall += 1.0
        supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_RETURNED)

class TestFixedDescriptorsAndValidation(unittest.TestCase):
    def test_fixed_values_reach_the_driver_unchanged(self):
        policy = parse_policy(copy.deepcopy(ROOMBA_RAW))
        fixed = {
            "batteryReadingResponseTime": (500, "milliseconds"),
            "batteryPollingInterval": (10, "seconds"),
            "guardReadingResponseTime": (50, "milliseconds"),
            "selfReturnRetryCount": (3, "retries"),
            "selfReturnRetryInterval": (30, "seconds"),
            "localAlertRepetitionCap": (3, "repetitions"),
            "localAlertRepetitionGap": (20, "seconds"),
        }
        for name, (value, unit) in fixed.items():
            rv = policy.values[name]
            self.assertEqual((rv.safe_minimum, rv.model_default, rv.model_ceiling, rv.unit),
                             (value, value, value, unit), name)
        seen = {}
        rig = TestThroughTheSupervisor.rig(self)
        battery, guards = rig.driver.read_battery, rig.driver.read_guards
        rig.driver.read_battery = lambda rule, t: seen.setdefault("battery", t) and battery(rule, t)
        rig.driver.read_guards = lambda d, rule, t: seen.setdefault("guard", t) and guards(d, rule, t)
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.sup.authorize_effect(sid, {"kind": "propulsion", "purpose": "movement", "direction": "forward",
                                       "parameters": {"speedMmPerS": 100}})
        self.assertEqual(seen, {"battery": 0.5, "guard": 0.05})

    def test_sensor_validation_never_moves(self):
        driver, roomba, _ = make()
        roomba.cleaning = True
        evidence = rd.validate(driver, "none", sleep=lambda s: None)
        self.assertTrue(evidence["passed"])
        self.assertTrue(roomba.cleaning)  # reading sensors leaves the Roomba's own run alone
        for op in (rd.OP_SEEK_DOCK, rd.OP_SONG, rd.OP_PLAY, rd.OP_LEDS, rd.OP_SAFE, rd.OP_DRIVE_DIRECT, OP_MOTORS):
            self.assertEqual(roomba.sent(op), [], op)
        self.assertEqual(sorted(c["name"] for c in evidence["checks"]),
                         ["battery", "charging sources", "encoders", "forward guards", "infrared",
                          "reverse guards"])

    def test_armed_step_is_capped_and_ends_at_zero(self):
        driver, roomba, clock = make()

        def sleep(seconds):
            clock.mono += seconds

        evidence = rd.validate(driver, "step", sleep=sleep)
        self.assertTrue(evidence["passed"])
        self.assertEqual(roomba.speeds, [0, 0])
        self.assertLessEqual(roomba.ticks[0] * rd.MM_PER_TICK, rd.STEP_MM + 5)
        never_full_or_motors(self, roomba)

    def test_armed_step_does_not_move_with_a_cliff(self):
        driver, roomba, _ = make()
        roomba.values[11] = 1
        evidence = rd.validate(driver, "step", sleep=lambda s: None)
        self.assertFalse(evidence["passed"])
        self.assertTrue(all(c == [145, 0, 0, 0, 0] for c in roomba.sent(rd.OP_DRIVE_DIRECT)))

    def test_return_check_passes_only_once_home(self):
        for dock_after, passed in ((40.0, True), (None, False)):
            driver, roomba, clock = make()
            roomba.dock_at = None if dock_after is None else clock.mono + dock_after
            evidence = rd.validate(driver, "return", sleep=clock_sleep(clock))
            reached = [c for c in evidence["checks"] if c["name"] == "reached home"][0]
            self.assertEqual(reached["ok"], passed, dock_after)
            self.assertEqual(evidence["passed"], passed)
            self.assertEqual(roomba.sent(rd.OP_SEEK_DOCK), [[143]])
            self.assertLessEqual(reached["detail"]["waitedSeconds"], rd.DOCK_SECONDS)

    def test_validation_reports_the_semantic_key(self):
        driver, _, _ = make()
        evidence = rd.validate(driver, "none", policy=copy.deepcopy(ROOMBA_RAW), sleep=lambda s: None)
        self.assertRegex(evidence["validationKey"], r"^[0-9a-f]{64}$")

    def test_armed_modes_need_arm(self):
        opened = []
        original = rd.SerialTransport
        rd.SerialTransport = lambda *a, **k: opened.append(a)  # type: ignore[assignment]
        try:
            for mode in rd.ARMED_MODES:
                self.assertEqual(rd.main([mode]), 2)
        finally:
            rd.SerialTransport = original
        self.assertEqual(opened, [])

    def test_manifest_matches_the_registry(self):
        driver, _, _ = make()
        manifest = driver.manifest()
        policy = parse_policy(copy.deepcopy(ROOMBA_RAW))
        self.assertEqual(manifest["deviceModelId"], policy.device_model_id)
        self.assertEqual(sorted(manifest["movementMethods"]), sorted(policy.movement_methods))
        self.assertEqual(sorted(manifest["returnMethods"]), sorted(m["id"] for m in policy.return_methods))
        self.assertEqual(sorted(manifest["alertOutputs"]), sorted(policy.local_alert_signal["outputs"]))
        stops = set(policy.directional_guards["forward"]["classification"]["stopConditions"]) | set(
            policy.directional_guards["reverse"]["classification"]["stopConditions"])
        emitted = {"bumperContactRight", "bumperContactLeft", "wheelDropRight", "wheelDropLeft", "cliffLeft",
                   "cliffFrontLeft", "cliffFrontRight", "cliffRight", "lightBumperAboveThreshold",
                   "rearFloorLeft", "rearFloorRight"}
        # Every condition the Driver can report is one the registry classifies.
        self.assertTrue(emitted <= stops, emitted - stops)


if __name__ == "__main__":
    unittest.main()


class SettleAwayTest(unittest.TestCase):
    """Idle away from the dock after a missed return: normal lights, still in Safe mode."""

    def alerted(self):
        driver, roomba, clock = make()
        roomba.values[34] = 0  # away from the dock
        driver.play_local_alert({"patternId": "missed_return_alert"}, ["sound", "lights"])
        clock.mono += rd.REST_AFTER_SECONDS
        return driver, roomba, clock

    def test_the_alert_lights_go_back_to_normal_and_it_stays_in_safe_mode(self):
        driver, roomba, clock = self.alerted()
        self.assertEqual(driver.settle_away(), {"lights": "normal"})
        self.assertEqual(roomba.sent(rd.OP_LEDS)[-1], [rd.OP_LEDS, 0, 0, 255])
        self.assertEqual(roomba.mode, rd.MODE_SAFE)  # never Passive away from the dock: it would fall asleep
        self.assertEqual(driver.settle_away(), {})  # once

    def test_nothing_on_the_dock_or_while_driving(self):
        driver, roomba, clock = self.alerted()
        roomba.values[34] = 0x02
        self.assertEqual(driver.settle_away(), {})
        roomba.values[34] = 0
        driver.perform_effect({"kind": "propulsion", "purpose": "movement", "direction": "forward",
                               "parameters": {"speedMmPerS": 100}})
        self.assertEqual(driver.settle_away(), {})


class WakeByOtherTest(unittest.TestCase):
    """Asleep away from its dock, a Roomba answers nothing on USB; its Wi-Fi wakes it (verified 2026-11-24)."""

    def test_a_sleeping_roomba_is_woken_another_way_then_taken_back(self):
        driver, roomba, clock = make()
        driver._connection()  # noqa: SLF001 - the link is open, as the agent keeps it
        roomba.asleep = 10 ** 6  # it fell asleep: nothing on USB answers
        woken = []

        def by_wifi():
            woken.append(True)
            roomba.asleep = 0

        driver.wake_by_other = by_wifi
        self.assertEqual(driver.wake(), {"awake": True, "wokenByOther": True})
        self.assertEqual(woken, [True])
        # Awake: no second wake.
        self.assertEqual(driver.wake(), {"awake": True})
        self.assertEqual(woken, [True])

    def test_without_another_way_it_says_it_is_asleep(self):
        driver, roomba, clock = make()
        driver._connection()  # noqa: SLF001
        roomba.asleep = 10 ** 6
        self.assertEqual(driver.wake(), {"awake": False})


def drive_home(case: unittest.TestCase, driver: Roomba960Driver, out: List[Dict[str, Any]], extra: Dict[str, Any]):
    """Follows the driver's return plan step by step, each step driven exactly, until it hands over to Seek Dock."""
    done = list(out)
    policy = dict({"outwardSteps": len(out), "guards": ["forward", "reverse", "turn"]}, **extra)
    for _ in range(40):
        op = driver.reconstruct_return({}, done, policy)["operations"][0]
        if op["direction"] == "self_return":
            return done
        params = op["parameters"]
        case.assertEqual(params.get("guardDirection"), "turn")
        if op["direction"] == "forward":
            done.append(completion(len(done) + 1, params["targetLinearMm"], 0.0))
        else:
            done.append(completion(len(done) + 1, 0.0, (1 if op["direction"] == "left" else -1) * params["targetTurnDegrees"]))
    case.fail("it never handed over to Seek Dock")


# 2026-11-25's real outing from the dock: the undock (back 256 mm, turn round), then a Mate's moves with six bumps.
# It ended 96 cm from the start, beside the dock, where Seek Dock never found it.
REAL_OUTING = [(-256.3, -0.3), (0.0, -186.2), (1507.2, 0.0), (-0.2, -63.2), (728.5, 0.1), (-161.4, 0.2), (0.7, 48.2),
               (173.2, -0.1), (-108.5, 0.0), (0.7, 40.6), (609.5, 0.0), (0.7, -40.6), (50.2, 0.4), (-130.5, -0.1),
               (0.4, -59.8), (296.1, 0.0), (-161.6, 0.1), (0.7, -48.2), (211.2, 0.2), (-161.8, 0.0), (0.4, -94.3),
               (806.9, 0.0), (0.2, 25.5), (1213.3, 0.2), (0.2, -17.7), (1200.2, -0.3)]


class HandOverInFrontOfTheDockTest(unittest.TestCase):
    def test_from_the_dock_it_hands_over_where_the_undock_ended_facing_the_dock(self):
        driver, _, _ = make()
        out = [completion(i + 1, linear, turn) for i, (linear, turn) in enumerate(REAL_OUTING)]
        done = drive_home(self, driver, out, {})
        x, y, heading = rd.route_poses(done)[-1]
        sx, sy, _ = rd.route_poses(out)[1]  # the end of the undock's back-out
        self.assertLessEqual(math.hypot(x - sx, y - sy), rd.RETRACE_ARRIVED_MM)
        facing = math.degrees(math.atan2(math.sin(heading), math.cos(heading)))
        self.assertLessEqual(abs(facing), rd.TURN_TOLERANCE_DEG)  # the heading it had on the dock: facing the dock
        self.assertLessEqual(len(done) - len(out), 12)

    def test_without_an_undock_it_hands_over_at_the_start(self):
        driver, _, _ = make()
        out = [completion(1, 800.0, 0.0), completion(2, 0.0, 90.0), completion(3, 800.0, 0.0)]
        backed = [completion(1, -250.0, 0.0), completion(2, 0.0, 30.0), completion(3, 800.0, 0.0)]  # back, but no turn round
        for trip in (out, backed):
            done = drive_home(self, driver, trip, {})
            x, y, _ = rd.route_poses(done)[-1]
            self.assertLessEqual(math.hypot(x, y), rd.RETRACE_ARRIVED_MM)


class RetraceShortcutTest(unittest.TestCase):
    def test_an_outing_that_wandered_out_and_back_is_not_driven_out_and_back_again(self):
        # Out 3 m, then back 1.5 m: home is 1.5 m away along the way it came, not 4.5 m.
        driver, roomba, _ = make()
        out = [completion(1, 3000.0, 0.0), completion(2, 0.0, 180.0), completion(3, 1500.0, 0.0)]
        done = list(out)
        for _ in range(20):
            op = driver.reconstruct_return({}, done, {"outwardSteps": len(out), "guards": ["forward", "reverse", "turn"]})["operations"][0]
            if op["direction"] == "self_return":
                break
            params = op["parameters"]
            self.assertEqual(params.get("guardDirection"), "turn")  # never the light bumper on the way home
            if op["direction"] == "forward":
                done.append(completion(len(done) + 1, params["targetLinearMm"], 0.0))
            else:
                done.append(completion(len(done) + 1, 0.0, (1 if op["direction"] == "left" else -1) * params["targetTurnDegrees"]))
        driven = sum(c["linearDistance"]["value"] for c in done[len(out):])
        self.assertLessEqual(driven, 1600.0)  # back to the start (1.5 m), never the 3 m excursion again (it was 4.5 m)
