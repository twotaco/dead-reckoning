"""
The Safe Return Home slice end to end on the board — task 10.

A fake Animates service with the same routes and rules as the API (request
revisions, closed status, de-duplicating alert ingest) and fake Drivers stand
in for the cloud and the Roomba. Fake time runs minutes in milliseconds.

The status the board reports at the end of the missed-return scenario is
compared with ``fixtures/return-status-alerted.json``. The TypeScript side
parses, stores, projects, and renders that same file, so the two halves of
the contract can't drift apart unnoticed. Set UPDATE_GOLDEN=1 to rewrite it.
"""
from __future__ import annotations

import copy
import json
import os
import re
import tempfile
import time as _real_time
import unittest
from typing import Any, Dict, List

import pytest

pytest.importorskip("hypothesis")

import animates_agent  # noqa: E402
import return_home  # noqa: E402
from test_home_and_alerts import HomeDriver, SelfHomeDriver  # noqa: E402
from test_return_home_properties import ROOMBA_RAW  # noqa: E402
from test_return_strategies import RouteDriver, integrate  # noqa: E402
from test_return_supervisor import Clock, completion  # noqa: E402

GOLDEN = os.path.join(os.path.dirname(__file__), "fixtures", "return-status-alerted.json")


class FakeAnimates(object):
    """The controller and owner routes, with the API's rules, in memory."""

    def __init__(self) -> None:
        self.revision = 0
        self.settings = {}  # type: Dict[str, float]
        self.reported_revision = None
        self.status = None  # type: Any
        self.observations = {}  # type: Dict[str, Any]
        self.lose_responses = 0
        self.offline = 0
        self.deliveries = 0

    def owner_saves(self, settings: Dict[str, float]) -> None:
        self.revision += 1
        self.settings = dict(settings)

    def call(self, server: str, method: str, route: str, body: Any = None, token: Any = None) -> Any:
        if route == "/api/controller/return-policy" and method == "GET":
            return {"returnPolicy": {"supported": True, "revision": self.revision,
                                     "policy": copy.deepcopy(ROOMBA_RAW), "ownerSettings": dict(self.settings)}}
        if route == "/api/controller/return-policy/status" and method == "PUT":
            if set(body) != {"appliedRevision", "status"} or body["appliedRevision"] > self.revision:
                raise animates_agent.AgentError(400, "that revision was never requested")
            self.reported_revision = body["appliedRevision"]
            self.status = copy.deepcopy(body["status"])
            return {"status": "ok"}
        if route == "/api/controller/observations" and method == "POST":
            self.deliveries += 1
            if self.offline > 0:
                self.offline -= 1
                raise OSError("no route to host")
            key = body["key"]
            if key in self.observations and self.observations[key] != body:
                raise animates_agent.AgentError(400, "That report was already sent with different contents.")
            self.observations.setdefault(key, copy.deepcopy(body))
            if self.lose_responses > 0:
                self.lose_responses -= 1
                raise TimeoutError("the response was lost after the service committed")
            return {"status": "ok"}
        raise AssertionError("unexpected call %s %s" % (method, route))


class Time(object):
    """time-like: time(), monotonic(), sleep()."""

    def __init__(self, clock: Clock) -> None:
        self.clock = clock

    def time(self) -> float:
        return self.clock.wall

    def monotonic(self) -> float:
        return self.clock.mono

    def sleep(self, seconds: float) -> None:
        self.clock.wall += seconds
        self.clock.mono += seconds

    def __getattr__(self, name: str) -> Any:
        return getattr(_real_time, name)


class SliceTest(unittest.TestCase):
    def setUp(self) -> None:
        self.server = FakeAnimates()
        self.saved_call = animates_agent.call
        animates_agent.call = self.server.call
        self.clock = Clock()
        self.time = Time(self.clock)
        self.path = os.path.join(tempfile.mkdtemp(), "return-home.json")
        self.trace = []  # type: List[Any]

    def tearDown(self) -> None:
        animates_agent.call = self.saved_call

    def board(self, driver_cls: Any = SelfHomeDriver):
        driver = driver_cls(self.trace, self.clock)
        safety = animates_agent.SafeReturnHome({"server": "x", "token": "t", "bodyId": "moulder"}, driver,
                                               self.path, clock=self.time)
        safety.start()
        return safety

    def validate(self, safety) -> None:
        """The supervised check, as roomba_960_driver.py all --arm --store would save it."""
        policy = return_home.parse_policy(copy.deepcopy(ROOMBA_RAW))
        evidence = {"validationKey": return_home.semantic_key(policy, safety.driver), "passed": True,
                    "checks": [{"name": "stop effect", "ok": True}]}
        self.assertTrue(return_home.record_validation(safety.store, evidence, "moulder", self.clock.wall))

    def run_for(self, safety, seconds: int) -> None:
        for _ in range(seconds):
            self.time.sleep(1.0)
            if safety.supervisor is not None:
                return_home.supervise(safety.supervisor)

    # ------------------------------------------------------------------

    def test_nothing_changes_until_the_owner_saves_return_settings(self):
        safety = self.board()
        safety.sync()
        self.assertIsNone(safety.supervisor)
        self.assertIsNone(self.server.status)  # nothing to report yet
        self.assertIsNone((safety.store.get_state() or {}).get("policySnapshot"))

    def test_settings_apply_locally_then_movement_waits_for_the_supervised_check(self):
        self.server.owner_saves({"idleTimeout": 90})
        safety = self.board()
        safety.sync()
        self.assertEqual(self.server.reported_revision, 1)
        self.assertEqual(self.server.status["policyState"], "blocked")
        self.assertEqual(self.server.status["validation"]["state"], "required")
        self.assertIn({"name": "idleTimeout", "unit": "seconds", "safeMinimum": 10, "modelDefault": 60,
                       "modelCeiling": 120, "activeValue": 90}, self.server.status["values"])
        with self.assertRaises(return_home.AdmissionRefused):
            safety.supervisor.admit({"actionId": "a"}, "wifi_cleaning", "seek_dock")
        self.validate(safety)
        later = self.board()
        later.sync()
        self.assertEqual(self.server.status["policyState"], "ready")
        self.assertEqual(self.server.status["validation"]["state"], "passed")

    def test_a_settings_change_needs_a_new_check_only_when_the_policy_changes(self):
        self.server.owner_saves({})
        safety = self.board()
        safety.sync()
        self.validate(safety)
        safety = self.board()
        self.server.owner_saves({"batteryFloor": 50})
        safety.sync()
        # Owner values aren't part of the semantic key; the check still holds.
        self.assertEqual(self.server.status["validation"]["state"], "passed")
        self.assertIn(50, [v["activeValue"] for v in self.server.status["values"] if v["name"] == "batteryFloor"])

    def test_bad_settings_are_refused_locally_and_the_previous_ones_stay(self):
        self.server.owner_saves({"idleTimeout": 90})
        safety = self.board()
        safety.sync()
        self.server.owner_saves({"idleTimeout": 500, "selfReturnRetryCount": 9})
        safety.sync()
        self.assertEqual(self.server.reported_revision, 1)
        self.assertIn("settings refused locally", self.server.status["policyFailure"])
        self.assertEqual((safety.store.get_state() or {})["policySnapshot"]["ownerSettings"], {"idleTimeout": 90})

    def test_new_settings_wait_until_a_movement_ends(self):
        self.server.owner_saves({})
        safety = self.board()
        safety.sync()
        self.validate(safety)
        safety = self.board()
        sid = safety.supervisor.admit({"actionId": "a"}, "wifi_cleaning", "seek_dock")
        self.server.owner_saves({"idleTimeout": 30})
        safety.sync()
        self.assertEqual(self.server.reported_revision, 1)
        self.assertIn("after it ends", self.server.status["policyFailure"])
        safety.driver.at_home = True
        safety.supervisor.movement_ended(sid, "complete")
        self.run_for(safety, 2)
        safety.sync()
        self.assertEqual(self.server.reported_revision, 2)

    def test_a_check_cant_be_saved_while_a_movement_is_under_way(self):
        self.server.owner_saves({})
        safety = self.board()
        safety.sync()
        self.validate(safety)
        safety = self.board()
        sid = safety.supervisor.admit({"actionId": "a"}, "wifi_cleaning", "seek_dock")
        policy = return_home.parse_policy(copy.deepcopy(ROOMBA_RAW))
        failing = {"validationKey": return_home.semantic_key(policy, safety.driver), "passed": False,
                   "checks": [{"name": "bounded step", "ok": False}]}
        self.assertFalse(return_home.record_validation(safety.store, failing, "moulder", self.clock.wall))
        self.assertTrue(safety.store.get_state()["validationResult"]["passed"])
        safety.driver.at_home = True
        safety.supervisor.movement_ended(sid, "complete")
        self.run_for(safety, 2)
        self.assertTrue(return_home.record_validation(safety.store, failing, "moulder", self.clock.wall))
        self.assertEqual(safety.store.get_state()["validationResult"]["limitations"], ["Failed: bounded step."])

    def test_missed_return_end_to_end(self):
        self.server.owner_saves({"returnDeadline": 120})
        safety = self.board()
        safety.sync()
        self.validate(safety)
        safety = self.board()
        sup = safety.supervisor
        # One admitted movement from a fake sibling, through the six operations only.
        sid = sup.admit({"actionId": "act-1"}, "wifi_cleaning", "seek_dock")
        sup.append_state_transition(sid, {"phase": "moving", "reason": "fake sibling"})
        mark = len(self.trace)
        sup.movement_ended(sid, "complete")
        first = [t for t in self.trace[mark:] if t[:3] == ("effect", "propulsion", "return")]
        commands = []
        sends = []
        self.server.lose_responses = 1  # the first delivery commits, but its answer is lost
        self.server.offline = 1         # and the next attempt can't reach Animates
        for second in range(1, 400):
            before = len(self.trace)
            deliveries = self.server.deliveries
            self.run_for(safety, 1)
            commands += [second for t in self.trace[before:] if t[:3] == ("effect", "propulsion", "return")]
            if self.server.deliveries > deliveries:
                sends.append(second)
        # Self-return: the command as movement ends, then exactly 3 retries 30 s apart, inside the 120 s deadline.
        self.assertEqual(len(first), 1)
        self.assertEqual(commands, [30, 60, 90])
        session = safety.store.get_state()["activeSession"]
        self.assertEqual(session["phase"], "alerted")
        signals = [t for t in self.trace if t[0] == "signal"]
        self.assertEqual(len(signals), 3)
        self.assertEqual([b[2] - a[2] for a, b in zip(signals, signals[1:])], [20.0, 20.0])
        # Delivered once, after a lost response and an offline attempt: 10 s, then 30 s.
        self.assertEqual([b - a for a, b in zip(sends, sends[1:])], [10, 30])
        self.assertEqual(len(self.server.observations), 1)
        alert = safety.store.get_state()["pendingAlerts"][0]
        self.assertEqual(alert["cloudDelivery"]["status"], "acknowledged")
        # Exactly one Movement Session and no routine readings in durable state.
        text = json.dumps(safety.store.get_state())
        self.assertNotIn('"percent":', text)  # a battery reading's field; "percent" alone is the floor's unit
        self.assertNotIn('"conditions":', text)  # a guard reading's field
        self.assertEqual(sorted(n for n in dir(sup) if not n.startswith("_")),
                         ["admit", "append_state_transition", "append_step_completion", "authorize_effect",
                          "movement_ended", "record_guard_stop"])
        safety.report()
        self.check_golden(self.server.status)

    def test_route_return_confirms_home_and_survives_a_restart(self):
        self.server.owner_saves({})
        safety = self.board(RouteDriver)
        safety.sync()
        self.validate(safety)
        safety = self.board(RouteDriver)
        sup = safety.supervisor
        sid = sup.admit({"actionId": "act-2"}, "direct_drive", "drive_direct_return")
        for n, (mm, deg) in enumerate([(600.0, 0.0), (300.0, 90.0)], start=1):
            sup.authorize_effect(sid, {"kind": "propulsion", "purpose": "movement", "direction": "forward",
                                       "parameters": {"speedMmPerS": 100}})
            sup.authorize_effect(sid, {"kind": "stop", "reason": "step done"})
            sup.append_step_completion(sid, completion(n, mm, deg))
        sup.movement_ended(sid, "complete")
        self.run_for(safety, 3)
        # A restart partway home: Safe Stop first, then the same deadline.
        deadline = safety.store.get_state()["activeSession"]["absoluteReturnDeadline"]
        self.trace.clear()
        safety = self.board(RouteDriver)
        self.assertEqual(self.trace[0], ("effect", "stop", None))
        self.run_for(safety, 60)
        state = safety.store.get_state()
        x, y, _ = integrate(state["activeSession"]["stepCompletions"])
        self.assertLess((x * x + y * y) ** 0.5, 5.0)
        self.assertEqual(state["activeSession"]["absoluteReturnDeadline"], deadline)
        self.assertEqual(state["activeSession"]["phase"], "return_in_progress")  # no Home evidence yet

    def test_home_confirmation_is_reported_as_returned(self):
        self.server.owner_saves({})
        safety = self.board(HomeDriver)
        safety.sync()
        self.validate(safety)
        safety = self.board(HomeDriver)
        sid = safety.supervisor.admit({"actionId": "act-3"}, "direct_drive", "drive_direct_return")
        safety.supervisor.movement_ended(sid, "complete")
        safety.driver.at_home = True
        self.run_for(safety, 1)
        safety.report()
        self.assertEqual(self.server.status["movement"]["phase"], "returned")
        self.assertEqual(self.server.status["movement"]["homeStatus"], "confirmed")

    # ------------------------------------------------------------------

    def check_golden(self, status: Dict[str, Any]) -> None:
        normal = json.loads(re.sub(r"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}", "SESSION",
                                   json.dumps(status)))
        body = {"appliedRevision": self.server.reported_revision, "status": normal}
        if os.environ.get("UPDATE_GOLDEN") or not os.path.exists(GOLDEN):
            os.makedirs(os.path.dirname(GOLDEN), exist_ok=True)
            with open(GOLDEN, "w", encoding="utf-8") as fh:
                json.dump(body, fh, indent=2, sort_keys=True)
                fh.write("\n")
        with open(GOLDEN, encoding="utf-8") as fh:
            self.assertEqual(json.load(fh), body)


if __name__ == "__main__":
    unittest.main()
