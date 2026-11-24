"""
Tests for Mates Choose to Move task 5: movement loops on the board.

Safe Return Home's supervisor lets a session wait away from Home after a sequence
that completed every step while its loop is open, admits the loop's next sequence
into that same session after a fresh battery check, and returns on everything
else exactly as before. The movement loop refuses stale continuations and takes
one Look_Again after every sequence.

Fakes only: a fake Driver over fake time, real atomic stores in temporary
directories, the real supervisor and the real Bounded Movement executor. Nothing
touches hardware.
"""
from __future__ import annotations

import copy
import json
import os
import tempfile
import unittest
from typing import Any, Dict, List, Optional

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

import bounded_movement as bm  # noqa: E402
import movement_loop  # noqa: E402
import return_home  # noqa: E402
from return_home import (  # noqa: E402
    LOOP_CONTINUE,
    LOOP_END,
    PHASE_MOVING,
    PHASE_RETURN_IN_PROGRESS,
    AdmissionRefused,
    LocalStore,
    ReturnSupervisor,
    parse_policy,
)
from test_bounded_movement_executor import Clock as MotionClock, FakeDriver as MotionDriver  # noqa: E402
from test_bounded_movement_verify import BINDING, claim_for, local_state  # noqa: E402
from test_return_home_properties import ROOMBA_RAW  # noqa: E402
from test_return_supervisor import ROUTE, Rig, completion, drive, snapshot  # noqa: E402

COMPLETE = "complete"
IDLE = None  # set below from the registry's Idle_Timeout default


def idle_seconds() -> float:
    snap = snapshot()
    return return_home._setting_seconds(snap, snap.parsed_policy.timing["idleTimeoutValue"])  # noqa: SLF001


def waiting_rig(**kwargs: Any) -> Rig:
    """A route-based session that ran one completed sequence and now waits away from Home."""
    rig = Rig(**kwargs)
    session = rig.sup.admit({"actionId": "a-1"}, *ROUTE)
    rig.sup.append_state_transition(session, {"phase": PHASE_MOVING, "reason": "bounded movement sequence"})
    rig.sup.authorize_effect(session, drive())
    rig.sup.append_step_completion(session, completion(1, 300.0))
    state = rig.sup.movement_ended(session, COMPLETE, loop=LOOP_CONTINUE)
    assert state.get("loopWaiting") is True, state
    rig.session_id = session  # type: ignore[attr-defined]
    return rig


def propelled(rig: Rig, after: int = 0) -> List[Any]:
    return [t for t in rig.trace[after:] if t[0] == "effect" and t[1] == "propulsion"]


class WaitingAwayFromHome(unittest.TestCase):
    """A session waits only after every step completed and its loop is open; everything else returns as today."""

    def test_a_completed_sequence_with_its_loop_open_waits_and_moves_no_further(self):
        rig = waiting_rig()
        saved = rig.session()
        self.assertEqual(saved["phase"], PHASE_MOVING)
        self.assertTrue(saved["loopWaiting"])
        self.assertEqual(saved["transitions"][-1]["reason"], "loop_waiting")
        self.assertIsNone(saved["absoluteReturnDeadline"])
        # Waiting is not moving: no movement effect is allowed until the next sequence is admitted.
        refused = rig.sup.authorize_effect(rig.session_id, drive())
        self.assertFalse(refused["performed"])
        self.assertIn("waiting", refused["refused"])

    def test_every_other_ending_returns_exactly_as_before_even_with_the_loop_open(self):
        for reason in ("failure", "hard_limit", "stale", "recalled"):
            rig = Rig()
            session = rig.sup.admit({"actionId": "a-1"}, *ROUTE)
            rig.sup.append_state_transition(session, {"phase": PHASE_MOVING, "reason": "bounded movement sequence"})
            state = rig.sup.movement_ended(session, reason, loop=LOOP_CONTINUE)
            self.assertEqual(state["phase"], PHASE_RETURN_IN_PROGRESS, reason)
            self.assertEqual(rig.session()["returnReason"], reason)
            self.assertIsNotNone(rig.session()["absoluteReturnDeadline"])

    def test_a_guard_stop_leaves_the_loop_waiting_for_the_mates_next_move(self):
        rig = Rig()
        session = rig.sup.admit({"actionId": "a-1"}, *ROUTE)
        rig.sup.append_state_transition(session, {"phase": PHASE_MOVING, "reason": "bounded movement sequence"})
        state = rig.sup.movement_ended(session, "guard_stop", loop=LOOP_CONTINUE)
        self.assertEqual(state["phase"], PHASE_MOVING)
        self.assertTrue(rig.session()["loopWaiting"])
        # Outside a loop, the same stop returns.
        self.assertEqual(rig.sup.movement_ended(session, "guard_stop")["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_end_and_unknown_loop_values_return(self):
        for loop in (LOOP_END, "maybe", "", None):
            rig = Rig()
            session = rig.sup.admit({"actionId": "a-1"}, *ROUTE)
            rig.sup.append_state_transition(session, {"phase": PHASE_MOVING, "reason": "bounded movement sequence"})
            state = rig.sup.movement_ended(session, COMPLETE, loop=loop)  # type: ignore[arg-type]
            self.assertEqual(state["phase"], PHASE_RETURN_IN_PROGRESS, loop)

    def test_a_step_without_its_saved_completion_does_not_wait(self):
        rig = Rig()
        session = rig.sup.admit({"actionId": "a-1"}, *ROUTE)
        rig.sup.append_state_transition(session, {"phase": PHASE_MOVING, "reason": "bounded movement sequence"})
        rig.sup.authorize_effect(session, drive())  # propelled, completion never saved
        self.assertEqual(rig.sup.movement_ended(session, COMPLETE, loop=LOOP_CONTINUE)["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_the_idle_timeout_still_returns_a_waiting_session(self):
        rig = waiting_rig()
        rig.clock.mono += idle_seconds() - 1
        return_home.supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_MOVING)
        rig.clock.mono += 2
        return_home.supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.session()["returnReason"], "idle_timeout")
        self.assertFalse(rig.session()["loopWaiting"])

    def test_a_low_battery_while_waiting_stops_and_returns(self):
        rig = waiting_rig()
        rig.driver.battery = {"available": True, "valid": True, "percent": 10.0}
        before = len(rig.trace)
        return_home.supervise(rig.sup)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.session()["returnReason"], "battery")
        # Stop first, then the causal reading is saved.
        later = rig.trace[before:]
        self.assertLess(later.index(("effect", "stop", None)), later.index(("write",)))

    def test_restart_recovery_returns_a_waiting_session(self):
        rig = waiting_rig()
        again = ReturnSupervisor("body-1", snapshot(), _reloaded(rig), rig.driver,
                                 wall_clock=rig.clock.wall_clock, monotonic=rig.clock.monotonic)
        self.assertIsNone(return_home.waiting_session(again))
        outcome = return_home.recover_after_restart(again)
        self.assertTrue(outcome["recovered"])
        saved = rig.saved()["activeSession"]
        self.assertEqual((saved["phase"], saved["returnReason"]), (PHASE_RETURN_IN_PROGRESS, "restart"))

    def test_end_waiting_returns_and_is_false_when_nothing_waits(self):
        rig = waiting_rig()
        self.assertTrue(return_home.end_waiting(rig.sup, "loop_ended"))
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertFalse(return_home.end_waiting(rig.sup, "loop_ended"))


def _reloaded(rig: Rig) -> LocalStore:
    store = LocalStore(rig.path)
    store.load()
    return store


class ContinuationAdmission(unittest.TestCase):
    def test_a_continuation_joins_the_same_session_after_a_fresh_battery_check(self):
        rig = waiting_rig()
        before = len(rig.trace)
        session = rig.sup.admit({"actionId": "a-2", "continuesActionId": "a-1"}, *ROUTE)
        self.assertEqual(session, rig.session_id)
        self.assertIn(("read", "battery"), rig.trace[before:])
        saved = rig.saved()
        self.assertEqual(saved["activeSession"]["actionId"], "a-2")
        self.assertFalse(saved["activeSession"]["loopWaiting"])
        self.assertEqual(saved["activeSession"]["transitions"][-1]["reason"], "loop_continued")
        self.assertEqual(saved.get("terminalSummaries", []), [])  # no second session was made
        # A retry of the same continuation gets the same session and reads nothing more.
        reads = rig.trace.count(("read", "battery"))
        self.assertEqual(rig.sup.admit({"actionId": "a-2", "continuesActionId": "a-1"}, *ROUTE), session)
        self.assertEqual(rig.trace.count(("read", "battery")), reads)

    def test_a_low_battery_refuses_the_continuation_and_returns(self):
        rig = waiting_rig()
        rig.driver.battery = {"available": True, "valid": True, "percent": 5.0}
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a-2", "continuesActionId": "a-1"}, *ROUTE)
        self.assertEqual(rig.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.session()["returnReason"], "battery")

    def test_a_continuation_of_another_sequence_or_with_nothing_waiting_is_stale(self):
        rig = waiting_rig()
        for context in ({"actionId": "a-2", "continuesActionId": "a-9"}, {"actionId": "a-2", "continuesActionId": ""}):
            with self.assertRaises(AdmissionRefused) as refused:
                rig.sup.admit(context, *ROUTE)
            self.assertTrue(refused.exception.reason.startswith(return_home.STALE_CONTINUATION))
        fresh = Rig()
        with self.assertRaises(AdmissionRefused) as refused:
            fresh.sup.admit({"actionId": "a-2", "continuesActionId": "a-1"}, *ROUTE)
        self.assertTrue(refused.exception.reason.startswith(return_home.STALE_CONTINUATION))
        self.assertIsNone(fresh.saved().get("activeSession") if os.path.exists(fresh.path) else None)

    def test_without_a_continuation_a_waiting_session_still_refuses_new_movement(self):
        rig = waiting_rig()
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a-2"}, *ROUTE)

    def test_completions_number_on_across_the_loop(self):
        rig = waiting_rig()
        session = rig.sup.admit({"actionId": "a-2", "continuesActionId": "a-1"}, *ROUTE)
        rig.sup.authorize_effect(session, drive())
        entry = rig.sup.append_step_completion(session, completion(1, 150.0))
        self.assertEqual(entry["sequence"], 2)
        # An identical retry is the same completion, not a third.
        self.assertEqual(rig.sup.append_step_completion(session, completion(1, 150.0))["sequence"], 2)
        self.assertEqual([c["sequence"] for c in rig.session()["stepCompletions"]], [1, 2])


# ---------------------------------------------------------------------------
# The real executor and the real supervisor, on one fake Body
# ---------------------------------------------------------------------------


class LoopDriver(MotionDriver):
    """Wheels over fake time for the executor, and Safe Return Home's reads for the supervisor."""

    def __init__(self, trace: List[Any], clock: MotionClock) -> None:
        super().__init__(trace, clock)
        self.battery = {"available": True, "valid": True, "percent": 80.0}
        self.routes = []  # type: List[List[Dict[str, Any]]]

    def read_battery(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        self.trace.append(("read", "battery"))
        return dict(self.battery)

    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        self.routes.append(copy.deepcopy(ordered_step_completions))
        self.trace.append(("plan", "return", len(ordered_step_completions)))
        return {"valid": True, "operations": []}

    def read_home_contact(self, rule, timeout_seconds):
        return {"available": False}

    def play_local_alert(self, pattern, outputs):
        return None


class Body(object):
    """One Body with the real supervisor, the real executor, and the movement loop."""

    def __init__(self, camera: bool = True, still_fails: bool = False, deliver_fails: bool = False) -> None:
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "return-home.json")
        self.trace = []  # type: List[Any]
        self.clock = MotionClock()
        self.driver = LoopDriver(self.trace, self.clock)
        self.store = LocalStore(self.path)
        self.store.load()
        self.ids = iter("session-%d" % n for n in range(1, 1000))
        self.supervisor = self._supervisor()
        self.local = local_state()
        self.looks = []  # type: List[Dict[str, Any]]
        self.results = []  # type: List[Dict[str, Any]]
        self.still_fails = still_fails
        self.deliver_fails = deliver_fails
        self.camera = camera

    def _supervisor(self) -> ReturnSupervisor:
        return ReturnSupervisor("body-1", snapshot(), self.store, self.driver,
                                wall_clock=lambda: self.clock.wall, monotonic=lambda: self.clock.mono,
                                new_id=lambda: next(self.ids), sleep=self.clock.sleep)

    def restart(self) -> None:
        self.store = LocalStore(self.path)
        self.store.load()
        self.supervisor = self._supervisor()

    def still(self) -> Optional[bytes]:
        self.trace.append(("still",))
        return None if self.still_fails else b"\xff\xd8 a picture"

    def deliver(self, kind: str, fact: Dict[str, Any], jpeg: Optional[bytes]) -> bool:
        self.trace.append(("look_again", fact["askedFor"], fact["terminalReason"]))
        self.looks.append({"kind": kind, "fact": fact, "picture": jpeg is not None})
        return not self.deliver_fails

    def run(self, action_id: str, sequence: int, budget: int = 10, continues: Optional[str] = None,
            unsafe_at: Optional[set] = None) -> Dict[str, Any]:
        loop = {"id": "loop-1", "sequence": sequence, "budget": budget, "continuesActionId": continues}
        claim = claim_for(dict(copy.deepcopy(BINDING), validationKey=self.local.validation_key))
        claim["command"]["loop"] = loop
        claim["actionId"] = action_id
        verification = bm.verify_claim(claim, self.local)
        assert verification.ok, verification.failures
        if unsafe_at:
            self.driver.unsafe_at = {self.driver.guard_reads + n for n in unsafe_at}
        executor = bm.BoundedSequenceExecutor(self.supervisor, self.driver, parse_policy(copy.deepcopy(ROOMBA_RAW)),
                                              self.local, monotonic=lambda: self.clock.mono,
                                              wall_clock=lambda: self.clock.wall, sleep=self.clock.sleep)

        def execute(cont, intent, look):
            return executor.execute(action_id, verification, self.clock.mono + 60, continues_action_id=cont, loop=intent,
                                    look_again=look)

        def finish(sent, outcome, result):
            self.trace.append(("finish", action_id, sent))
            self.results.append({"action": action_id, "sent": sent, "outcome": outcome, "result": result})

        helper = movement_loop.MovementLoop(self.supervisor, self.still if self.camera else None, self.deliver, "rear")
        return helper.run_sequence(action_id, claim["command"], execute, finish)

    def session(self) -> Optional[Dict[str, Any]]:
        with open(self.path, encoding="utf-8") as fh:
            return json.load(fh).get("activeSession")


class RealLoop(unittest.TestCase):
    def test_return_after_a_three_sequence_loop_retraces_all_of_it(self):
        body = Body()
        body.run("a-1", 1)
        body.run("a-2", 2, continues="a-1")
        body.run("a-3", 3, continues="a-2")
        self.assertEqual(body.session()["phase"], PHASE_MOVING)
        steps = len(BINDING["sequence"]["steps"])
        self.assertTrue(return_home.end_waiting(body.supervisor, "loop_ended"))
        route = body.driver.routes[-1]
        # One session, all nine Step_Completions in order: return retraces the whole loop.
        self.assertEqual([c["sequence"] for c in route], list(range(1, 3 * steps + 1)))
        self.assertEqual(body.session()["sessionId"], "session-1")
        self.assertEqual(body.session()["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_the_last_sequence_the_budget_allows_returns_instead_of_waiting(self):
        body = Body()
        body.run("a-1", 1, budget=2)
        body.run("a-2", 2, budget=2, continues="a-1")
        self.assertEqual(body.session()["phase"], PHASE_RETURN_IN_PROGRESS)

    def test_a_look_again_follows_every_sequence_after_the_final_stop_and_before_return(self):
        body = Body()
        body.run("a-1", 1)
        body.run("a-2", 2, continues="a-1", unsafe_at={2})  # a guard stop part way
        looks = [t for t in body.trace if t[0] == "look_again"]
        self.assertEqual(looks, [("look_again", "a-1", "completed"), ("look_again", "a-2", "guard_failure")])
        # A guard stop leaves the loop waiting for the Mate's next move; ending it starts return.
        self.assertEqual(body.session()["phase"], PHASE_MOVING)
        self.assertTrue(body.session()["loopWaiting"])
        return_home.end_waiting(body.supervisor, "loop_ended")
        # The still comes after the sequence's last stop and before return is planned; its result comes before its look.
        stills = [i for i, t in enumerate(body.trace) if t == ("still",)]
        plans = [i for i, t in enumerate(body.trace) if t[0] == "plan"]
        self.assertLess(stills[1], plans[0])
        last_stop = max(i for i, t in enumerate(body.trace[:stills[1]]) if t == ("effect", "stop"))
        self.assertLess(last_stop, stills[1])
        for action in ("a-1", "a-2"):
            self.assertLess(body.trace.index(("finish", action, "sent")),
                            next(i for i, t in enumerate(body.trace) if t[0] == "look_again" and t[1] == action))
        self.assertEqual(body.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        fact = body.looks[0]["fact"]
        self.assertEqual(set(fact), {"capability", "askedFor", "terminalReason", "measured", "summary", "facing"})
        self.assertEqual(fact["facing"], "rear")
        self.assertTrue(body.looks[0]["picture"])

    def test_a_failed_still_says_so_and_the_loop_goes_on(self):
        body = Body(still_fails=True)
        body.run("a-1", 1)
        self.assertEqual(body.session()["phase"], PHASE_MOVING)
        self.assertTrue(body.session()["loopWaiting"])
        self.assertTrue(body.looks[0]["fact"]["lookFailed"])
        self.assertFalse(body.looks[0]["picture"])

    def test_an_undelivered_look_again_ends_the_loop(self):
        body = Body(deliver_fails=True)
        body.run("a-1", 1)
        self.assertEqual(body.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(body.session()["returnReason"], "look_again_undelivered")

    def test_an_end_loop_action_starts_return_without_movement(self):
        body = Body()
        body.run("a-1", 1)
        moved = len([t for t in body.trace if t[:2] == ("effect", "propulsion")])
        helper = movement_loop.MovementLoop(body.supervisor, None, body.deliver, None)
        self.assertTrue(helper.end_loop())
        self.assertEqual(len([t for t in body.trace if t[:2] == ("effect", "propulsion")]), moved)
        self.assertEqual(body.session()["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(body.session()["returnReason"], "loop_ended")

    def test_a_stale_continuation_never_moves_after_return_restart_or_replacement(self):
        for case in ("returned", "restart", "replaced", "other"):
            body = Body()
            body.run("a-1", 1)
            if case == "returned":
                return_home.end_waiting(body.supervisor, "loop_ended")
            elif case == "restart":
                body.restart()
                return_home.recover_after_restart(body.supervisor)
            elif case == "replaced":
                return_home.end_waiting(body.supervisor, "loop_ended")
                _force_home(body)
                body.run("b-1", 1)  # a new loop: a new session after a1's
            before = len([t for t in body.trace if t[:2] == ("effect", "propulsion")])
            continues = "a-9" if case == "other" else "a-1"
            result = body.run("a-2", 2, continues=continues)
            self.assertEqual(len([t for t in body.trace if t[:2] == ("effect", "propulsion")]), before, case)
            self.assertEqual(result["terminalReason"], "stale", case)
            self.assertEqual(body.results[-1]["sent"], "not_sent", case)
            self.assertEqual(body.looks[-1]["fact"]["terminalReason"], "stale", case)


def _force_home(body: Body) -> None:
    """The fake Body reaches Home: the session ends as returned, as Home contact would."""
    with open(body.path, encoding="utf-8") as fh:
        state = json.load(fh)
    state["activeSession"]["phase"] = "returned"
    state["activeSession"]["transitions"].append({"phase": "returned", "reason": "home_contact", "occurredAt": "2026-11-17T00:00:00Z"})
    with open(body.path, "w", encoding="utf-8") as fh:
        json.dump(state, fh)
    body.restart()


# ---------------------------------------------------------------------------
# Properties 5 and 6
# ---------------------------------------------------------------------------

EVENT = st.sampled_from(["continue", "stale", "restart", "return", "idle", "replace", "battery", "guard"])


class TestProperty5StaleContinuation(unittest.TestCase):
    """Feature: mates-choose-to-move, Property 5: A stale continuation never moves"""

    @settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(events=st.lists(EVENT, min_size=1, max_size=6))
    def test_a_continuation_moves_only_into_its_waiting_session(self, events):
        body = Body()
        body.run("a-1", 1)
        last = "a-1"
        n = 1
        for event in events:
            waiting = return_home.waiting_session(body.supervisor)
            n += 1
            action = "a-%d" % n
            if event == "restart":
                body.restart()
                return_home.recover_after_restart(body.supervisor)
                continue
            if event == "return":
                return_home.end_waiting(body.supervisor, "loop_ended")
                continue
            if event == "idle":
                body.clock.mono += idle_seconds() + 1
                return_home.supervise(body.supervisor)
                continue
            if event == "battery":
                body.driver.battery = {"available": True, "valid": True, "percent": 5.0}
            if event == "replace":
                if waiting is None:
                    session = body.session()
                    if session is not None and session["phase"] == PHASE_RETURN_IN_PROGRESS:
                        _force_home(body)
                    if return_home.waiting_session(body.supervisor) is None and (
                            body.session() is None or body.session()["phase"] in ("returned", "alerted")):
                        body.run(action, 1)
                        last = action
                continue
            continues = last if event in ("continue", "battery", "guard") else "a-0"
            before = len([t for t in body.trace if t[:2] == ("effect", "propulsion")])
            result = body.run(action, n, continues=continues, unsafe_at={1} if event == "guard" else None)
            moved = len([t for t in body.trace if t[:2] == ("effect", "propulsion")]) > before
            fresh = waiting is not None and waiting[1] == continues and event != "battery"
            # Propulsion only when the session was waiting after exactly that sequence.
            if moved:
                self.assertTrue(fresh, (event, waiting, continues))
            if not fresh:
                self.assertFalse(moved, (event, waiting, continues))
                self.assertIn(result["terminalReason"], ("stale",) + tuple(r for r in [result["terminalReason"]]
                                                                         if str(r).startswith("admission refused")))
            if fresh:
                last = action
            body.driver.battery = {"available": True, "valid": True, "percent": 80.0}


class TestProperty6LookAgain(unittest.TestCase):
    """Feature: mates-choose-to-move, Property 6: Every sequence in a loop is followed by exactly one Look_Again"""

    @settings(max_examples=100, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(plan=st.lists(st.tuples(st.sampled_from(["ok", "guard", "still_fails"]), st.booleans()), min_size=1, max_size=4),
           camera=st.booleans())
    def test_one_look_after_every_sequence(self, plan, camera):
        body = Body(camera=camera)
        last = None
        for index, (how, _) in enumerate(plan, start=1):
            body.still_fails = how == "still_fails"
            action = "a-%d" % index
            looks_before = len(body.looks)
            trace_before = len(body.trace)
            body.run(action, index, continues=last, unsafe_at={2} if how == "guard" else None)
            self.assertEqual(len(body.looks), looks_before + 1)
            fact = body.looks[-1]["fact"]
            self.assertEqual(fact["askedFor"], action)
            later = body.trace[trace_before:]
            # The still, when taken, comes after the last stop of the sequence and before any return planning.
            if ("still",) in later:
                at = later.index(("still",))
                self.assertFalse([t for t in later[at:] if t[:2] == ("effect", "propulsion")])
                stops = [i for i, t in enumerate(later[:at]) if t == ("effect", "stop")]
                if any(t[:2] == ("effect", "propulsion") for t in later[:at]):
                    self.assertTrue(stops)
            failed_look = camera and how == "still_fails"
            # A guard stop or a failed look leaves the loop waiting; anything else ends it.
            ended = fact["terminalReason"] not in ("completed", "guard_failure")
            if failed_look:
                self.assertTrue(fact["lookFailed"])
            if ended:
                self.assertNotEqual((body.session() or {}).get("phase"), PHASE_MOVING)
                if fact["terminalReason"] != "stale" and failed_look:
                    self.assertTrue(fact["lookFailed"])
                return_home.end_waiting(body.supervisor, "loop_ended")
                if body.session() is not None and body.session()["phase"] == PHASE_RETURN_IN_PROGRESS:
                    _force_home(body)
                last = None
            else:
                self.assertEqual(body.session()["phase"], PHASE_MOVING)
                last = action


class CameraFacing(unittest.TestCase):
    def test_the_inventory_carries_the_configured_facing_on_camera_parts_only(self):
        import animates_agent
        saved = animates_agent.find_board, animates_agent.find_cameras, animates_agent.find_usb
        try:
            animates_agent.find_board = lambda rules: ("Raspberry Pi Zero W Rev 1.1", [animates_agent.part("board", "Pi")])
            animates_agent.find_cameras = lambda rules: [animates_agent.part("camera", "Camera ov5647", "raspberry-pi-camera")]
            animates_agent.find_usb = lambda rules: [animates_agent.part("usb", "A USB thing")]
            found = animates_agent.inventory([], animates_agent.camera_facing({"cameraFacing": "rear"}))
        finally:
            animates_agent.find_board, animates_agent.find_cameras, animates_agent.find_usb = saved
        by_via = {item["via"]: item for item in found["parts"]}
        self.assertEqual(by_via["camera"]["facing"], "rear")
        self.assertNotIn("facing", by_via["usb"])
        self.assertIsNone(animates_agent.camera_facing({"cameraFacing": "sideways"}))
        self.assertIsNone(animates_agent.camera_facing({}))

    def test_a_camera_mounted_upside_down_takes_its_stills_the_right_way_up(self):
        import animates_agent
        self.assertEqual(animates_agent.camera_rotation({"cameraRotation": 180}), 180)
        self.assertEqual(animates_agent.camera_rotation({"cameraRotation": 90}), 0)
        self.assertEqual(animates_agent.camera_rotation({}), 0)
        turned = animates_agent.still_command("rpicam-still", "/tmp/s.jpg", 180)
        self.assertEqual(turned[turned.index("--rotation") + 1], "180")
        self.assertEqual(turned[-2:], ["-o", "/tmp/s.jpg"])
        self.assertNotIn("--rotation", animates_agent.still_command("rpicam-still", "/tmp/s.jpg", 0))


class LookAgainWords(unittest.TestCase):
    def test_it_says_when_the_dock_is_near_when_it_undocked_and_when_a_step_stopped_part_way(self):
        result = {"undock": [{"position": 1}], "stepMeasurements": [
            {"position": 1, "partial": True, "linearDistance": {"value": -40.0, "unit": "mm"}, "turn": {"value": 0.0, "unit": "degrees"}}]}
        fact = movement_loop.look_again_fact("a-1", "guard_failure", result, None, True, False, "close")
        self.assertEqual(fact["dock"], "close")
        self.assertTrue(fact["summary"].startswith("First it backed off its dock and turned around by itself."))
        self.assertIn("measured part-way", fact["summary"])
        self.assertIn("dock is close by", fact["summary"])
        plain = movement_loop.look_again_fact("a-1", "completed", {"stepMeasurements": []}, None, True, False, None)
        self.assertNotIn("dock", plain)
        self.assertNotIn("dock", plain["summary"])
        self.assertIn("signal", movement_loop.look_again_fact("a-1", "completed", {}, None, True, False, "in view")["summary"])


class LastMovesAndRefusals(unittest.TestCase):
    def test_the_last_moves_are_counted_down_and_the_last_one_says_it_goes_home(self):
        for left, words in ((5, None), (3, "3 moves left"), (1, "1 move left"), (0, "last move this search allows")):
            fact = movement_loop.look_again_fact("a-1", "completed", {}, None, True, False, None, left)
            if words is None:
                self.assertNotIn("left in this search", fact["summary"])
            else:
                self.assertIn(words, fact["summary"])

    def test_a_move_refused_while_it_goes_home_says_why_and_that_its_wheels_were_not_tried(self):
        import bounded_movement as bm
        said = bm.describe_result({"movementSessionId": None,
                                   "terminalReason": "admission refused: another Movement Session is active for this Body"}, 1)
        self.assertIn("wheels were not tried", said)
        self.assertIn("on its way home", said)
        self.assertIn("last move this search allows",
                      bm.describe_result({"movementSessionId": "s", "terminalReason": "complete", "lastMove": True,
                                          "durableStepCompletionIds": ["s:1"]}, 1))


class StepCountWords(unittest.TestCase):
    def test_the_undock_steps_are_not_counted_as_the_mates_own(self):
        import bounded_movement as bm
        result = {"movementSessionId": "s", "terminalReason": "complete", "undock": [{}, {}],
                  "durableStepCompletionIds": ["s:1", "s:2", "s:3"]}
        self.assertTrue(bm.describe_loop_result(result, 1, "moving").startswith("Ran 1 of 1 steps"))
