"""
Tests for the board's table of handlers (V2 Mates choose to move, task 4.1 and 4.2).

A command's verb (the `do` of a registry entry) is looked up in a table. Nothing here touches a
camera, a Roomba, the network or a real service.
"""
from __future__ import annotations

import urllib.error
import unittest
from unittest import mock

import animates_agent
from animates_agent import ActionRunner, AgentError


class Watcher:
    def __init__(self, connected: bool = True, phase: str = "run"):
        self.connected = connected
        self._phase = phase
        self.asked = None
        self.sent: list = []

    def phase(self):
        return self._phase

    def send_command(self, name: str) -> None:
        self.sent.append(name)


class Runner(ActionRunner):
    """Records what it would report instead of calling Animates."""

    def __init__(self, watcher=None):
        super().__init__({"server": "https://example.invalid", "token": "t"}, watcher)
        self.finished: list = []

    def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
        self.finished.append((sent, outcome, summary))

    def wait_for(self, check, seconds):
        return True


def claimed(command: dict) -> dict:
    return {"actionId": "a1", "claimId": "c1", "command": command}


class HandlerTableTest(unittest.TestCase):
    def test_runs_each_existing_verb_as_before(self):
        watcher = Watcher()
        runner = Runner(watcher)
        runner.run(claimed({"action": "find"}))
        self.assertEqual(watcher.sent, ["find"])
        self.assertEqual(runner.finished[-1][:2], ("sent", "inconclusive"))
        runner.run(claimed({"action": "dock"}))
        self.assertEqual(watcher.sent[-1], "dock")
        self.assertEqual(runner.finished[-1], ("sent", "successful", "It went back to the dock."))
        with mock.patch.object(Runner, "bounded_run") as bounded_run:
            runner.run(claimed({"action": "bounded-run", "seconds": 45}))
            bounded_run.assert_called_once()
            self.assertEqual(bounded_run.call_args[0][1], {"action": "bounded-run", "seconds": 45})

    def test_a_roomba_verb_needs_the_roomba_but_a_camera_verb_does_not(self):
        runner = Runner(Watcher(connected=False))
        runner.run(claimed({"action": "find"}))
        self.assertEqual(runner.finished[-1], ("not_sent", "failed", "The Roomba wasn't connected, so nothing was sent."))
        with mock.patch.object(animates_agent, "take_still", return_value=None):
            runner.run(claimed({"action": "take-picture"}))
        self.assertEqual(runner.finished[-1], ("not_sent", "failed", "The camera didn't take a picture."))

    def test_an_unknown_verb_is_not_sent_and_says_so(self):
        runner = Runner(Watcher())
        runner.run(claimed({"action": "sweep-the-moon"}))
        runner.run(claimed({}))
        self.assertEqual(runner.finished, [("not_sent", "failed", "This board doesn't know that action.")] * 2)

    def test_the_movement_verbs_are_still_in_the_table(self):
        # A board's voice and sense of motion (Requirement 1.2) adds speak and show-light beside them.
        self.assertEqual(sorted(Runner(Watcher()).handlers()),
                         ["bounded-movement-sequence", "bounded-run", "dock", "end-movement-loop", "find", "show-light", "speak",
                          "take-picture"])


class TakePictureTest(unittest.TestCase):
    JPEG = b"\xff\xd8" + b"x" * 200

    def run_with(self, jpeg, upload=None, post=None):
        runner = Runner(None)
        posted: list = []

        def call(server, method, path, body, token=None):
            posted.append((path, body))
            if post is not None:
                raise post
            return {}

        with mock.patch.object(animates_agent, "take_still", return_value=jpeg), \
                mock.patch.object(animates_agent, "upload_still", side_effect=upload or (lambda config, data: "media-1")), \
                mock.patch.object(animates_agent, "call", side_effect=call):
            runner.run(claimed({"action": "take-picture"}))
        return runner, posted

    def test_no_camera_or_no_picture_is_not_sent_and_failed(self):
        runner, posted = self.run_with(None)
        self.assertEqual(runner.finished, [("not_sent", "failed", "The camera didn't take a picture.")])
        self.assertEqual(posted, [])

    def test_a_picture_is_sent_as_the_answer_to_its_action_before_the_result(self):
        runner, posted = self.run_with(self.JPEG)
        self.assertEqual(len(posted), 1)
        path, body = posted[0]
        self.assertEqual(path, "/api/controller/observations")
        self.assertEqual(body["fact"]["answersAction"], "a1")
        self.assertNotIn("askedFor", body["fact"])
        self.assertEqual(body["mediaIds"], ["media-1"])
        self.assertEqual(runner.finished, [("sent", "successful", "Took a picture and sent it.")])

    def test_a_picture_that_cannot_be_uploaded_reports_sent_inconclusive_with_the_reason(self):
        def refuse(config, data):
            raise AgentError(500, "Animates answered 500 to the picture.")
        runner, posted = self.run_with(self.JPEG, upload=refuse)
        self.assertEqual(posted, [])
        self.assertEqual(runner.finished[0][:2], ("sent", "inconclusive"))
        self.assertIn("couldn't be sent", runner.finished[0][2])

    def test_an_observation_that_cannot_be_sent_reports_sent_inconclusive_with_the_reason(self):
        runner, posted = self.run_with(self.JPEG, post=urllib.error.URLError("no route"))
        self.assertEqual(len(posted), 1)
        self.assertEqual(runner.finished[0][:2], ("sent", "inconclusive"))
        self.assertIn("no route", runner.finished[0][2])


if __name__ == "__main__":
    unittest.main()


class OutingActivityTest(unittest.TestCase):
    def test_another_action_during_an_outing_counts_as_activity_and_a_move_does_not_count_twice(self):
        noted = []
        runner = Runner()
        runner._supervisor = object()  # noqa: SLF001 - any supervisor: note_movement is replaced below
        with mock.patch.object(animates_agent.return_home, "note_movement", lambda supervisor: noted.append(supervisor)), \
                mock.patch.object(runner, "take_picture", lambda claimed: None):
            runner.run(claimed({"action": "take-picture"}))
            # Before and after: the Idle_Timeout counts from when the picture is done.
            self.assertEqual(len(noted), 2)
            with mock.patch.object(runner, "bounded_movement_run", lambda claimed: None):
                runner.handlers = lambda: {"bounded-movement-sequence": lambda c, command: None}
                runner.run(claimed({"action": "bounded-movement-sequence"}))
            self.assertEqual(len(noted), 2)


class GoHomeWhileReturningTest(unittest.TestCase):
    def test_going_home_while_safe_return_home_takes_it_home_answers_at_once(self):
        watcher = Watcher()
        runner = Runner(watcher)
        runner._supervisor = object()  # noqa: SLF001
        with mock.patch.object(animates_agent.return_home, "returning_session", lambda supervisor: "s-1"):
            runner.run(claimed({"action": "dock"}))
        self.assertEqual(watcher.sent, [])
        self.assertEqual(runner.finished[-1][:2], ("not_sent", "inconclusive"))
        self.assertIn("already on its way home", runner.finished[-1][2])
