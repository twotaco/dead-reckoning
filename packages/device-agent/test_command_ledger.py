"""
Classify outcomes from post-action evidence, task 5: the board's half of the command ledger, for each action it runs.

Requirement 6.4: a board that restarts after taking a claim reports it uncertain and never sends it again. Every
action the board runs writes its ledger entry before it acts: the bounded run (tested here) and bounded movement
(test_bounded_movement_agent.py) as before, and Find, Send home and Take a picture, which task 5.3 added after these
tests found them without one. Fakes only: no Roomba, camera, network or service.
"""
from __future__ import annotations

import os
import tempfile
import unittest
import unittest.mock
from typing import Any, Dict, List

import animates_agent


class Crash(Exception):
    """The board stopping (power, a restart) at the worst moment: just after the command went to the device."""


class Watcher:
    connected = True

    def __init__(self, crash_on: str | None = None, phase: str = "run") -> None:
        self.crash_on = crash_on
        self._phase = phase
        self.asked = None
        self.sent: List[str] = []

    def phase(self):
        return self._phase

    def send_command(self, name: str) -> None:
        self.sent.append(name)
        if name == self.crash_on:
            raise Crash(name)


class Runner(animates_agent.ActionRunner):
    """Records what it would report instead of calling Animates; claims nothing more."""

    def __init__(self, watcher: Watcher) -> None:
        super().__init__({"server": "https://example.invalid", "token": "t"}, watcher)
        self.results: List[Dict[str, Any]] = []

    def claim(self):
        return None

    def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
        self.results.append({"action": claimed.get("actionId"), "sent": sent, "outcome": outcome})
        if not keep_ledger:
            self.clear_ledger()

    def wait_for(self, check, seconds):
        return False


def claimed(command: dict) -> dict:
    return {"actionId": "a1", "claimId": "c1", "command": command}


class BoardLedgerTest(unittest.TestCase):
    def setUp(self) -> None:
        self.saved = animates_agent.ACTION_LEDGER
        self.dir = tempfile.mkdtemp()
        animates_agent.ACTION_LEDGER = os.path.join(self.dir, "ledger.json")

    def tearDown(self) -> None:
        animates_agent.ACTION_LEDGER = self.saved

    def restart_before(self, command: dict, crash_on: str | None) -> None:
        """Runs the claimed command until the board stops, leaving its files as they were."""
        if crash_on is None:
            with unittest.mock.patch.object(animates_agent, "take_still", side_effect=Crash("take-picture")):
                with self.assertRaises(Crash):
                    Runner(Watcher()).run(claimed(command))
        else:
            with self.assertRaises(Crash):
                Runner(Watcher(crash_on)).run(claimed(command))

    def restart_after(self, command: dict, crash_on: str | None):
        """Runs the claimed command until the board stops, then starts a new board on the same files."""
        before = Watcher(crash_on)
        if crash_on is None:
            with unittest.mock.patch.object(animates_agent, "take_still", side_effect=Crash("take-picture")):
                with self.assertRaises(Crash):
                    Runner(before).run(claimed(command))
        else:
            with self.assertRaises(Crash):
                Runner(before).run(claimed(command))
        after_watcher = Watcher()
        after = Runner(after_watcher)
        after.recover()
        return before, after_watcher, after

    def test_a_run_interrupted_after_its_claim_is_reported_uncertain_and_not_run_again(self):
        _before, watcher, after = self.restart_after({"action": "bounded-run", "seconds": 30}, "start")
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])
        # It is sent home for safety, never started again.
        self.assertNotIn("start", watcher.sent)
        self.assertFalse(os.path.exists(animates_agent.ACTION_LEDGER))

    def test_find_interrupted_after_its_claim_is_reported_uncertain(self):
        _before, watcher, after = self.restart_after({"action": "find"}, "find")
        self.assertNotIn("find", watcher.sent)
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])

    def test_send_home_interrupted_after_its_claim_is_reported_uncertain(self):
        _before, _watcher, after = self.restart_after({"action": "dock"}, "dock")
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])

    def test_take_a_picture_interrupted_after_its_claim_is_reported_uncertain(self):
        _before, _watcher, after = self.restart_after({"action": "take-picture"}, None)
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])

    def test_find_send_home_and_a_picture_are_never_sent_again_after_a_restart(self):
        for command, crash_on in (({"action": "find"}, "find"), ({"action": "dock"}, "dock"), ({"action": "take-picture"}, None)):
            # The restarted board sends nothing to the Roomba and takes no picture: recover() only reports.
            with unittest.mock.patch.object(animates_agent, "take_still", side_effect=AssertionError("taken again")):
                after_watcher = Watcher()
                after = Runner(after_watcher)
                self.restart_before(command, crash_on)
                after.recover()
            watcher = after_watcher
            self.assertEqual(watcher.sent, [], command)
            self.assertEqual([r["sent"] for r in after.results], ["uncertain"], command)
            self.assertFalse(os.path.exists(animates_agent.ACTION_LEDGER), command)

    def test_send_home_at_the_end_of_a_run_keeps_the_runs_own_entry(self):
        runner = Runner(Watcher(phase="run"))
        run = {"claimed": claimed({"action": "bounded-run", "seconds": 30}), "startedAt": "t"}
        runner.write_ledger(run)
        runner.send_home({"actionId": "a2", "claimId": "c2", "command": {"action": "dock"}}, keep_ledger=True)
        self.assertEqual(runner.read_ledger(), run)

    def test_a_finished_find_leaves_no_entry(self):
        runner = Runner(Watcher(phase="run"))
        runner.run(claimed({"action": "find"}))
        self.assertEqual(runner.results, [{"action": "a1", "sent": "sent", "outcome": "inconclusive"}])
        self.assertFalse(os.path.exists(animates_agent.ACTION_LEDGER))


if __name__ == "__main__":
    unittest.main()


class ResultDeliveryTest(unittest.TestCase):
    """A run's result survives Animates being briefly unavailable (seen 2026-11-23: a 503 dropped it)."""

    def setUp(self) -> None:
        self.saved = animates_agent.ACTION_LEDGER
        animates_agent.ACTION_LEDGER = os.path.join(tempfile.mkdtemp(), "ledger.json")

    def tearDown(self) -> None:
        animates_agent.ACTION_LEDGER = self.saved

    def deliver(self, failures: List[Exception]) -> List[str]:
        posted: List[str] = []

        def call(server, method, route, body=None, token=None):
            if failures:
                raise failures.pop(0)
            posted.append(route)
            return {}

        runner = animates_agent.ActionRunner({"server": "https://example.invalid", "token": "t"}, Watcher())
        with unittest.mock.patch.object(animates_agent, "call", side_effect=call), \
                unittest.mock.patch.object(animates_agent.time, "sleep"):
            runner.finish(claimed({"action": "bounded-run"}), "sent", "successful", "done")
        return posted

    def test_a_server_side_error_is_retried(self):
        posted = self.deliver([animates_agent.AgentError(503, "Animates is temporarily unavailable."),
                               animates_agent.AgentError(502, "Bad gateway")])
        self.assertEqual(posted, ["/api/controller/actions/a1/result"])

    def test_a_dropped_network_is_retried(self):
        posted = self.deliver([OSError("No route to host")])
        self.assertEqual(posted, ["/api/controller/actions/a1/result"])

    def test_a_refusal_is_final(self):
        # Already finished, or not this board's: retrying would never help.
        self.assertEqual(self.deliver([animates_agent.AgentError(409, "already finished")]), [])
