"""
Tests for Bounded Movement task 4.1: digest verification and independent local
validation of an approved movement command, and Property 4.

The fixture is a real approved command built by TypeScript's
buildApprovedMovementCommand (packages/domain/src/bounded-movement-fixture.test.ts
rebuilds it and checks the bytes). No serial port, Wi-Fi, cloud, or hardware is used.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import unittest
from typing import Any, Dict, List, Optional, Tuple

import pytest

pytest.importorskip("hypothesis")

from hypothesis import HealthCheck, given, settings  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

import bounded_movement as bm  # noqa: E402

FIXTURE_PATH = os.path.join(os.path.dirname(os.path.abspath(__file__)), "fixtures", "approved-movement-command.json")
with open(FIXTURE_PATH, encoding="utf-8") as _fh:
    FIXTURE = json.load(_fh)

POLICY = FIXTURE["policy"]
DEFAULTS = FIXTURE["settings"]
BINDING = json.loads(FIXTURE["approvedCommandJson"])
PROVIDER = BINDING["providerId"]
GUARDS = {"forward": "forward", "reverse": "reverse", "left": "forward", "right": "forward"}


def local_state(settings: Optional[Dict[str, Any]] = None, **over: Any) -> bm.LocalMovementState:
    """A ready board that matches the fixture's approved command."""
    local = bm.LocalMovementState()
    local.policy = copy.deepcopy(POLICY)
    local.settings = copy.deepcopy(settings if settings is not None else DEFAULTS)
    local.provider_id = PROVIDER
    local.enabled = True
    local.revision = 1
    local.registry_revision = POLICY["registryRevision"]
    local.driver_revision = BINDING["driverRevision"]
    local.validation_key = BINDING["validationKey"]
    local.compatible_return = dict(BINDING["compatibleReturn"])
    local.guard_directions = dict(GUARDS)
    for key, value in over.items():
        setattr(local, key, value)
    return local


def with_setting(name: str, value: float, base: Optional[Dict[str, Any]] = None) -> Dict[str, Any]:
    settings = copy.deepcopy(base if base is not None else DEFAULTS)
    settings["settings"][name]["activeValue"] = value
    settings["settings"][name]["source"] = "owner"
    return settings


def claim_for(binding: Any = None, text: Optional[str] = None, digest: Optional[str] = None,
              command_digest: Optional[str] = None) -> Dict[str, Any]:
    """A claim as the board receives it; re-digested unless a digest is given."""
    if text is None:
        text = bm.stable_json(binding if binding is not None else BINDING)
    if digest is None:
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
    return {"actionId": "a-1", "claimId": "c-1", "requestedBy": "mate", "mateName": "Moulder",
            "command": {"action": bm.COMMAND_ACTION, "sha256": command_digest or digest},
            "approvedCommandJson": text, "approvedCommandSha256": digest}


FIXTURE_CLAIM = claim_for(text=FIXTURE["approvedCommandJson"], digest=FIXTURE["approvedCommandSha256"])


class FixtureTest(unittest.TestCase):
    def test_the_typescript_command_verifies_and_yields_its_steps_in_order(self):
        verification = bm.verify_claim(FIXTURE_CLAIM, local_state())
        self.assertEqual(verification.failures, [])
        self.assertTrue(verification.ok)
        self.assertEqual([(s.position, s.kind, s.direction, s.travel, s.unit, s.speed) for s in verification.steps], [
            (1, "straight", "forward", 300.0, "mm", 100.0),
            (2, "turn", "left", 90.0, "degrees", 100.0),
            (3, "straight", "reverse", 100.0, "mm", 50.0),
        ])
        # Python's own planned time for the turn: 90° of a 235 mm wheelbase's half-circle at 100 mm/s.
        self.assertAlmostEqual(verification.steps[1].planned_seconds, math.radians(90) * 117.5 / 100)

    def test_the_policy_and_defaults_in_the_fixture_are_valid_here(self):
        self.assertEqual(bm.policy_problems(POLICY), [])
        self.assertEqual(bm.settings_problems(POLICY, DEFAULTS), [])


class DigestAndParseTest(unittest.TestCase):
    def refused(self, claim: Dict[str, Any], local: Optional[bm.LocalMovementState] = None) -> List[str]:
        verification = bm.verify_claim(claim, local or local_state())
        self.assertFalse(verification.ok)
        self.assertEqual(verification.steps, [])
        return verification.failures

    def test_a_changed_byte_is_refused_before_parsing(self):
        text = FIXTURE["approvedCommandJson"].replace('"value":300', '"value":900')
        self.assertNotEqual(text, FIXTURE["approvedCommandJson"])
        failures = self.refused(claim_for(text=text, digest=FIXTURE["approvedCommandSha256"]))
        self.assertEqual(failures, ["the approved command does not match its digest"])

    def test_missing_bytes_or_digest_or_a_command_naming_another_digest(self):
        self.assertIn("no approved command", self.refused({"command": {}})[0])
        self.assertIn("different digest", self.refused(claim_for(command_digest="b" * 64))[0])

    def test_not_strict_json(self):
        for text in ('{"a":1,"a":2}', '{"a":NaN}', '[1,', '"just text"'):
            failures = self.refused(claim_for(text=text))
            self.assertEqual(len(failures), 1, text)

    def test_unknown_or_missing_fields(self):
        extra = dict(BINDING, surprise=True)
        self.assertIn("unknown fields: surprise", self.refused(claim_for(extra))[0])
        missing = {k: v for k, v in BINDING.items() if k != "mateId"}
        self.assertIn("lacks: mateId", self.refused(claim_for(missing))[0])

    def test_identity_revisions_and_return_must_match_this_board(self):
        cases = [
            (dict(BINDING, commandSchemaVersion=2), "schema version"),
            (dict(BINDING, capability="local.action.other"), "another capability"),
            (dict(BINDING, providerId="other", bodyId="other"), "another Body"),
            (dict(BINDING, bodyId="other"), "Body is not its device"),
            (dict(BINDING, registryRevision="roomba-960-bm-v0"), "another registry revision"),
            (dict(BINDING, driverRevision="roomba-960-oi-0"), "another Driver revision"),
            (dict(BINDING, validationKey="c" * 64), "another Movement Validation"),
            (dict(BINDING, compatibleReturn={"id": "seek_dock", "kind": "self_returning"}), "another return"),
            (dict(BINDING, proposalId=""), "valid proposalId"),
        ]
        for binding, expected in cases:
            failures = self.refused(claim_for(binding))
            self.assertTrue(any(expected in f for f in failures), (expected, failures))

    def test_readiness_failures_refuse_and_are_all_reported(self):
        local = local_state()
        local.failures = ["the owner has not enabled bounded movement"]
        local.validation_failures = ["a supervised movement check of this exact policy is needed"]
        failures = self.refused(FIXTURE_CLAIM, local)
        self.assertIn("the owner has not enabled bounded movement", failures)
        self.assertIn("a supervised movement check of this exact policy is needed", failures)


class LocalLimitsTest(unittest.TestCase):
    def test_a_later_tighter_setting_refuses_dispatch(self):
        verification = bm.verify_claim(FIXTURE_CLAIM, local_state(with_setting("forwardDistance", 200)))
        self.assertFalse(verification.ok)
        self.assertIn("now: steps[0].distance must be at most 200 mm", verification.failures)

    def test_a_later_looser_setting_never_expands_the_approved_command(self):
        # A command whose sequence breaks the settings it was approved under, with a valid
        # digest: the board's looser limits now would allow it, the approved snapshot doesn't.
        tight = with_setting("forwardDistance", 200)
        binding = dict(BINDING, settings=tight)
        verification = bm.verify_claim(claim_for(binding), local_state(with_setting("forwardDistance", 1000)))
        self.assertFalse(verification.ok)
        self.assertIn("as approved: steps[0].distance must be at most 200 mm", verification.failures)

    def test_an_excessive_step_or_total_is_caught_even_when_the_digest_matches(self):
        steps = [{"kind": "straight", "direction": "forward", "distance": {"value": 1000, "unit": "mm"},
                  "speed": {"value": 150, "unit": "mm/s"}}] * 3
        binding = dict(BINDING, sequence={"steps": steps})
        local = local_state(with_setting("forwardDistance", 1000))
        verification = bm.verify_claim(claim_for(binding), local)
        self.assertFalse(verification.ok)
        self.assertTrue(any("covers 3000.0 mm; at most 2000" in f for f in verification.failures), verification.failures)

    def test_too_many_steps_and_every_bad_step_are_reported(self):
        good = BINDING["sequence"]["steps"][0]
        bad = [
            dict(good, direction="sideways"),
            dict(good, speed={"value": 151, "unit": "mm/s"}),
            dict(good, distance={"value": 10, "unit": "cm"}),
            {"kind": "turn", "direction": "left", "headingChange": {"value": -5, "unit": "degrees"},
             "speed": {"value": 100, "unit": "mm/s"}},
            dict(good, extra=1),
            good,
        ]
        binding = dict(BINDING, sequence={"steps": bad})
        failures = bm.verify_claim(claim_for(binding), local_state()).failures
        joined = " | ".join(failures)
        for expected in ("6 steps; at most 5", "steps[0].direction", "steps[1].speed must be from 50 to 150",
                         "steps[2].distance.unit must be mm", "steps[3].headingChange.value must be a positive",
                         "steps[4] must have exactly"):
            self.assertIn(expected, joined)

    def test_inclusive_endpoints_are_accepted(self):
        steps = [{"kind": "straight", "direction": "forward", "distance": {"value": 1000, "unit": "mm"},
                  "speed": {"value": 50, "unit": "mm/s"}},
                 {"kind": "turn", "direction": "right", "headingChange": {"value": 180, "unit": "degrees"},
                  "speed": {"value": 150, "unit": "mm/s"}}]
        loose = with_setting("plannedMovementTime", 30, with_setting("forwardDistance", 1000))
        binding = dict(BINDING, sequence={"steps": steps}, settings=loose)
        planned, problems = bm.plan_sequence(POLICY, loose, binding["sequence"])
        self.assertEqual(problems, [])
        self.assertAlmostEqual(sum(s.planned_seconds for s in planned), 20 + math.pi * 117.5 / 150)
        self.assertTrue(bm.verify_claim(claim_for(binding), local_state(loose)).ok)


# ---------------------------------------------------------------------------
# Property 4
# ---------------------------------------------------------------------------

def reference_ok(settings: Dict[str, Any], steps: List[Dict[str, Any]]) -> bool:
    """An independent restatement of the local rules, for the property test only."""
    active = {k: v["activeValue"] for k, v in settings["settings"].items()}
    if not 1 <= len(steps) <= active["stepCount"]:
        return False
    limits = {"forward": ("distance", "mm", active["forwardDistance"]),
              "reverse": ("distance", "mm", active["reverseDistance"]),
              "left": ("headingChange", "degrees", active["turnHeadingChange"]),
              "right": ("headingChange", "degrees", active["turnHeadingChange"])}
    distance = seconds = 0.0
    for step in steps:
        kind = step.get("kind")
        direction = step.get("direction")
        if direction not in limits or kind != ("straight" if direction in ("forward", "reverse") else "turn"):
            return False
        key, unit, limit = limits[direction]
        if set(step) != {"kind", "direction", key, "speed"}:
            return False
        travel, speed = step[key], step["speed"]
        if travel["unit"] != unit or speed["unit"] != "mm/s":
            return False
        if not (0 < travel["value"] <= limit and 50 <= speed["value"] <= active["speed"]):
            return False
        if kind == "straight":
            distance += travel["value"]
            seconds += travel["value"] / speed["value"]
        else:
            seconds += math.radians(travel["value"]) * 117.5 / speed["value"]
    return distance <= active["aggregateDistance"] and seconds <= active["plannedMovementTime"]


step_strategy = st.builds(
    lambda direction, travel, speed, wrong_unit: {
        "kind": "straight" if direction in ("forward", "reverse") else "turn",
        "direction": direction,
        ("distance" if direction in ("forward", "reverse") else "headingChange"): {
            "value": travel, "unit": "cm" if wrong_unit else ("mm" if direction in ("forward", "reverse") else "degrees")},
        "speed": {"value": speed, "unit": "mm/s"},
    },
    st.sampled_from(["forward", "reverse", "left", "right"]),
    # Mostly in range, so both outcomes are well covered; sometimes over, zero, or negative.
    st.one_of(st.floats(min_value=1, max_value=150), st.floats(min_value=1, max_value=150),
              st.floats(min_value=1, max_value=150), st.floats(min_value=150, max_value=1200),
              st.just(0.0), st.just(-10.0)),
    st.one_of(st.floats(min_value=50, max_value=150), st.floats(min_value=50, max_value=150),
              st.sampled_from([50.0, 150.0]), st.floats(min_value=40, max_value=160)),
    st.sampled_from([False] * 9 + [True]),  # now and then a wrong unit
)

MUTATIONS = ("none", "flip_byte", "drop_field", "add_field", "other_body", "other_key", "other_driver",
             "registry", "schema")


class Property4Test(unittest.TestCase):
    """Feature: bounded-movement-from-mates, Property 4: Approved command integrity and local enforcement fail closed."""

    @settings(max_examples=200, deadline=None, suppress_health_check=[HealthCheck.too_slow])
    @given(steps=st.lists(step_strategy, min_size=1, max_size=6),
           mutation=st.sampled_from(("none",) * 5 + MUTATIONS[1:]),
           tighter=st.booleans(),
           validated=st.booleans())
    def test_only_intact_matching_and_locally_valid_commands_pass(self, steps, mutation, tighter, validated):
        approved = with_setting("forwardDistance", 1000, with_setting("plannedMovementTime", 30))
        binding = dict(copy.deepcopy(BINDING), sequence={"steps": steps}, settings=approved)
        expect_ok = mutation == "none" and validated and reference_ok(approved, steps)
        if mutation == "drop_field":
            binding.pop("plan")
        elif mutation == "add_field":
            binding["poses"] = []
        elif mutation == "other_body":
            binding["providerId"] = binding["bodyId"] = "someone-else"
        elif mutation == "other_key":
            binding["validationKey"] = "d" * 64
        elif mutation == "other_driver":
            binding["driverRevision"] = "x"
        elif mutation == "registry":
            binding["registryRevision"] = "roomba-960-bm-v9"
        elif mutation == "schema":
            binding["commandSchemaVersion"] = 9
        text = bm.stable_json(binding)
        digest = hashlib.sha256(text.encode("utf-8")).hexdigest()
        if mutation == "flip_byte":
            text = text.replace("mm/s", "mm/S", 1)
        local_settings = with_setting("forwardDistance", 400, approved) if tighter else approved
        if tighter:
            expect_ok = expect_ok and reference_ok(local_settings, steps)
        local = local_state(local_settings)
        if not validated:
            local.validation_failures = ["a supervised movement check of this exact policy is needed"]

        verification = bm.verify_claim(claim_for(text=text, digest=digest), local)
        self.assertEqual(verification.ok, expect_ok, (mutation, verification.failures))
        if not expect_ok:
            self.assertTrue(verification.failures)
            self.assertEqual(verification.steps, [])
        if mutation == "flip_byte":
            self.assertEqual(verification.failures, ["the approved command does not match its digest"])
        if verification.ok:
            # Executed exactly as approved: every step, once, in order.
            self.assertEqual([s.position for s in verification.steps], list(range(1, len(steps) + 1)))
            self.assertEqual([s.direction for s in verification.steps], [s["direction"] for s in steps])


if __name__ == "__main__":
    unittest.main()
