"""Rescue rounds for a Roomba stranded off its dock, against the simulated Roomba."""

from __future__ import annotations

import os
import sys
import unittest

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import rescue  # noqa: E402
import roomba_960_driver as rd  # noqa: E402
from test_roomba_960_driver import make  # noqa: E402


def rig():
    driver, roomba, clock = make()
    lines = []
    asked = []

    def sleep(seconds: float) -> None:
        clock.mono += seconds
        clock.wall += seconds

    worker = rescue.Rescue(driver, lines.append, wifi_dock=lambda: asked.append("dock"), wifi_phase=lambda: "stop",
                           monotonic=clock.monotonic, sleep=sleep)
    return worker, driver, roomba, clock, lines, asked


def safe_after_release(roomba):
    """Safe mode sent after the board handed the Roomba to its own run (Start): that would end the run."""
    starts = [i for i, c in enumerate(roomba.log) if c == [rd.OP_START]]
    return [c for c in roomba.log[starts[-1]:] if c == [rd.OP_SAFE]] if starts else []


class RescueRoundTest(unittest.TestCase):
    def test_on_the_dock_it_does_nothing(self):
        worker, _, roomba, _, _, asked = rig()
        roomba.values[34] = 0x02
        self.assertEqual(worker.round(), rescue.HOME)
        for op in (rd.OP_SAFE, rd.OP_DRIVE_DIRECT, rd.OP_SEEK_DOCK):
            self.assertEqual(roomba.sent(op), [])
        self.assertEqual(asked, [])

    def test_the_dock_in_view_hands_over_to_seek_dock(self):
        worker, _, roomba, clock, lines, _ = rig()
        roomba.values[17] = 168  # a buoy
        roomba.dock_at = clock.mono + 30.0
        self.assertEqual(worker.round(), rescue.HOME)
        self.assertEqual(len(roomba.sent(rd.OP_SEEK_DOCK)), 1)
        self.assertTrue(any("Seek Dock" in line for line in lines))

    def test_it_turns_round_looking_before_it_drives_anywhere(self):
        worker, driver, roomba, clock, _, _ = rig()
        seen = {"turned": 0.0}
        real = driver.dock_code

        def dock_code() -> bool:
            # The dock comes into view once it has turned about a quarter circle.
            left, right = roomba.ticks
            seen["turned"] = abs(right - left) * rd.MM_PER_TICK / rd.WHEELBASE_MM * 57.3
            return seen["turned"] > 90.0 or real()
        driver.dock_code = dock_code
        roomba.dock_at = clock.mono + 1000.0
        worker.round()
        forward = [c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c[1:3] == c[3:5] and c != [145, 0, 0, 0, 0]]
        self.assertTrue(roomba.sent(rd.OP_SEEK_DOCK))
        self.assertTrue(seen["turned"] > 90.0)
        first_seek = next(i for i, c in enumerate(roomba.log) if c == [rd.OP_SEEK_DOCK])
        first_forward = next((i for i, c in enumerate(roomba.log) if c in forward), len(roomba.log))
        self.assertLess(first_seek, first_forward)  # it looked before it explored

    def test_nothing_in_view_explores_then_asks_its_own_wifi_dock(self):
        worker, _, roomba, _, lines, asked = rig()
        self.assertEqual(worker.round(), rescue.NOT_HOME)
        self.assertEqual(asked, ["dock", "dock"])  # its own Wi-Fi dock first, and again after the search
        explored = [line for line in lines if line.startswith("Rescue: explored")]
        self.assertEqual(len(explored), rescue.MAX_LEGS)
        self.assertEqual(roomba.speeds, [0, 0])  # stopped at the end

    def test_a_bump_backs_off_and_turns(self):
        worker, driver, roomba, _, lines, _ = rig()
        calls = {"n": 0}
        real = driver.read_guards

        def read_guards(direction, rule, timeout):
            reading = real(direction, rule, timeout)
            if direction == "forward":
                calls["n"] += 1
                if calls["n"] == 5:
                    reading["conditions"] = ["bumperContactLeft"]
            return reading
        driver.read_guards = read_guards
        worker.round()
        self.assertTrue(any("(bump)" in line for line in lines), lines)
        reverse = [c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c[1] >= 0x80 and c[3] >= 0x80]
        self.assertTrue(reverse)

    def test_bump_after_bump_it_turns_on_round_never_back(self):
        worker, driver, roomba, _, _, _ = rig()
        real = driver.read_guards

        def read_guards(direction, rule, timeout):
            reading = real(direction, rule, timeout)
            if direction == "forward":
                reading["conditions"] = ["bumperContactLeft"]  # boxed in: every leg bumps at once
            return reading
        driver.read_guards = read_guards
        worker.round()
        right_turns = [c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c[1] >= 0x80 and c[3] < 0x80 and c != [145, 0, 0, 0, 0]]
        self.assertEqual(right_turns, [])  # every turn the same way (left), so the heading moves on round

    def test_a_lifted_wheel_ends_the_round_stopped(self):
        worker, _, roomba, _, _, asked = rig()
        roomba.values[7] = 0x04
        self.assertEqual(worker.round(), rescue.LIFTED)
        self.assertEqual(roomba.speeds, [0, 0])
        self.assertEqual(asked, [])  # a lifted wheel is found before anything moves

    def test_a_low_battery_stays_put(self):
        worker, _, roomba, _, _, asked = rig()
        roomba.values[25] = 300  # about 9 %
        self.assertEqual(worker.round(), rescue.NOT_HOME)
        self.assertEqual(roomba.sent(rd.OP_DRIVE_DIRECT), [])
        self.assertEqual(asked, [])

    def test_the_light_bumper_never_stops_it(self):
        worker, _, roomba, clock, lines, _ = rig()
        roomba.values[45] = 0x3F
        worker.round()
        self.assertFalse(any("(bump)" in line for line in lines))


class EdgeTest(unittest.TestCase):
    def test_at_an_edge_it_backs_straight_away_before_anything_else(self):
        worker, driver, roomba, _, lines, asked = rig()
        reads = {"n": 0}
        real = driver.read_guards

        def read_guards(direction, rule, timeout):
            reading = real(direction, rule, timeout)
            reads["n"] += 1
            if reads["n"] == 1:
                reading["conditions"] = ["cliffFrontRight"]  # over the hearth's edge, until it backs off
            return reading
        driver.read_guards = read_guards
        worker.round()
        moves = [c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c != [145, 0, 0, 0, 0]]
        self.assertTrue(moves[0][1] >= 0x80 and moves[0][3] >= 0x80, moves[0])  # the first move is straight back
        self.assertTrue(any("backing straight away" in line for line in lines))
        self.assertEqual(asked[:1], ["dock"])  # then its own dock run, as usual

    def test_an_edge_that_never_clears_stays_put(self):
        worker, _, roomba, _, lines, asked = rig()
        roomba.values[11] = 1  # cliff front right, whatever it does: dirty sensors or a dark floor
        self.assertEqual(worker.round(), rescue.NOT_HOME)
        reverse = [c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c != [145, 0, 0, 0, 0]]
        self.assertEqual(len(reverse), rescue.EDGE_BACK_OFFS)
        self.assertTrue(all(c[1] >= 0x80 and c[3] >= 0x80 for c in reverse))  # only ever straight back
        self.assertEqual(asked, [])
        self.assertTrue(any("staying put" in line for line in lines))

    def test_a_cliff_with_the_roomba_dropped_to_passive_is_an_edge_not_a_failure(self):
        worker, driver, roomba, _, _, _ = rig()
        real = driver.read_guards

        def read_guards(direction, rule, timeout):
            reading = real(direction, rule, timeout)
            if direction == "forward":
                reading["conditions"] = ["cliffFrontLeft"]
                reading["valid"] = False  # the Roomba left Safe mode by itself at the cliff
            return reading
        driver.read_guards = read_guards
        self.assertEqual(worker._move("forward", 500, 150, watch_dock=False)[0], "edge")


class WifiDockFirstTest(unittest.TestCase):
    def test_the_dock_in_view_at_the_start_goes_straight_to_seek_dock(self):
        worker, _, roomba, clock, _, asked = rig()
        roomba.values[17] = 164
        roomba.dock_at = clock.mono + 15.0
        self.assertEqual(worker.round(), rescue.HOME)
        self.assertEqual(asked, [])  # no Wi-Fi dock run when the dock is in view
        self.assertEqual(len(roomba.sent(rd.OP_SEEK_DOCK)), 1)

    def test_its_own_dock_run_is_asked_first_and_nothing_else_moves_if_it_gets_home(self):
        worker, _, roomba, clock, lines, asked = rig()
        roomba.dock_at = clock.mono + 100.0
        worker._wifi_phase = lambda: "hmUsrDock"
        self.assertEqual(worker.round(), rescue.HOME)
        self.assertEqual(asked, ["dock"])
        self.assertEqual([c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c != [145, 0, 0, 0, 0]], [])
        self.assertEqual(roomba.sent(rd.OP_SEEK_DOCK), [])
        self.assertEqual(safe_after_release(roomba), [])  # never ended its own run

    def test_still_running_after_the_wait_it_is_left_alone(self):
        worker, _, roomba, _, lines, asked = rig()
        worker._wifi_phase = lambda: "hmUsrDock"
        self.assertEqual(worker.round(), rescue.NOT_HOME)
        self.assertEqual(asked, ["dock"])
        self.assertEqual([c for c in roomba.sent(rd.OP_DRIVE_DIRECT) if c != [145, 0, 0, 0, 0]], [])
        self.assertEqual(safe_after_release(roomba), [])


class SteeringTest(unittest.TestCase):
    def test_moves_are_driven_and_measured(self):
        worker, _, roomba, _, _, _ = rig()
        result = worker.drive([{"left": 90}, {"forward": 500}])
        self.assertEqual([m["outcome"] for m in result["moves"]], ["done", "done"])
        self.assertGreaterEqual(result["moves"][0]["went"], 90)
        self.assertGreaterEqual(result["moves"][1]["went"], 500)
        self.assertEqual(roomba.speeds, [0, 0])
        self.assertFalse(result["onDock"])
        self.assertIsNone(result["then"])

    def test_a_bump_stops_the_rest(self):
        worker, driver, roomba, _, _, _ = rig()
        real = driver.read_guards

        def read_guards(direction, rule, timeout):
            reading = real(direction, rule, timeout)
            if direction == "forward":
                reading["conditions"] = ["bumperContactRight"]
            return reading
        driver.read_guards = read_guards
        result = worker.drive([{"forward": 500}, {"left": 90}])
        self.assertEqual([m["outcome"] for m in result["moves"]], ["bump"])
        self.assertEqual(roomba.speeds, [0, 0])

    def test_then_seek_dock(self):
        worker, _, roomba, clock, _, _ = rig()
        roomba.dock_at = clock.mono + 20.0
        result = worker.drive([{"forward": 200}], then="seek_dock")
        self.assertEqual(result["then"], "home")
        self.assertEqual(len(roomba.sent(rd.OP_SEEK_DOCK)), 1)

    def test_bad_moves_are_refused_without_moving(self):
        for moves in ([], [{"forward": 1500}], [{"reverse": 400}], [{"left": 200}], [{"up": 10}],
                      [{"forward": 100, "left": 10}], [{"forward": True}], "forward 100", [{"forward": 100}] * 7):
            worker, _, roomba, _, _, _ = rig()
            self.assertIn("refused", worker.drive(moves), moves)
            self.assertEqual(roomba.sent(rd.OP_DRIVE_DIRECT), [])
        worker, _, roomba, _, _, _ = rig()
        self.assertIn("refused", worker.drive([{"forward": 100}], then="fly"))


class KeeperTest(unittest.TestCase):
    def keeper(self, stranded=True, busy=False):
        now = {"t": 0.0}
        flag = {"on": False}
        rounds = []

        class Fake(object):
            def round(self):
                rounds.append(now["t"])
                return rescue.NOT_HOME
        state = {"stranded": stranded, "busy": busy}
        keeper = rescue.Keeper(Fake(), lambda: state["stranded"], lambda: state["busy"], lambda: flag["on"],
                               lambda: flag.__setitem__("on", False), lambda line: None, monotonic=lambda: now["t"])
        return keeper, now, flag, rounds, state

    def test_stranded_it_waits_then_rescues_then_repeats_up_to_the_cap(self):
        keeper, now, _, rounds, _ = self.keeper()
        for t in range(0, 4 * 3600, 5):
            now["t"] = float(t)
            keeper.tick()
        self.assertEqual(len(rounds), rescue.Keeper.MAX_AUTO_ROUNDS)
        self.assertGreaterEqual(rounds[0], rescue.Keeper.FIRST_DELAY)
        self.assertGreaterEqual(rounds[1] - rounds[0], rescue.Keeper.INTERVAL)

    def test_the_flag_starts_a_round_at_once_and_is_cleared(self):
        keeper, now, flag, rounds, state = self.keeper(stranded=False)
        flag["on"] = True
        keeper.tick()
        self.assertEqual(rounds, [0.0])
        self.assertFalse(flag["on"])

    def test_nothing_runs_while_something_else_moves(self):
        keeper, now, flag, rounds, state = self.keeper(busy=True)
        flag["on"] = True
        for t in range(0, 600, 5):
            now["t"] = float(t)
            keeper.tick()
        self.assertEqual(rounds, [])

    def test_not_stranded_nothing_runs(self):
        keeper, now, _, rounds, _ = self.keeper(stranded=False)
        for t in range(0, 3600, 5):
            now["t"] = float(t)
            keeper.tick()
        self.assertEqual(rounds, [])


if __name__ == "__main__":
    unittest.main()
