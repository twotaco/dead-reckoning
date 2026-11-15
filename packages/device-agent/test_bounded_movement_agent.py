"""
Tests for Bounded Movement task 4.6: the ActionRunner recognizes a bounded
movement claim, verifies it, writes its ledger before anything can move, runs
it through the injected executor, and reports one factual result; a restart
never repeats it. Fakes only: no serial port, Wi-Fi, cloud, or hardware.
"""
from __future__ import annotations

import copy
import json
import os
import tempfile
import time as _real_time
import unittest
from typing import Any, Dict, List

import pytest

pytest.importorskip("hypothesis")

import animates_agent  # noqa: E402
import bounded_movement as bm  # noqa: E402
from test_bounded_movement_executor import SESSION, Clock, FakeDriver, FakeSupervisor  # noqa: E402
from test_bounded_movement_sync import configuration  # noqa: E402
from test_bounded_movement_verify import BINDING, claim_for  # noqa: E402
from test_return_supervisor import snapshot  # noqa: E402


class FakeTime(object):
    def __init__(self, clock: Clock) -> None:
        self.clock = clock

    def time(self) -> float:
        return self.clock.wall

    def monotonic(self) -> float:
        return self.clock.mono

    def sleep(self, seconds: float) -> None:
        self.clock.sleep(seconds)

    def __getattr__(self, name: str) -> Any:
        return getattr(_real_time, name)


class Safety(object):
    """Safe Return Home as the agent holds it: one supervisor, one Driver, the active snapshot."""

    def __init__(self, supervisor: Any, driver: Any) -> None:
        self.supervisor = supervisor
        self.driver = driver
        self.snapshot = snapshot(ready=True)


class Movement(animates_agent.BoundedMovement):
    def phase(self, session):
        return self.safety.supervisor.phase if session == SESSION else None


class Runner(animates_agent.ActionRunner):
    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.results = []  # type: List[Dict[str, Any]]

    def claim(self):
        return None

    def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
        self.results.append({"action": claimed.get("actionId"), "sent": sent, "outcome": outcome,
                             "summary": summary, "response": response, "ledgerKept": keep_ledger})
        if not keep_ledger:
            self.clear_ledger()


class FakeWatcher(object):
    connected = False  # bounded movement doesn't need the Wi-Fi link

    def __init__(self) -> None:
        self.commands = []  # type: List[str]

    def phase(self):
        return "charge"

    def send_command(self, name: str) -> None:
        self.commands.append(name)


class AgentBoundedMovementTest(unittest.TestCase):
    def setUp(self) -> None:
        self.saved = (animates_agent.time, animates_agent.ACTION_LEDGER)
        self.dir = tempfile.mkdtemp()
        animates_agent.ACTION_LEDGER = os.path.join(self.dir, "ledger.json")
        self.clock = Clock()
        animates_agent.time = FakeTime(self.clock)
        self.trace = []  # type: List[Any]
        self.driver = FakeDriver(self.trace, self.clock)
        self.supervisor = FakeSupervisor(self.driver, self.trace)
        self.safety = Safety(self.supervisor, self.driver)
        self.movement = Movement({"server": "http://x", "token": "t"}, self.safety,
                                 store_path=os.path.join(self.dir, "movement-policy.json"), clock=FakeTime(self.clock))
        bm.apply_movement_configuration(self.movement.store, configuration(), self.clock.wall)
        local = self.movement.local()
        bm.record_movement_validation(self.movement.store, local.validation_key, True, [], None, "body-1",
                                      self.clock.wall)
        self.watcher = FakeWatcher()
        self.runner = Runner({"server": "http://x", "token": "t"}, self.watcher, supervisor=self.supervisor,
                             movement=self.movement)
        # Bounded movement reports in the background; keep it quiet and in this thread.
        self.saved_background = animates_agent.start_background
        animates_agent.start_background = lambda target: None

    def tearDown(self) -> None:
        animates_agent.time, animates_agent.ACTION_LEDGER = self.saved
        animates_agent.start_background = self.saved_background

    def matching_claim(self, **over: Any) -> Dict[str, Any]:
        local = self.movement.local()
        binding = dict(copy.deepcopy(BINDING), validationKey=local.validation_key)
        binding.update(over)
        return claim_for(binding)

    def test_a_verified_claim_is_ledgered_before_moving_then_runs_and_reports_facts(self):
        ledgered_at_first_effect = []
        original = self.driver.perform_effect

        def perform(effect):
            ledgered_at_first_effect.append(os.path.exists(animates_agent.ACTION_LEDGER))
            return original(effect)

        self.driver.perform_effect = perform
        self.runner.run(self.matching_claim())
        self.assertTrue(all(ledgered_at_first_effect))
        [result] = self.runner.results
        self.assertEqual((result["sent"], result["outcome"]), ("sent", "inconclusive"))
        self.assertEqual(result["summary"], "Ran 3 of 3 steps; all steps were stopped, measured and saved. "
                                            "Safe Return Home now takes it home.")
        facts = result["response"]["sequenceExecutionResult"]
        self.assertEqual(facts["movementSessionId"], SESSION)
        self.assertEqual(facts["durableStepCompletionIds"], ["session-1:1", "session-1:2", "session-1:3"])
        self.assertLessEqual(len(json.dumps(result["response"])), 4000)
        self.assertFalse(os.path.exists(animates_agent.ACTION_LEDGER))
        self.assertEqual(self.movement.execution["terminalReason"], "complete")
        self.assertEqual(self.movement.execution["returnState"], "return_in_progress")
        self.assertEqual(self.watcher.commands, [])

    def test_a_refused_claim_is_not_sent_and_never_admitted_or_ledgered(self):
        tampered = self.matching_claim()
        tampered["approvedCommandJson"] = tampered["approvedCommandJson"].replace('"value":300', '"value":900')
        self.runner.run(tampered)
        stale = self.matching_claim(validationKey="0" * 64)
        self.runner.run(stale)
        for result in self.runner.results:
            self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"))
            self.assertTrue(result["summary"].startswith("Nothing moved: refused:"))
        self.assertEqual(self.trace, [])
        self.assertFalse(os.path.exists(animates_agent.ACTION_LEDGER))

    def test_admission_refused_reports_not_sent_with_the_sibling_reason(self):
        self.supervisor.refuse_admission = "the battery is below the floor"
        self.runner.run(self.matching_claim())
        [result] = self.runner.results
        self.assertEqual((result["sent"], result["outcome"]), ("not_sent", "failed"))
        self.assertIn("the battery is below the floor", result["summary"])

    def test_a_board_without_bounded_movement_says_so(self):
        runner = Runner({"server": "http://x", "token": "t"}, None)
        runner.run(self.matching_claim())
        self.assertEqual(runner.results[0]["sent"], "not_sent")
        self.assertIn("can't run bounded movement", runner.results[0]["summary"])

    def test_a_restart_during_a_movement_is_never_repeated_or_sent_home_over_wifi(self):
        claim = self.matching_claim()
        self.runner.write_ledger({"claimed": claim, "startedAt": "t", "boundedMovement": True})
        self.runner.recover()
        [result] = self.runner.results
        self.assertEqual((result["sent"], result["outcome"]), ("uncertain", "inconclusive"))
        self.assertIn("isn't repeated", result["summary"])
        self.assertEqual(self.watcher.commands, [])
        self.assertEqual(self.trace, [])

    def test_the_response_always_fits_the_action_result_limit(self):
        result = {
            "approvedCommandSha256": "e" * 64, "movementSessionId": SESSION, "startedAt": "t", "endedAt": "t",
            "requestedEffects": [{"effect": "propulsion", "direction": "forward", "target": 1000.0, "speed": 150.0}] * 40,
            "observedEffectResponses": [{"performed": True, "refused": "x" * 120}] * 40,
            "stepMeasurements": [{"position": 1, "linearDistance": {"value": 1.0, "unit": "mm"},
                                  "turn": {"value": 0.0, "unit": "degrees"}}] * 12,
            "durableStepCompletionIds": ["session-1:%d" % n for n in range(6)],
            "causalGuardReadingIds": [], "sessionTransitions": [], "terminalReason": "failure",
            "failures": ["y" * 400] * 10,
        }
        response = bm.result_response(result, "z" * 500)
        self.assertLessEqual(len(json.dumps(response)), 4000)
        self.assertEqual(response["sequenceExecutionResult"]["durableStepCompletionIds"],
                         result["durableStepCompletionIds"])


if __name__ == "__main__":
    unittest.main()
