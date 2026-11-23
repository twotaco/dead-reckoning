"""
Tests for Home confirmation, missed-return alerts, local signalling, and cloud
delivery — Safe Return Home task group 5.

Property 10: Home completion and missed-return alerting are evidence-based and unique.
Property 11: The local alert signal never exceeds its restart-safe cap.
Property 12: Alert retries preserve identity until acknowledgment is durable.
Plus deterministic Home, signal, and delivery tests (task 5.7).

No command is sent to hardware and nothing is sent to a real service.
"""
from __future__ import annotations

import inspect
import json
import unittest
from typing import Any, Dict, List, Optional

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

import return_home  # noqa: E402
from return_home import (  # noqa: E402
    PHASE_ALERTED,
    PHASE_RETURN_IN_PROGRESS,
    PHASE_RETURNED,
    ReturnSupervisor,
    controller_alert_sender,
    recover_after_restart,
    supervise,
)
from test_return_strategies import RouteDriver, advance, outward, return_effects  # noqa: E402
from test_return_supervisor import ROUTE, SELF, UNSAFE_GUARD, Rig, completion, drive  # noqa: E402

# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------


class HomeDriver(RouteDriver):
    """Can report Home evidence (good or flawed) and records each alert repetition."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.at_home = False
        self.evidence_overrides = {}  # type: Dict[str, Any]
        self.home_delay = 0.0
        self.signal_fails = False

    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        return {"valid": True, "operations": []}  # already where it started; waiting for Home

    def read_home_contact(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        self.trace.append(("read", "home"))
        self.clock.mono += self.home_delay
        evidence = {"available": True, "valid": True, "atHome": self.at_home, "method": rule["method"],
                    "bodyId": rule["bodyId"], "movementSessionId": rule["movementSessionId"],
                    "ageSeconds": 0.05}
        evidence.update(self.evidence_overrides)
        return evidence

    def play_local_alert(self, pattern: Dict[str, Any], outputs: List[str]) -> Dict[str, Any]:
        self.trace.append(("signal", tuple(outputs), self.clock.wall))
        if self.signal_fails:
            raise IOError("speaker unplugged")
        return {"played": True}


class SelfHomeDriver(HomeDriver):
    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        raise AssertionError("a self-returning model was asked for a route")


class Sender(object):
    """A scripted service: each call takes the next outcome; the last repeats."""

    def __init__(self, rig: Rig, outcomes: List[str]) -> None:
        self.rig = rig
        self.outcomes = list(outcomes) or ["ack"]
        self.calls = []  # type: List[Any]

    def __call__(self, payload: Dict[str, Any]) -> bool:
        self.calls.append((self.rig.clock.wall, json.dumps(payload, sort_keys=True)))
        self.rig.trace.append(("deliver",))
        outcome = self.outcomes.pop(0) if len(self.outcomes) > 1 else self.outcomes[0]
        if outcome == "ack":
            return True
        if outcome == "ack-unsaved":
            self.rig.store.fail_next = 1  # the service committed; our acknowledgment write fails
            return True
        if outcome == "lost":
            raise TimeoutError("the response never came back")
        if outcome == "offline":
            raise OSError("no route to host")
        return False  # a non-success answer


def with_sender(rig: Rig, outcomes: List[str]) -> Sender:
    sender = Sender(rig, outcomes)
    rig.sup._alert_sender = sender  # noqa: SLF001 - the agent passes it at construction
    return sender


def rig_with(driver_cls: Any = HomeDriver, **kwargs: Any) -> Rig:
    return Rig(driver_cls=driver_cls, **kwargs)


def later_rig(rig: Rig, driver_cls: Any = HomeDriver) -> Rig:
    later = Rig(state=rig.saved(), driver_cls=driver_cls, clock=rig.clock, deadline=rig.deadline)
    later.driver.at_home = rig.driver.at_home
    later.driver.signal_fails = rig.driver.signal_fails
    return later


def ticks(rig: Rig, seconds: int) -> None:
    for _ in range(seconds):
        advance(rig, 1.0)
        supervise(rig.sup)


def alerts(rig: Rig) -> List[Dict[str, Any]]:
    return rig.saved().get("pendingAlerts", [])


def returning(rig: Rig, route: bool = True) -> str:
    if route:
        sid = outward(rig, [completion(1, 400.0, 0.0)])
    else:
        sid = rig.sup.admit({"actionId": "a"}, *SELF)
    rig.sup.movement_ended(sid, "complete")
    return sid

# ---------------------------------------------------------------------------
# Property 10
# ---------------------------------------------------------------------------

EVIDENCE = {
    "valid": {},
    "foreign session": {"movementSessionId": "someone-else"},
    "foreign body": {"bodyId": "body-2"},
    "stale": {"ageSeconds": 0.9},
    "no age": {"ageSeconds": None},
    "other method": {"method": "generic_charging_state"},
    "not home": {"atHome": False},
    "invalid": {"valid": False},
    "unavailable": {"available": False},
}


class TestProperty10HomeAndAlerts(unittest.TestCase):
    """Feature: safe-return-home, Property 10: Home completion and missed-return alerting are evidence-based and unique."""

    @settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(
        evidence=st.sampled_from(sorted(EVIDENCE)),
        late=st.booleans(),
        arrives_at=st.integers(min_value=1, max_value=400),
        blocked_at=st.one_of(st.none(), st.integers(min_value=1, max_value=400)),
        route=st.booleans(),
        fail_home_write=st.booleans(),
        restart_at=st.one_of(st.none(), st.integers(min_value=1, max_value=400)),
    )
    def test_terminal_state(self, evidence, late, arrives_at, blocked_at, route, fail_home_write, restart_at):
        rig = rig_with(HomeDriver if route else SelfHomeDriver)
        sid = returning(rig, route)
        rig.driver.home_delay = 0.6 if late else 0.0
        sender = with_sender(rig, ["ack"])
        good = evidence == "valid" and not late
        # Only a write that would actually happen (valid Home evidence) can be made to fail.
        armed_failure = fail_home_write and good
        for second in range(1, 420):
            if second == arrives_at:
                rig.driver.at_home = True
                rig.driver.evidence_overrides = dict(EVIDENCE[evidence])
                if EVIDENCE[evidence].get("atHome") is False:
                    rig.driver.at_home = False
            if blocked_at is not None and second == blocked_at and rig.session()["phase"] == PHASE_RETURN_IN_PROGRESS:
                rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD, at=second), PHASE_ALERTED)
            if restart_at is not None and second == restart_at:
                overrides = rig.driver.evidence_overrides
                rig = later_rig(rig, type(rig.driver))
                rig.driver.evidence_overrides = overrides
                rig.driver.home_delay = 0.6 if late else 0.0
                recover_after_restart(rig.sup)
                sender = with_sender(rig, ["ack"])
            if armed_failure and rig.driver.at_home:
                rig.store.fail_next = 1
                armed_failure = False
            advance(rig, 1.0)
            supervise(rig.sup)

        session = rig.session()
        # A failed Home write commits on the next pass instead.
        home_commits_at = arrives_at + (1 if fail_home_write else 0)
        # In each second a block is applied before that second's pass.
        blocked_first = blocked_at is not None and blocked_at <= home_commits_at
        # Home confirmed in the very pass that reaches the deadline still counts: the alert is for
        # Home that "remains unconfirmed when the deadline is reached" (requirement 4.4), and the
        # supervisor checks Home before the deadline.
        home_in_time = good and home_commits_at <= 300 and not blocked_first
        if home_in_time:
            self.assertEqual(session["phase"], PHASE_RETURNED)
            self.assertEqual(session["homeContact"]["method"], "charging_sources_home_base")
            self.assertEqual(alerts(rig), [])
        else:
            # Not Home in time, or blocked first: one alert, whatever repeated. Valid Home
            # evidence after it resolves it (requirement 4.13); it is then held as resolved.
            self.assertEqual(session["phase"], PHASE_ALERTED)
            held = alerts(rig) + rig.saved().get("resolvedAlerts", [])
            self.assertEqual([a["alertId"] for a in held], ["return-alert:%s" % sid])
            if rig.saved().get("resolvedAlerts"):
                self.assertTrue(good)  # only real Home evidence ends an alert
            self.assertIsNone(session["homeContact"])
            self.assertIn(held[0]["reason"], ("blocked_return_path", "return_deadline_reached"))
        del sender

# ---------------------------------------------------------------------------
# Property 11
# ---------------------------------------------------------------------------


class TestProperty11SignalCap(unittest.TestCase):
    """Feature: safe-return-home, Property 11: The local alert signal never exceeds its restart-safe cap."""

    @settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(
        outputs=st.sampled_from([["sound", "lights"], ["sound"], ["lights"]]),
        fails=st.booleans(),
        restarts=st.lists(st.integers(min_value=1, max_value=120), max_size=5),
        fail_reserve_at=st.one_of(st.none(), st.integers(min_value=0, max_value=3)),
    )
    def test_cap(self, outputs, fails, restarts, fail_reserve_at):
        rig = rig_with()
        rig.sup._snapshot.parsed_policy.local_alert_signal["outputs"] = list(outputs)  # noqa: SLF001
        sid = returning(rig)
        rig.driver.signal_fails = fails
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        played = []
        reservations_seen = 0
        for second in range(1, 130):
            if second in restarts:
                rig = later_rig(rig)
                rig.sup._snapshot.parsed_policy.local_alert_signal["outputs"] = list(outputs)  # noqa: SLF001
                recover_after_restart(rig.sup)
            if fail_reserve_at is not None and reservations_seen == fail_reserve_at:
                rig.store.fail_next = 1
                fail_reserve_at = None
            mark = len(rig.trace)
            advance(rig, 1.0)
            supervise(rig.sup)
            played += [t for t in rig.trace[mark:] if t[0] == "signal"]
            reservations_seen = alerts(rig)[0]["localSignal"]["reservedRepetitions"]
        self.assertLessEqual(len(played), 3)
        self.assertEqual(alerts(rig)[0]["localSignal"]["reservedRepetitions"], 3)
        self.assertEqual(len(played), 3)  # every reserved repetition was attempted in this run
        for _, used, _ in played:
            self.assertEqual(list(used), outputs)
        times = [t[2] for t in played]
        for a, b in zip(times, times[1:]):
            self.assertGreaterEqual(b - a, 20.0)

# ---------------------------------------------------------------------------
# Property 12
# ---------------------------------------------------------------------------

outcome_st = st.sampled_from(["fail", "lost", "offline", "ack-unsaved"])


class TestProperty12Delivery(unittest.TestCase):
    """Feature: safe-return-home, Property 12: Alert retries preserve identity until acknowledgment is durable."""

    @settings(max_examples=120, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(prefix=st.lists(outcome_st, max_size=6), restart_at=st.one_of(st.none(), st.integers(1, 1500)))
    def test_delivery(self, prefix, restart_at):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        created = return_home._parse_iso(alerts(rig)[0]["createdAt"])  # noqa: SLF001
        outcomes = list(prefix) + ["ack"]
        sender = with_sender(rig, outcomes)
        calls = []
        restarted_at = None
        for second in range(1, 2200):
            if restart_at is not None and second == restart_at:
                restarted_at = rig.clock.wall
                remaining = sender.outcomes
                calls += sender.calls
                rig = later_rig(rig)
                recover_after_restart(rig.sup)
                sender = with_sender(rig, remaining)
            advance(rig, 1.0)
            supervise(rig.sup)
            if alerts(rig)[0]["cloudDelivery"]["status"] == "acknowledged":
                break
        calls += sender.calls
        # Identical contents on every attempt.
        self.assertEqual(len({body for _, body in calls}), 1)
        payload = json.loads(calls[0][1])
        self.assertEqual(payload["key"], "return-alert:%s" % sid)
        self.assertEqual(payload["observationType"], "local.safety.return-alert")
        # Durable acknowledgment is the only way it ends.
        delivery = alerts(rig)[0]["cloudDelivery"]
        self.assertEqual(delivery["status"], "acknowledged")
        ack_unsaved = outcomes.count("ack-unsaved")
        self.assertEqual(len(calls), len(prefix) + 1)
        # Retries after 10, 30, 60, then every 300 s; an unsaved acknowledgment waits at least 10 s.
        expected = [10.0, 30.0, 60.0] + [300.0] * 10
        attempt_times = [t - created for t, _ in calls]
        self.assertLessEqual(attempt_times[0], 1.0)
        for n, (a, b) in enumerate(zip(attempt_times, attempt_times[1:])):
            gap = b - a
            restart_between = restarted_at is not None and calls[n][0] <= restarted_at <= calls[n + 1][0]
            if outcomes[n] == "ack-unsaved":
                # The wait after an unsaved acknowledgment lives in memory; a
                # restart may resend sooner, which the service de-duplicates.
                if not restart_between:
                    self.assertGreaterEqual(gap, 10.0)
            else:
                # The schedule counts attempts whose result was saved; an
                # unsaved acknowledgment is not counted, so retries run sooner.
                saved = sum(1 for o in outcomes[:n + 1] if o != "ack-unsaved")
                self.assertGreaterEqual(gap, expected[saved - 1] - 1e-6)
                self.assertLessEqual(gap, expected[saved - 1] + 1.0 + 1e-6)
        del ack_unsaved

# ---------------------------------------------------------------------------
# Task 5.7: deterministic Home, signal, and delivery tests
# ---------------------------------------------------------------------------


class TestHomeSignalDelivery(unittest.TestCase):
    def test_valid_evidence_returns_and_writes_once(self):
        rig = rig_with()
        sid = returning(rig)
        rig.driver.at_home = True
        ticks(rig, 1)
        session = rig.session()
        self.assertEqual(session["phase"], PHASE_RETURNED)
        self.assertEqual(session["transitions"][-1]["reason"], "home_contact")
        self.assertFalse(rig.sup.authorize_effect(sid, drive("return"))["performed"])

    def test_foreign_or_flawed_evidence_never_returns(self):
        for name, override in EVIDENCE.items():
            if name == "valid":
                continue
            rig = rig_with()
            returning(rig)
            rig.driver.at_home = True
            rig.driver.evidence_overrides = dict(override)
            ticks(rig, 5)
            self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS, name)

    def test_late_evidence_is_not_home(self):
        rig = rig_with()
        returning(rig)
        rig.driver.at_home = True
        rig.driver.home_delay = 0.501
        ticks(rig, 3)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_commands_without_contact_stay_returning_then_alert_at_the_deadline(self):
        rig = rig_with(SelfHomeDriver)
        returning(rig, route=False)
        ticks(rig, 299)
        self.assertEqual(len(return_effects(rig.trace)), 4)  # the command and 3 retries
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        ticks(rig, 1)
        self.assertEqual(rig.session()["phase"], PHASE_ALERTED)
        alert = alerts(rig)[0]
        self.assertEqual(alert["reason"], "return_deadline_reached")
        self.assertEqual(alert["returnStatus"], "deadline_reached")

    def test_home_at_the_deadline_tick_wins(self):
        rig = rig_with()
        returning(rig)
        ticks(rig, 299)
        rig.driver.at_home = True
        ticks(rig, 1)
        self.assertEqual(rig.session()["phase"], PHASE_RETURNED)

    def test_blocked_then_deadline_is_still_one_alert(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        ticks(rig, 320)
        self.assertEqual(len(alerts(rig)), 1)
        self.assertEqual(alerts(rig)[0]["reason"], "blocked_return_path")

    def test_one_alert_across_a_restart_at_the_deadline(self):
        rig = rig_with()
        returning(rig)
        ticks(rig, 300)
        self.assertEqual(len(alerts(rig)), 1)
        later = later_rig(rig)
        recover_after_restart(later.sup)
        ticks(later, 50)
        self.assertEqual([a["alertId"] for a in alerts(later)], [alerts(rig)[0]["alertId"]])

    def test_the_alert_one_check_holds_for_a_second_caller(self):
        # _raise_alert is reached from the blocked path and the deadline; the
        # second attempt for a session must change nothing.
        rig = rig_with()
        sid = returning(rig)
        state = rig.saved()
        session = state["activeSession"]
        rig.sup._raise_alert(session, state, "blocked_return_path", "blocked")  # noqa: SLF001
        first = json.dumps(state, sort_keys=True)
        session["phase"] = PHASE_RETURN_IN_PROGRESS  # even if a caller raced the phase
        rig.sup._raise_alert(session, state, "return_deadline_reached", "deadline_reached")  # noqa: SLF001
        self.assertEqual(len(state["pendingAlerts"]), 1)
        self.assertEqual(state["pendingAlerts"][0]["reason"], "blocked_return_path")
        del first, sid

    def test_alert_saved_before_signal_and_delivery(self):
        rig = rig_with()
        returning(rig)
        with_sender(rig, ["ack"])
        rig.trace.clear()
        ticks(rig, 302)
        first_alert_write = rig.trace.index(("write",))
        signal_at = next(i for i, t in enumerate(rig.trace) if t[0] == "signal")
        deliver_at = rig.trace.index(("deliver",))
        self.assertLess(first_alert_write, signal_at)
        self.assertLess(first_alert_write, deliver_at)

    def test_exactly_three_repetitions_twenty_seconds_apart(self):
        for outputs in (["sound", "lights"], ["sound"], ["lights"]):
            rig = rig_with()
            rig.sup._snapshot.parsed_policy.local_alert_signal["outputs"] = list(outputs)  # noqa: SLF001
            sid = returning(rig)
            rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
            ticks(rig, 200)
            played = [t for t in rig.trace if t[0] == "signal"]
            self.assertEqual([list(t[1]) for t in played], [outputs] * 3)
            self.assertEqual([b[2] - a[2] for a, b in zip(played, played[1:])], [20.0, 20.0])

    def test_a_reserved_repetition_interrupted_by_a_crash_is_not_replayed(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        ticks(rig, 1)  # repetition 1 reserved and played
        state = rig.saved()
        state["pendingAlerts"][0]["localSignal"]["reservedRepetitions"] = 2  # repetition 2 reserved, then a crash
        later = Rig(state=state, driver_cls=HomeDriver, clock=rig.clock)
        recover_after_restart(later.sup)
        ticks(later, 200)
        self.assertEqual(len([t for t in later.trace if t[0] == "signal"]), 1)
        self.assertEqual(alerts(later)[0]["localSignal"]["reservedRepetitions"], 3)

    def test_retry_schedule_is_uncapped(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        sender = with_sender(rig, ["fail"])
        ticks(rig, 3500)
        gaps = [round(b[0] - a[0]) for a, b in zip(sender.calls, sender.calls[1:])]
        self.assertEqual(gaps[:3], [10, 30, 60])
        self.assertTrue(all(g == 300 for g in gaps[3:]))
        self.assertGreaterEqual(len(sender.calls), 14)
        self.assertEqual(alerts(rig)[0]["cloudDelivery"]["status"], "pending")

    def test_lost_response_after_the_service_committed_is_resent_identically(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        sender = with_sender(rig, ["lost", "ack"])
        ticks(rig, 15)
        self.assertEqual(len(sender.calls), 2)
        self.assertEqual(sender.calls[0][1], sender.calls[1][1])
        self.assertEqual(alerts(rig)[0]["cloudDelivery"]["status"], "acknowledged")

    def test_unsaved_acknowledgment_redelivers_until_saved(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        sender = with_sender(rig, ["ack-unsaved", "ack"])
        ticks(rig, 5)
        self.assertEqual(alerts(rig)[0]["cloudDelivery"]["status"], "pending")
        ticks(rig, 10)
        self.assertEqual(alerts(rig)[0]["cloudDelivery"]["status"], "acknowledged")
        self.assertEqual(len(sender.calls), 2)
        ticks(rig, 600)
        self.assertEqual(len(sender.calls), 2)

    def test_restart_resumes_the_same_pending_alert(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        first = with_sender(rig, ["offline"])
        ticks(rig, 5)
        later = later_rig(rig)
        recover_after_restart(later.sup)
        second = with_sender(later, ["ack"])
        ticks(later, 15)
        self.assertEqual(first.calls[0][1], second.calls[0][1])
        self.assertEqual(alerts(later)[0]["cloudDelivery"]["status"], "acknowledged")

    def test_the_cloud_schedule_is_not_a_physical_wait(self):
        # The policy validates with a recurring 300 s cloud interval while
        # every physical away-from-Home wait must be below 300 s.
        policy = return_home.parse_policy(json.loads(json.dumps(
            __import__("test_return_home_properties").ROOMBA_RAW)))
        self.assertEqual(policy.cloud_delivery["recurringRetryInterval"], 300)
        self.assertNotIn("cloudDelivery", policy.timing["awayFromHomeIdleWaitValues"])

    def test_controller_sender_posts_straight_to_the_observation_endpoint(self):
        posted = []
        send = controller_alert_sender(lambda route, body: posted.append((route, body)))
        payload = {"key": "return-alert:s", "observationType": "local.safety.return-alert",
                   "at": "2027-01-15T08:00:00.000000Z", "fact": {"summary": "x"}}
        self.assertTrue(send(payload))
        self.assertEqual(posted, [("/api/controller/observations", payload)])

        def refuse(route, body):
            raise IOError("503")

        with self.assertRaises(IOError):
            controller_alert_sender(refuse)(payload)
        # Safety delivery never touches the droppable ObservationSender queue.
        self.assertNotIn("ObservationSender", inspect.getsource(return_home))
        self.assertNotIn("animates_agent", inspect.getsource(return_home))

    def test_payload_carries_only_immutable_facts(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        sender = with_sender(rig, ["ack"])
        ticks(rig, 2)
        fact = json.loads(sender.calls[0][1])["fact"]
        self.assertEqual(sorted(fact), ["absoluteReturnDeadline", "alertId", "bodyId", "createdAt", "homeStatus",
                                        "movementSessionId", "reason", "returnStatus", "summary"])
        self.assertEqual(fact["homeStatus"], "unconfirmed")

    def test_a_new_admission_after_an_alert_keeps_the_alert(self):
        rig = rig_with()
        sid = returning(rig)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        rig.sup.admit({"actionId": "b"}, *ROUTE)
        self.assertEqual(len(alerts(rig)), 1)
        self.assertEqual(rig.saved()["terminalSummaries"][-1]["alertId"], "return-alert:%s" % sid)

    def test_supervisor_keeps_six_public_operations(self):
        self.assertEqual(sorted(n for n in dir(ReturnSupervisor) if not n.startswith("_")),
                         ["admit", "append_state_transition", "append_step_completion", "authorize_effect",
                          "movement_ended", "record_guard_stop"])


if __name__ == "__main__":
    unittest.main()


class TestAlertResolvesAtHome(unittest.TestCase):
    """Requirement 4.13: an acknowledged Missed Return Alert ends by itself once Home Contact is confirmed."""

    def alerted(self, outcomes: List[str]) -> Rig:
        rig = rig_with()
        sid = returning(rig)
        with_sender(rig, outcomes)
        rig.sup.record_guard_stop(sid, dict(UNSAFE_GUARD), PHASE_ALERTED)
        return rig

    def test_resolves_once_acknowledged_and_home(self):
        rig = self.alerted(["ack"])
        ticks(rig, 5)
        self.assertEqual(len(alerts(rig)), 1)  # acknowledged, but not home yet
        alert_id = alerts(rig)[0]["alertId"]
        rig.driver.at_home = True  # carried back to the dock
        ticks(rig, 61)
        self.assertEqual(alerts(rig), [])
        resolved = rig.saved()["resolvedAlerts"]
        self.assertEqual([(r["alertId"], r["resolvedBy"]) for r in resolved], [(alert_id, "home_contact")])

    def test_an_unacknowledged_alert_stays_even_at_home(self):
        # Animates must hear of it first (Requirement 4.9): home does not end delivery.
        rig = self.alerted(["offline"])
        rig.driver.at_home = True
        ticks(rig, 200)
        self.assertEqual(len(alerts(rig)), 1)

    def test_flawed_home_evidence_never_resolves(self):
        for name, override in EVIDENCE.items():
            if name == "valid":
                continue
            rig = self.alerted(["ack"])
            rig.driver.at_home = True
            rig.driver.evidence_overrides = dict(override)
            ticks(rig, 130)
            self.assertEqual(len(alerts(rig)), 1, name)

    def test_never_while_a_movement_is_out(self):
        rig = self.alerted(["ack"])
        ticks(rig, 5)
        rig.driver.at_home = True
        rig.sup.admit({"actionId": "b"}, *SELF)  # a new movement is out
        ticks(rig, 30)  # inside its idle timeout: still out
        self.assertEqual(len(alerts(rig)), 1)

    def test_checks_at_most_once_a_minute(self):
        rig = self.alerted(["ack"])
        ticks(rig, 5)
        before = len([t for t in rig.trace if t == ("read", "home")])
        ticks(rig, 59)
        after = len([t for t in rig.trace if t == ("read", "home")])
        self.assertLessEqual(after - before, 1)
