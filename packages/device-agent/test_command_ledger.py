"""
Classify outcomes from post-action evidence, task 5: the board's half of the command ledger, for each action it runs.

Requirement 6.4: a board that restarts after taking a claim reports it uncertain and never sends it again. The bounded
run and bounded movement keep a ledger entry before they act, so a restart finds it (tested here for the run, and in
test_bounded_movement_agent.py for movement). Find, Send home and Take a picture write no ledger entry, so a restart
between the claim and the result loses the claim on the board: it is never sent again (the server does not hand a
claimed action out twice), but the board does not report it uncertain either; the server closes it as inconclusive
after 15 minutes instead (Requirement 6.3, tested in packages/postgres/src/command-ledger.integration.test.ts).

Those three tests are marked as expected failures: they record a gap in the ledger itself, which task 5.3 leaves for the
owner to decide on. Fakes only: no Roomba, camera, network or service.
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

    @unittest.expectedFailure
    def test_find_interrupted_after_its_claim_is_reported_uncertain(self):
        _before, watcher, after = self.restart_after({"action": "find"}, "find")
        self.assertNotIn("find", watcher.sent)
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])

    @unittest.expectedFailure
    def test_send_home_interrupted_after_its_claim_is_reported_uncertain(self):
        _before, _watcher, after = self.restart_after({"action": "dock"}, "dock")
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])

    @unittest.expectedFailure
    def test_take_a_picture_interrupted_after_its_claim_is_reported_uncertain(self):
        _before, _watcher, after = self.restart_after({"action": "take-picture"}, None)
        self.assertEqual(after.results, [{"action": "a1", "sent": "uncertain", "outcome": "inconclusive"}])

    def test_find_send_home_and_a_picture_are_never_sent_again_after_a_restart(self):
        # What does hold today: the board keeps no copy of the claim, so nothing is repeated.
        for command, crash_on in (({"action": "find"}, "find"), ({"action": "dock"}, "dock"), ({"action": "take-picture"}, None)):
            _before, watcher, after = self.restart_after(command, crash_on)
            self.assertEqual(watcher.sent, [], command)
            self.assertEqual(after.results, [], command)


if __name__ == "__main__":
    unittest.main()
