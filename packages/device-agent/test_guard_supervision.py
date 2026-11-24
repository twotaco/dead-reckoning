"""
Tests for battery and directional-guard stop-first supervision — Safe Return
Home task group 4.

Property 9: Battery and guard supervision stops before causal persistence.
Plus deterministic immediate-guard and stop-order tests (task 4.3), including
a blocking fake Driver with concurrent callers.

No command is sent to hardware.
"""
from __future__ import annotations

import math
import threading
import time
import unittest
from typing import Any, Dict, List

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

from return_home import (  # noqa: E402
    PHASE_ALERTED,
    PHASE_RETURN_IN_PROGRESS,
    recover_after_restart,
    supervise,
)
from test_return_strategies import RouteDriver, advance, outward, restarted, return_effects  # noqa: E402
from test_return_supervisor import (  # noqa: E402
    ROUTE,
    SAFE_GUARD,
    UNSAFE_GUARD,
    FakeDriver,
    Rig,
    completion,
    drive,
)

FORWARD_STOPS = ["bumperContactLeft", "cliffFrontLeft", "wheelDropCaster", "lightBumperAboveThreshold"]


def moves(trace: List[Any]) -> List[Any]:
    return [t for t in trace if t[0] in ("effect", "write", "write-failed")]


def returning(rig: Rig) -> str:
    """A route session that has moved out one step and entered return, with nothing left to plan."""
    sid = outward(rig, [completion(1, 400.0, 0.0)])
    rig.sup.movement_ended(sid, "complete")
    return sid


def alerts(rig: Rig) -> List[Dict[str, Any]]:
    return rig.saved().get("pendingAlerts", [])

# ---------------------------------------------------------------------------
# Property 9
# ---------------------------------------------------------------------------


class TestProperty9StopBeforeWrite(unittest.TestCase):
    """Feature: safe-return-home, Property 9: Battery and guard supervision stops before causal persistence."""

    @settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(
        delay=st.sampled_from([0.0, 0.02, 0.05, 0.0501, 0.2]),
        age=st.one_of(st.sampled_from([0.0, 0.05, 0.1, 0.1001, 1.0, -0.01]), st.none(), st.just(float("nan"))),
        available=st.booleans(),
        valid=st.booleans(),
        same_direction=st.booleans(),
        conditions=st.lists(st.sampled_from(FORWARD_STOPS + ["charging", "docked_nearby"]), max_size=3),
        purpose=st.sampled_from(["movement", "return"]),
        stop_outcome=st.sampled_from(["stopped", "failed", "raised"]),
        later_safe=st.booleans(),
    )
    def test_stop_before_write(self, delay, age, available, valid, same_direction, conditions,
                               purpose, stop_outcome, later_safe):
        rig = Rig(driver_cls=_StopOutcomeDriver)
        rig.driver.stop_outcome = stop_outcome
        if purpose == "return":
            sid = returning(rig)
        else:
            sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.driver.guard_delay = delay
        overrides = {"available": available, "valid": valid,
                     "direction": "forward" if same_direction else "reverse",
                     "conditions": conditions}
        if age is not None:
            overrides["ageSeconds"] = age
        else:
            overrides["ageSeconds"] = None
        rig.driver.guard_overrides = overrides
        rig.trace.clear()

        result = rig.sup.authorize_effect(sid, drive(purpose))

        safe = (delay <= 0.05 and available and valid and same_direction
                and age is not None and math.isfinite(age) and 0 <= age <= 0.1
                and not any(c in FORWARD_STOPS for c in conditions))
        trace = moves(rig.trace)
        if safe:
            self.assertTrue(result["performed"])
            self.assertEqual(trace, [("effect", "propulsion", purpose)])
            return
        # Unsafe: no propulsion; Stop is the first effect; the only write follows it.
        self.assertFalse(result["performed"])
        self.assertNotIn(("effect", "propulsion", purpose), rig.trace)
        self.assertEqual(trace[0], ("effect", "stop", None))
        self.assertEqual(trace[1:], [("write",)])
        session = rig.session()
        causal = session["causalReadings"][-1]
        self.assertEqual(causal["kind"], "guard")
        self.assertEqual(causal["stopped"], stop_outcome == "stopped")
        if purpose == "return":
            # Blocked Return Path: alerted, with exactly one alert.
            self.assertEqual(session["phase"], PHASE_ALERTED)
            self.assertEqual([a["alertId"] for a in alerts(rig)], ["return-alert:%s" % sid])
        elif stop_outcome == "stopped":
            # Stopped and recorded; this sequence moves no more, and movement_ended decides
            # whether its loop waits or the Body returns (Mates Choose to Move).
            self.assertTrue(session["guardStopped"])
            self.assertNotEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
            self.assertEqual(alerts(rig), [])
        else:
            # A stop that didn't take never leaves the Body waiting: it returns.
            self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
            self.assertEqual(alerts(rig), [])

        # A later safe reading never revives outward movement or a blocked return.
        if later_safe:
            rig.driver.guard_delay = 0.0
            rig.driver.guard_overrides = {}
        before = list(rig.trace)
        self.assertFalse(rig.sup.authorize_effect(sid, drive("movement"))["performed"])
        if purpose == "return":
            self.assertFalse(rig.sup.authorize_effect(sid, drive("return"))["performed"])
            for _ in range(5):
                advance(rig, 1.0)
                supervise(rig.sup)
            self.assertEqual(return_effects(rig.trace[len(before):]), [])
            self.assertEqual(len(alerts(rig)), 1)

    @settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(
        bad_at=st.integers(min_value=1, max_value=40),
        reading=st.sampled_from([
            {"available": True, "valid": True, "percent": 10.0},
            {"available": False, "valid": False},
            {"available": True, "valid": False, "percent": 50.0},
            {"available": True, "valid": True, "percent": float("nan")},
        ]),
    )
    def test_battery_stop_before_write(self, bad_at, reading):
        rig = Rig(driver_cls=RouteDriver)
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        detected_at = None
        for second in range(1, 60):
            if second == bad_at:
                rig.driver.battery = dict(reading)
            mark = len(rig.trace)
            advance(rig, 1.0)
            rig.sup._last_activity = rig.clock.mono  # keep busy so only the battery can end it  # noqa: SLF001
            supervise(rig.sup)
            new = moves(rig.trace[mark:])
            if new:
                self.assertEqual(new[:2], [("effect", "stop", None), ("write",)])
                detected_at = second
                break
        # Polled every 10 s: detected at the first poll at or after the change.
        self.assertIsNotNone(detected_at)
        self.assertLessEqual(detected_at - bad_at, 10)
        session = rig.session()
        self.assertEqual(session["returnReason"], "battery")
        self.assertEqual(session["causalReadings"][-1]["kind"], "battery")
        self.assertFalse(rig.sup.authorize_effect(sid, drive("movement"))["performed"])


class _StopOutcomeDriver(RouteDriver):
    """A Driver whose Stop Effect can succeed, report failure, or raise."""

    stop_outcome = "stopped"

    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        return {"valid": True, "operations": []}

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        if effect["kind"] == "stop" and self.stop_outcome != "stopped":
            self.trace.append(("effect", "stop", None))
            if self.stop_outcome == "raised":
                raise IOError("serial write timed out")
            return {"performed": False, "stopped": False}
        return super().perform_effect(effect)

# ---------------------------------------------------------------------------
# Task 4.3: immediate guard and stop order
# ---------------------------------------------------------------------------


class TestImmediateGuardAndStopOrder(unittest.TestCase):
    def test_response_time_boundary(self):
        for delay, ok in ((0.05, True), (0.0501, False)):
            rig = Rig()
            sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
            rig.driver.guard_delay = delay
            self.assertEqual(rig.sup.authorize_effect(sid, drive())["performed"], ok, delay)

    def test_freshness_boundary(self):
        for age, ok in ((0.1, True), (0.1001, False)):
            rig = Rig()
            sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
            rig.driver.guard_overrides = {"ageSeconds": age}
            self.assertEqual(rig.sup.authorize_effect(sid, drive())["performed"], ok, age)

    def test_each_kind_of_bad_reading_stops(self):
        cases = {
            "unavailable": {"available": False},
            "invalid": {"valid": False},
            "mismatched": {"direction": "reverse"},
            "no conditions": {"conditions": None},
            "unsafe": {"conditions": ["bumperContactLeft"]},
            "driver says unsafe": {"safe": False},
        }
        for name, override in cases.items():
            rig = Rig()
            sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
            rig.driver.guard_overrides = override
            rig.trace.clear()
            result = rig.sup.authorize_effect(sid, drive())
            self.assertFalse(result["performed"], name)
            self.assertEqual(moves(rig.trace), [("effect", "stop", None), ("write",)], name)

    def test_harmless_conditions_do_not_stop(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.driver.guard_conditions = ["charging"]
        self.assertTrue(rig.sup.authorize_effect(sid, drive())["performed"])

    def test_registry_with_no_stop_conditions_fails_closed(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.sup._snapshot.parsed_policy.directional_guards["forward"]["classification"] = {}  # noqa: SLF001
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])

    def test_effect_without_a_registry_guard_is_refused_without_moving(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()
        spin = {"kind": "propulsion", "purpose": "movement", "direction": "left", "parameters": {}}
        result = rig.sup.authorize_effect(sid, spin)
        self.assertFalse(result["performed"])
        self.assertEqual(rig.trace, [])
        # Named under the forward guards, the same turn is read and allowed.
        spin["parameters"]["guardDirection"] = "forward"
        self.assertTrue(rig.sup.authorize_effect(sid, spin)["performed"])
        self.assertIn(("read", "guard", "forward"), rig.trace)

    def test_final_check_runs_after_the_supervisor_read_and_directly_before_the_effect(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()

        def final():
            rig.trace.append(("final-check",))
            return dict(SAFE_GUARD)

        rig.sup.authorize_effect(sid, drive(), final)
        self.assertEqual(rig.trace, [("read", "guard", "forward"), ("final-check",),
                                     ("effect", "propulsion", "movement")])

    def test_unsafe_final_check_stops_before_writing(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()
        result = rig.sup.authorize_effect(sid, drive(), lambda: dict(UNSAFE_GUARD))
        self.assertFalse(result["performed"])
        self.assertEqual(moves(rig.trace), [("effect", "stop", None), ("write",)])

    def test_the_lock_keeps_competing_propulsion_out(self):
        rig = Rig(driver_cls=_BlockingDriver)
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()
        in_check = threading.Event()

        def final():
            rig.trace.append(("final-check", threading.current_thread().name))
            in_check.set()
            time.sleep(0.05)  # give the competitor every chance to slip in
            return dict(SAFE_GUARD)

        results = {}

        def first():
            results["first"] = rig.sup.authorize_effect(sid, drive(), final)

        def second():
            in_check.wait()
            results["second"] = rig.sup.authorize_effect(sid, drive())

        a = threading.Thread(target=first, name="first")
        b = threading.Thread(target=second, name="second")
        a.start()
        b.start()
        a.join()
        b.join()
        check = rig.trace.index(("final-check", "first"))
        self.assertEqual(rig.trace[check + 1], ("effect", "propulsion", "movement", "first"))
        self.assertTrue(results["first"]["performed"])
        # The second caller ran only after the first effect, and the step barrier refused it.
        self.assertFalse(results["second"]["performed"])

    def test_stop_failure_is_recorded_and_still_ends_movement(self):
        for outcome in ("failed", "raised"):
            rig = Rig(driver_cls=_StopOutcomeDriver)
            rig.driver.stop_outcome = outcome
            sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
            rig.driver.guard_conditions = ["cliffFrontLeft"]
            rig.sup.authorize_effect(sid, drive())
            session = rig.session()
            self.assertFalse(session["causalReadings"][-1]["stopped"])
            self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_write_failure_after_stopping_keeps_everything_frozen(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.driver.guard_conditions = ["cliffFrontLeft"]
        rig.store.fail_next = 1
        rig.trace.clear()
        with self.assertRaises(OSError):
            rig.sup.authorize_effect(sid, drive())
        self.assertEqual(moves(rig.trace), [("effect", "stop", None), ("write-failed",)])
        rig.driver.guard_conditions = []
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])
        self.assertEqual(rig.session()["causalReadings"], [])  # the earlier snapshot stands

    def test_blocked_return_path_alerts_once_and_never_moves_again(self):
        rig = Rig(driver_cls=_StopOutcomeDriver)
        sid = returning(rig)
        rig.driver.guard_conditions = ["cliffFrontLeft"]
        rig.trace.clear()
        result = rig.sup.authorize_effect(sid, drive("return"))
        self.assertFalse(result["performed"])
        self.assertEqual(moves(rig.trace), [("effect", "stop", None), ("write",)])
        session = rig.session()
        self.assertEqual(session["phase"], PHASE_ALERTED)
        alert = alerts(rig)[0]
        self.assertEqual(alert["alertId"], "return-alert:%s" % sid)
        self.assertEqual(alert["reason"], "blocked_return_path")
        self.assertEqual(alert["returnStatus"], "blocked")
        self.assertEqual(alert["homeStatus"], "unconfirmed")
        self.assertEqual(alert["absoluteReturnDeadline"], session["absoluteReturnDeadline"])
        self.assertEqual(alert["localSignal"]["cap"], 3)
        self.assertEqual(alert["cloudDelivery"]["status"], "pending")
        # Repeats, ticks, and a restart resolve to the same one alert, with no movement.
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD, at=2), PHASE_ALERTED)
        for _ in range(5):
            advance(rig, 1.0)
            supervise(rig.sup)
        later = restarted(rig, _StopOutcomeDriver)
        later.trace.clear()
        recover_after_restart(later.sup)
        self.assertEqual(return_effects(later.trace), [])
        self.assertEqual(len(alerts(later)), 1)
        self.assertEqual(later.session()["phase"], PHASE_ALERTED)

    def test_route_return_guard_failure_hands_over_to_the_models_own_return(self):
        rig = Rig(driver_cls=RouteDriver)
        sid = outward(rig, [completion(1, 500.0, 0.0)])
        rig.driver.guard_safe = False
        rig.trace.clear()
        rig.sup.movement_ended(sid, "complete")
        self.assertEqual(return_effects(rig.trace), [])
        # A model with a return of its own (Seek Dock) takes it from there; the alert waits for the deadline.
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertTrue(rig.session()["routeBlocked"])
        self.assertEqual(alerts(rig), [])

    def test_record_guard_stop_blocked_from_outward_movement_sets_deadline_then_alerts(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        self.assertEqual(moves(rig.trace), [("effect", "stop", None), ("write",)])
        session = rig.session()
        self.assertEqual(session["phase"], PHASE_ALERTED)
        self.assertIsNotNone(session["absoluteReturnDeadline"])
        self.assertEqual(alerts(rig)[0]["absoluteReturnDeadline"], session["absoluteReturnDeadline"])

    def test_later_readings_do_not_rewrite_an_ended_session(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        before = rig.session()
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD, at=9), PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.session()["phase"], PHASE_ALERTED)
        self.assertEqual(rig.session()["causalReadings"], before["causalReadings"])

    def test_routine_safe_readings_are_never_saved(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        writes = rig.trace.count(("write",))
        for n in range(1, 4):
            self.assertTrue(rig.sup.authorize_effect(sid, drive(), lambda: dict(SAFE_GUARD))["performed"])
            rig.sup.append_step_completion(sid, completion(n))
        # Only the three completions were written.
        self.assertEqual(rig.trace.count(("write",)) - writes, 3)
        self.assertEqual(rig.session()["causalReadings"], [])


class _BlockingDriver(FakeDriver):
    """Records which thread performed each effect, and takes a moment to do it."""

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        time.sleep(0.02)
        self.trace.append(("effect", effect["kind"], effect.get("purpose"), threading.current_thread().name))
        return {"performed": True, "stopped": effect["kind"] == "stop"}


if __name__ == "__main__":
    unittest.main()
