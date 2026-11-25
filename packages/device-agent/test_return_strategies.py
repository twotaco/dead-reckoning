"""
Tests for return causes, recovery, and both return strategies — Safe Return
Home task group 3.

Property 7: Every return cause commits one immutable deadline and restart stops first.
Property 8: Each return strategy uses only its declared durable inputs and bounds.
Plus the deterministic fake-Driver return and recovery suite (task 3.6).

Two fake model Drivers run against the real supervisor and atomic store with
fake clocks: one self-returning, one route-based that integrates measured
steps in two dimensions and plans its way back to the zero origin. No command
is sent to hardware.
"""
from __future__ import annotations

import math
import unittest
from typing import Any, Dict, List, Optional

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

from return_home import (  # noqa: E402
    PHASE_RETURN_IN_PROGRESS,
    _parse_iso,
    recover_after_restart,
    supervise,
)
from test_return_supervisor import ROUTE, SELF, Clock, FakeDriver, Rig, completion, drive  # noqa: E402

# ---------------------------------------------------------------------------
# Fake Drivers
# ---------------------------------------------------------------------------


def integrate(completions: List[Dict[str, Any]]):
    """Each completion turns (degrees, left positive) and then drives (mm, forward positive)."""
    x = y = 0.0
    heading = 0.0
    for entry in completions:
        heading += math.radians(entry["turn"]["value"])
        x += entry["linearDistance"]["value"] * math.cos(heading)
        y += entry["linearDistance"]["value"] * math.sin(heading)
    return x, y, heading


class RouteDriver(FakeDriver):
    """
    A small physics model. A propulsion effect starts motion at its speed;
    Stop freezes it; a measurement is speed times elapsed time. It plans one
    bounded step at a time back to the zero origin from measured facts only,
    slowing near the target so the 50 ms sampling overshoot stays small.
    """

    WHEELBASE_MM = 235.0

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.motion = None  # type: Optional[Dict[str, Any]]
        self.reconstruct_calls = []  # type: List[Any]
        self.guard_safe = True
        self.unsafe_after_samples = None  # type: Optional[int]
        self.samples = 0

    def read_guards(self, direction: str, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        reading = super().read_guards(direction, rule, timeout_seconds)
        self.samples += 1
        unsafe = not self.guard_safe or (
            self.unsafe_after_samples is not None and self.samples > self.unsafe_after_samples)
        if unsafe:
            reading["conditions"] = list(reading.get("conditions") or []) + ["cliffFrontLeft"]
        return reading

    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        self.reconstruct_calls.append((departure_point, ordered_step_completions, sorted(policy.keys())))
        x, y, heading = integrate(ordered_step_completions)
        distance = math.hypot(x, y)
        if distance < 5.0:
            return {"valid": True, "operations": []}
        target = math.atan2(-y, -x)
        delta = math.degrees(math.atan2(math.sin(target - heading), math.cos(target - heading)))
        if abs(delta) > 1.0:
            degrees = min(abs(delta), 180.0)
            return {"valid": True, "operations": [{
                "kind": "propulsion", "purpose": "return", "direction": "left" if delta > 0 else "right",
                "parameters": {"targetTurnDegrees": degrees, "speedMmPerS": max(5.0, min(100.0, degrees * 2)),
                               "maxSeconds": 20, "guardDirection": "forward"}}]}
        leg = min(distance, 1000.0)
        return {"valid": True, "operations": [{
            "kind": "propulsion", "purpose": "return", "direction": "forward",
            "parameters": {"targetLinearMm": leg, "speedMmPerS": max(5.0, min(150.0, leg)),
                           "maxSeconds": 30}}]}

    def begin_step_measurement(self, measurement_rule: Dict[str, Any]) -> Dict[str, Any]:
        self.motion = None
        return {"started": True}

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        result = super().perform_effect(effect)
        if effect["kind"] == "propulsion" and effect.get("purpose") == "return" and effect["direction"] != "self_return":
            self.motion = {"direction": effect["direction"],
                           "speed": float(effect["parameters"].get("speedMmPerS", 100.0)),
                           "start": self.clock.mono, "stoppedAt": None}
        elif effect["kind"] == "stop" and self.motion is not None and self.motion["stoppedAt"] is None:
            self.motion["stoppedAt"] = self.clock.mono
        return result

    def measure_step_completion(self, measurement_state, measurement_rule):
        linear = turn = 0.0
        if self.motion is not None:
            end = self.motion["stoppedAt"] if self.motion["stoppedAt"] is not None else self.clock.mono
            travelled = self.motion["speed"] * (end - self.motion["start"])
            direction = self.motion["direction"]
            if direction == "forward":
                linear = travelled
            elif direction == "reverse":
                linear = -travelled
            else:
                spin = math.degrees(2.0 * travelled / self.WHEELBASE_MM)
                turn = spin if direction == "left" else -spin
        return {"valid": True, "linearDistance": {"value": round(linear, 3), "unit": "mm"},
                "turn": {"value": round(turn, 3), "unit": "degrees"}}


class SelfDriver(FakeDriver):
    """A model that docks itself. Route state must never be asked for."""

    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        raise AssertionError("a self-returning model was asked for a route")

    def begin_step_measurement(self, measurement_rule):
        raise AssertionError("a self-returning model was asked to measure a step")


def advance(rig: Rig, seconds: float) -> None:
    rig.clock.wall += seconds
    rig.clock.mono += seconds


def tick_for(rig: Rig, seconds: int, step: float = 1.0) -> None:
    for _ in range(int(seconds / step)):
        advance(rig, step)
        supervise(rig.sup)


def outward(rig: Rig, steps: List[Dict[str, Any]], route: bool = True) -> str:
    sid = rig.sup.admit({"actionId": "a"}, *(ROUTE if route else SELF))
    for n, step in enumerate(steps, start=1):
        assert rig.sup.authorize_effect(sid, drive())["performed"]
        rig.sup.append_step_completion(sid, dict(step, sequence=n))
    return sid


def restarted(rig: Rig, driver_cls: Any) -> Rig:
    """A fresh process over the same store file, sharing the clock."""
    later = Rig(state=rig.saved(), driver_cls=driver_cls, clock=rig.clock, deadline=rig.deadline)
    return later


def return_effects(trace: List[Any]) -> List[Any]:
    return [t for t in trace if t[:3] == ("effect", "propulsion", "return")]


step_st = st.builds(
    lambda mm, deg: completion(1, mm, deg),
    st.floats(min_value=-300, max_value=1000).map(lambda v: round(v, 1)),
    st.floats(min_value=-180, max_value=180).map(lambda v: round(v, 1)),
)

# ---------------------------------------------------------------------------
# Property 7
# ---------------------------------------------------------------------------


class TestProperty7ImmutableReturn(unittest.TestCase):
    """Feature: safe-return-home, Property 7: Every return cause commits one immutable deadline and restart stops first."""

    @settings(max_examples=120, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(
        cause=st.sampled_from(["complete", "failure", "hard_limit", "idle", "battery", "restart"]),
        deadline=st.sampled_from([120.0, 200.0, 300.0]),
        before=st.integers(min_value=0, max_value=40),
        later=st.lists(st.sampled_from(["end", "tick", "restart", "drive"]), max_size=8),
    )
    def test_one_deadline(self, cause, deadline, before, later):
        rig = Rig(deadline=deadline, driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 400.0, 0.0)])
        advance(rig, before)
        rig.sup._last_activity = rig.clock.mono  # activity just before the cause  # noqa: SLF001
        started = rig.clock.wall

        if cause in ("complete", "failure", "hard_limit"):
            rig.sup.movement_ended(sid, cause)
        elif cause == "idle":
            tick_for(rig, 70)
        elif cause == "battery":
            rig.driver.battery = {"available": True, "valid": True, "percent": 5.0}
            tick_for(rig, 11)
        else:
            rig = restarted(rig, RouteDriver)
            rig.trace.clear()
            recover_after_restart(rig.sup)
            self.assertEqual(rig.trace[0], ("effect", "stop", None))

        session = rig.session()
        self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
        first = _parse_iso(session["firstReturnAt"])
        fixed = session["absoluteReturnDeadline"]
        self.assertAlmostEqual(_parse_iso(fixed) - first, deadline, places=3)
        if cause == "idle":
            # Detected within one tick of expiry: inside Maximum Idle Detection Delay (5 s).
            self.assertLessEqual(first - started, 60.0 + 1.0 + 1e-6)
            self.assertLess(first - started - 60.0, 5.0)
        if cause == "battery":
            # Polled every 10 s; the stop came before the causal write.
            kinds = [t for t in rig.trace if t[0] in ("effect", "write")]
            stop_at = kinds.index(("effect", "stop", None))
            self.assertIn(("write",), kinds[stop_at:])

        for event in later:
            if event == "end":
                rig.sup.movement_ended(session["sessionId"], "again")
            elif event == "tick":
                tick_for(rig, 15)
            elif event == "drive":
                self.assertFalse(rig.sup.authorize_effect(session["sessionId"], drive("movement"))["performed"])
            else:
                rig = restarted(rig, RouteDriver)
                rig.trace.clear()
                recover_after_restart(rig.sup)
                # Safe Stop is the next effect, before any write.
                self.assertEqual(rig.trace[0], ("effect", "stop", None))
            self.assertEqual(rig.session()["absoluteReturnDeadline"], fixed)
            self.assertEqual(rig.session()["firstReturnAt"], session["firstReturnAt"])

# ---------------------------------------------------------------------------
# Property 8
# ---------------------------------------------------------------------------


class TestProperty8StrategyInputs(unittest.TestCase):
    """Feature: safe-return-home, Property 8: Each return strategy uses only its declared durable inputs and bounds."""

    @settings(max_examples=120, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(steps=st.lists(step_st, min_size=1, max_size=6), restart_at=st.integers(min_value=0, max_value=30))
    def test_route_return_uses_only_origin_and_completions(self, steps, restart_at):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, steps)
        rig.sup.movement_ended(sid, "complete")
        for n in range(80):
            if n == restart_at:
                rig = restarted(rig, RouteDriver)
                rig.trace.clear()
                recover_after_restart(rig.sup)
                self.assertEqual(rig.trace[0], ("effect", "stop", None))
            advance(rig, 1.0)
            supervise(rig.sup)
            session = rig.session()
            for origin, facts, policy_keys in rig.driver.reconstruct_calls:
                # Only the zero origin, ordered measured facts, and policy.
                self.assertEqual(origin, session["departurePoint"])
                self.assertEqual(facts, session["stepCompletions"][:len(facts)])
                # (guards and outwardSteps let the Driver retrace the outing: still only the policy and these facts.)
                self.assertEqual(policy_keys, ["deviceModelId", "guards", "outwardSteps", "returnMethod", "settings", "units"])
            rig.driver.reconstruct_calls.clear()
        x, y, _ = integrate(rig.session()["stepCompletions"])
        self.assertLess(math.hypot(x, y), 5.0)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)  # Home is confirmed by evidence, later

    @settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(duration=st.integers(min_value=0, max_value=200), cause=st.sampled_from(["complete", "idle"]))
    def test_self_return_is_bounded_and_routeless(self, duration, cause):
        rig = Rig(driver_cls=SelfDriver)
        sid = rig.sup.admit({"actionId": "a"}, *SELF)
        self.assertIsNone(rig.session()["departurePoint"])
        if cause == "complete":
            rig.sup.movement_ended(sid, "complete")
        start = rig.clock.mono
        tick_for(rig, duration)
        commands = return_effects(rig.trace)
        # The first command and exactly 3 retries, never more.
        self.assertLessEqual(len(commands), 4)
        session = rig.session()
        if session["phase"] == PHASE_RETURN_IN_PROGRESS:
            elapsed = rig.clock.mono - (start if cause == "complete" else start + 60)
            expected = 0 if elapsed < 0 else min(4, int(elapsed // 30) + 1)
            self.assertEqual(len(commands), expected)
        self.assertEqual(session["stepCompletions"], [])

# ---------------------------------------------------------------------------
# Task 3.6: deterministic return and recovery suite
# ---------------------------------------------------------------------------


class TestReturnAndRecovery(unittest.TestCase):
    def test_each_terminal_cause_enters_return(self):
        for reason in ("complete", "failure", "hard_limit"):
            rig = Rig(driver_cls=RouteDriver)
            sid = outward(rig, [completion(1, 300.0, 0.0)])
            state = rig.sup.movement_ended(sid, reason)
            self.assertEqual(state["phase"], PHASE_RETURN_IN_PROGRESS)
            self.assertEqual(state["returnReason"], reason)
            # The first return step was requested right after the deadline committed.
            self.assertTrue(return_effects(rig.trace))

    def test_idle_timeout_boundary(self):
        rig = Rig(driver_cls=RouteDriver)
        outward(rig, [completion(1, 300.0, 0.0)])
        advance(rig, 59.999)
        supervise(rig.sup)
        self.assertNotEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        advance(rig, 0.001)
        before = len(rig.trace)
        supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.session()["returnReason"], "idle_timeout")
        # The first return effect follows in the same pass, inside Maximum Return Start Delay.
        self.assertTrue(return_effects(rig.trace[before:]))

    def test_activity_resets_the_idle_timer(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 300.0, 0.0)])
        tick_for(rig, 50)
        rig.sup.authorize_effect(sid, drive())
        rig.sup.append_step_completion(sid, completion(2, 100.0, 0.0))
        tick_for(rig, 50)
        self.assertNotEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_battery_polled_every_ten_seconds_in_memory(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 300.0, 0.0)])
        rig.trace.clear()
        for _ in range(35):
            advance(rig, 1.0)
            supervise(rig.sup)
            rig.sup._last_activity = rig.clock.mono  # keep it busy  # noqa: SLF001
        self.assertEqual(rig.trace.count(("read", "battery")), 4)  # at 1, 11, 21, 31 s
        self.assertNotIn(("write",), rig.trace)  # routine readings are never saved
        del sid

    def test_low_battery_while_moving_stops_then_saves_then_returns(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 300.0, 0.0)])
        rig.driver.battery = {"available": True, "valid": True, "percent": 12.0}
        rig.trace.clear()
        advance(rig, 1.0)
        supervise(rig.sup)
        self.assertEqual(rig.trace[:3], [("read", "battery"), ("effect", "stop", None), ("write",)])
        session = rig.session()
        self.assertEqual(session["returnReason"], "battery")
        self.assertEqual(session["causalReadings"][-1]["kind"], "battery")
        self.assertFalse(rig.sup.authorize_effect(sid, drive("movement"))["performed"])

    def test_low_battery_while_returning_keeps_returning(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 3000.0, 0.0)])
        rig.sup.movement_ended(sid, "complete")
        rig.driver.battery = {"available": False, "valid": False}
        before = len(return_effects(rig.trace))
        tick_for(rig, 5)
        self.assertGreater(len(return_effects(rig.trace)), before)

    def test_restart_after_each_barrier_stops_before_writing(self):
        for barrier in ("admitted", "completion", "returning"):
            rig = Rig(driver_cls=RouteDriver)
            sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
            if barrier in ("completion", "returning"):
                rig.sup.authorize_effect(sid, drive())
                rig.sup.append_step_completion(sid, completion(1, 500.0, 30.0))
            if barrier == "returning":
                rig.sup.movement_ended(sid, "complete")
            saved_deadline = rig.session()["absoluteReturnDeadline"]
            advance(rig, 7.0)
            later = restarted(rig, RouteDriver)
            # Before recovery nothing moves.
            self.assertFalse(later.sup.authorize_effect(sid, drive("return"))["performed"])
            later.trace.clear()
            result = recover_after_restart(later.sup)
            self.assertTrue(result["recovered"])
            self.assertEqual(later.trace[0], ("effect", "stop", None))
            first_write = later.trace.index(("write",)) if ("write",) in later.trace else len(later.trace)
            self.assertGreater(first_write, 0)
            session = later.session()
            self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
            if saved_deadline is not None:
                self.assertEqual(session["absoluteReturnDeadline"], saved_deadline)
            else:
                self.assertEqual(session["returnReason"], "restart")

    def test_restart_with_nothing_to_recover(self):
        rig = Rig()
        self.assertFalse(recover_after_restart(rig.sup)["recovered"])
        self.assertEqual(rig.trace, [])

    def test_route_return_converges_to_the_origin(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 400.0, 90.0), completion(3, -200.0, -45.0)])
        rig.sup.movement_ended(sid, "complete")
        tick_for(rig, 30)
        x, y, _ = integrate(rig.session()["stepCompletions"])
        self.assertLess(math.hypot(x, y), 5.0)
        # Return steps are saved as measured facts like outward ones.
        self.assertGreater(len(rig.session()["stepCompletions"]), 3)

    def test_turns_use_the_guard_the_driver_names(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 500.0, 0.0)])
        rig.sup.movement_ended(sid, "complete")
        guards = [t for t in rig.trace if t[:2] == ("read", "guard")]
        self.assertEqual(guards[0], ("read", "guard", "forward"))  # the 180° turn home

    def test_unknown_guard_direction_halts_without_moving(self):
        class NoGuardRoute(RouteDriver):
            def reconstruct_return(self, departure_point, ordered_step_completions, policy):
                return {"valid": True, "operations": [
                    {"kind": "propulsion", "purpose": "return", "direction": "sideways", "parameters": {}}]}

        rig = Rig(driver_cls=NoGuardRoute)
        sid = outward(rig, [completion(1, 500.0, 0.0)])
        rig.trace.clear()
        rig.sup.movement_ended(sid, "complete")
        self.assertEqual(return_effects(rig.trace), [])
        self.assertIn(("effect", "stop", None), rig.trace)

    def test_unsafe_guard_on_the_way_home_stops_and_records(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 500.0, 0.0)])
        rig.driver.guard_safe = False
        rig.trace.clear()
        rig.sup.movement_ended(sid, "complete")
        self.assertEqual(return_effects(rig.trace), [])
        tail = [t for t in rig.trace if t[0] in ("effect", "write")]
        # Stop first, then the cause is saved (and that the route is blocked).
        stop = tail.index(("effect", "stop", None))
        self.assertEqual(tail[stop + 1:], [("write",), ("write",)])
        self.assertEqual(rig.session()["causalReadings"][-1]["kind"], "guard")
        # It never drives the blocked route; the model's own return takes over from where it stopped.
        tick_for(rig, 10)
        self.assertTrue(rig.session()["routeBlocked"])
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_malformed_route_facts_halt_without_guessing(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 500.0, 0.0)])
        state = rig.saved()
        state["activeSession"]["stepCompletions"][0]["linearDistance"]["unit"] = "ticks"
        later = Rig(state=state, driver_cls=RouteDriver, clock=rig.clock)
        later.trace.clear()
        recover_after_restart(later.sup)
        self.assertEqual(return_effects(later.trace), [])
        self.assertEqual(later.driver.reconstruct_calls, [])
        self.assertIn(("effect", "stop", None), later.trace)
        del sid

    def test_deadline_halts_return(self):
        rig = Rig(driver_cls=RouteDriver, deadline=120.0)
        sid = outward(rig, [completion(1, 1000.0, 0.0)] * 1)
        rig.driver.guard_safe = True
        rig.sup.movement_ended(sid, "complete")
        advance(rig, 121.0)
        rig.trace.clear()
        supervise(rig.sup)
        # Stop, then the one alert commits (task 5.1 replaced the bare halt).
        self.assertEqual(rig.trace, [("read", "battery"), ("effect", "stop", None), ("write",)])
        self.assertEqual(rig.session()["phase"], "alerted")
        tick_for(rig, 30)
        self.assertEqual(return_effects(rig.trace), [])
        self.assertFalse(rig.sup.authorize_effect(sid, drive("return"))["performed"])

    def test_a_guard_failure_mid_step_stops_then_saves_the_partial_step_then_hands_over_to_its_own_return(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 0.0, 180.0)])  # out, then turned to face home
        rig.driver.samples = 0
        rig.driver.unsafe_after_samples = 6  # 1 pre-start read, then 5 safe samples while moving
        rig.trace.clear()
        rig.sup.movement_ended(sid, "complete")
        moves = [t for t in rig.trace if t[0] in ("effect", "write")]
        start = moves.index(("effect", "propulsion", "return"))
        # Stop is the next effect after the start; only then the writes.
        self.assertEqual(moves[start + 1], ("effect", "stop", None))
        self.assertTrue(all(t == ("write",) for t in moves[start + 2:]))
        session = rig.session()
        partial = session["stepCompletions"][-1]
        self.assertGreater(partial["linearDistance"]["value"], 0)  # what really moved is saved
        self.assertLess(partial["linearDistance"]["value"], 800)
        # The model has a return of its own: the blocked route hands over to it, and only the deadline alerts.
        self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertTrue(session["routeBlocked"])
        self.assertEqual(rig.saved().get("pendingAlerts", []), [])

    def test_a_step_that_overruns_its_time_cap_stops_and_halts(self):
        class SlowRoute(RouteDriver):
            def reconstruct_return(self, departure_point, ordered_step_completions, policy):
                plan = super().reconstruct_return(departure_point, ordered_step_completions, policy)
                for op in plan["operations"]:
                    op["parameters"]["maxSeconds"] = 0.2  # far too short for the leg
                return plan

        rig = Rig(driver_cls=SlowRoute)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 0.0, 180.0)])
        rig.sup.movement_ended(sid, "complete")
        self.assertEqual(rig.sup._return_halted_reason, "the return step ran past its time cap")  # noqa: SLF001
        self.assertEqual(len(return_effects(rig.trace)), 1)
        last = [t for t in rig.trace if t[0] == "effect"][-1]
        self.assertEqual(last, ("effect", "stop", None))

    def test_a_failed_measurement_mid_step_stops_and_halts(self):
        class Blind(RouteDriver):
            calls = 0

            def measure_step_completion(self, measurement_state, measurement_rule):
                Blind.calls += 1
                if Blind.calls > 2:
                    return {"valid": False}
                return super().measure_step_completion(measurement_state, measurement_rule)

        rig = Rig(driver_cls=Blind)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 0.0, 180.0)])
        rig.sup.movement_ended(sid, "complete")
        self.assertEqual(rig.sup._return_halted_reason, "the return step could not be measured")  # noqa: SLF001
        effects = [t for t in rig.trace if t[0] == "effect"]
        self.assertEqual(effects[-1], ("effect", "stop", None))

    def test_an_operation_without_a_target_or_cap_never_starts(self):
        class Unbounded(RouteDriver):
            def reconstruct_return(self, departure_point, ordered_step_completions, policy):
                return {"valid": True, "operations": [{"kind": "propulsion", "purpose": "return",
                                                       "direction": "forward", "parameters": {"speedMmPerS": 100}}]}

        rig = Rig(driver_cls=Unbounded)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 0.0, 180.0)])
        rig.sup.movement_ended(sid, "complete")
        self.assertEqual(return_effects(rig.trace), [])

    def test_self_return_three_retries_thirty_seconds_apart(self):
        rig = Rig(driver_cls=SelfDriver)
        sid = rig.sup.admit({"actionId": "a"}, *SELF)
        start = rig.clock.mono
        rig.sup.movement_ended(sid, "complete")
        sent = [0.0]
        for _ in range(200):
            before = len(return_effects(rig.trace))
            advance(rig, 1.0)
            supervise(rig.sup)
            if len(return_effects(rig.trace)) > before:
                sent.append(rig.clock.mono - start)
        self.assertEqual(sent, [0.0, 30.0, 60.0, 90.0])
        self.assertLess(90.0, 120.0)  # inside the shortest allowed return deadline
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)


if __name__ == "__main__":
    unittest.main()


class LoopThenRouteReturnTest(unittest.TestCase):
    def test_after_a_loop_of_several_sequences_the_route_home_saves_its_own_steps(self):
        # 2026-11-24: a loop's sequence offset stayed on the session, so the first return step was refused as out of
        # order ("the next Step Completion is sequence 28") and the return halted where it stood.
        rig = Rig(driver_cls=RouteDriver)
        sid = rig.sup.admit({"actionId": "a1"}, *ROUTE)
        rig.sup.append_state_transition(sid, {"phase": "moving", "reason": "bounded movement sequence"})
        assert rig.sup.authorize_effect(sid, drive())["performed"]
        rig.sup.append_step_completion(sid, completion(1, 600.0, 0.0))
        rig.sup.movement_ended(sid, "complete", loop="continue")
        self.assertEqual(rig.sup.admit({"actionId": "a2", "continuesActionId": "a1"}, *ROUTE), sid)
        assert rig.sup.authorize_effect(sid, drive())["performed"]
        rig.sup.append_step_completion(sid, completion(1, 600.0, 90.0))  # its own step 1: the session's step 2
        rig.sup.movement_ended(sid, "complete", loop="end")
        tick_for(rig, 30)
        session = rig.session()
        self.assertEqual(session["returnFromStep"], 2)
        self.assertGreater(len(session["stepCompletions"]), 2)
        self.assertEqual([c["sequence"] for c in session["stepCompletions"]], list(range(1, len(session["stepCompletions"]) + 1)))
        self.assertIsNone(rig.sup._return_halted_reason)  # noqa: SLF001


class BumpOnTheWayHomeTest(unittest.TestCase):
    def test_a_bump_is_backed_off_and_retried_then_handed_over_after_three(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 0.0, 180.0)])
        rig.driver.guard_conditions = ["bumperContactLeft"]
        rig.sup.movement_ended(sid, "complete")
        session = rig.session()
        self.assertEqual(session.get("routeBumps"), 1)
        self.assertTrue(session.get("routeBackOff"))
        self.assertNotEqual(session.get("routeBlocked"), True)
        for _ in range(12):
            advance(rig, 1.0)
            supervise(rig.sup)
        # Still bumping every time: after three tries the model's own return takes over.
        self.assertEqual(rig.session().get("routeBumps"), 3)
        self.assertTrue(rig.session().get("routeBlocked"))

    def test_an_edge_is_never_retried(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 800.0, 0.0), completion(2, 0.0, 180.0)])
        rig.driver.guard_conditions = ["cliffFrontLeft"]
        rig.sup.movement_ended(sid, "complete")
        self.assertIsNone(rig.session().get("routeBumps"))
        self.assertTrue(rig.session().get("routeBlocked"))
