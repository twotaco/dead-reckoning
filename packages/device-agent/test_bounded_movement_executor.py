"""
Tests for Bounded Movement tasks 4.3-4.5 and 4.8-4.14: ordered measured
execution through the six-operation ReturnSupervisor contract, directional
guards with stop-before-write ordering, and exactly-once terminal processing.

A fake supervisor implements the six operations and a fake Driver integrates
wheel motion over fake time; both write into one trace, so each test can assert
the exact order of reads, effects, and durable writes. Nothing touches hardware.
"""
from __future__ import annotations

import copy
import unittest
from typing import Any, Callable, Dict, List, Optional

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

import bounded_movement as bm  # noqa: E402
from return_home import AdmissionRefused, parse_policy  # noqa: E402
from test_bounded_movement_verify import DEFAULTS, local_state  # noqa: E402
from test_return_home_properties import ROOMBA_RAW  # noqa: E402

RETURN_POLICY = parse_policy(copy.deepcopy(ROOMBA_RAW))
SESSION = "session-1"
SIX = {"admit", "authorize_effect", "append_step_completion", "append_state_transition", "record_guard_stop",
       "movement_ended"}


class Clock(object):
    def __init__(self) -> None:
        self.mono = 100.0
        self.wall = 1_800_000_000.0

    def sleep(self, seconds: float) -> None:
        self.mono += seconds
        self.wall += seconds


class FakeDriver(object):
    """Wheels that move at the commanded speed; guards and measurements scripted per sample."""

    def __init__(self, trace: List[Any], clock: Clock) -> None:
        self.trace = trace
        self.clock = clock
        self.linear_rate = 0.0  # mm/s
        self.turn_rate = 0.0  # degrees/s
        self.since = clock.mono
        self.linear = 0.0
        self.turn = 0.0
        self.guard_reads = 0
        self.measure_reads = 0
        self.unsafe_at = set()  # guard read numbers (1-based) that report a cliff
        self.invalid_measure_at = set()  # measurement read numbers that fail
        self.wrong_way = False
        self.stop_fails = False
        self.baseline_fails = False
        self.overshoot = 1.0  # speed multiplier: >1 crosses the target between samples

    def _advance(self) -> None:
        dt = self.clock.mono - self.since
        self.since = self.clock.mono
        self.linear += self.linear_rate * dt
        self.turn += self.turn_rate * dt

    def manifest(self) -> Dict[str, Any]:
        return {"deviceModelId": "roomba-960", "driverRevision": "roomba-960-oi-1",
                "movementMethods": ["direct_drive", "wifi_cleaning"],
                "returnMethods": ["drive_direct_return", "seek_dock"],
                "guardDirections": {"forward": "forward", "reverse": "reverse", "left": "forward", "right": "forward"}}

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        self._advance()
        if effect["kind"] == "stop":
            self.trace.append(("effect", "stop"))
            if self.stop_fails:
                return {"performed": False, "stopped": False, "error": "no answer"}
            self.linear_rate = self.turn_rate = 0.0
            return {"performed": True, "stopped": True}
        self.trace.append(("effect", "propulsion", effect["direction"]))
        speed = effect["parameters"]["speedMmPerS"] * self.overshoot * (-1 if self.wrong_way else 1)
        sign = -1 if effect["direction"] in ("reverse", "right") else 1
        if effect["direction"] in ("forward", "reverse"):
            self.linear_rate = sign * speed
        else:
            self.turn_rate = sign * speed / 117.5 * 57.29577951308232
        return {"performed": True}

    def read_guards(self, direction: str, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        self.guard_reads += 1
        unsafe = self.guard_reads in self.unsafe_at
        self.trace.append(("read", "guard", self.guard_reads, "unsafe" if unsafe else "safe"))
        return {"available": True, "valid": True, "direction": direction, "ageSeconds": 0.01,
                "conditions": ["cliffFrontLeft"] if unsafe else []}

    def begin_step_measurement(self, rule: Dict[str, Any]) -> Dict[str, Any]:
        self._advance()
        if self.baseline_fails:
            return {"valid": False}
        return {"valid": True, "linear": self.linear, "turn": self.turn}

    def measure_step_completion(self, baseline: Dict[str, Any], rule: Dict[str, Any]) -> Dict[str, Any]:
        self._advance()
        self.measure_reads += 1
        if self.measure_reads in self.invalid_measure_at:
            return {"valid": False, "reason": "the encoders did not answer"}
        return {"valid": True,
                "linearDistance": {"value": round(self.linear - baseline["linear"], 1), "unit": "mm"},
                "turn": {"value": round(self.turn - baseline["turn"], 1), "unit": "degrees"}}


class FakeSupervisor(object):
    """The six-operation contract, in memory, writing into the shared trace."""

    def __init__(self, driver: FakeDriver, trace: List[Any]) -> None:
        self.driver = driver
        self.trace = trace
        self.session = None  # type: Optional[str]
        self.phase = None  # type: Optional[str]
        self.completions = []  # type: List[Dict[str, Any]]
        self.causal = []  # type: List[Dict[str, Any]]
        self.refuse_admission = None  # type: Optional[str]
        self.fail_completion = set()  # positions whose append fails
        self.fail_transition = False
        self.final_guard_unsafe_at = set()  # propulsion numbers whose immediate guard is unsafe
        self.propulsions = 0
        self.blocked = False
        self.ids = []  # type: List[Any]

    def _call(self, name: str, session: Any = None, *rest: Any) -> None:
        self.trace.append(("call", name) + rest)
        self.ids.append((name, session))

    def admit(self, context: Dict[str, Any], movement_method: str, return_method: str) -> str:
        self._call("admit", None)
        if self.refuse_admission:
            raise AdmissionRefused(self.refuse_admission)
        self.session, self.phase = SESSION, "admitted"
        self.trace.append(("write", "session"))
        return SESSION

    def authorize_effect(self, session: str, effect: Dict[str, Any], guard_check: Optional[Callable[[], Any]] = None):
        self._call("authorize_effect", session, effect["kind"])
        if effect["kind"] == "stop":
            return self.driver.perform_effect(effect)
        if session != self.session or self.phase not in ("admitted", "moving") or self.blocked:
            return {"performed": False, "refused": "not allowed now"}
        self.propulsions += 1
        if guard_check is not None:
            reading = guard_check()
            if reading.get("conditions") or self.propulsions in self.final_guard_unsafe_at:
                stop = self.driver.perform_effect({"kind": "stop", "reason": "guard"})
                self.trace.append(("write", "guard"))
                self.phase = "return_in_progress"
                return {"performed": False, "refused": "unsafe", "stop": {"stopped": bool(stop.get("stopped"))}}
        return self.driver.perform_effect(effect)

    def append_step_completion(self, session: str, completion: Dict[str, Any]) -> Dict[str, Any]:
        self._call("append_step_completion", session, completion["sequence"])
        assert set(completion) == {"sequence", "linearDistance", "turn", "completedAt"}
        if completion["sequence"] in self.fail_completion:
            self.blocked = True
            self.trace.append(("write-failed", "completion", completion["sequence"]))
            raise OSError("injected write failure")
        self.completions.append(completion)
        self.trace.append(("write", "completion", completion["sequence"]))
        return dict(completion)

    def append_state_transition(self, session: str, transition: Dict[str, Any]) -> Dict[str, Any]:
        self._call("append_state_transition", session, transition["phase"])
        if self.fail_transition:
            self.trace.append(("write-failed", "transition"))
            raise OSError("injected write failure")
        self.phase = transition["phase"]
        self.trace.append(("write", "transition", transition["phase"]))
        return {"phase": transition["phase"], "reason": transition["reason"], "occurredAt": "t"}

    def record_guard_stop(self, session: str, reading: Dict[str, Any], resulting_phase: str) -> Dict[str, Any]:
        self._call("record_guard_stop", session)
        stop = self.driver.perform_effect({"kind": "stop", "reason": "guard"})
        self.causal.append(reading)
        self.trace.append(("write", "guard"))
        self.phase = resulting_phase
        return {"stopped": bool(stop.get("stopped")), "phase": resulting_phase}

    def movement_ended(self, session: str, reason: str) -> Dict[str, Any]:
        self._call("movement_ended", session, reason)
        if self.phase in ("admitted", "moving"):
            self.phase = "return_in_progress"
            self.trace.append(("write", "ended", reason))
        return {"phase": self.phase}


def straight(direction: str = "forward", mm: float = 100.0, speed: float = 100.0) -> bm.PlannedStep:
    return bm.PlannedStep(0, "straight", direction, mm, "mm", speed, mm / speed)


def turn(direction: str = "left", degrees: float = 90.0, speed: float = 100.0) -> bm.PlannedStep:
    return bm.PlannedStep(0, "turn", direction, degrees, "degrees", speed, 1.0)


def verified(steps: List[bm.PlannedStep]) -> bm.Verification:
    for index, step in enumerate(steps):
        step.position = index + 1
    return bm.Verification([], binding={}, steps=steps, digest="e" * 64)


class Rig(object):
    def __init__(self) -> None:
        self.trace = []  # type: List[Any]
        self.clock = Clock()
        self.driver = FakeDriver(self.trace, self.clock)
        self.sup = FakeSupervisor(self.driver, self.trace)
        self.interrupt_after = None  # type: Optional[int]
        self._checks = 0
        self.executor = bm.BoundedSequenceExecutor(
            self.sup, self.driver, RETURN_POLICY, local_state(), monotonic=lambda: self.clock.mono,
            wall_clock=lambda: self.clock.wall, sleep=self.clock.sleep, interrupted=self._interrupted)

    def _interrupted(self) -> bool:
        self._checks += 1
        return self.interrupt_after is not None and self._checks > self.interrupt_after

    def run(self, steps: List[bm.PlannedStep], hard_limit: float = 120.0) -> Dict[str, Any]:
        return self.executor.execute("action-1", verified(steps), self.clock.mono + hard_limit)

    def effects(self) -> List[Any]:
        return [t for t in self.trace if t[0] == "effect"]

    def calls(self, name: str) -> List[Any]:
        return [t for t in self.trace if t[:2] == ("call", name)]


RESULT_KEYS = {"approvedCommandSha256", "movementSessionId", "startedAt", "endedAt", "requestedEffects",
               "observedEffectResponses", "stepMeasurements", "durableStepCompletionIds",
               "causalGuardReadingIds", "sessionTransitions", "terminalReason", "failures"}


def assert_common(test: unittest.TestCase, rig: Rig, result: Dict[str, Any]) -> None:
    """Invariants every execution keeps."""
    trace = rig.trace
    # Facts only: no success, Home, or returned conclusion anywhere in the result.
    test.assertLessEqual(set(result), RESULT_KEYS)
    text = repr(result).lower()
    for word in ("success", "home", "returned", "arrived"):
        test.assertNotIn(word, text)
    # Only the six operations, each on the one admitted session.
    test.assertLessEqual({name for name, _ in rig.sup.ids}, SIX)
    test.assertEqual({sid for name, sid in rig.sup.ids if name != "admit"} - {SESSION}, set())
    admitted = ("write", "session") in trace
    propulsions = [i for i, t in enumerate(trace) if t[:2] == ("effect", "propulsion")]
    if not admitted:
        test.assertEqual(propulsions, [])
        test.assertEqual(rig.calls("movement_ended"), [])
        return
    # Nothing moves before the session and its moving transition commit.
    moving = trace.index(("write", "transition", "moving")) if ("write", "transition", "moving") in trace else None
    if propulsions:
        test.assertIsNotNone(moving)
        test.assertLess(moving, propulsions[0])
    # movement_ended exactly once, and it is the last supervisor call.
    ended = rig.calls("movement_ended")
    test.assertEqual(len(ended), 1)
    last_call = max(i for i, t in enumerate(trace) if t[0] == "call")
    test.assertEqual(trace[last_call][:2], ("call", "movement_ended"))
    # Every completion write and causal write comes before it.
    end_at = trace.index(ended[0])
    for i, t in enumerate(trace):
        if t[0] in ("write", "write-failed") and t[1] in ("completion", "guard"):
            test.assertLess(i, end_at)
    # Between two propulsions: a stop, then the previous step's committed completion.
    for previous, current in zip(propulsions, propulsions[1:]):
        between = trace[previous:current]
        test.assertIn(("effect", "stop"), between)
        stop_at = between.index(("effect", "stop"))
        test.assertTrue(any(t[:2] == ("write", "completion") for t in between[stop_at:]))
    # No propulsion after anything terminal.
    terminal = [i for i, t in enumerate(trace) if t[0] == "write-failed" or t == ("write", "guard")
                or (t[0] == "read" and t[1] == "guard" and t[3] == "unsafe")]
    if terminal:
        test.assertEqual([i for i in propulsions if i > terminal[0]], [])


class StepExecutionTest(unittest.TestCase):
    def test_one_step_is_admitted_moved_stopped_measured_saved_then_ended(self):
        rig = Rig()
        result = rig.run([straight(mm=100, speed=100)])
        assert_common(self, rig, result)
        names = [t for t in rig.trace if t[0] in ("call", "write", "effect")]
        self.assertEqual([t[:2] for t in names], [
            ("call", "admit"), ("write", "session"),
            ("call", "append_state_transition"), ("write", "transition"),
            ("call", "authorize_effect"), ("effect", "propulsion"),
            ("call", "authorize_effect"), ("effect", "stop"),
            ("call", "append_step_completion"), ("write", "completion"),
            ("call", "movement_ended"), ("write", "ended"),
        ])
        self.assertEqual(result["terminalReason"], "complete")
        self.assertEqual(result["durableStepCompletionIds"], ["session-1:1"])
        saved = rig.sup.completions[0]
        self.assertEqual(saved["sequence"], 1)
        # Stopped at the first sample at or past 100 mm: measured, never the requested value.
        self.assertGreaterEqual(saved["linearDistance"]["value"], 100)
        self.assertLess(saved["linearDistance"]["value"], 110)
        self.assertEqual(saved["turn"], {"value": 0.0, "unit": "degrees"})

    def test_the_final_guard_runs_inside_authorize_effect(self):
        rig = Rig()
        rig.run([straight()])
        # Pre-movement read, then the immediate guard under the supervisor's lock, then the effect.
        first_effect = rig.trace.index(("effect", "propulsion", "forward"))
        reads = [t for t in rig.trace[:first_effect] if t[:2] == ("read", "guard")]
        self.assertEqual(len(reads), 2)

    def test_steps_run_in_order_each_saved_before_the_next_moves(self):
        rig = Rig()
        steps = [straight("forward", 60), turn("left", 30), straight("reverse", 50, 50), turn("right", 10)]
        result = rig.run(steps)
        assert_common(self, rig, result)
        self.assertEqual([t[2] for t in rig.effects() if t[1] == "propulsion"], ["forward", "left", "reverse", "right"])
        self.assertEqual([c["sequence"] for c in rig.sup.completions], [1, 2, 3, 4])
        self.assertLess(rig.sup.completions[2]["linearDistance"]["value"], -49)  # reverse is negative
        self.assertGreater(rig.sup.completions[1]["turn"]["value"], 29)
        self.assertLess(rig.sup.completions[3]["turn"]["value"], -9)

    def test_overshoot_stops_at_the_first_measurement_past_the_target(self):
        rig = Rig()
        rig.driver.overshoot = 3.0
        rig.run([straight(mm=50, speed=100)])
        propulsion = rig.trace.index(("effect", "propulsion", "forward"))
        stop = rig.trace.index(("effect", "stop"))
        samples = [t for t in rig.trace[propulsion:stop] if t[:2] == ("read", "guard")]
        # 300 mm/s sampled every 50 ms is 15 mm a sample: 15, 30, 45, then 60 crosses 50.
        self.assertEqual(len(samples), 4)
        self.assertEqual(rig.sup.completions[0]["linearDistance"]["value"], 60.0)

    def test_the_maximum_six_steps(self):
        rig = Rig()
        result = rig.run([straight(mm=50) for _ in range(6)])
        assert_common(self, rig, result)
        self.assertEqual(len(rig.sup.completions), 6)


class FailureTest(unittest.TestCase):
    def test_admission_refused_moves_nothing_and_keeps_the_reason(self):
        rig = Rig()
        rig.sup.refuse_admission = "the battery is below the floor"
        result = rig.run([straight()])
        assert_common(self, rig, result)
        self.assertEqual(rig.effects(), [])
        self.assertIsNone(result["movementSessionId"])
        self.assertEqual(result["terminalReason"], "admission refused: the battery is below the floor")

    def test_a_refused_verification_never_admits(self):
        rig = Rig()
        result = rig.executor.execute("action-1", bm.Verification(["the approved command does not match its digest"]),
                                      rig.clock.mono + 120)
        self.assertEqual(rig.trace, [])
        self.assertIn("does not match its digest", result["terminalReason"])

    def test_pre_movement_guard_failure_stops_records_then_ends_without_propulsion(self):
        rig = Rig()
        rig.driver.unsafe_at = {1}
        result = rig.run([straight()])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["stop"])
        order = [t for t in rig.trace if t[0] in ("call", "write", "effect")]
        at = order.index(("call", "record_guard_stop"))
        self.assertEqual(order[at + 1:at + 3], [("effect", "stop"), ("write", "guard")])
        self.assertEqual(result["terminalReason"], "guard_stop")
        self.assertEqual(rig.sup.causal[0]["problem"], "unsafe: cliffFrontLeft")

    def test_active_guard_failure_stops_before_any_write_and_never_revives(self):
        rig = Rig()
        rig.driver.unsafe_at = {5}  # 1 pre, 2 immediate, then 3, 4 safe while moving, 5 unsafe
        result = rig.run([straight(mm=500), straight(mm=100)])
        assert_common(self, rig, result)
        failed = next(i for i, t in enumerate(rig.trace) if t[:2] == ("read", "guard") and t[3] == "unsafe")
        after = [t for t in rig.trace[failed + 1:] if t[0] in ("effect", "write", "write-failed")]
        self.assertEqual(after[0], ("effect", "stop"))
        self.assertEqual(after[1], ("write", "guard"))
        self.assertEqual([t for t in rig.trace[failed:] if t[:2] == ("effect", "propulsion")], [])
        # What the stopped step actually did is measured after the stop and saved, marked partial,
        # so nothing afterwards plans from a guess.
        self.assertEqual([c["sequence"] for c in rig.sup.completions], [1])
        self.assertEqual(result["stepMeasurements"][-1]["partial"], True)
        self.assertEqual(result["terminalReason"], "guard_stop")

    def test_an_unsafe_immediate_guard_is_handled_by_the_supervisor(self):
        rig = Rig()
        rig.sup.final_guard_unsafe_at = {2}
        result = rig.run([straight(mm=50), straight(mm=50)])
        assert_common(self, rig, result)
        self.assertEqual(len([t for t in rig.effects() if t[1] == "propulsion"]), 1)
        self.assertEqual(result["terminalReason"], "guard_stop")

    def test_routine_safe_readings_are_never_written(self):
        rig = Rig()
        rig.run([straight(mm=300)])
        self.assertGreater(rig.driver.guard_reads, 5)
        self.assertEqual(rig.sup.causal, [])
        self.assertEqual([t for t in rig.trace if t == ("write", "guard")], [])

    def test_every_completion_write_failure_including_the_final_one_ends_without_more_movement(self):
        for failing in (1, 2, 3):
            rig = Rig()
            rig.sup.fail_completion = {failing}
            result = rig.run([straight(mm=50), turn(degrees=10), straight(mm=50)])
            assert_common(self, rig, result)
            self.assertEqual(len([t for t in rig.effects() if t[1] == "propulsion"]), failing)
            self.assertEqual(result["terminalReason"], "failure")
            self.assertEqual(len(rig.sup.completions), failing - 1)

    def test_the_moving_transition_must_commit_before_any_propulsion(self):
        rig = Rig()
        rig.sup.fail_transition = True
        result = rig.run([straight()])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["stop"])
        self.assertEqual(result["terminalReason"], "failure")

    def test_invalid_or_wrong_direction_measurement_stops_and_fails(self):
        rig = Rig()
        rig.driver.invalid_measure_at = {2}
        result = rig.run([straight(mm=300)])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["propulsion", "stop"])
        self.assertEqual(result["terminalReason"], "failure")

        rig = Rig()
        rig.driver.wrong_way = True
        result = rig.run([straight(mm=300)])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["propulsion", "stop"])
        self.assertIn("moved the wrong way", " ".join(result["failures"]))

    def test_a_baseline_that_cannot_start_moves_nothing(self):
        rig = Rig()
        rig.driver.baseline_fails = True
        result = rig.run([straight()])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["stop"])

    def test_the_hard_limit_stops_next(self):
        rig = Rig()
        result = rig.run([straight(mm=1000, speed=50)], hard_limit=3.0)
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["propulsion", "stop"])
        self.assertEqual(result["terminalReason"], "hard_limit")
        self.assertEqual(rig.sup.completions, [])

    def test_a_failed_stop_permits_nothing_more(self):
        rig = Rig()
        rig.driver.stop_fails = True
        result = rig.run([straight(mm=50), straight(mm=50)])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["propulsion", "stop"])
        self.assertEqual(result["terminalReason"], "failure")
        self.assertEqual(rig.sup.completions, [])

    def test_safe_return_home_ending_the_session_itself_stops_the_sequence(self):
        rig = Rig()
        rig.interrupt_after = 3
        result = rig.run([straight(mm=500)])
        assert_common(self, rig, result)
        self.assertEqual([t[1] for t in rig.effects()], ["propulsion", "stop"])
        self.assertEqual(result["terminalReason"], "failure")

    def test_repeated_terminal_signals_resolve_to_one_movement_ended(self):
        rig = Rig()
        first = rig.run([straight(mm=50)])
        again = rig.executor.signal_terminal("hard_limit")
        third = rig.executor.signal_terminal("guard_stop")
        self.assertEqual(len(rig.calls("movement_ended")), 1)
        self.assertEqual(first, again)
        self.assertEqual(first, third)


class GuardRuleTest(unittest.TestCase):
    """The registry rule from Safe Return Home's shared policy: 50 ms response, 100 ms freshness."""

    def problem(self, elapsed: float = 0.01, **over: Any) -> Optional[str]:
        rule = RETURN_POLICY.directional_guards["forward"]
        reading = dict({"available": True, "valid": True, "direction": "forward", "ageSeconds": 0.01,
                        "conditions": []}, **over)
        return bm.guard_problem(reading, "forward", rule, RETURN_POLICY, elapsed)

    def test_each_way_a_reading_fails(self):
        self.assertIsNone(self.problem())
        self.assertIsNone(self.problem(elapsed=0.05, ageSeconds=0.1))  # both limits are inclusive
        cases = [
            (dict(elapsed=0.051), "the guard reading was late"),
            (dict(available=False), "the guard reading was unavailable"),
            (dict(valid=False), "the guard reading was invalid"),
            (dict(direction="reverse"), "the guard reading was for another direction"),
            (dict(ageSeconds=None), "the guard reading has no age"),
            (dict(ageSeconds=-1), "the guard reading has no age"),
            (dict(ageSeconds=0.101), "the guard reading was stale"),
            (dict(conditions="cliff"), "the guard reading lists no conditions"),
            (dict(conditions=["cliffFrontLeft", "bumperContactRight"]), "unsafe: cliffFrontLeft, bumperContactRight"),
            (dict(safe=False), "the Driver reported the path unsafe"),
        ]
        for over, expected in cases:
            self.assertEqual(self.problem(**over), expected, over)
        self.assertEqual(bm.guard_problem(None, "forward", RETURN_POLICY.directional_guards["forward"],
                                          RETURN_POLICY, 0.0), "no guard reading")

    def test_an_empty_stop_list_fails_closed(self):
        rule = dict(RETURN_POLICY.directional_guards["forward"], classification={"stopConditions": []})
        reading = {"available": True, "valid": True, "direction": "forward", "ageSeconds": 0.01, "conditions": []}
        self.assertIn("classifies no stop conditions", bm.guard_problem(reading, "forward", rule, RETURN_POLICY, 0.0))

    def test_timing_comes_from_the_registry(self):
        self.assertEqual(bm.value_seconds(RETURN_POLICY, "guardReadingResponseTime"), 0.05)
        self.assertEqual(bm.value_seconds(RETURN_POLICY, "guardFreshness"), 0.1)
        self.assertEqual(bm.value_seconds(RETURN_POLICY, "movingGuardMonitoringInterval"), 0.05)


# ---------------------------------------------------------------------------
# Properties 5-10, over generated sequences and failure positions
# ---------------------------------------------------------------------------

step_strategy = st.one_of(
    st.builds(lambda d, mm, v: straight(d, mm, v), st.sampled_from(["forward", "reverse"]),
              st.floats(min_value=5, max_value=300), st.floats(min_value=50, max_value=150)),
    st.builds(lambda d, deg, v: turn(d, deg, v), st.sampled_from(["left", "right"]),
              st.floats(min_value=5, max_value=180), st.floats(min_value=50, max_value=150)),
)

FAILURES = ("none", "admission", "pre_guard", "active_guard", "immediate_guard", "measurement", "wrong_way",
            "completion_write", "transition_write", "stop", "hard_limit", "interrupted")


def scenario(steps: List[bm.PlannedStep], failure: str, at: int) -> Rig:
    rig = Rig()
    if failure == "admission":
        rig.sup.refuse_admission = "another Movement Session is active for this Body"
    elif failure in ("pre_guard", "active_guard"):
        rig.driver.unsafe_at = {at}
    elif failure == "immediate_guard":
        rig.sup.final_guard_unsafe_at = {1 + at % len(steps)}
    elif failure == "measurement":
        rig.driver.invalid_measure_at = {at}
    elif failure == "wrong_way":
        rig.driver.wrong_way = True
    elif failure == "completion_write":
        rig.sup.fail_completion = {1 + at % len(steps)}
    elif failure == "transition_write":
        rig.sup.fail_transition = True
    elif failure == "stop":
        rig.driver.stop_fails = True
    elif failure == "interrupted":
        rig.interrupt_after = at
    return rig


class PropertiesTest(unittest.TestCase):
    """
    Feature: bounded-movement-from-mates, Property 5: Admission yields one existing shared session before bounded propulsion.
    Feature: bounded-movement-from-mates, Property 6: Ordered measured execution commits every stopped step before dependent progress.
    Feature: bounded-movement-from-mates, Property 7: Every interruption ends bounded propulsion and produces facts only.
    Feature: bounded-movement-from-mates, Property 8: Directional guards completely gate pending propulsion.
    Feature: bounded-movement-from-mates, Property 9: Active guard failure stops before persistence and never revives.
    Feature: bounded-movement-from-mates, Property 10: Terminal processing calls movement_ended once after every required commit.
    """

    @settings(max_examples=300, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(steps=st.lists(step_strategy, min_size=1, max_size=6),
           failure=st.sampled_from(FAILURES),
           at=st.integers(min_value=1, max_value=40),
           hard_limit=st.floats(min_value=0.5, max_value=40))
    def test_every_execution_keeps_the_ordering_rules(self, steps, failure, at, hard_limit):
        rig = scenario(steps, failure, at)
        result = rig.run(steps, hard_limit=hard_limit if failure == "hard_limit" else 120.0)
        assert_common(self, rig, result)  # Properties 5, 6, 7, 9 and 10 as trace invariants

        propelled = [t[2] for t in rig.effects() if t[1] == "propulsion"]
        # Property 6: approved order, each step at most once, never skipped or reordered.
        self.assertEqual(propelled, [s.direction for s in steps][:len(propelled)])
        self.assertEqual([c["sequence"] for c in rig.sup.completions], list(range(1, len(rig.sup.completions) + 1)))
        # Property 8: every propulsion was preceded, within its step, by two safe guard reads
        # (the pre-movement read and the supervisor's immediate guard).
        for i, t in enumerate(rig.trace):
            if t[:2] == ("effect", "propulsion"):
                reads = [r for r in rig.trace[:i] if r[:2] == ("read", "guard")]
                self.assertGreaterEqual(len(reads), 2)
                self.assertEqual(reads[-1][3], "safe")
                self.assertEqual(reads[-2][3], "safe")
        if failure == "none":
            self.assertEqual(result["terminalReason"], "complete")
            self.assertEqual(len(rig.sup.completions), len(steps))
        if failure == "admission":
            self.assertEqual(rig.trace[:1], [("call", "admit")])
            self.assertEqual(rig.effects(), [])
        if result["terminalReason"] == "complete":
            # Property 10: the final completion commits before the single movement_ended.
            final = rig.trace.index(("write", "completion", len(steps)))
            self.assertLess(final, rig.trace.index(rig.calls("movement_ended")[0]))
        # Property 7: an interruption leaves Stop Effect as the last effect, when anything moved.
        if propelled and result["terminalReason"] != "complete":
            self.assertEqual(rig.effects()[-1], ("effect", "stop"))


if __name__ == "__main__":
    unittest.main()


class UndockTest(unittest.TestCase):
    """Mates Choose to Move: a sequence that starts on the Home Base backs out and turns around first."""

    def rig(self, home: bool) -> Rig:
        rig = Rig()
        rig.driver.on_home_base = lambda: home  # type: ignore[attr-defined]
        return rig

    def test_on_the_home_base_it_backs_out_and_turns_around_before_the_mates_steps(self):
        rig = self.rig(home=True)
        result = rig.run([straight(mm=100)])
        self.assertEqual(result["terminalReason"], "complete")
        moves = [t[2] for t in rig.effects() if t[1] == "propulsion"]
        self.assertEqual(moves, ["reverse", "right", "forward"])
        self.assertEqual(len(result["undock"]), 2)
        self.assertLess(result["undock"][0]["linearDistance"]["value"], -199)
        self.assertGreater(abs(result["undock"][1]["turn"]["value"]), 179)
        # The Mate's own step is measured as its step 1; the session numbers on after the undock.
        self.assertEqual([m["position"] for m in result["stepMeasurements"]], [1])
        self.assertEqual([c["sequence"] for c in rig.sup.completions], [1, 2, 3])

    def test_away_from_home_there_is_no_undock(self):
        rig = self.rig(home=False)
        result = rig.run([straight(mm=100)])
        self.assertNotIn("undock", result)
        self.assertEqual([t[2] for t in rig.effects() if t[1] == "propulsion"], ["forward"])

    def test_on_the_home_base_it_always_undocks_and_the_home_zone_stops_a_reverse_back_toward_the_dock(self):
        # The plan a Mate made in replays when told to back off and turn: after the undock, its own reverse
        # would go rear-first onto the dock's plate. The Home zone stops it, as an ordinary guard stop.
        rig = self.rig(home=True)
        result = rig.run([straight("reverse", mm=150), turn("left", degrees=180), straight(mm=400)])
        self.assertEqual(result["terminalReason"], "guard_stop")
        self.assertTrue(result["homeZone"])
        self.assertEqual([t[2] for t in rig.effects() if t[1] == "propulsion"], ["reverse", "right", "reverse"])
        moved = result["stepMeasurements"][0]
        self.assertTrue(moved["partial"])
        self.assertLess(abs(moved["linearDistance"]["value"]), 100)  # stopped before it came within 200 mm of home

    def test_a_guard_stop_while_undocking_ends_the_sequence_there(self):
        rig = self.rig(home=True)
        rig.driver.unsafe_at = {3}  # 1 pre, 2 immediate, 3 while backing out
        result = rig.run([straight(mm=100)])
        self.assertEqual(result["terminalReason"], "guard_stop")
        self.assertEqual([t[2] for t in rig.effects() if t[1] == "propulsion"], ["reverse"])
        self.assertTrue(result["undock"][0]["partial"])
        self.assertEqual(result["stepMeasurements"], [])


class GuardRetryTest(unittest.TestCase):
    def test_a_late_or_unreadable_guard_is_read_once_more_before_it_stops_anything(self):
        rig = Rig()
        reads = rig.driver.read_guards
        count = {"n": 0}

        def flaky(direction, rule, timeout):
            count["n"] += 1
            if count["n"] == 1:
                return {"available": False, "valid": False, "direction": direction}
            return reads(direction, rule, timeout)

        rig.driver.read_guards = flaky  # type: ignore[assignment]
        result = rig.run([straight(mm=100)])
        self.assertEqual(result["terminalReason"], "complete")


class HomeZoneTest(unittest.TestCase):
    """A session that began on the Home Base: no turn inside the zone, and no straight move closer to home."""

    def run_from(self, route, steps):
        rig = Rig()
        result = rig.executor.execute("action-1", verified(steps), rig.clock.mono + 120, continues_action_id="action-0",
                                      home_route=route)
        return rig, result

    def test_no_turn_starts_inside_the_zone(self):
        rig, result = self.run_from([completion_fact(-120.0, 0.0)], [turn("left", degrees=90)])
        self.assertEqual(result["terminalReason"], "guard_stop")
        self.assertTrue(result["homeZone"])
        self.assertEqual([t for t in rig.effects() if t[1] == "propulsion"], [])

    def test_inside_the_zone_it_may_still_move_straight_away_from_home(self):
        rig, result = self.run_from([completion_fact(-120.0, 0.0)], [straight("reverse", mm=150)])
        self.assertEqual(result["terminalReason"], "complete")
        self.assertNotIn("homeZone", result)

    def test_outside_the_zone_turns_and_moves_are_free_and_without_a_home_route_there_is_no_zone(self):
        for route in ([completion_fact(-250.0, 0.0), completion_fact(0.0, -180.0)], None):
            rig, result = self.run_from(route, [turn("left", degrees=90), straight(mm=100)])
            self.assertEqual(result["terminalReason"], "complete")


def completion_fact(linear: float, turn_degrees: float) -> Dict[str, Any]:
    return {"linearDistance": {"value": linear, "unit": "mm"}, "turn": {"value": turn_degrees, "unit": "degrees"}}
