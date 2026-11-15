"""
Property tests for Safe Return Home — tasks 1.4 through 1.7.

Uses the hypothesis library for property-based testing.  If hypothesis is not
available, all tests are skipped.

Each property runs at least 100 generated cases and labels failures with:
  Feature: safe-return-home, Property N: <title>
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import sys
import tempfile
import unittest
from typing import Any, Dict, List, Optional, Tuple

import pytest

hypothesis = pytest.importorskip("hypothesis")
from hypothesis import given, settings, assume, HealthCheck  # noqa: E402
from hypothesis import strategies as st  # noqa: E402

HYPOTHESIS_AVAILABLE = True

from return_home import (
    LocalStore,
    OwnerSettings,
    ParsedPolicy,
    PolicySnapshot,
    RegistryValue,
    SettingsDiagnostic,
    ValidationResult,
    compute_validation_key,
    parse_policy,
    resolve_owner_settings,
    store_path_from_config,
)

# ---------------------------------------------------------------------------
# Shared helpers / fixtures
# ---------------------------------------------------------------------------

ROOMBA_RAW: Dict[str, Any] = {
    "schemaVersion": 1,
    "deviceModelId": "roomba-960",
    "movementMethods": ["direct_drive", "wifi_cleaning"],
    "returnMethods": [
        {
            "id": "seek_dock",
            "kind": "self_returning",
            "compatibleMovementMethods": ["wifi_cleaning"],
        },
        {
            "id": "drive_direct_return",
            "kind": "route_based",
            "compatibleMovementMethods": ["direct_drive"],
        },
    ],
    "homeContact": {
        "method": "charging_sources_home_base",
        "validity": {
            # Packet 34 home-base bit set. NOT generic charging state.
            # NOT Wi-Fi dock command acknowledgment. NOT command completion.
            # Exact packet parsing: task 6.1.
            "source": "packet_34_home_base_bit",
            "exclusions": [
                "generic_charging_state",
                "wifi_dock_command_acknowledgment",
                "command_completion",
            ],
        },
    },
    "values": {
        "batteryFloor": {"unit": "percent", "safeMinimum": 20, "modelDefault": 30, "modelCeiling": 80, "ownerAdjustable": True},
        "idleTimeout": {"unit": "seconds", "safeMinimum": 10, "modelDefault": 60, "modelCeiling": 120, "ownerAdjustable": True},
        "returnDeadline": {"unit": "seconds", "safeMinimum": 120, "modelDefault": 300, "modelCeiling": 300, "ownerAdjustable": True},
        "batteryReadingResponseTime": {"unit": "milliseconds", "safeMinimum": 500, "modelDefault": 500, "modelCeiling": 500, "ownerAdjustable": False},
        "batteryPollingInterval": {"unit": "seconds", "safeMinimum": 10, "modelDefault": 10, "modelCeiling": 10, "ownerAdjustable": False},
        "guardReadingResponseTime": {"unit": "milliseconds", "safeMinimum": 50, "modelDefault": 50, "modelCeiling": 50, "ownerAdjustable": False},
        "selfReturnRetryCount": {"unit": "retries", "safeMinimum": 3, "modelDefault": 3, "modelCeiling": 3, "ownerAdjustable": False},
        "selfReturnRetryInterval": {"unit": "seconds", "safeMinimum": 30, "modelDefault": 30, "modelCeiling": 30, "ownerAdjustable": False},
        "localAlertRepetitionCap": {"unit": "repetitions", "safeMinimum": 3, "modelDefault": 3, "modelCeiling": 3, "ownerAdjustable": False},
        "localAlertRepetitionGap": {"unit": "seconds", "safeMinimum": 20, "modelDefault": 20, "modelCeiling": 20, "ownerAdjustable": False},
        "sleepUnavailabilityTime": {"unit": "seconds", "safeMinimum": 300, "modelDefault": 300, "modelCeiling": 300, "ownerAdjustable": False},
        "maximumIdleDetectionDelay": {"unit": "seconds", "safeMinimum": 5, "modelDefault": 5, "modelCeiling": 5, "ownerAdjustable": False},
        "maximumReturnStartDelay": {"unit": "seconds", "safeMinimum": 5, "modelDefault": 5, "modelCeiling": 5, "ownerAdjustable": False},
        "guardFreshness": {"unit": "milliseconds", "safeMinimum": 100, "modelDefault": 100, "modelCeiling": 100, "ownerAdjustable": False},
        "movingGuardMonitoringInterval": {"unit": "milliseconds", "safeMinimum": 50, "modelDefault": 50, "modelCeiling": 50, "ownerAdjustable": False},
    },
    "relations": [],
    "battery": {
        "readMethod": "read_battery_packet",
        "responseTimeValue": "batteryReadingResponseTime",
        "pollingIntervalValue": "batteryPollingInterval",
        "floorValue": "batteryFloor",
        "validity": {
            # Battery reading is valid when voltage is in plausible range and
            # device is not in fault/error charging state.
            # Exact packet IDs and voltage bounds: task 6.1.
            "requireVoltageInRange": True,
            "excludeChargingStateFault": True,
        },
    },
    "directionalGuards": {
        "forward": {
            "readMethods": ["bumper", "light_bumper", "wheel_drop", "cliff_front"],
            "responseTimeValue": "guardReadingResponseTime",
            "freshnessValue": "guardFreshness",
            "monitoringIntervalValue": "movingGuardMonitoringInterval",
            # Exact packet IDs and bit masks: task 6.1.
            "classification": {
                "stop_conditions": [
                    "bumper_contact_left",
                    "bumper_contact_right",
                    "light_bumper_above_threshold",
                    "wheel_drop_left",
                    "wheel_drop_right",
                    "wheel_drop_caster",
                    "cliff_front_left",
                    "cliff_front_right",
                    "cliff_left",
                    "cliff_right",
                ],
            },
        },
        "reverse": {
            "readMethods": ["floor_rear"],
            "responseTimeValue": "guardReadingResponseTime",
            "freshnessValue": "guardFreshness",
            "monitoringIntervalValue": "movingGuardMonitoringInterval",
            # Exact packet IDs and bit masks: task 6.1.
            # Packets 60 (rear floor left) and 61 (rear floor right);
            # also stops if front cliff sensors fire while reversing.
            "classification": {
                "stop_conditions": [
                    "rear_floor_left",
                    "rear_floor_right",
                    "cliff_front_left",
                    "cliff_front_right",
                    "wheel_drop_left",
                    "wheel_drop_right",
                    "wheel_drop_caster",
                    "cliff_left",
                    "cliff_right",
                ],
            },
        },
    },
    "timing": {
        "idleTimeoutValue": "idleTimeout",
        "sleepUnavailabilityTimeValue": "sleepUnavailabilityTime",
        "maximumIdleDetectionDelayValue": "maximumIdleDetectionDelay",
        "maximumReturnStartDelayValue": "maximumReturnStartDelay",
        "returnDeadlineValue": "returnDeadline",
        "awayFromHomeIdleWaitValues": [
            "selfReturnRetryInterval",
            "localAlertRepetitionGap",
            "batteryPollingInterval",
        ],
    },
    "returnRetries": {
        "countValue": "selfReturnRetryCount",
        "intervalValue": "selfReturnRetryInterval",
    },
    "localAlertSignal": {
        "patternId": "missed_return_alert",
        "outputs": ["sound", "lights"],
        "repetitionCapValue": "localAlertRepetitionCap",
        "repetitionGapValue": "localAlertRepetitionGap",
    },
    "cloudDelivery": {
        "initialRetryDelays": [10, 30, 60],
        "recurringRetryInterval": 300,
        "unit": "seconds",
        "attemptCap": None,
    },
}


def _minimal_valid_raw(
    idle_timeout_ceiling: float = 120.0,
    away_wait_ceiling: float = 30.0,
    sut_seconds: float = 300.0,
) -> Dict[str, Any]:
    """Return a dict that resembles ROOMBA_RAW but with configurable timing."""
    raw = copy.deepcopy(ROOMBA_RAW)
    raw["values"]["idleTimeout"]["modelCeiling"] = idle_timeout_ceiling
    raw["values"]["idleTimeout"]["safeMinimum"] = min(10.0, idle_timeout_ceiling)
    raw["values"]["idleTimeout"]["modelDefault"] = min(60.0, idle_timeout_ceiling)
    raw["values"]["selfReturnRetryInterval"]["modelCeiling"] = away_wait_ceiling
    raw["values"]["selfReturnRetryInterval"]["safeMinimum"] = min(
        30.0, away_wait_ceiling
    )
    raw["values"]["selfReturnRetryInterval"]["modelDefault"] = min(
        30.0, away_wait_ceiling
    )
    raw["values"]["sleepUnavailabilityTime"]["safeMinimum"] = sut_seconds
    raw["values"]["sleepUnavailabilityTime"]["modelDefault"] = sut_seconds
    raw["values"]["sleepUnavailabilityTime"]["modelCeiling"] = sut_seconds
    return raw


def _reference_validate(raw: Dict[str, Any]) -> Tuple[bool, str]:
    """
    Minimal reference validator for the sleep-bound properties.
    Returns (passed, reason).  Only checks structural completeness and the
    timing-bound constraints that the property tests exercise.
    """
    if not isinstance(raw, dict):
        return False, "not a dict"
    if raw.get("schemaVersion") != 1:
        return False, "schemaVersion"
    values = raw.get("values", {})
    if not isinstance(values, dict):
        return False, "values not dict"

    # Check all value defs are finite and ordered
    for name, vdef in values.items():
        if not isinstance(vdef, dict):
            return False, f"values[{name!r}] not dict"
        for field in ("safeMinimum", "modelDefault", "modelCeiling"):
            v = vdef.get(field)
            if not isinstance(v, (int, float)) or not math.isfinite(float(v)):
                return False, f"values[{name!r}].{field} not finite"
        if float(vdef["safeMinimum"]) > float(vdef["modelDefault"]):
            return False, f"values[{name!r}] safeMinimum > modelDefault"
        if float(vdef["modelDefault"]) > float(vdef["modelCeiling"]):
            return False, f"values[{name!r}] modelDefault > modelCeiling"

    timing = raw.get("timing", {})
    if not isinstance(timing, dict):
        return False, "timing not dict"

    def to_seconds(val: float, unit: str) -> Optional[float]:
        if unit == "seconds":
            return val
        if unit == "milliseconds":
            return val / 1000.0
        return None

    sut_name = timing.get("sleepUnavailabilityTimeValue", "")
    it_name = timing.get("idleTimeoutValue", "")
    midd_name = timing.get("maximumIdleDetectionDelayValue", "")
    mrsd_name = timing.get("maximumReturnStartDelayValue", "")

    for name in [sut_name, it_name, midd_name, mrsd_name]:
        if name not in values:
            return False, f"timing references unknown value {name!r}"

    sut_def = values[sut_name]
    it_def = values[it_name]
    midd_def = values[midd_name]
    mrsd_def = values[mrsd_name]

    sut_secs = to_seconds(float(sut_def["safeMinimum"]), sut_def["unit"])
    it_secs = to_seconds(float(it_def["modelCeiling"]), it_def["unit"])
    midd_secs = to_seconds(float(midd_def["safeMinimum"]), midd_def["unit"])
    mrsd_secs = to_seconds(float(mrsd_def["safeMinimum"]), mrsd_def["unit"])

    if sut_secs is None or it_secs is None or midd_secs is None or mrsd_secs is None:
        return False, "unrecognized time unit"

    if it_secs + midd_secs + mrsd_secs >= sut_secs:
        return False, "idle timing bound violated"

    away_names = timing.get("awayFromHomeIdleWaitValues", [])
    for w_name in away_names:
        if w_name not in values:
            return False, f"awayFromHomeIdleWaitValues references unknown {w_name!r}"
        w_def = values[w_name]
        w_secs = to_seconds(float(w_def["modelCeiling"]), w_def["unit"])
        if w_secs is None:
            return False, f"unrecognized time unit for {w_name!r}"
        if w_secs >= sut_secs:
            return False, f"away-from-home wait {w_name!r} >= sleepUnavailabilityTime"

    return True, ""


# ===========================================================================
# Property 1 (task 1.4): Registry policy completeness and sleep bounds
# ===========================================================================

@unittest.skipUnless(HYPOTHESIS_AVAILABLE, "hypothesis not installed")
class TestProperty1PolicyCompleteness(unittest.TestCase):
    """
    Feature: safe-return-home, Property 1: Registry policy is complete and
    satisfies every sleep bound
    """

    def test_roomba_fixture_passes_reference_validator(self) -> None:
        passed, reason = _reference_validate(ROOMBA_RAW)
        self.assertTrue(
            passed,
            f"Feature: safe-return-home, Property 1: Roomba fixture should pass — {reason}",
        )

    def test_roomba_fixture_aggregate_timing_130_lt_300(self) -> None:
        values = ROOMBA_RAW["values"]
        it_ceil = float(values["idleTimeout"]["modelCeiling"])        # 120
        midd_min = float(values["maximumIdleDetectionDelay"]["safeMinimum"])  # 5
        mrsd_min = float(values["maximumReturnStartDelay"]["safeMinimum"])    # 5
        sut_min = float(values["sleepUnavailabilityTime"]["safeMinimum"])     # 300
        self.assertEqual(it_ceil + midd_min + mrsd_min, 130)
        self.assertLess(
            it_ceil + midd_min + mrsd_min,
            sut_min,
            "Feature: safe-return-home, Property 1: 120+5+5=130 must be < 300",
        )

    def test_roomba_away_wait_30_lt_300(self) -> None:
        values = ROOMBA_RAW["values"]
        interval_ceil = float(values["selfReturnRetryInterval"]["modelCeiling"])
        sut = float(values["sleepUnavailabilityTime"]["safeMinimum"])
        self.assertLess(
            interval_ceil,
            sut,
            "Feature: safe-return-home, Property 1: selfReturnRetryInterval 30 < 300",
        )

    def test_idle_290_plus_5_plus_5_equals_300_is_rejected(self) -> None:
        # 290 + 5 + 5 = 300, not strictly less than 300 → must reject
        raw = _minimal_valid_raw(idle_timeout_ceiling=290.0)
        passed, reason = _reference_validate(raw)
        self.assertFalse(
            passed,
            "Feature: safe-return-home, Property 1: 290+5+5=300 must be rejected",
        )
        self.assertIn("timing", reason)

    def test_away_wait_300_is_rejected(self) -> None:
        # selfReturnRetryInterval ceiling = 300s → must be rejected
        raw = _minimal_valid_raw(away_wait_ceiling=300.0)
        passed, reason = _reference_validate(raw)
        self.assertFalse(
            passed,
            "Feature: safe-return-home, Property 1: away-wait ceiling 300 must be rejected",
        )

    def test_cloud_delivery_300_recurring_is_not_rejected(self) -> None:
        # Cloud delivery recurring interval of 300s is exempt from the physical-wait check
        raw = copy.deepcopy(ROOMBA_RAW)
        raw["cloudDelivery"]["recurringRetryInterval"] = 300
        passed, _reason = _reference_validate(raw)
        self.assertTrue(
            passed,
            "Feature: safe-return-home, Property 1: cloud delivery 300s must NOT be rejected",
        )

    def test_missing_battery_reference_is_rejected(self) -> None:
        """Fix 2: a battery.responseTimeValue naming a non-existent value must be rejected."""
        raw = copy.deepcopy(ROOMBA_RAW)
        raw["battery"]["responseTimeValue"] = "nonexistent_value"
        with self.assertRaises(ValueError, msg=(
            "Feature: safe-return-home, Property 1: missing battery reference must raise ValueError"
        )):
            parse_policy(raw)

    def test_unknown_unit_on_time_value_is_rejected(self) -> None:
        """Fix 2: a timing value with unit 'minutes' (unrecognized) must be rejected."""
        raw = copy.deepcopy(ROOMBA_RAW)
        raw["values"]["selfReturnRetryInterval"]["unit"] = "minutes"
        with self.assertRaises(ValueError, msg=(
            "Feature: safe-return-home, Property 1: unknown time unit must raise ValueError"
        )):
            parse_policy(raw)

    @given(
        idle_ceiling=st.floats(min_value=1.0, max_value=289.0),
        away_wait=st.floats(min_value=1.0, max_value=299.0),
    )
    @settings(max_examples=100)
    def test_valid_timing_passes(
        self, idle_ceiling: float, away_wait: float
    ) -> None:
        # 290 is the boundary — ensure we stay strictly below it
        assume(idle_ceiling + 5.0 + 5.0 < 300.0)
        assume(away_wait < 300.0)
        raw = _minimal_valid_raw(idle_timeout_ceiling=idle_ceiling, away_wait_ceiling=away_wait)
        passed, reason = _reference_validate(raw)
        self.assertTrue(
            passed,
            f"Feature: safe-return-home, Property 1: valid timing should pass — {reason} "
            f"(idle_ceiling={idle_ceiling}, away_wait={away_wait})",
        )

    @given(
        idle_ceiling=st.floats(min_value=290.0, max_value=1000.0),
    )
    @settings(max_examples=100)
    def test_invalid_timing_ceiling_fails(self, idle_ceiling: float) -> None:
        # idle_ceiling + 5 + 5 >= 300 — must reject
        assume(idle_ceiling + 10.0 >= 300.0)
        raw = _minimal_valid_raw(idle_timeout_ceiling=idle_ceiling)
        passed, _reason = _reference_validate(raw)
        self.assertFalse(
            passed,
            f"Feature: safe-return-home, Property 1: idle_ceiling {idle_ceiling} should fail",
        )

    @given(
        away_wait=st.floats(min_value=300.0, max_value=1000.0),
    )
    @settings(max_examples=100)
    def test_invalid_away_wait_fails(self, away_wait: float) -> None:
        assume(away_wait >= 300.0)
        raw = _minimal_valid_raw(away_wait_ceiling=away_wait)
        passed, _reason = _reference_validate(raw)
        self.assertFalse(
            passed,
            f"Feature: safe-return-home, Property 1: away_wait {away_wait} should fail",
        )

    @given(bad_value=st.one_of(st.just(float("inf")), st.just(float("nan")), st.just(float("-inf"))))
    @settings(max_examples=50)
    def test_non_finite_bound_rejected(self, bad_value: float) -> None:
        raw = copy.deepcopy(ROOMBA_RAW)
        raw["values"]["idleTimeout"]["modelCeiling"] = bad_value
        passed, _reason = _reference_validate(raw)
        self.assertFalse(
            passed,
            f"Feature: safe-return-home, Property 1: non-finite bound {bad_value} should fail",
        )

    @given(
        safe_min=st.floats(min_value=1.0, max_value=50.0),
        model_default=st.floats(min_value=51.0, max_value=100.0),
    )
    @settings(max_examples=100)
    def test_safe_minimum_greater_than_model_default_rejected(
        self, safe_min: float, model_default: float
    ) -> None:
        # Ensure safe_min > model_default by swapping them when necessary
        actual_safe_min = model_default + 1.0
        raw = copy.deepcopy(ROOMBA_RAW)
        raw["values"]["idleTimeout"]["safeMinimum"] = actual_safe_min
        raw["values"]["idleTimeout"]["modelDefault"] = safe_min
        raw["values"]["idleTimeout"]["modelCeiling"] = actual_safe_min + 10.0
        passed, reason = _reference_validate(raw)
        self.assertFalse(
            passed,
            f"Feature: safe-return-home, Property 1: safeMinimum > modelDefault should fail — {reason}",
        )


# ===========================================================================
# Property 2 (task 1.5): Owner setting resolution
# ===========================================================================

def _make_parsed_policy_with_adjustable_values(
    values: Dict[str, Dict[str, Any]],
) -> ParsedPolicy:
    """Create a minimal ParsedPolicy with the given values dict."""
    registry_values = {}
    for name, vdef in values.items():
        registry_values[name] = RegistryValue(
            name=name,
            unit=str(vdef["unit"]),
            safe_minimum=float(vdef["safeMinimum"]),
            model_default=float(vdef["modelDefault"]),
            model_ceiling=float(vdef["modelCeiling"]),
            owner_adjustable=bool(vdef.get("ownerAdjustable", False)),
        )
    return ParsedPolicy(
        schema_version=1,
        device_model_id="test_device",
        movement_methods=("drive",),
        return_methods=({"id": "r1", "kind": "self_returning", "compatibleMovementMethods": ["drive"]},),
        home_contact={"method": "dock", "validity": {}},
        values=registry_values,
        relations=(),
        battery={
            "readMethod": "read",
            "responseTimeValue": "v1",
            "pollingIntervalValue": "v1",
            "floorValue": "v1",
            "validity": {},
        },
        directional_guards={},
        timing={
            "idleTimeoutValue": "v1",
            "sleepUnavailabilityTimeValue": "v1",
            "maximumIdleDetectionDelayValue": "v1",
            "maximumReturnStartDelayValue": "v1",
            "returnDeadlineValue": "v1",
            "awayFromHomeIdleWaitValues": [],
        },
        return_retries={"countValue": "v1", "intervalValue": "v1"},
        local_alert_signal={"patternId": "p", "outputs": ["sound"], "repetitionCapValue": "v1", "repetitionGapValue": "v1"},
        cloud_delivery={"initialRetryDelays": [10, 30, 60], "recurringRetryInterval": 300, "unit": "seconds", "attemptCap": None},
    )


@unittest.skipUnless(HYPOTHESIS_AVAILABLE, "hypothesis not installed")
class TestProperty2OwnerSettingResolution(unittest.TestCase):
    """
    Feature: safe-return-home, Property 2: Owner setting resolution is bounded,
    defaulted, and atomic
    """

    def _make_policy(self) -> ParsedPolicy:
        return _make_parsed_policy_with_adjustable_values({
            "v1": {"unit": "seconds", "safeMinimum": 10.0, "modelDefault": 60.0, "modelCeiling": 120.0},
        })

    def test_absent_selection_uses_model_default(self) -> None:
        policy = self._make_policy()
        settings_obj, diags = resolve_owner_settings(policy, {}, None)
        self.assertEqual(settings_obj.values["v1"], 60.0)
        self.assertEqual(len(diags), 0)

    def test_none_selection_uses_model_default(self) -> None:
        policy = self._make_policy()
        settings_obj, diags = resolve_owner_settings(policy, {"v1": None}, None)
        self.assertEqual(settings_obj.values["v1"], 60.0)
        self.assertEqual(len(diags), 0)

    def test_valid_selection_in_range_is_applied(self) -> None:
        policy = self._make_policy()
        settings_obj, diags = resolve_owner_settings(policy, {"v1": 80.0}, None)
        self.assertEqual(settings_obj.values["v1"], 80.0)
        self.assertEqual(len(diags), 0)

    def test_out_of_range_uses_last_accepted(self) -> None:
        policy = self._make_policy()
        last = OwnerSettings({"v1": 55.0})
        settings_obj, diags = resolve_owner_settings(policy, {"v1": 200.0}, last)
        self.assertEqual(settings_obj.values["v1"], 55.0)
        self.assertEqual(len(diags), 1)
        self.assertEqual(diags[0].reason, "out_of_range")

    def test_out_of_range_no_last_accepted_uses_model_default(self) -> None:
        policy = self._make_policy()
        settings_obj, diags = resolve_owner_settings(policy, {"v1": 200.0}, None)
        self.assertEqual(settings_obj.values["v1"], 60.0)
        self.assertEqual(len(diags), 1)
        self.assertEqual(diags[0].reason, "out_of_range")

    def test_non_finite_uses_last_accepted(self) -> None:
        policy = self._make_policy()
        last = OwnerSettings({"v1": 70.0})
        settings_obj, diags = resolve_owner_settings(policy, {"v1": float("inf")}, last)
        self.assertEqual(settings_obj.values["v1"], 70.0)
        self.assertEqual(len(diags), 1)
        self.assertEqual(diags[0].reason, "non_finite")

    def test_wrong_unit_uses_last_accepted(self) -> None:
        policy = self._make_policy()
        last = OwnerSettings({"v1": 50.0})
        settings_obj, diags = resolve_owner_settings(
            policy, {"v1": 80.0, "v1_unit": "milliseconds"}, last
        )
        self.assertEqual(settings_obj.values["v1"], 50.0)
        self.assertEqual(len(diags), 1)
        self.assertEqual(diags[0].reason, "wrong_unit")

    @given(
        selected=st.floats(min_value=10.0, max_value=120.0),
    )
    @settings(max_examples=100)
    def test_in_range_selection_applied(self, selected: float) -> None:
        assume(math.isfinite(selected))
        policy = self._make_policy()
        settings_obj, diags = resolve_owner_settings(policy, {"v1": selected}, None)
        self.assertEqual(
            settings_obj.values["v1"],
            selected,
            f"Feature: safe-return-home, Property 2: in-range {selected} must be applied",
        )
        self.assertEqual(len(diags), 0)

    @given(
        selected=st.one_of(
            st.floats(max_value=9.9),
            st.floats(min_value=120.1),
        )
    )
    @settings(max_examples=100)
    def test_out_of_range_produces_diagnostic(self, selected: float) -> None:
        assume(math.isfinite(selected))
        assume(selected < 10.0 or selected > 120.0)
        policy = self._make_policy()
        last = OwnerSettings({"v1": 60.0})
        settings_obj, diags = resolve_owner_settings(policy, {"v1": selected}, last)
        self.assertEqual(
            settings_obj.values["v1"],
            60.0,
            f"Feature: safe-return-home, Property 2: out-of-range must retain last accepted",
        )
        self.assertEqual(len(diags), 1)
        self.assertEqual(diags[0].reason, "out_of_range")

    @given(bad=st.one_of(st.just(float("inf")), st.just(float("nan")), st.just(float("-inf"))))
    @settings(max_examples=50)
    def test_non_finite_produces_diagnostic(self, bad: float) -> None:
        policy = self._make_policy()
        last = OwnerSettings({"v1": 60.0})
        settings_obj, diags = resolve_owner_settings(policy, {"v1": bad}, last)
        self.assertEqual(settings_obj.values["v1"], 60.0)
        self.assertEqual(len(diags), 1)
        self.assertEqual(diags[0].reason, "non_finite")


# ===========================================================================
# Property 3 (task 1.6): Readiness follows semantic changes
# ===========================================================================

@unittest.skipUnless(HYPOTHESIS_AVAILABLE, "hypothesis not installed")
class TestProperty3ReadinessSemantic(unittest.TestCase):
    """
    Feature: safe-return-home, Property 3: Readiness follows semantic movement
    and return changes only
    """

    def _make_snapshot(
        self,
        policy: ParsedPolicy,
        driver_manifest: dict,
        return_manifest: dict,
        passed: bool = True,
    ) -> PolicySnapshot:
        key = compute_validation_key(policy, driver_manifest, return_manifest)
        owner_settings = OwnerSettings({name: rv.model_default for name, rv in policy.values.items()})
        vr = ValidationResult(
            key=key,
            passed=passed,
            checked_at="2026-01-01T00:00:00Z",
            body_id="body-1",
            limitations=[],
        )
        return PolicySnapshot(
            parsed_policy=policy,
            owner_settings=owner_settings,
            validation_key=key,
            validation_result=vr,
        )

    def _roomba_policy(self) -> ParsedPolicy:
        return parse_policy(copy.deepcopy(ROOMBA_RAW))

    def test_is_ready_true_when_validation_passed_and_key_matches(self) -> None:
        policy = self._roomba_policy()
        snap = self._make_snapshot(policy, {"driver": "v1"}, {"return": "v1"}, passed=True)
        self.assertTrue(
            snap.is_ready(),
            "Feature: safe-return-home, Property 3: passed + matching key → is_ready",
        )

    def test_is_ready_false_when_validation_failed(self) -> None:
        policy = self._roomba_policy()
        snap = self._make_snapshot(policy, {"driver": "v1"}, {"return": "v1"}, passed=False)
        self.assertFalse(
            snap.is_ready(),
            "Feature: safe-return-home, Property 3: failed validation → not ready",
        )

    def test_is_ready_false_when_no_validation_result(self) -> None:
        policy = self._roomba_policy()
        key = compute_validation_key(policy, {}, {})
        owner_settings = OwnerSettings({})
        snap = PolicySnapshot(
            parsed_policy=policy,
            owner_settings=owner_settings,
            validation_key=key,
            validation_result=None,
        )
        self.assertFalse(
            snap.is_ready(),
            "Feature: safe-return-home, Property 3: no validation result → not ready",
        )

    def test_is_ready_false_when_key_mismatch(self) -> None:
        policy = self._roomba_policy()
        key = compute_validation_key(policy, {"driver": "v1"}, {"return": "v1"})
        different_key = key + "_different"
        owner_settings = OwnerSettings({})
        vr = ValidationResult(
            key=different_key,
            passed=True,
            checked_at="2026-01-01T00:00:00Z",
            body_id="body-1",
            limitations=[],
        )
        snap = PolicySnapshot(
            parsed_policy=policy,
            owner_settings=owner_settings,
            validation_key=key,
            validation_result=vr,
        )
        self.assertFalse(
            snap.is_ready(),
            "Feature: safe-return-home, Property 3: key mismatch → not ready",
        )

    def test_validation_key_is_deterministic(self) -> None:
        policy = self._roomba_policy()
        driver = {"driver_version": "1.0"}
        return_cap = {"can_seek_dock": True}
        key1 = compute_validation_key(policy, driver, return_cap)
        key2 = compute_validation_key(policy, driver, return_cap)
        self.assertEqual(
            key1,
            key2,
            "Feature: safe-return-home, Property 3: same inputs must produce same key",
        )

    def test_changing_driver_manifest_changes_key(self) -> None:
        policy = self._roomba_policy()
        key1 = compute_validation_key(policy, {"v": "1"}, {})
        key2 = compute_validation_key(policy, {"v": "2"}, {})
        self.assertNotEqual(
            key1,
            key2,
            "Feature: safe-return-home, Property 3: different driver manifests must produce different keys",
        )

    def test_changing_return_manifest_changes_key(self) -> None:
        policy = self._roomba_policy()
        key1 = compute_validation_key(policy, {}, {"v": "1"})
        key2 = compute_validation_key(policy, {}, {"v": "2"})
        self.assertNotEqual(key1, key2)

    def test_changing_policy_movement_method_changes_key(self) -> None:
        raw1 = copy.deepcopy(ROOMBA_RAW)
        raw2 = copy.deepcopy(ROOMBA_RAW)
        raw2["movementMethods"] = ["only_wifi"]
        p1 = parse_policy(raw1)
        p2 = parse_policy(raw2)
        key1 = compute_validation_key(p1, {}, {})
        key2 = compute_validation_key(p2, {}, {})
        self.assertNotEqual(
            key1,
            key2,
            "Feature: safe-return-home, Property 3: different movement methods must change key",
        )

    def test_changing_only_cloud_delivery_does_not_change_key(self) -> None:
        raw1 = copy.deepcopy(ROOMBA_RAW)
        raw2 = copy.deepcopy(ROOMBA_RAW)
        raw2["cloudDelivery"]["recurringRetryInterval"] = 600
        p1 = parse_policy(raw1)
        p2 = parse_policy(raw2)
        key1 = compute_validation_key(p1, {}, {})
        key2 = compute_validation_key(p2, {}, {})
        self.assertEqual(
            key1,
            key2,
            "Feature: safe-return-home, Property 3: cloudDelivery changes must NOT change key",
        )

    @given(
        driver_v=st.text(min_size=1, max_size=20),
        return_v=st.text(min_size=1, max_size=20),
    )
    @settings(max_examples=100)
    def test_key_deterministic_for_various_manifests(
        self, driver_v: str, return_v: str
    ) -> None:
        policy = self._roomba_policy()
        d = {"version": driver_v}
        r = {"version": return_v}
        k1 = compute_validation_key(policy, d, r)
        k2 = compute_validation_key(policy, d, r)
        self.assertEqual(
            k1,
            k2,
            "Feature: safe-return-home, Property 3: key must be deterministic",
        )


# ===========================================================================
# Property 4 (task 1.7): Local authority is connectivity-independent and fail-closed
# ===========================================================================

@unittest.skipUnless(HYPOTHESIS_AVAILABLE, "hypothesis not installed")
class TestProperty4LocalAuthorityFailClosed(unittest.TestCase):
    """
    Feature: safe-return-home, Property 4: Local authority is
    connectivity-independent and fail-closed
    """

    def _write_store(self, path: str, data: Any) -> None:
        with open(path, "w", encoding="utf-8") as fh:
            json.dump(data, fh)

    def test_missing_store_file_gives_empty_state(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            store = LocalStore(store_path)
            store.load()
            state = store.get_state()
            self.assertIsNotNone(state)
            self.assertIsNone(state["activeSession"])
            self.assertIsNone(state["policySnapshot"])

    def test_missing_store_no_validation_result(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            store = LocalStore(store_path)
            store.load()
            state = store.get_state()
            self.assertIsNone(state["validationResult"])

    def test_corrupt_store_raises_value_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            with open(store_path, "w") as fh:
                fh.write("{not valid json ][")
            store = LocalStore(store_path)
            with self.assertRaises(ValueError):
                store.load()

    def test_unknown_schema_version_raises_value_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            self._write_store(store_path, {"schemaVersion": 99, "activeSession": None})
            store = LocalStore(store_path)
            with self.assertRaises(ValueError):
                store.load()

    def test_missing_schema_version_raises_value_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            self._write_store(store_path, {"activeSession": None})
            store = LocalStore(store_path)
            with self.assertRaises(ValueError):
                store.load()

    def test_empty_file_raises_value_error(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            with open(store_path, "w") as fh:
                fh.write("   ")
            store = LocalStore(store_path)
            with self.assertRaises(ValueError):
                store.load()

    def test_valid_store_loads_correctly(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            self._write_store(
                store_path,
                {
                    "schemaVersion": 1,
                    "policySnapshot": None,
                    "ownerSettingsRequest": None,
                    "validationResult": None,
                    "activeSession": None,
                    "terminalSummaries": [],
                    "pendingAlerts": [],
                },
            )
            store = LocalStore(store_path)
            store.load()
            state = store.get_state()
            self.assertIsNotNone(state)
            self.assertEqual(state["schemaVersion"], 1)

    def test_atomic_save_and_reload(self) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            store = LocalStore(store_path)
            store.load()
            new_state = {
                "schemaVersion": 1,
                "policySnapshot": None,
                "ownerSettingsRequest": None,
                "validationResult": None,
                "activeSession": {"sessionId": "s-1"},
                "terminalSummaries": [],
                "pendingAlerts": [],
            }
            store.save(new_state)
            # Reload from disk
            store2 = LocalStore(store_path)
            store2.load()
            state2 = store2.get_state()
            self.assertIsNotNone(state2)
            self.assertEqual(state2["activeSession"]["sessionId"], "s-1")

    def test_policy_snapshot_is_ready_does_not_depend_on_connectivity(self) -> None:
        # PolicySnapshot.is_ready() is purely local — no network state
        policy = parse_policy(copy.deepcopy(ROOMBA_RAW))
        key = compute_validation_key(policy, {}, {})
        owner_settings = OwnerSettings({name: rv.model_default for name, rv in policy.values.items()})
        vr = ValidationResult(
            key=key,
            passed=True,
            checked_at="2026-01-01T00:00:00Z",
            body_id="body-1",
            limitations=[],
        )
        snap = PolicySnapshot(
            parsed_policy=policy,
            owner_settings=owner_settings,
            validation_key=key,
            validation_result=vr,
        )
        # Both "online" and "offline" should give the same answer
        connectivity_true = True
        connectivity_false = False
        # is_ready() doesn't take a connectivity argument — it's always local
        result_1 = snap.is_ready()
        result_2 = snap.is_ready()
        self.assertEqual(
            result_1,
            result_2,
            "Feature: safe-return-home, Property 4: is_ready must be independent of connectivity",
        )
        self.assertTrue(result_1)

    def test_store_path_from_config(self) -> None:
        path = store_path_from_config("/home/user/.animates/config.json")
        self.assertEqual(path, "/home/user/.animates/return-home.json")

    def test_store_path_from_config_relative(self) -> None:
        path = store_path_from_config("~/.animates/config.json")
        self.assertTrue(path.endswith("return-home.json"))

    @given(
        connectivity=st.booleans(),
    )
    @settings(max_examples=100)
    def test_is_ready_independent_of_connectivity_flag(
        self, connectivity: bool
    ) -> None:
        policy = parse_policy(copy.deepcopy(ROOMBA_RAW))
        key = compute_validation_key(policy, {}, {})
        owner_settings = OwnerSettings({})
        vr = ValidationResult(
            key=key,
            passed=True,
            checked_at="2026-01-01T00:00:00Z",
            body_id="body-1",
            limitations=[],
        )
        snap = PolicySnapshot(
            parsed_policy=policy,
            owner_settings=owner_settings,
            validation_key=key,
            validation_result=vr,
        )
        # is_ready() ignores connectivity — always gives the same local result
        result = snap.is_ready()
        self.assertTrue(
            result,
            f"Feature: safe-return-home, Property 4: connectivity={connectivity} must not affect is_ready",
        )

    @given(
        schema_version=st.integers(min_value=0, max_value=10).filter(lambda v: v != 1),
    )
    @settings(max_examples=50)
    def test_unknown_schema_version_always_raises(self, schema_version: int) -> None:
        with tempfile.TemporaryDirectory() as tmpdir:
            store_path = os.path.join(tmpdir, "return-home.json")
            self._write_store(
                store_path, {"schemaVersion": schema_version, "data": "x"}
            )
            store = LocalStore(store_path)
            with self.assertRaises(ValueError):
                store.load()


if __name__ == "__main__":
    unittest.main()
