"""
Tests for Bounded Movement tasks 5.1 and 5.2: the real bounded executor and the
real Safe Return Home supervisor, sharing one Roomba 960 Driver over the
byte-level simulated Roomba, an atomic store, and fake time. Also the
supervised movement check the agent runs. No serial port or hardware is used.
"""
from __future__ import annotations

import json
import math
import os
import tempfile
import time as _real_time
import unittest
from typing import Any, Dict, List, Optional

import pytest

pytest.importorskip("hypothesis")

import animates_agent  # noqa: E402
import bounded_movement as bm  # noqa: E402
import roomba_960_driver as rd  # noqa: E402
from return_home import PHASE_RETURN_IN_PROGRESS, PHASE_RETURNED, supervise  # noqa: E402
from roomba_960_driver import Roomba960Driver, integrate  # noqa: E402
from test_bounded_movement_sync import configuration  # noqa: E402
from test_return_supervisor import Rig, snapshot  # noqa: E402
from test_roomba_960_driver import OP_FULL, OP_MOTORS, SimulatedRoomba  # noqa: E402


class Shared(object):
    """One supervisor, one Driver, one simulated Roomba on its dock, and the board's movement settings."""

    def __init__(self) -> None:
        self.rig = Rig()
        self.clock = self.rig.clock
        self.roomba = SimulatedRoomba(self.clock)
        self.roomba.values[34] = 0x02  # on the Home Base
        self.roomba.asleep_on_dock = True
        self.roomba.values[17] = 168  # the dock's beacon is in view
        self.events = self.rig.trace  # store writes land here; commands are added below
        original_write = self.roomba.write

        def write(data: bytes) -> None:
            if data and data[0] in (rd.OP_DRIVE_DIRECT, rd.OP_SEEK_DOCK, rd.OP_SAFE):
                self.events.append(("command", data[0], bytes(data[1:5])))
            original_write(data)
            if data and data[0] == rd.OP_DRIVE_DIRECT and data[1:5] != b"\x00\x00\x00\x00":
                # Driving off the dock: no longer Home, and the floor sensors are awake.
                self.roomba.values[34] = 0
                self.roomba.asleep_on_dock = False
            if data and data[0] == rd.OP_SEEK_DOCK and self.roomba.dock_at is None:
                self.roomba.dock_at = self.clock.mono + 5.0

        self.roomba.write = write  # type: ignore[assignment]
        self.driver = Roomba960Driver(lambda: self.roomba, monotonic=self.clock.monotonic, sleep=self.rig._sleep)
        self.rig.driver = self.driver
        self.rig.sup._driver = self.driver  # noqa: SLF001 - the same Driver instance for both
        self.snapshot = snapshot(ready=True)
        self.dir = tempfile.mkdtemp()
        self.store = bm.MovementPolicyStore(os.path.join(self.dir, "movement-policy.json"))
        self.store.load()
        bm.apply_movement_configuration(self.store, configuration(), self.clock.wall)
        key = bm.movement_state(self.store, self.driver, self.snapshot).validation_key
        bm.record_movement_validation(self.store, key, True, [], None, "body-1", self.clock.wall)
        self.local = bm.movement_state(self.store, self.driver, self.snapshot)
        self.guard_calls = []  # type: List[Any]
        reads = self.driver.read_guards

        def read_guards(direction: str, rule: Dict[str, Any], timeout: float) -> Dict[str, Any]:
            self.guard_calls.append((direction, timeout))
            return reads(direction, rule, timeout)

        self.driver.read_guards = read_guards  # type: ignore[assignment]

    def executor(self) -> bm.BoundedSequenceExecutor:
        return bm.BoundedSequenceExecutor(self.rig.sup, self.driver, self.snapshot.parsed_policy, self.local,
                                          monotonic=self.clock.monotonic, wall_clock=self.clock.wall_clock,
                                          sleep=self.rig._sleep)

    def steps(self) -> List[bm.PlannedStep]:
        sequence = bm.validation_sequence(self.local.policy, self.local.settings)
        steps, problems = bm.plan_sequence(self.local.policy, self.local.settings, sequence)
        assert not problems, problems
        return steps

    def until_settled(self, seconds: int = 200) -> None:
        for _ in range(seconds):
            if self.rig.session()["phase"] not in (PHASE_RETURN_IN_PROGRESS,):
                return
            self.rig._sleep(1.0)
            supervise(self.rig.sup)


class SharedRuntimeTest(unittest.TestCase):
    def test_the_check_sequence_starts_on_the_dock_and_is_returned_by_safe_return_home(self):
        shared = Shared()
        steps = shared.steps()
        # Away from the dock after the undock (2026-11-24: back 10 cm, then a turn, swung onto the dock's plate).
        self.assertEqual([(s.kind, s.direction, s.travel) for s in steps],
                         [("straight", "forward", 100.0), ("turn", "left", 30.0), ("straight", "forward", 100.0)])
        self.assertEqual(shared.local.readiness, "available")
        result = shared.executor().execute("action-1", bm.Verification([], binding={}, steps=steps),
                                           shared.clock.mono + 120)
        self.assertEqual(result["terminalReason"], "complete", result.get("failures"))
        session = shared.rig.session()
        # Safe Return Home alone made the session, with only the zero Departure Point.
        self.assertEqual(session["sessionId"], result["movementSessionId"])
        self.assertEqual(session["departurePoint"]["kind"], "movement_session_zero")
        self.assertEqual((session["departurePoint"]["linearDistance"]["value"],
                          session["departurePoint"]["turn"]["value"]), (0, 0))
        # On the dock, it always backs out 25 cm and turns around first; then the sequence's own steps.
        undock, outward = session["stepCompletions"][:2], session["stepCompletions"][2:5]
        self.assertLess(undock[0]["linearDistance"]["value"], -249)
        self.assertGreater(abs(undock[1]["turn"]["value"]), 179)
        self.assertEqual([c["sequence"] for c in outward], [3, 4, 5])
        self.assertGreater(outward[0]["linearDistance"]["value"], 99)
        self.assertGreater(outward[1]["turn"]["value"], 29)
        self.assertGreater(outward[2]["linearDistance"]["value"], 99)
        self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(session["returnReason"], "complete")
        self.assertEqual(session["causalReadings"], [])  # routine readings stay in memory

        shared.until_settled()
        session = shared.rig.session()
        self.assertEqual(session["phase"], PHASE_RETURNED)
        # It drove back to the end of the undock's back-out, faced the dock, and Seek Dock took it the rest of the way.
        returned = session["stepCompletions"][5:]
        self.assertTrue(returned)  # the 2 undock steps and the check's 3, then its own way back
        x, y, heading = rd.route_poses(session["stepCompletions"])[-1]
        sx, sy, _ = rd.route_poses(session["stepCompletions"])[1]
        self.assertLessEqual(math.hypot(x - sx, y - sy), rd.RETRACE_ARRIVED_MM)
        self.assertLessEqual(abs(math.degrees(math.atan2(math.sin(heading), math.cos(heading)))), rd.TURN_TOLERANCE_DEG)
        self.assertTrue(shared.roomba.sent(rd.OP_SEEK_DOCK))
        text = json.dumps(shared.rig.saved())
        for raw in ('"ticks"', '"left"', '"right"', '"pose"', '"waypoint"', '"conditions"'):
            self.assertNotIn(raw, text)
        self.assertEqual(shared.roomba.sent(OP_FULL), [])
        self.assertTrue(all(c == [OP_MOTORS, 0] for c in shared.roomba.sent(OP_MOTORS)))

    def test_each_direction_uses_its_registry_guard_and_timing(self):
        shared = Shared()
        shared.executor().execute("action-1", bm.Verification([], binding={}, steps=shared.steps()),
                                  shared.clock.mono + 120)
        directions = [d for d, _ in shared.guard_calls]
        self.assertIn("reverse", directions)  # the reverse step: rear floor sensors
        self.assertIn("forward", directions)  # the turn and the forward step
        self.assertEqual({t for _, t in shared.guard_calls}, {0.05})
        first_forward = directions.index("forward")
        self.assertEqual(set(directions[:first_forward]), {"reverse"})

    def test_a_cliff_mid_step_stops_before_the_cause_is_written_and_return_takes_over(self):
        shared = Shared()
        steps = shared.steps()
        reads = shared.driver.read_guards
        count = {"n": 0}

        def cliff_later(direction: str, rule: Dict[str, Any], timeout: float) -> Dict[str, Any]:
            count["n"] += 1
            if count["n"] == 12:  # partway through the first step
                shared.roomba.values[60] = 50  # the rear floor drops away
                shared.events.append(("cliff",))
            return reads(direction, rule, timeout)

        shared.driver.read_guards = cliff_later  # type: ignore[assignment]
        result = shared.executor().execute("action-1", bm.Verification([], binding={}, steps=steps),
                                           shared.clock.mono + 120)
        self.assertEqual(result["terminalReason"], "guard_stop")
        events = shared.events[shared.events.index(("cliff",)):]
        first_zero = next(i for i, e in enumerate(events) if e[0] == "command" and e[1] == rd.OP_DRIVE_DIRECT)
        first_write = next(i for i, e in enumerate(events) if e[0] == "write")
        self.assertEqual(events[first_zero][2], b"\x00\x00\x00\x00")
        self.assertLess(first_zero, first_write)
        session = shared.rig.session()
        # The part of the step it drove before the cliff is measured after the stop and saved.
        self.assertEqual([c["sequence"] for c in session["stepCompletions"]], [1])
        self.assertLess(session["stepCompletions"][0]["linearDistance"]["value"], 0)
        self.assertTrue(result["undock"][0]["partial"])  # the cliff came while it backed off the dock
        # Outside a loop, a guard stop still ends the movement and the Body returns.
        self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(session["returnReason"], "guard_stop")
        self.assertEqual(len(session["causalReadings"]), 1)
        self.assertIn("rearFloorLeft", session["causalReadings"][0]["reading"]["problem"])


class FakeTime(object):
    def __init__(self, rig: Rig) -> None:
        self.rig = rig

    def time(self) -> float:
        return self.rig.clock.wall

    def monotonic(self) -> float:
        return self.rig.clock.mono

    def sleep(self, seconds: float) -> None:
        self.rig._sleep(seconds)

    def __getattr__(self, name: str) -> Any:
        return getattr(_real_time, name)


class Safety(object):
    def __init__(self, shared: Shared) -> None:
        self.supervisor = shared.rig.sup
        self.driver = shared.driver
        self.snapshot = shared.snapshot
        self.store = shared.rig.store


class MovementCheckTest(unittest.TestCase):
    def check(self, docks: bool = True) -> Dict[str, Any]:
        shared = Shared()
        # The check starts before any Movement Validation exists for this key.
        shared.store.save(dict(shared.store.get(), validation=None))
        if not docks:
            shared.roomba.dock_at = float("inf")  # Seek Dock never finds the dock: no confirmed Home
        movement = animates_agent.BoundedMovement({"server": "http://x", "token": "t"}, Safety(shared),
                                                  store_path=shared.store.path, clock=FakeTime(shared.rig))
        self.assertEqual(movement.local().readiness, "validation_required")
        evidence = animates_agent.movement_check({}, Safety(shared), movement, clock=FakeTime(shared.rig))
        self.movement = movement
        return evidence

    def test_a_good_run_records_a_passed_validation_and_makes_it_available(self):
        evidence = self.check()
        self.assertTrue(evidence["passed"], evidence["checks"])
        names = [c["name"] for c in evidence["checks"]]
        self.assertEqual(names, ["revisions", "sequence", "step 1 forward", "step 2 left", "step 3 forward",
                                 "stops", "clear of home", "route record", "routine readings", "home"])
        local = self.movement.local()
        self.assertEqual(local.readiness, "available")
        self.assertEqual(local.validation["semanticKey"], evidence["validationKey"])
        self.assertIn("simulated", local.validation["limitations"])

    def test_without_home_the_check_fails_and_movement_stays_unavailable(self):
        evidence = self.check(docks=False)
        self.assertFalse(evidence["passed"])
        failed = [c["name"] for c in evidence["checks"] if not c["ok"]]
        self.assertEqual(failed, ["home"])
        local = self.movement.local()
        self.assertEqual(local.validation_failures, ["the supervised movement check failed"])
        self.assertEqual(local.readiness, "validation_required")

    def test_a_short_or_long_step_fails_its_check(self):
        shared = Shared()
        steps = shared.steps()
        result = {"terminalReason": "complete", "observedEffectResponses": [{"stopped": True}],
                  "stepMeasurements": [
                      {"position": 1, "linearDistance": {"value": 90.0, "unit": "mm"}, "turn": {"value": 0, "unit": "degrees"}},
                      {"position": 2, "linearDistance": {"value": 0.0, "unit": "mm"}, "turn": {"value": 30.5, "unit": "degrees"}},
                      {"position": 3, "linearDistance": {"value": 160.0, "unit": "mm"}, "turn": {"value": 0, "unit": "degrees"}}]}
        session = {"departurePoint": {"kind": "movement_session_zero"}, "phase": "returned", "causalReadings": [],
                   "stepCompletions": [{"sequence": n} for n in (1, 2, 3)]}
        checks = bm.movement_check_results(steps, result, session, shared.local, shared.snapshot.parsed_policy)
        failed = [c["name"] for c in checks if not c["ok"]]
        self.assertEqual(failed, ["step 1 forward", "step 3 forward"])  # 90 of 100 mm; 160 overran 100 + 45

    def test_an_unready_board_runs_nothing(self):
        shared = Shared()
        bm.apply_movement_configuration(shared.store, configuration(revision=3, enabled=False), shared.clock.wall)
        movement = animates_agent.BoundedMovement({}, Safety(shared), store_path=shared.store.path,
                                                  clock=FakeTime(shared.rig))
        evidence = animates_agent.movement_check({}, Safety(shared), movement, clock=FakeTime(shared.rig))
        self.assertEqual(evidence["passed"], False)
        self.assertIn("the owner has not enabled bounded movement", evidence["refused"])
        self.assertEqual(shared.roomba.sent(rd.OP_DRIVE_DIRECT), [])
        self.assertEqual(shared.roomba.sent(rd.OP_SAFE), [])

    def test_the_command_refuses_without_arm(self):
        self.assertEqual(animates_agent.main.__name__, "main")
        import sys
        saved = sys.argv
        sys.argv = ["animates_agent.py", "movement-check"]
        try:
            self.assertEqual(animates_agent.main(), 2)
        finally:
            sys.argv = saved


if __name__ == "__main__":
    unittest.main()
