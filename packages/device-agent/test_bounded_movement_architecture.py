"""
Architecture-boundary checks for Bounded Movement (task 8.3), read from the
source itself: bounded movement uses only Safe Return Home's six supervisor
operations, never defines or wraps the supervisor, never writes a Movement
Session or the sibling store, never sends a movement command to the Driver
itself, and does no return, Home, docking, recovery, or alert work. Its
production code stays standard-library Python with deferred annotations.
"""
from __future__ import annotations

import ast
import os
import re
import sys
import unittest

HERE = os.path.dirname(os.path.abspath(__file__))
SOURCE_PATH = os.path.join(HERE, "bounded_movement.py")
with open(SOURCE_PATH, encoding="utf-8") as _fh:
    SOURCE = _fh.read()
TREE = ast.parse(SOURCE)
DOMAIN_TS = os.path.join(HERE, "..", "domain", "src", "bounded-movement.ts")

SIX = {"admit", "authorize_effect", "append_step_completion", "append_state_transition", "record_guard_stop",
       "movement_ended"}
READS = {"begin_step_measurement", "measure_step_completion", "read_guards"}
STDLIB = {"__future__", "copy", "hashlib", "json", "math", "os", "re", "threading", "time", "typing"}
SIBLINGS = {"device_driver", "return_home"}


def attribute_calls(owner: str) -> set:
    """Every method called on self.<owner> anywhere in the module."""
    names = set()
    for node in ast.walk(TREE):
        if isinstance(node, ast.Call) and isinstance(node.func, ast.Attribute):
            target = node.func.value
            if isinstance(target, ast.Attribute) and target.attr == owner and isinstance(target.value, ast.Name) \
                    and target.value.id == "self":
                names.add(node.func.attr)
    return names


class BoundaryTest(unittest.TestCase):
    def test_only_the_six_supervisor_operations_are_called(self):
        called = attribute_calls("_supervisor")
        self.assertTrue(called, "the executor should call the supervisor")
        self.assertLessEqual(called, SIX, called - SIX)

    def test_the_driver_is_only_read_never_moved(self):
        called = attribute_calls("_driver")
        self.assertLessEqual(called, READS, called - READS)
        for forbidden in ("perform_effect", "reconstruct_return", "read_home_contact", "play_local_alert", "read_battery"):
            self.assertNotIn(forbidden + "(", SOURCE.replace("self._driver.read_guards(", ""))

    def test_no_supervisor_definition_wrapper_or_extra_operation(self):
        for node in ast.walk(TREE):
            if isinstance(node, ast.ClassDef):
                self.assertNotEqual(node.name, "ReturnSupervisor")
                for base in node.bases:
                    self.assertNotIn("ReturnSupervisor", ast.dump(base))
            if isinstance(node, ast.FunctionDef):
                self.assertNotIn(node.name, SIX, "bounded movement must not define %s" % node.name)
        self.assertNotIn("import ReturnSupervisor", SOURCE)
        self.assertNotRegex(SOURCE, r"from return_home import[^\n]*ReturnSupervisor")

    def test_no_session_store_or_sibling_internals(self):
        imported = set()
        for node in ast.walk(TREE):
            if isinstance(node, ast.ImportFrom) and node.module == "return_home":
                imported |= {alias.name for alias in node.names}
        self.assertLessEqual(imported, {"PHASE_MOVING", "PHASE_RETURN_IN_PROGRESS", "AdmissionRefused"}, imported)
        for forbidden in ("LocalStore", "activeSession", "return-home.json", "MovementSession(", "DeparturePoint(",
                          "_commit_session", "._state(", "session_phase", "supervise(", "recover_after_restart",
                          "_raise_alert", "pendingAlerts", "_advance_return", "_lock"):
            self.assertNotIn(forbidden, SOURCE.replace("self._lock", "").replace("threading.Lock", ""), forbidden)

    def test_no_return_home_docking_alert_or_open_interface_work(self):
        code = "\n".join(line.split("#")[0] for line in SOURCE.splitlines())  # comments may mention them
        for forbidden in (r"\bseek_dock\b", r"\bself_return\b", r"Seek Dock", r"\bdock\(", r"bytes\(\[",
                          r"SerialTransport", r"/dev/tty", r"\bOP_", r"missed_return", r"return-alert", r"Home Contact"):
            self.assertIsNone(re.search(forbidden, code), forbidden)
        # No raw encoder value, pose or waypoint is built here: completions carry measured facts only.
        self.assertNotRegex(code, r'"(ticks|left|right|pose|waypoints?)"\s*:')

    def test_standard_library_only_with_deferred_annotations(self):
        self.assertIn("from __future__ import annotations", SOURCE)
        for node in ast.walk(TREE):
            if isinstance(node, ast.Import):
                for alias in node.names:
                    self.assertIn(alias.name.split(".")[0], STDLIB, alias.name)
            elif isinstance(node, ast.ImportFrom):
                self.assertIn((node.module or "").split(".")[0], STDLIB | SIBLINGS, node.module)
        ast.parse(SOURCE, feature_version=(3, 7))
        # No annotation rewriting: no typing.get_type_hints or __annotations__ work at runtime.
        self.assertNotIn("get_type_hints", SOURCE)
        self.assertNotIn("__annotations__", SOURCE)

    def test_typescript_normalization_stays_model_neutral(self):
        with open(DOMAIN_TS, encoding="utf-8") as fh:
            domain = fh.read()
        start = domain.index("Sequence validation, normalization, and Canonical Binding")
        normalization = domain[start:]
        for forbidden in ("opcode", "OP_", "ttyACM", "/dev/", "Drive Direct", "packet", "ticks", "serial port"):
            self.assertNotIn(forbidden, normalization, forbidden)


if __name__ == "__main__":
    unittest.main()
