"""
Tests for Bounded Movement task 4.2: applying the owner's movement settings on
the board, readiness, the semantic Movement Validation key, and the status
report. The report golden file is parsed by apps/api's movement-capability
contract test, so both sides agree on the DTO. No hardware or network is used.
"""
from __future__ import annotations

import copy
import json
import os
import tempfile
import unittest
from typing import Any, Dict, Optional

import pytest

pytest.importorskip("hypothesis")

import bounded_movement as bm  # noqa: E402
from test_bounded_movement_executor import Clock, FakeDriver  # noqa: E402
from test_bounded_movement_verify import DEFAULTS, POLICY, PROVIDER, with_setting  # noqa: E402
from test_return_supervisor import snapshot  # noqa: E402

REPORT_FIXTURE = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "movement-status-report.json")
NOW = 1_800_000_000.0


def configuration(**over: Any) -> Dict[str, Any]:
    """What GET /api/controller/movement-capability returns for a configured Roomba."""
    base = {"providerId": PROVIDER, "configured": True, "supported": True, "revision": 2, "enabled": True,
            "settings": copy.deepcopy(DEFAULTS), "appliedRevision": 1, "registryRevision": POLICY["registryRevision"],
            "policy": copy.deepcopy(POLICY)}
    base.update(over)
    return base


class Board(object):
    def __init__(self, ready: bool = True) -> None:
        self.dir = tempfile.mkdtemp()
        self.store = bm.MovementPolicyStore(os.path.join(self.dir, "movement-policy.json"))
        self.store.load()
        self.driver = FakeDriver([], Clock())
        self.snapshot = snapshot(ready=ready)

    def apply(self, config: Any) -> Dict[str, Any]:
        return bm.apply_movement_configuration(self.store, config, NOW)

    def state(self, return_snapshot: Any = "default") -> bm.LocalMovementState:
        return bm.movement_state(self.store, self.driver, self.snapshot if return_snapshot == "default" else return_snapshot)

    def validate(self, passed: bool = True, key: Optional[str] = None) -> None:
        bm.record_movement_validation(self.store, key or self.state().validation_key, passed,
                                      [{"name": "bounded step", "ok": passed, "detail": "51.6 mm"}], None, "body-1", NOW)


class ApplyTest(unittest.TestCase):
    def test_nothing_is_applied_until_the_owner_configures_it(self):
        board = Board()
        self.assertEqual(board.apply({"configured": False, "supported": True}),
                         {"applied": False, "changed": False, "problem": None})
        self.assertIsNone(board.store.get()["configuration"])

    def test_a_valid_request_is_saved_whole_and_repeating_it_changes_nothing(self):
        board = Board()
        self.assertEqual(board.apply(configuration()), {"applied": True, "changed": True, "problem": None})
        saved = board.store.get()["configuration"]
        self.assertEqual((saved["revision"], saved["enabled"], saved["providerId"]), (2, True, PROVIDER))
        self.assertEqual(saved["settings"], DEFAULTS)
        with open(board.store.path, encoding="utf-8") as fh:
            self.assertEqual(json.load(fh)["configuration"]["revision"], 2)
        self.assertEqual(os.stat(board.store.path).st_mode & 0o777, 0o600)
        self.assertEqual(board.apply(configuration())["changed"], False)

    def test_an_invalid_request_keeps_the_complete_previous_configuration(self):
        board = Board()
        board.apply(configuration())
        before = board.store.get()
        bad_policy = dict(POLICY, extra=1)
        out_of_range = with_setting("speed", 400)
        for config in (configuration(revision=3, policy=bad_policy),
                       configuration(revision=3, settings=out_of_range),
                       configuration(revision=3, providerId=None),
                       configuration(revision=-1),
                       configuration(revision=3, supported=False)):
            outcome = board.apply(config)
            self.assertFalse(outcome["applied"])
            self.assertTrue(outcome["problem"])
            self.assertEqual(board.store.get(), before)

    def test_a_failed_write_keeps_the_previous_configuration(self):
        board = Board()
        board.apply(configuration())
        before = board.store.get()

        def fail(state: Dict[str, Any]) -> None:
            raise OSError("disk full")

        board.store.save = fail  # type: ignore[assignment]
        outcome = board.apply(configuration(revision=3, enabled=False))
        self.assertEqual((outcome["applied"], outcome["changed"]), (False, False))
        self.assertIn("could not be saved", outcome["problem"])
        self.assertEqual(board.store.get(), before)

    def test_disabling_is_applied(self):
        board = Board()
        board.apply(configuration())
        self.assertTrue(board.apply(configuration(revision=3, enabled=False))["changed"])
        state = board.state()
        self.assertIn("the owner has not enabled bounded movement", state.failures)
        self.assertEqual(state.readiness, "unavailable")

    def test_an_unreadable_file_is_never_replaced_with_defaults(self):
        board = Board()
        with open(board.store.path, "w", encoding="utf-8") as fh:
            fh.write("{not json")
        board.store.load()
        self.assertIn("unreadable", board.apply(configuration())["problem"])
        self.assertEqual(board.state().failures, ["the board's movement settings file is unreadable"])
        with open(board.store.path, encoding="utf-8") as fh:
            self.assertEqual(fh.read(), "{not json")


class ReadinessTest(unittest.TestCase):
    def test_validation_required_then_available_after_a_matching_passed_check(self):
        board = Board()
        board.apply(configuration())
        state = board.state()
        self.assertEqual(state.failures, [])
        self.assertEqual(state.readiness, "validation_required")
        self.assertRegex(state.validation_key, r"^[0-9a-f]{64}$")
        self.assertEqual(state.compatible_return, {"id": "drive_direct_return", "kind": "route_based"})
        self.assertEqual(state.guard_directions, {"forward": "forward", "reverse": "reverse", "left": "forward",
                                                  "right": "forward"})
        board.validate(passed=True)
        self.assertEqual(board.state().readiness, "available")

    def test_a_failed_or_stale_check_needs_a_new_one(self):
        board = Board()
        board.apply(configuration())
        board.validate(passed=False)
        self.assertEqual(board.state().validation_failures, ["the supervised movement check failed"])
        board.validate(passed=True, key="f" * 64)
        self.assertEqual(board.state().readiness, "validation_required")

    def test_every_missing_prerequisite_is_listed(self):
        board = Board(ready=False)
        board.apply(configuration(enabled=False))
        failures = board.state().failures
        self.assertIn("the owner has not enabled bounded movement", failures)
        self.assertIn("Safe Return Home's own supervised check hasn't passed", failures)
        self.assertEqual(Board().state().failures, ["the owner's movement settings haven't been applied on this board"])
        board = Board()
        board.apply(configuration())
        self.assertIn("Safe Return Home doesn't govern this Body yet", board.state(return_snapshot=None).failures)
        board.driver.manifest = lambda: {"deviceModelId": "roomba-960", "driverRevision": "x",  # type: ignore[assignment]
                                         "movementMethods": ["direct_drive"], "returnMethods": ["drive_direct_return"]}
        self.assertIn("no guard rule covers straight forward", board.state().failures)
        board.driver.manifest = lambda: {"deviceModelId": "roomba-960", "movementMethods": ["wifi_cleaning"],  # type: ignore[assignment]
                                         "returnMethods": ["seek_dock"]}
        failures = board.state().failures
        self.assertIn("the Driver doesn't drive this Device Model's direct_drive movement", failures)
        self.assertIn("no compatible return method is available", failures)


class ValidationKeyTest(unittest.TestCase):
    def key(self, policy: Any = None, manifest: Any = None, return_key: str = "r" * 64) -> str:
        driver_manifest = manifest or FakeDriver([], Clock()).manifest()
        return bm.movement_validation_key(policy or POLICY, driver_manifest, "drive_direct_return", return_key)

    def test_movement_affecting_changes_need_a_new_validation(self):
        base = self.key()
        values = copy.deepcopy(POLICY)
        values["values"]["speed"]["modelCeiling"] = 200
        geometry = copy.deepcopy(POLICY)
        geometry["driverGeometry"]["wheelbaseMm"] = 230
        manifest = FakeDriver([], Clock()).manifest()
        manifest["guardDirections"]["left"] = "reverse"
        for changed in (self.key(policy=values), self.key(policy=geometry), self.key(manifest=manifest),
                        self.key(return_key="s" * 64)):
            self.assertNotEqual(changed, base)

    def test_a_version_name_alone_changes_nothing(self):
        renamed = dict(POLICY, registryRevision="roomba-960-bm-v2")
        manifest = dict(FakeDriver([], Clock()).manifest(), driverRevision="roomba-960-oi-2")
        self.assertEqual(self.key(policy=renamed), self.key())
        self.assertEqual(self.key(manifest=manifest), self.key())


class ReportTest(unittest.TestCase):
    def report(self) -> Dict[str, Any]:
        board = Board()
        board.apply(configuration())
        board.validate(passed=True)
        execution = {"movementSessionId": "session-1", "actionId": "a-1", "state": "ended", "activeStep": 2,
                     "stopState": "stopped", "terminalReason": "complete", "returnState": "return_in_progress"}
        return bm.movement_status_report(board.state(), execution)

    def test_the_report_matches_the_golden_file_the_api_parses(self):
        report = self.report()
        self.assertEqual(report["readiness"], "available")
        self.assertEqual(report["appliedRevision"], 2)
        self.assertEqual(report["validation"]["semanticKey"], report["validationKey"])
        # Private details never leave the board.
        text = json.dumps(report)
        for private in ("movement-policy.json", "/tmp", "token", "conditions", "encoder"):
            self.assertNotIn(private, text)
        with open(REPORT_FIXTURE, encoding="utf-8") as fh:
            golden = json.load(fh)
        self.assertEqual(report, golden)

    def test_a_problem_makes_an_available_board_unavailable(self):
        board = Board()
        board.apply(configuration())
        board.validate(passed=True)
        report = bm.movement_status_report(board.state(), None, "the settings could not be saved (OSError)")
        self.assertEqual(report["readiness"], "unavailable")
        self.assertEqual(report["readinessFailures"][0], "the settings could not be saved (OSError)")

    def test_an_unconfigured_board_still_reports_valid_revisions(self):
        report = bm.movement_status_report(Board().state())
        self.assertEqual((report["registryRevision"], report["driverRevision"], report["validationKey"]),
                         ("none", "none", None))
        self.assertEqual(report["readiness"], "unavailable")


if __name__ == "__main__":
    unittest.main()
