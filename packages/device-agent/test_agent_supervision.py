"""
Tests for wiring Safe Return Home into the device agent — task 6.3.

Fake time drives the agent's run loop and the supervision loop together. No
serial port, Wi-Fi, cloud, or hardware is touched.
"""
from __future__ import annotations

import copy
import json
import time as _real_time
import os
import tempfile
import unittest
from typing import Any, Dict, List

import pytest

pytest.importorskip("hypothesis")

import animates_agent  # noqa: E402
import return_home  # noqa: E402
from return_home import supervise  # noqa: E402
from roomba_960_driver import Roomba960Driver  # noqa: E402
from test_home_and_alerts import SelfHomeDriver  # noqa: E402
from test_return_home_properties import ROOMBA_RAW  # noqa: E402
from test_return_supervisor import Clock, Rig  # noqa: E402
from test_roomba_960_driver import SimulatedRoomba  # noqa: E402


class FakeTime(object):
    """Stands in for the agent's time module; each sleep also runs one supervision pass."""

    def __init__(self, clock: Clock, supervisor=None) -> None:
        self.clock = clock
        self.supervisor = supervisor

    def time(self) -> float:
        return self.clock.wall

    def monotonic(self) -> float:
        return self.clock.mono

    def sleep(self, seconds: float) -> None:
        self.clock.wall += seconds
        self.clock.mono += seconds
        if self.supervisor is not None:
            supervise(self.supervisor)

    def __getattr__(self, name: str) -> Any:
        return getattr(_real_time, name)  # strftime, gmtime, and the rest


class FakeWatcher(object):
    """The Wi-Fi watcher, reduced to its phase and the commands it was sent."""

    def __init__(self, starts: bool = True) -> None:
        self.connected = True
        self.asked = None
        self.commands = []  # type: List[str]
        self.current = "charge"
        self.starts = starts

    def phase(self):
        return self.current

    def send_command(self, name: str) -> None:
        self.commands.append(name)
        if name == "start" and self.starts:
            self.current = "run"

    def snapshot(self):
        return None

    def event(self, *args: Any, **kwargs: Any) -> None:
        pass


class Runner(animates_agent.ActionRunner):
    """Records results instead of posting them; claims nothing during a run."""

    def __init__(self, *args: Any, **kwargs: Any) -> None:
        super().__init__(*args, **kwargs)
        self.results = []  # type: List[Dict[str, Any]]

    def claim(self):
        return None

    def finish(self, claimed, sent, outcome, summary, keep_ledger=False):
        self.results.append({"action": claimed.get("actionId"), "sent": sent, "outcome": outcome,
                             "summary": summary})


def claimed(seconds: int = 120) -> Dict[str, Any]:
    return {"actionId": "act-1", "claimId": "claim-1", "requestedBy": "mate", "mateName": "Moulder",
            "command": {"action": "bounded-run", "seconds": seconds}}


class AgentSupervisionTest(unittest.TestCase):
    def setUp(self) -> None:
        self.saved_time = animates_agent.time
        self.saved_ledger = animates_agent.ACTION_LEDGER
        animates_agent.ACTION_LEDGER = os.path.join(tempfile.mkdtemp(), "ledger.json")

    def tearDown(self) -> None:
        animates_agent.time = self.saved_time
        animates_agent.ACTION_LEDGER = self.saved_ledger

    def supervised(self, at_home_after_return: bool = True):
        rig = Rig(driver_cls=SelfHomeDriver)
        driver = rig.driver
        original = driver.perform_effect

        def perform(effect):
            response = original(effect)
            if effect.get("direction") == "self_return" and at_home_after_return:
                driver.at_home = True
            return response

        driver.perform_effect = perform
        animates_agent.time = FakeTime(rig.clock, rig.sup)
        return rig

    def test_a_supervised_run_is_admitted_moves_and_is_successful_only_at_home(self):
        rig = self.supervised()
        watcher = FakeWatcher()
        runner = Runner({"server": "x", "token": "t"}, watcher, rig.sup)
        runner.run(claimed(120))
        self.assertEqual(watcher.commands, ["start"])  # the dock is Safe Return Home's job now
        self.assertEqual(runner.results[-1]["outcome"], "successful")
        self.assertIn("Home Contact confirmed", runner.results[-1]["summary"])
        session = rig.session()
        self.assertEqual(session["phase"], "returned")
        self.assertEqual(session["returnReason"], "complete")
        # A 120-second run outlasts the 60-second Idle Timeout because the run itself is movement.
        reasons = [t["reason"] for t in session["transitions"]]
        self.assertNotIn("idle_timeout", reasons)

    def test_without_the_run_phase_the_idle_timeout_ends_it(self):
        rig = self.supervised()
        watcher = FakeWatcher(starts=False)
        watcher.current = "run"  # it says run, so the start succeeds...
        runner = Runner({"server": "x", "token": "t"}, watcher, rig.sup)
        original = runner.run_for

        def stalled(seconds, each_second=None):
            watcher.current = "stuck"  # ...then stops reporting a run
            return original(seconds, each_second)

        runner.run_for = stalled
        runner.run(claimed(120))
        self.assertEqual(rig.session()["returnReason"], "idle_timeout")

    def test_not_home_is_never_called_successful(self):
        rig = self.supervised(at_home_after_return=False)
        runner = Runner({"server": "x", "token": "t"}, FakeWatcher(), rig.sup)
        runner.run(claimed(30))
        self.assertEqual(runner.results[-1]["outcome"], "inconclusive")
        self.assertEqual(rig.session()["phase"], "alerted")

    def test_a_run_that_never_cleans_says_so_with_the_roombas_error(self):
        # Seen 2026-11-21: start was accepted, the Roomba stopped at once with error 7 on a
        # flat battery, and the result still said it cleaned for 46 seconds.
        rig = self.supervised()
        watcher = FakeWatcher()
        runner = Runner({"server": "x", "token": "t"}, watcher, rig.sup)
        original = runner.run_for

        def failed(seconds, each_second=None):
            watcher.current = "charge"
            watcher.snapshot = lambda: {"phase": "charge", "error": 7}
            return original(seconds, each_second)

        runner.run_for = failed
        runner.run(claimed(30))
        summary = runner.results[-1]["summary"]
        self.assertIn("never reported cleaning", summary)
        self.assertIn("error 7", summary)
        self.assertNotIn("cleaned for", summary)

    def test_a_run_reports_the_seconds_it_actually_cleaned(self):
        rig = self.supervised()
        runner = Runner({"server": "x", "token": "t"}, FakeWatcher(), rig.sup)
        runner.run(claimed(30))
        self.assertRegex(runner.results[-1]["summary"], r"^Started and cleaned for \d+ seconds; ")

    def test_refused_admission_sends_nothing(self):
        rig = self.supervised()
        rig.driver.battery = {"available": True, "valid": True, "percent": 5.0}
        watcher = FakeWatcher()
        runner = Runner({"server": "x", "token": "t"}, watcher, rig.sup)
        runner.run(claimed(30))
        self.assertEqual(watcher.commands, [])
        self.assertEqual(runner.results[-1]["sent"], "not_sent")
        self.assertIn("Safe Return Home didn't allow it", runner.results[-1]["summary"])

    def test_find_and_dock_stay_outside_movement_sessions(self):
        rig = self.supervised()
        watcher = FakeWatcher()
        watcher.current = "charge"
        runner = Runner({"server": "x", "token": "t"}, watcher, rig.sup)
        runner.run({"actionId": "f", "claimId": "c", "command": {"action": "dock"}})
        watcher.current = "run"
        runner.run({"actionId": "g", "claimId": "c", "command": {"action": "find"}})
        self.assertIsNone(rig.store.get_state().get("activeSession"))

    def test_without_a_supervisor_the_run_is_unchanged(self):
        rig = self.supervised()
        watcher = FakeWatcher()
        runner = Runner({"server": "x", "token": "t"}, watcher, None)
        watcher_charge = watcher

        def dock_now(name):
            watcher_charge.commands.append(name)
            watcher_charge.current = "run" if name == "start" else "charge"

        watcher.send_command = dock_now
        runner.run(claimed(10))
        self.assertEqual(watcher.commands, ["start", "dock"])
        self.assertIsNone(rig.store.get_state().get("activeSession"))


class StartSupervisorTest(unittest.TestCase):
    def setUp(self) -> None:
        self.clock = Clock()
        self.roomba = SimulatedRoomba(self.clock)
        self.driver = Roomba960Driver(lambda: self.roomba, monotonic=self.clock.monotonic)
        self.path = os.path.join(tempfile.mkdtemp(), "return-home.json")
        self.saved_time = animates_agent.time

    def tearDown(self) -> None:
        animates_agent.time = self.saved_time

    def write_state(self, state: Dict[str, Any]) -> None:
        with open(self.path, "w", encoding="utf-8") as fh:
            json.dump(state, fh)

    def valid_state(self, passed: bool = True) -> Dict[str, Any]:
        policy = return_home.parse_policy(copy.deepcopy(ROOMBA_RAW))
        return {"schemaVersion": 1, "activeSession": None, "terminalSummaries": [], "pendingAlerts": [],
                "policySnapshot": {"policy": copy.deepcopy(ROOMBA_RAW), "ownerSettings": {}},
                "validationResult": {"key": return_home.semantic_key(policy, self.driver), "passed": passed,
                                     "checkedAt": "2026-11-15T00:00:00Z", "bodyId": "b", "limitations": []}}

    def start(self):
        return animates_agent.start_return_supervisor({"server": "x", "token": "t"}, driver=self.driver,
                                                      store_path=self.path)

    def test_dormant_without_a_validated_policy(self):
        self.assertIsNone(self.start())  # no store at all
        self.write_state(dict(self.valid_state(), policySnapshot=None))
        self.assertIsNone(self.start())
        self.assertEqual(self.roomba.log, [])  # never opened: opening wakes the Roomba

    def test_dormant_without_the_modules(self):
        saved = animates_agent.return_home
        animates_agent.return_home = None
        try:
            self.write_state(self.valid_state())
            self.assertIsNone(self.start())
        finally:
            animates_agent.return_home = saved

    def test_ready_with_a_passed_validation_and_never_opens_the_port_when_idle(self):
        self.write_state(self.valid_state())
        supervisor = self.start()
        self.assertIsNotNone(supervisor)
        self.assertTrue(supervisor._snapshot.is_ready())  # noqa: SLF001
        for _ in range(30):
            supervise(supervisor)
        self.assertEqual(self.roomba.log, [])

    def test_a_failed_validation_admits_nothing(self):
        self.write_state(self.valid_state(passed=False))
        supervisor = self.start()
        with self.assertRaises(return_home.AdmissionRefused):
            supervisor.admit({"actionId": "a"}, "direct_drive", "drive_direct_return")

    def test_the_port_is_found_again_on_every_reconnect(self):
        # Unplugged and plugged back in, the Roomba came back as ttyACM1 while ttyACM0 was held.
        opened = []
        saved = (animates_agent.usb_open_interface_port, animates_agent.roomba_960_driver.SerialTransport)
        ports = iter(["/dev/ttyACM0", "/dev/ttyACM1"])
        animates_agent.usb_open_interface_port = lambda: next(ports)
        animates_agent.roomba_960_driver.SerialTransport = lambda path: opened.append(path) or self.roomba
        try:
            self.write_state(self.valid_state())
            safety = animates_agent.start_safe_return_home({"server": "x", "token": "t"}, port="/dev/ttyACM0",
                                                           store_path=self.path)
            safety.driver._open()  # noqa: SLF001
            safety.driver._open()  # noqa: SLF001
        finally:
            animates_agent.usb_open_interface_port, animates_agent.roomba_960_driver.SerialTransport = saved
        self.assertEqual(opened, ["/dev/ttyACM0", "/dev/ttyACM1"])

    def test_rest_lets_the_roomba_charge_and_survives_a_failure(self):
        self.write_state(self.valid_state())
        safety = animates_agent.start_safe_return_home({"server": "x", "token": "t"}, driver=self.driver,
                                                       store_path=self.path)
        self.roomba.values[34] = 0x02
        self.driver.perform_effect({"kind": "stop", "reason": "test"})
        self.clock.mono += 60
        safety.rest()
        self.assertEqual(self.roomba.mode, 1)  # Passive: charging again

        def broken():
            raise OSError("gone")
        self.driver.rest_at_home = broken
        safety.rest()  # logged, not raised

    def test_unreadable_state_stops_the_wheels_and_blocks(self):
        with open(self.path, "w", encoding="utf-8") as fh:
            fh.write("{broken")
        self.assertIsNone(self.start())
        self.assertIn([145, 0, 0, 0, 0], self.roomba.log)
        with open(self.path, encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "{broken")  # never reset to defaults

    def test_restart_mid_movement_stops_first_then_resumes_return(self):
        state = self.valid_state()
        self.write_state(state)
        first = self.start()
        session = first.admit({"actionId": "a"}, "direct_drive", "drive_direct_return")
        self.roomba.log.clear()
        before = os.path.getmtime(self.path)
        later = self.start()
        stops = [c for c in self.roomba.log if c[:1] == [145]]
        self.assertEqual(stops[0], [145, 0, 0, 0, 0])
        self.assertGreaterEqual(os.path.getmtime(self.path), before)
        self.assertEqual(return_home.session_phase(later, session), "return_in_progress")

    def test_movement_without_a_policy_stops_the_wheels(self):
        state = self.valid_state()
        self.write_state(state)
        self.start().admit({"actionId": "a"}, "direct_drive", "drive_direct_return")
        with open(self.path, encoding="utf-8") as fh:
            saved = json.load(fh)
        saved["policySnapshot"] = None
        self.write_state(saved)
        self.roomba.log.clear()
        self.assertIsNone(self.start())
        self.assertIn([145, 0, 0, 0, 0], self.roomba.log)


if __name__ == "__main__":
    unittest.main()
