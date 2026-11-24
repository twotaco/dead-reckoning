"""
Tests for the ReturnSupervisor — Safe Return Home task group 2.

Property 5: Admission creates one strategy-correct shared session before propulsion.
Property 6: Operational persistence is minimal and ordered.
Plus focused contract and atomic-store tests (task 2.7).

A fake Driver and a fake-failing store write into one shared trace, so each
test can assert the exact order of reads, effects, and durable writes. No
command is sent to hardware.
"""
from __future__ import annotations

import copy
import json
import math
import os
import stat
import tempfile
import threading
import unittest
from typing import Any, Dict, List, Optional

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

from device_driver import DeviceDriver, stop_effect  # noqa: E402
from return_home import (  # noqa: E402
    PHASE_ADMITTED,
    PHASE_MOVING,
    PHASE_RETURN_IN_PROGRESS,
    AdmissionRefused,
    LocalStore,
    OwnerSettings,
    PolicySnapshot,
    ReturnSupervisor,
    ValidationResult,
    compute_validation_key,
    parse_policy,
)
from test_return_home_properties import ROOMBA_RAW  # noqa: E402

# ---------------------------------------------------------------------------
# Fakes
# ---------------------------------------------------------------------------

ROUTE = ("direct_drive", "drive_direct_return")
SELF = ("wifi_cleaning", "seek_dock")


class Clock(object):
    def __init__(self) -> None:
        self.wall = 1_800_000_000.0
        self.mono = 100.0

    def wall_clock(self) -> float:
        return self.wall

    def monotonic(self) -> float:
        return self.mono


class FakeDriver(DeviceDriver):
    def __init__(self, trace: List[Any], clock: Clock, battery: Optional[Dict[str, Any]] = None,
                 battery_delay: float = 0.0) -> None:
        self.trace = trace
        self.clock = clock
        self.battery = battery if battery is not None else {"available": True, "valid": True, "percent": 80.0}
        self.battery_delay = battery_delay
        self.model = "roomba-960"
        self.guard_conditions = []  # type: List[str]
        self.guard_delay = 0.0
        self.guard_overrides = {}  # type: Dict[str, Any]

    def manifest(self) -> Dict[str, Any]:
        return {"deviceModelId": self.model, "driverRevision": "fake-1",
                "movementMethods": ["direct_drive", "wifi_cleaning"],
                "returnMethods": ["drive_direct_return", "seek_dock"]}

    def read_battery(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        self.trace.append(("read", "battery"))
        self.clock.mono += self.battery_delay
        return dict(self.battery)

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        self.trace.append(("effect", effect["kind"], effect.get("purpose")))
        if effect["kind"] == "stop":
            return {"performed": True, "stopped": True}
        return {"performed": True}

    def read_guards(self, direction: str, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        self.trace.append(("read", "guard", direction))
        self.clock.mono += self.guard_delay
        return dict({"available": True, "valid": True, "direction": direction, "ageSeconds": 0.01,
                     "conditions": list(self.guard_conditions)}, **self.guard_overrides)

    def reconstruct_return(self, departure_point, ordered_step_completions, policy):
        # Nothing left to drive: Home confirmation is a later task.
        return {"valid": True, "operations": []}


class TracingStore(LocalStore):
    """A real LocalStore that records each committed write and can be told to fail."""

    def __init__(self, path: str, trace: List[Any]) -> None:
        super().__init__(path)
        self.trace = trace
        self.fail_next = 0

    def save(self, new_state: dict) -> None:
        if self.fail_next > 0:
            self.fail_next -= 1
            self.trace.append(("write-failed",))
            raise OSError("injected write failure")
        super().save(new_state)
        self.trace.append(("write",))


def snapshot(ready: bool = True, deadline: float = 300.0, floor: float = 30.0) -> PolicySnapshot:
    policy = parse_policy(copy.deepcopy(ROOMBA_RAW))
    key = compute_validation_key(policy, {"driver": "fake-1"}, {"return": "drive_direct_return"})
    result = ValidationResult(key=key, passed=ready, checked_at="2026-11-15T00:00:00Z",
                              body_id="body-1", limitations=[])
    values = {name: rv.model_default for name, rv in policy.values.items()}
    values["returnDeadline"] = deadline
    values["batteryFloor"] = floor
    return PolicySnapshot(parsed_policy=policy, owner_settings=OwnerSettings(values),
                          validation_key=key, validation_result=result)


class Rig(object):
    """One supervisor over a real atomic store in a temporary directory."""

    def __init__(self, battery: Optional[Dict[str, Any]] = None, battery_delay: float = 0.0,
                 ready: bool = True, deadline: float = 300.0, state: Optional[Dict[str, Any]] = None,
                 driver_cls: Any = None, clock: Optional[Clock] = None) -> None:
        self.dir = tempfile.mkdtemp()
        self.path = os.path.join(self.dir, "return-home.json")
        if state is not None:
            with open(self.path, "w", encoding="utf-8") as fh:
                json.dump(state, fh)
        self.trace = []  # type: List[Any]
        self.deadline = deadline
        self.clock = clock if clock is not None else Clock()
        self.driver = (driver_cls or FakeDriver)(self.trace, self.clock, battery, battery_delay)
        self.store = TracingStore(self.path, self.trace)
        self.store.load()
        ids = iter("id-%d" % n for n in range(1, 10_000))
        self.sup = ReturnSupervisor("body-1", snapshot(ready=ready, deadline=deadline), self.store,
                                    self.driver, wall_clock=self.clock.wall_clock,
                                    monotonic=self.clock.monotonic, new_id=lambda: next(ids),
                                    sleep=self._sleep)

    def _sleep(self, seconds: float) -> None:
        self.clock.wall += seconds
        self.clock.mono += seconds

    def saved(self) -> Dict[str, Any]:
        with open(self.path, encoding="utf-8") as fh:
            return json.load(fh)

    def session(self) -> Dict[str, Any]:
        return self.saved()["activeSession"]


def drive(purpose: str = "movement", direction: str = "forward") -> Dict[str, Any]:
    return {"kind": "propulsion", "purpose": purpose, "direction": direction,
            "parameters": {"distanceMm": 200, "speedMmPerS": 150}}


def completion(seq: int, mm: float = 200.0, deg: float = 0.0) -> Dict[str, Any]:
    return {"sequence": seq, "linearDistance": {"value": mm, "unit": "mm"},
            "turn": {"value": deg, "unit": "degrees"}}


SAFE_GUARD = {"available": True, "valid": True, "direction": "forward", "ageSeconds": 0.01, "conditions": []}
UNSAFE_GUARD = dict(SAFE_GUARD, conditions=["cliffFrontLeft"])

# ---------------------------------------------------------------------------
# Property 5: admission
# ---------------------------------------------------------------------------

battery_percent = st.one_of(
    st.floats(min_value=0, max_value=100),
    st.just(float("nan")),
    st.just(float("inf")),
    st.none(),
    st.just(True),
)


class TestProperty5Admission(unittest.TestCase):
    """Feature: safe-return-home, Property 5: Admission creates one strategy-correct shared session before propulsion."""

    @settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(
        percent=battery_percent,
        available=st.booleans(),
        valid=st.booleans(),
        delay=st.floats(min_value=0, max_value=1.0),
        route=st.booleans(),
        fail_write=st.booleans(),
        retries=st.integers(min_value=1, max_value=3),
    )
    def test_admission(self, percent, available, valid, delay, route, fail_write, retries):
        battery = {"available": available, "valid": valid}
        if percent is not None:
            battery["percent"] = percent
        rig = Rig(battery=battery, battery_delay=delay)
        if fail_write:
            rig.store.fail_next = 1
        methods = ROUTE if route else SELF
        ok_reading = (
            available and valid and isinstance(percent, float)
            and math.isfinite(percent) and percent >= 30.0
        )
        expect_admit = delay <= 0.5 and ok_reading

        outcomes = []
        for _ in range(retries):
            try:
                outcomes.append(("admitted", rig.sup.admit({"actionId": "action-1"}, *methods)))
            except AdmissionRefused as refused:
                outcomes.append(("refused", refused.reason))
            except OSError:
                outcomes.append(("write-failed", None))

        # Admission never moves anything.
        self.assertFalse([t for t in rig.trace if t[0] == "effect"])
        saved = rig.saved() if os.path.exists(rig.path) else {}
        if expect_admit and not fail_write:
            ids = {o[1] for o in outcomes}
            self.assertEqual(ids, {"id-1"})  # exactly one session, retries return it
            session = saved["activeSession"]
            self.assertEqual(session["phase"], PHASE_ADMITTED)
            if route:
                self.assertEqual(session["departurePoint"]["kind"], "movement_session_zero")
                self.assertEqual(session["departurePoint"]["linearDistance"]["value"], 0)
                self.assertEqual(session["departurePoint"]["turn"]["value"], 0)
            else:
                self.assertIsNone(session["departurePoint"])
            self.assertEqual(rig.trace.count(("read", "battery")), 1)
        elif expect_admit and fail_write:
            # The failed first write left no session; a retry may then succeed once.
            self.assertEqual(outcomes[0][0], "write-failed")
            admitted = [o for o in outcomes if o[0] == "admitted"]
            self.assertLessEqual(len({o[1] for o in admitted}), 1)
        else:
            # Refused: the causal reading commits before the refusal is reported,
            # and a retry gives the same refusal without reading again.
            if fail_write:
                self.assertEqual(outcomes[0][0], "write-failed")
                outcomes = outcomes[1:]
            for kind, _ in outcomes:
                self.assertEqual(kind, "refused")
            if outcomes:
                refusal = saved["refusals"][-1]
                self.assertEqual(refusal["actionId"], "action-1")
                self.assertIn("reading", refusal)
                self.assertEqual(len({o[1] for o in outcomes}), 1)
                self.assertIsNone(saved.get("activeSession"))

# ---------------------------------------------------------------------------
# Property 6: minimal ordered persistence
# ---------------------------------------------------------------------------

op = st.one_of(
    st.tuples(st.just("drive"), st.sampled_from(["movement", "return"])),
    st.tuples(st.just("complete"), st.integers(min_value=0, max_value=6)),
    st.tuples(st.just("complete-conflict"), st.integers(min_value=1, max_value=4)),
    st.tuples(st.just("transition"), st.sampled_from([PHASE_MOVING, PHASE_RETURN_IN_PROGRESS, PHASE_ADMITTED])),
    st.tuples(st.just("guard-ok"), st.just(None)),
    st.tuples(st.just("guard-bad"), st.just(None)),
    st.tuples(st.just("fail-next-write"), st.just(None)),
    st.tuples(st.just("end"), st.just(None)),
    st.tuples(st.just("tick"), st.floats(min_value=0, max_value=50)),
)


class TestProperty6Persistence(unittest.TestCase):
    """Feature: safe-return-home, Property 6: Operational persistence is minimal and ordered."""

    @settings(max_examples=150, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(ops=st.lists(op, min_size=1, max_size=25), route=st.booleans())
    def test_persistence(self, ops, route):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "action-1"}, *(ROUTE if route else SELF))
        rig.trace.clear()
        deadline = None
        blocked = False  # a required write failed and has not been made good
        awaiting = False  # a movement propulsion has not had its completion saved

        for kind, arg in ops:
            before = len(rig.trace)
            phase_before = rig.session()["phase"]
            try:
                if kind == "drive":
                    guard = SAFE_GUARD if arg == "movement" else None
                    result = rig.sup.authorize_effect(sid, drive(arg), guard)
                    moved = result.get("performed") is True
                    if moved and arg == "movement":
                        # Never after a failed write, never twice without a saved completion,
                        # never while returning.
                        self.assertFalse(blocked)
                        self.assertFalse(awaiting)
                        self.assertIn(phase_before, (PHASE_ADMITTED, PHASE_MOVING))
                        awaiting = True
                    if moved and arg == "return":
                        self.assertEqual(phase_before, PHASE_RETURN_IN_PROGRESS)
                        self.assertFalse(blocked)
                elif kind == "complete":
                    rig.sup.append_step_completion(sid, completion(arg))
                    awaiting = False
                    blocked = False
                elif kind == "complete-conflict":
                    rig.sup.append_step_completion(sid, completion(arg, mm=999.0))
                    awaiting = False
                    blocked = False
                elif kind == "transition":
                    rig.sup.append_state_transition(sid, {"phase": arg, "reason": "test"})
                    blocked = False
                elif kind == "guard-ok":
                    rig.sup.authorize_effect(sid, drive("movement"), lambda: dict(SAFE_GUARD))
                    if rig.trace[before:] and rig.trace[before:][-1][0] == "effect":
                        awaiting = True
                elif kind == "guard-bad":
                    result = rig.sup.authorize_effect(
                        sid, drive("movement"),
                        lambda: {"available": True, "valid": True, "safe": False, "direction": "forward"})
                    new = [t for t in rig.trace[before:] if t[0] in ("effect", "write")]
                    if "stop" in result:
                        # Stop is the next effect, before any write, with no propulsion.
                        self.assertEqual(new[0], ("effect", "stop", None))
                        self.assertNotIn(("effect", "propulsion", "movement"), new)
                        awaiting = False
                elif kind == "fail-next-write":
                    rig.store.fail_next = 1
                elif kind == "end":
                    rig.sup.movement_ended(sid, "complete")
                    blocked = False
                elif kind == "tick":
                    rig.clock.wall += arg
            except (ValueError, OSError) as error:
                if isinstance(error, OSError):
                    blocked = True
            rig.store.fail_next = 0 if kind != "fail-next-write" else rig.store.fail_next

            session = rig.session()
            # Completions are exactly 1..n in order, with only measured facts.
            seqs = [c["sequence"] for c in session["stepCompletions"]]
            self.assertEqual(seqs, list(range(1, len(seqs) + 1)))
            for c in session["stepCompletions"]:
                self.assertEqual(set(c.keys()), {"sequence", "linearDistance", "turn", "completedAt"})
            # The deadline is set once and never replaced.
            if session["absoluteReturnDeadline"] is not None:
                if deadline is None:
                    deadline = session["absoluteReturnDeadline"]
                self.assertEqual(session["absoluteReturnDeadline"], deadline)
            # Only causal readings are durable.
            for reading in session["causalReadings"]:
                self.assertFalse(reading["reading"].get("safe"))

        # Routine battery and safe guard readings never reach the store.
        text = json.dumps(rig.saved())
        self.assertNotIn('"safe": true', text)
        self.assertNotIn('"safe":true', text)

# ---------------------------------------------------------------------------
# Task 2.7: focused contract and atomic-store tests
# ---------------------------------------------------------------------------


class TestContract(unittest.TestCase):
    def test_exactly_six_public_operations(self):
        public = sorted(name for name in dir(ReturnSupervisor) if not name.startswith("_"))
        self.assertEqual(public, ["admit", "append_state_transition", "append_step_completion",
                                  "authorize_effect", "movement_ended", "record_guard_stop"])

    def test_route_admission_saves_zero_origin_atomically(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertEqual(rig.trace, [("read", "battery"), ("write",)])
        mode = stat.S_IMODE(os.stat(rig.path).st_mode)
        self.assertEqual(mode, 0o600)
        reloaded = LocalStore(rig.path)
        reloaded.load()
        session = reloaded.get_state()["activeSession"]
        self.assertEqual(session["sessionId"], sid)
        self.assertEqual(session["departurePoint"], {
            "kind": "movement_session_zero",
            "establishedAt": session["departurePoint"]["establishedAt"],
            "linearDistance": {"value": 0, "unit": "mm"},
            "turn": {"value": 0, "unit": "degrees"},
        })

    def test_self_returning_admission_has_no_route_state(self):
        rig = Rig()
        rig.sup.admit({"actionId": "a"}, *SELF)
        session = rig.session()
        self.assertIsNone(session["departurePoint"])
        self.assertEqual(session["stepCompletions"], [])

    def test_second_action_is_refused_while_a_session_is_active(self):
        rig = Rig()
        rig.sup.admit({"actionId": "a"}, *ROUTE)
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "b"}, *ROUTE)

    def test_concurrent_admission_creates_one_session(self):
        rig = Rig()
        results = []

        def go(action):
            try:
                results.append(rig.sup.admit({"actionId": action}, *ROUTE))
            except AdmissionRefused:
                results.append("refused")

        threads = [threading.Thread(target=go, args=("a%d" % i,)) for i in range(8)]
        for t in threads:
            t.start()
        for t in threads:
            t.join()
        self.assertEqual(len([r for r in results if r != "refused"]), 1)

    def test_not_ready_or_mismatched_driver_is_refused_before_reading(self):
        rig = Rig(ready=False)
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertEqual(rig.trace, [])
        rig = Rig()
        rig.driver.model = "another-model"
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertEqual(rig.trace, [])

    def test_incompatible_methods_are_refused(self):
        rig = Rig()
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a"}, "direct_drive", "seek_dock")

    def test_late_battery_is_refused_and_saved_first(self):
        rig = Rig(battery_delay=0.501)
        with self.assertRaises(AdmissionRefused) as caught:
            rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertEqual(caught.exception.reason, "the battery reading was late")
        # A late reading is read once more before it refuses anything; the refusal is saved after.
        self.assertEqual(rig.trace, [("read", "battery"), ("read", "battery"), ("write",)])
        # The same action gets the same refusal without reading again.
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertEqual(rig.trace.count(("read", "battery")), 2)

    def test_battery_at_floor_is_admitted_and_below_is_refused(self):
        Rig(battery={"available": True, "valid": True, "percent": 30.0}).sup.admit({"actionId": "a"}, *ROUTE)
        with self.assertRaises(AdmissionRefused):
            Rig(battery={"available": True, "valid": True, "percent": 29.9}).sup.admit({"actionId": "a"}, *ROUTE)

    def test_one_propulsion_per_step_until_its_completion_commits(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertTrue(rig.sup.authorize_effect(sid, drive())["performed"])
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])
        rig.sup.authorize_effect(sid, stop_effect("step done"))
        rig.sup.append_step_completion(sid, completion(1))
        self.assertTrue(rig.sup.authorize_effect(sid, drive())["performed"])

    def test_completion_rules(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        with self.assertRaises(ValueError):
            rig.sup.append_step_completion(sid, completion(2))  # out of order
        first = rig.sup.append_step_completion(sid, completion(1, 487.2, 89.1))
        writes = rig.trace.count(("write",))
        self.assertEqual(rig.sup.append_step_completion(sid, completion(1, 487.2, 89.1)), first)
        self.assertEqual(rig.trace.count(("write",)), writes)  # identical retry writes nothing
        with self.assertRaises(ValueError):
            rig.sup.append_step_completion(sid, completion(1, 400.0))  # conflicting reuse
        for bad in (
            dict(completion(2), encoderLeft=1234),
            dict(completion(2), linearDistance={"value": 1.0, "unit": "ticks"}),
            dict(completion(2), turn={"value": float("nan"), "unit": "degrees"}),
            dict(completion(2), sequence=True),
        ):
            with self.assertRaises(ValueError):
                rig.sup.append_step_completion(sid, bad)
        with self.assertRaises(ValueError):
            rig.sup.append_step_completion("someone-else", completion(2))

    def test_failed_completion_write_stops_and_freezes_until_a_write_commits(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.sup.authorize_effect(sid, drive())
        rig.store.fail_next = 1
        rig.trace.clear()
        with self.assertRaises(OSError):
            rig.sup.append_step_completion(sid, completion(1))
        self.assertEqual(rig.trace, [("write-failed",), ("effect", "stop", None)])
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])
        self.assertEqual(rig.session()["stepCompletions"], [])  # previous snapshot stays
        rig.sup.append_step_completion(sid, completion(1))
        self.assertTrue(rig.sup.authorize_effect(sid, drive())["performed"])

    def test_transitions(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        entry = rig.sup.append_state_transition(sid, {"phase": PHASE_MOVING, "reason": "first step"})
        self.assertEqual(rig.sup.append_state_transition(sid, {"phase": PHASE_MOVING, "reason": "first step"}), entry)
        for bad in (PHASE_ADMITTED, PHASE_RETURN_IN_PROGRESS, "returned"):
            with self.assertRaises(ValueError):
                rig.sup.append_state_transition(sid, {"phase": bad, "reason": "x"})

    def test_failed_immediate_guard_stops_before_writing_and_never_moves(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()
        bad = {"available": True, "valid": True, "direction": "forward", "ageSeconds": 0.01,
               "conditions": ["cliffFrontLeft"]}
        result = rig.sup.authorize_effect(sid, drive(), lambda: dict(bad))
        self.assertFalse(result["performed"])
        self.assertEqual(rig.trace, [("read", "guard", "forward"), ("effect", "stop", None), ("write",)])
        session = rig.session()
        # Stopped and recorded; this sequence moves no more. Whether the Body returns or its loop
        # waits for the Mate's next sequence is movement_ended's to decide.
        self.assertTrue(session["guardStopped"])
        saved = dict(session["causalReadings"][0]["reading"])
        self.assertEqual(saved.pop("problem"), "unsafe: cliffFrontLeft")
        self.assertEqual(saved, bad)
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])
        rig.sup.movement_ended(sid, "guard_stop")
        session = rig.session()
        self.assertEqual(session["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertIsNotNone(session["absoluteReturnDeadline"])
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])

    def test_guard_check_that_raises_counts_as_failed(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)

        def broken():
            raise RuntimeError("serial port gone")

        result = rig.sup.authorize_effect(sid, drive(), broken)
        self.assertFalse(result["performed"])
        self.assertTrue(rig.session()["guardStopped"])
        self.assertFalse(rig.sup.authorize_effect(sid, drive())["performed"])

    def test_guard_for_another_direction_is_not_safe(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        wrong = dict(SAFE_GUARD, direction="reverse")
        self.assertFalse(rig.sup.authorize_effect(sid, drive(), lambda: dict(wrong))["performed"])

    def test_record_guard_stop_is_stop_first_and_idempotent(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.trace.clear()
        reading = {"available": True, "valid": True, "safe": False, "direction": "forward", "at": 1}
        rig.sup.record_guard_stop(sid, reading, PHASE_RETURN_IN_PROGRESS)
        self.assertEqual(rig.trace, [("effect", "stop", None), ("write",)])
        again = rig.sup.record_guard_stop(sid, reading, PHASE_RETURN_IN_PROGRESS)
        self.assertTrue(again["repeated"])
        self.assertEqual(rig.trace, [("effect", "stop", None), ("write",)])

    def test_movement_ended_sets_one_deadline_and_allows_only_return(self):
        rig = Rig(deadline=240.0)
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        state = rig.sup.movement_ended(sid, "complete")
        self.assertEqual(state["phase"], PHASE_RETURN_IN_PROGRESS)
        self.assertFalse(state["atHome"])
        first = rig.session()["absoluteReturnDeadline"]
        self.assertEqual(first, "2027-01-15T08:04:00.000000Z")  # 1_800_000_000 + 240 s
        rig.clock.wall += 100
        rig.sup.movement_ended(sid, "hard_limit")
        self.assertEqual(rig.session()["absoluteReturnDeadline"], first)
        self.assertEqual(rig.session()["returnReason"], "complete")
        self.assertFalse(rig.sup.authorize_effect(sid, drive("movement"))["performed"])
        self.assertTrue(rig.sup.authorize_effect(sid, drive("return"))["performed"])

    def test_return_movement_is_refused_before_return(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertFalse(rig.sup.authorize_effect(sid, drive("return"))["performed"])

    def test_stop_is_always_available(self):
        rig = Rig()
        self.assertTrue(rig.sup.authorize_effect("no-session", stop_effect("owner"))["performed"])

    def test_malformed_saved_session_allows_only_stop(self):
        state = {"schemaVersion": 1, "activeSession": {"sessionId": "s", "phase": "moving"},
                 "terminalSummaries": [], "pendingAlerts": []}
        rig = Rig(state=state)
        self.assertFalse(rig.sup.authorize_effect("s", drive())["performed"])
        self.assertTrue(rig.sup.authorize_effect("s", stop_effect("x"))["performed"])
        with self.assertRaises(AdmissionRefused):
            rig.sup.admit({"actionId": "a"}, *ROUTE)
        self.assertEqual(rig.saved()["activeSession"], {"sessionId": "s", "phase": "moving"})

    def test_incomplete_session_from_before_a_restart_blocks_propulsion(self):
        first = Rig()
        sid = first.sup.admit({"actionId": "a"}, *ROUTE)
        later = Rig(state=first.saved())
        self.assertFalse(later.sup.authorize_effect(sid, drive())["performed"])

    def test_corrupt_store_is_refused_not_reset(self):
        directory = tempfile.mkdtemp()
        path = os.path.join(directory, "return-home.json")
        with open(path, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        store = LocalStore(path)
        with self.assertRaises(ValueError):
            store.load()
        with open(path, encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "{not json")

    def test_terminal_session_is_summarised_when_the_next_is_admitted(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        state = rig.saved()
        state["activeSession"]["phase"] = "returned"
        later = Rig(state=state)
        later.sup.admit({"actionId": "b"}, *ROUTE)
        saved = later.saved()
        self.assertEqual(saved["terminalSummaries"][-1]["sessionId"], sid)
        self.assertEqual(saved["activeSession"]["actionId"], "b")

    def test_store_holds_no_routine_readings_or_raw_route_fields(self):
        rig = Rig()
        sid = rig.sup.admit({"actionId": "a"}, *ROUTE)
        rig.sup.authorize_effect(sid, drive(), lambda: dict(SAFE_GUARD))
        rig.sup.append_step_completion(sid, completion(1))
        text = json.dumps(rig.saved())
        for forbidden in ("percent", "encoder", "pose", "waypoint", '"safe"'):
            self.assertNotIn(forbidden, text)


if __name__ == "__main__":
    unittest.main()
