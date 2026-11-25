"""
return_home.py — Safe Return Home: policy parsing, owner-setting resolution,
semantic validation key, atomic local store, safety-state data models, and the
one ReturnSupervisor that governs every Agent-Initiated Movement.

Python 3.7-compatible.  Standard library only.
"""
from __future__ import annotations

import copy
import datetime
import hashlib
import json
import math
import os
import tempfile
import threading
import time
import uuid
from typing import Any, Callable, Dict, List, Optional, Tuple

from device_driver import (
    EFFECT_PROPULSION,
    EFFECT_STOP,
    PURPOSE_MOVEMENT,
    PURPOSE_RETURN,
    ROUTE_LINEAR_UNIT,
    ROUTE_TURN_UNIT,
    DeviceDriver,
    stop_effect,
    unavailable,
    validate_effect,
)

# ===========================================================================
# Section 1: Immutable value objects for parsed registry policy
# ===========================================================================


class RegistryValue:
    """Parsed, immutable registry value definition."""

    __slots__ = ("name", "unit", "safe_minimum", "model_default", "model_ceiling", "owner_adjustable")

    def __init__(
        self,
        name: str,
        unit: str,
        safe_minimum: float,
        model_default: float,
        model_ceiling: float,
        owner_adjustable: bool = False,
    ) -> None:
        object.__setattr__(self, "name", name)
        object.__setattr__(self, "unit", unit)
        object.__setattr__(self, "safe_minimum", safe_minimum)
        object.__setattr__(self, "model_default", model_default)
        object.__setattr__(self, "model_ceiling", model_ceiling)
        object.__setattr__(self, "owner_adjustable", owner_adjustable)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("RegistryValue is immutable")

    def __repr__(self) -> str:
        return (
            f"RegistryValue(name={self.name!r}, unit={self.unit!r}, "
            f"safe_minimum={self.safe_minimum}, model_default={self.model_default}, "
            f"model_ceiling={self.model_ceiling}, owner_adjustable={self.owner_adjustable})"
        )


class ParsedPolicy:
    """Immutable parsed snapshot of a MovementReturnPolicy."""

    __slots__ = (
        "schema_version",
        "device_model_id",
        "movement_methods",
        "return_methods",
        "home_contact",
        "values",
        "relations",
        "battery",
        "directional_guards",
        "timing",
        "return_retries",
        "local_alert_signal",
        "cloud_delivery",
    )

    def __init__(
        self,
        schema_version: int,
        device_model_id: str,
        movement_methods: Tuple[str, ...],
        return_methods: Tuple[Dict[str, Any], ...],
        home_contact: Dict[str, Any],
        values: Dict[str, RegistryValue],
        relations: Tuple[Dict[str, Any], ...],
        battery: Dict[str, Any],
        directional_guards: Dict[str, Dict[str, Any]],
        timing: Dict[str, Any],
        return_retries: Dict[str, Any],
        local_alert_signal: Dict[str, Any],
        cloud_delivery: Dict[str, Any],
    ) -> None:
        object.__setattr__(self, "schema_version", schema_version)
        object.__setattr__(self, "device_model_id", device_model_id)
        object.__setattr__(self, "movement_methods", movement_methods)
        object.__setattr__(self, "return_methods", return_methods)
        object.__setattr__(self, "home_contact", home_contact)
        object.__setattr__(self, "values", values)
        object.__setattr__(self, "relations", relations)
        object.__setattr__(self, "battery", battery)
        object.__setattr__(self, "directional_guards", directional_guards)
        object.__setattr__(self, "timing", timing)
        object.__setattr__(self, "return_retries", return_retries)
        object.__setattr__(self, "local_alert_signal", local_alert_signal)
        object.__setattr__(self, "cloud_delivery", cloud_delivery)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("ParsedPolicy is immutable")

    def __repr__(self) -> str:
        return f"ParsedPolicy(device_model_id={self.device_model_id!r})"


# ===========================================================================
# Section 2: parse_policy
# ===========================================================================


def _to_seconds(value: float, unit: str) -> Optional[float]:
    """Convert a value to seconds based on its unit. Returns None for unrecognized units."""
    if unit == "seconds":
        return value
    if unit == "milliseconds":
        return value / 1000.0
    return None


def _require_str(d: Dict[str, Any], key: str, context: str) -> str:
    """Extract a required non-empty string field from a dict."""
    v = d.get(key)
    if not isinstance(v, str) or not v:
        raise ValueError(f"{context}.{key} must be a non-empty string")
    return v


def _require_dict(d: Dict[str, Any], key: str, context: str) -> Dict[str, Any]:
    """Extract a required dict field."""
    v = d.get(key)
    if not isinstance(v, dict):
        raise ValueError(f"{context}.{key} must be a dict")
    return v  # type: ignore[return-value]


def parse_policy(raw: dict) -> ParsedPolicy:
    """
    Parse a registry snapshot (the JSON equivalent of MovementReturnPolicy).

    Raises ValueError if the structure is unexpected or any invariant is
    violated.  This function validates independently and does NOT rely on the
    TypeScript validator having already run.
    """
    if not isinstance(raw, dict):
        raise ValueError("policy must be a dict")

    schema_version = raw.get("schemaVersion")
    if schema_version != 1:
        raise ValueError(f"unsupported schemaVersion: {schema_version!r}")

    device_model_id = raw.get("deviceModelId")
    if not isinstance(device_model_id, str) or not device_model_id:
        raise ValueError("deviceModelId must be a non-empty string")

    movement_methods_raw = raw.get("movementMethods")
    if not isinstance(movement_methods_raw, list):
        raise ValueError("movementMethods must be a list")
    movement_methods = tuple(str(m) for m in movement_methods_raw)

    return_methods_raw = raw.get("returnMethods")
    if not isinstance(return_methods_raw, list):
        raise ValueError("returnMethods must be a list")
    return_methods = tuple(dict(rm) for rm in return_methods_raw)

    home_contact_raw = raw.get("homeContact")
    if not isinstance(home_contact_raw, dict):
        raise ValueError("homeContact must be a dict")
    home_contact = dict(home_contact_raw)

    values_raw = raw.get("values")
    if not isinstance(values_raw, dict):
        raise ValueError("values must be a dict")
    values: Dict[str, RegistryValue] = {}
    for name, vdef in values_raw.items():
        if not isinstance(vdef, dict):
            raise ValueError(f"values[{name!r}] must be a dict")
        values[name] = RegistryValue(
            name=name,
            unit=str(vdef["unit"]),
            safe_minimum=float(vdef["safeMinimum"]),
            model_default=float(vdef["modelDefault"]),
            model_ceiling=float(vdef["modelCeiling"]),
            owner_adjustable=bool(vdef.get("ownerAdjustable", False)),
        )

    relations_raw = raw.get("relations")
    if not isinstance(relations_raw, list):
        raise ValueError("relations must be a list")
    if len(relations_raw) > 0:
        raise ValueError(
            "relations with expressions are not yet supported: "
            "policy must have an empty relations list"
        )
    relations = tuple(dict(r) for r in relations_raw)

    battery_raw = raw.get("battery")
    if not isinstance(battery_raw, dict):
        raise ValueError("battery must be a dict")
    battery = dict(battery_raw)

    directional_guards_raw = raw.get("directionalGuards")
    if not isinstance(directional_guards_raw, dict):
        raise ValueError("directionalGuards must be a dict")
    directional_guards: Dict[str, Dict[str, Any]] = {
        k: dict(v) for k, v in directional_guards_raw.items()
    }

    timing_raw = raw.get("timing")
    if not isinstance(timing_raw, dict):
        raise ValueError("timing must be a dict")
    timing = dict(timing_raw)

    return_retries_raw = raw.get("returnRetries")
    if not isinstance(return_retries_raw, dict):
        raise ValueError("returnRetries must be a dict")
    return_retries = dict(return_retries_raw)

    local_alert_signal_raw = raw.get("localAlertSignal")
    if not isinstance(local_alert_signal_raw, dict):
        raise ValueError("localAlertSignal must be a dict")
    local_alert_signal = dict(local_alert_signal_raw)

    cloud_delivery_raw = raw.get("cloudDelivery")
    if not isinstance(cloud_delivery_raw, dict):
        raise ValueError("cloudDelivery must be a dict")
    cloud_delivery = dict(cloud_delivery_raw)

    # -----------------------------------------------------------------------
    # Semantic validation — independent of the TypeScript validator
    # -----------------------------------------------------------------------

    # 1. Every value bound must be finite and ordered: safeMin ≤ default ≤ ceiling.
    #    If ownerAdjustable is false (or absent, treated as false), all three bounds
    #    must be equal.
    for name, rv in values.items():
        for bound_label, bound_val in [
            ("safeMinimum", rv.safe_minimum),
            ("modelDefault", rv.model_default),
            ("modelCeiling", rv.model_ceiling),
        ]:
            if not math.isfinite(bound_val):
                raise ValueError(
                    f"values[{name!r}].{bound_label} must be finite, got {bound_val!r}"
                )
        if rv.safe_minimum > rv.model_default:
            raise ValueError(
                f"values[{name!r}]: safeMinimum ({rv.safe_minimum}) > "
                f"modelDefault ({rv.model_default})"
            )
        if rv.model_default > rv.model_ceiling:
            raise ValueError(
                f"values[{name!r}]: modelDefault ({rv.model_default}) > "
                f"modelCeiling ({rv.model_ceiling})"
            )
        if not rv.owner_adjustable:
            if not (rv.safe_minimum == rv.model_default == rv.model_ceiling):
                raise ValueError(
                    f"values[{name!r}]: ownerAdjustable is false but bounds are not equal "
                    f"(safeMinimum={rv.safe_minimum}, modelDefault={rv.model_default}, "
                    f"modelCeiling={rv.model_ceiling})"
                )

    # 2. Every value referenced in named fields must exist in the values map.
    #    Fail closed: a missing or empty reference is an error.

    # Battery references
    for field in ("responseTimeValue", "pollingIntervalValue", "floorValue"):
        ref = battery.get(field)
        if not isinstance(ref, str) or not ref:
            raise ValueError(f"battery.{field} must be a non-empty string")
        if ref not in values:
            raise ValueError(f"battery.{field} references unknown value {ref!r}")

    # DirectionalGuards references
    for dir_name, guard in directional_guards.items():
        for field in ("responseTimeValue", "freshnessValue", "monitoringIntervalValue"):
            ref = guard.get(field)
            if not isinstance(ref, str) or not ref:
                raise ValueError(
                    f"directionalGuards[{dir_name!r}].{field} must be a non-empty string"
                )
            if ref not in values:
                raise ValueError(
                    f"directionalGuards[{dir_name!r}].{field} references "
                    f"unknown value {ref!r}"
                )

    # Timing named-value references
    for field in (
        "idleTimeoutValue",
        "sleepUnavailabilityTimeValue",
        "maximumIdleDetectionDelayValue",
        "maximumReturnStartDelayValue",
        "returnDeadlineValue",
    ):
        ref = timing.get(field)
        if not isinstance(ref, str) or not ref:
            raise ValueError(f"timing.{field} must be a non-empty string")
        if ref not in values:
            raise ValueError(f"timing.{field} references unknown value {ref!r}")

    for wait_name in timing.get("awayFromHomeIdleWaitValues", []):
        if wait_name not in values:
            raise ValueError(
                f"timing.awayFromHomeIdleWaitValues references unknown "
                f"value {wait_name!r}"
            )

    # ReturnRetries references
    for field in ("countValue", "intervalValue"):
        ref = return_retries.get(field)
        if not isinstance(ref, str) or not ref:
            raise ValueError(f"returnRetries.{field} must be a non-empty string")
        if ref not in values:
            raise ValueError(f"returnRetries.{field} references unknown value {ref!r}")

    # LocalAlertSignal references
    for field in ("repetitionCapValue", "repetitionGapValue"):
        ref = local_alert_signal.get(field)
        if not isinstance(ref, str) or not ref:
            raise ValueError(f"localAlertSignal.{field} must be a non-empty string")
        if ref not in values:
            raise ValueError(
                f"localAlertSignal.{field} references unknown value {ref!r}"
            )

    # 3. Idle timeout timing bound:
    #    idleTimeoutCeiling + maximumIdleDetectionDelaySafeMin
    #    + maximumReturnStartDelaySafeMin < sleepUnavailabilityTimeSafeMin
    #    All references are guaranteed to exist in values (validated above).
    sut_name = timing["sleepUnavailabilityTimeValue"]
    it_name = timing["idleTimeoutValue"]
    midd_name = timing["maximumIdleDetectionDelayValue"]
    mrsd_name = timing["maximumReturnStartDelayValue"]

    sut_def = values[sut_name]
    it_def = values[it_name]
    midd_def = values[midd_name]
    mrsd_def = values[mrsd_name]

    sut_secs = _to_seconds(sut_def.safe_minimum, sut_def.unit)
    if sut_secs is None:
        raise ValueError(
            f"timing.sleepUnavailabilityTimeValue unit {sut_def.unit!r} is unrecognized "
            f"for time conversion (expected 'seconds' or 'milliseconds')"
        )
    it_secs = _to_seconds(it_def.model_ceiling, it_def.unit)
    if it_secs is None:
        raise ValueError(
            f"timing.idleTimeoutValue unit {it_def.unit!r} is unrecognized "
            f"for time conversion (expected 'seconds' or 'milliseconds')"
        )
    midd_secs = _to_seconds(midd_def.safe_minimum, midd_def.unit)
    if midd_secs is None:
        raise ValueError(
            f"timing.maximumIdleDetectionDelayValue unit {midd_def.unit!r} is unrecognized "
            f"for time conversion (expected 'seconds' or 'milliseconds')"
        )
    mrsd_secs = _to_seconds(mrsd_def.safe_minimum, mrsd_def.unit)
    if mrsd_secs is None:
        raise ValueError(
            f"timing.maximumReturnStartDelayValue unit {mrsd_def.unit!r} is unrecognized "
            f"for time conversion (expected 'seconds' or 'milliseconds')"
        )

    if it_secs + midd_secs + mrsd_secs >= sut_secs:
        raise ValueError(
            f"Idle timeout timing bound violated: "
            f"idleTimeoutCeiling({it_secs}s) + "
            f"maxIdleDetectionDelay({midd_secs}s) + "
            f"maxReturnStartDelay({mrsd_secs}s) = "
            f"{it_secs + midd_secs + mrsd_secs}s must be strictly less than "
            f"sleepUnavailabilityTime({sut_secs}s)"
        )

    # 4. Away-from-home idle wait: each awayFromHomeIdleWaitValues modelCeiling
    #    must be strictly less than sleepUnavailabilityTime safeMinimum.
    for wait_name in timing.get("awayFromHomeIdleWaitValues", []):
        wait_def = values[wait_name]
        wait_secs = _to_seconds(wait_def.model_ceiling, wait_def.unit)
        if wait_secs is None:
            raise ValueError(
                f"timing.awayFromHomeIdleWaitValues value {wait_name!r} unit "
                f"{wait_def.unit!r} is unrecognized for time conversion "
                f"(expected 'seconds' or 'milliseconds')"
            )
        if wait_secs >= sut_secs:
            raise ValueError(
                f"Away-from-home wait {wait_name!r} "
                f"modelCeiling({wait_secs}s) >= "
                f"sleepUnavailabilityTime({sut_secs}s)"
            )

    # 5. Self-return retry count × retry interval < return deadline safeMinimum.
    #    All references are guaranteed to exist in values (validated above).
    rd_name = timing["returnDeadlineValue"]
    rr_count_name = return_retries["countValue"]
    rr_interval_name = return_retries["intervalValue"]

    rd_def = values[rd_name]
    count_def = values[rr_count_name]
    interval_def = values[rr_interval_name]

    rd_secs = _to_seconds(rd_def.safe_minimum, rd_def.unit)
    if rd_secs is None:
        raise ValueError(
            f"timing.returnDeadlineValue unit {rd_def.unit!r} is unrecognized "
            f"for time conversion (expected 'seconds' or 'milliseconds')"
        )
    interval_secs = _to_seconds(interval_def.model_ceiling, interval_def.unit)
    if interval_secs is None:
        raise ValueError(
            f"returnRetries.intervalValue unit {interval_def.unit!r} is unrecognized "
            f"for time conversion (expected 'seconds' or 'milliseconds')"
        )
    total_retry_secs = count_def.model_ceiling * interval_secs
    if total_retry_secs >= rd_secs:
        raise ValueError(
            f"Return retry bound violated: "
            f"retryCount({count_def.model_ceiling}) × "
            f"retryInterval({interval_secs}s) = {total_retry_secs}s "
            f"must be strictly less than "
            f"returnDeadline safeMinimum({rd_secs}s)"
        )

    return ParsedPolicy(
        schema_version=int(schema_version),
        device_model_id=device_model_id,
        movement_methods=movement_methods,
        return_methods=return_methods,
        home_contact=home_contact,
        values=values,
        relations=relations,
        battery=battery,
        directional_guards=directional_guards,
        timing=timing,
        return_retries=return_retries,
        local_alert_signal=local_alert_signal,
        cloud_delivery=cloud_delivery,
    )


# ===========================================================================
# Section 3: OwnerSettings and SettingsDiagnostic
# ===========================================================================


class OwnerSettings:
    """Active resolved owner settings (one value per adjustable key)."""

    __slots__ = ("values",)

    def __init__(self, values: Dict[str, float]) -> None:
        object.__setattr__(self, "values", dict(values))

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("OwnerSettings is immutable")

    def __repr__(self) -> str:
        return f"OwnerSettings(values={self.values!r})"


class SettingsDiagnostic:
    """Diagnostic for a rejected or unresolvable owner setting."""

    __slots__ = (
        "name",
        "unit",
        "safe_minimum",
        "model_ceiling",
        "model_default",
        "active_value",
        "supplied_value",
        "violated_relations",
        "reason",
    )

    def __init__(
        self,
        name: str,
        unit: str,
        safe_minimum: float,
        model_ceiling: float,
        model_default: float,
        active_value: float,
        supplied_value: Any,
        violated_relations: List[str],
        reason: str,
    ) -> None:
        object.__setattr__(self, "name", name)
        object.__setattr__(self, "unit", unit)
        object.__setattr__(self, "safe_minimum", safe_minimum)
        object.__setattr__(self, "model_ceiling", model_ceiling)
        object.__setattr__(self, "model_default", model_default)
        object.__setattr__(self, "active_value", active_value)
        object.__setattr__(self, "supplied_value", supplied_value)
        object.__setattr__(self, "violated_relations", violated_relations)
        object.__setattr__(self, "reason", reason)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("SettingsDiagnostic is immutable")

    def __repr__(self) -> str:
        return (
            f"SettingsDiagnostic(name={self.name!r}, reason={self.reason!r}, "
            f"active_value={self.active_value})"
        )


# ===========================================================================
# Section 4: resolve_owner_settings
# ===========================================================================


def resolve_owner_settings(
    policy: ParsedPolicy,
    selections: Dict[str, Any],
    last_accepted: Optional[OwnerSettings],
) -> Tuple[OwnerSettings, List[SettingsDiagnostic]]:
    """
    Resolve owner-supplied settings against the policy registry.

    For each named value in the policy:
    - If no selection (or None): use model_default.
    - If not finite: retain last_accepted (or model_default), add diagnostic.
    - If wrong unit key supplied (via selections dict containing a "_unit" hint):
      retain last_accepted (or model_default), add diagnostic.
    - If outside inclusive range [safe_minimum, model_ceiling]: retain last_accepted
      (or model_default), add diagnostic.
    - Otherwise: apply the selection.

    Relations are not evaluated here (policies with non-empty relations are
    rejected by parse_policy).  Values in the selections dict that are within
    range are always applied regardless of any relation in the policy.

    The selections dict maps value name → numeric value (float/int).
    An optional "_units" sub-key (selections[name + "_unit"]) can supply a unit
    string that is compared against the registry unit.

    Returns (OwnerSettings with resolved values, list of diagnostics).
    """
    resolved: Dict[str, float] = {}
    diagnostics: List[SettingsDiagnostic] = []

    for name, rv in policy.values.items():
        last_val: float = (
            last_accepted.values.get(name, rv.model_default)
            if last_accepted is not None
            else rv.model_default
        )

        raw_selection = selections.get(name)
        supplied_unit = selections.get(name + "_unit")

        if raw_selection is None:
            # No selection provided — use model_default.
            resolved[name] = rv.model_default
            continue

        # Non-finite check.
        try:
            numeric = float(raw_selection)  # type: ignore[arg-type]
        except (TypeError, ValueError):
            numeric = float("nan")

        if not math.isfinite(numeric):
            diagnostics.append(
                SettingsDiagnostic(
                    name=name,
                    unit=rv.unit,
                    safe_minimum=rv.safe_minimum,
                    model_ceiling=rv.model_ceiling,
                    model_default=rv.model_default,
                    active_value=last_val,
                    supplied_value=raw_selection,
                    violated_relations=[],
                    reason="non_finite",
                )
            )
            resolved[name] = last_val
            continue

        # Unit check: if the caller supplied a unit hint, verify it matches.
        if supplied_unit is not None and supplied_unit != rv.unit:
            diagnostics.append(
                SettingsDiagnostic(
                    name=name,
                    unit=rv.unit,
                    safe_minimum=rv.safe_minimum,
                    model_ceiling=rv.model_ceiling,
                    model_default=rv.model_default,
                    active_value=last_val,
                    supplied_value=raw_selection,
                    violated_relations=[],
                    reason="wrong_unit",
                )
            )
            resolved[name] = last_val
            continue

        # Range check.
        if numeric < rv.safe_minimum or numeric > rv.model_ceiling:
            diagnostics.append(
                SettingsDiagnostic(
                    name=name,
                    unit=rv.unit,
                    safe_minimum=rv.safe_minimum,
                    model_ceiling=rv.model_ceiling,
                    model_default=rv.model_default,
                    active_value=last_val,
                    supplied_value=raw_selection,
                    violated_relations=[],
                    reason="out_of_range",
                )
            )
            resolved[name] = last_val
            continue

        # Valid selection.
        resolved[name] = numeric

    return OwnerSettings(resolved), diagnostics


# ===========================================================================
# Section 5: compute_validation_key
# ===========================================================================


def compute_validation_key(
    policy: ParsedPolicy,
    driver_manifest: dict,
    return_capability_manifest: dict,
) -> str:
    """
    Compute a hex SHA-256 hash that captures the movement/return-relevant
    identity of the policy, driver manifest, and return capability manifest.

    The hash is computed over the concatenation of:
    - policy.device_model_id
    - JSON-canonical representation of the policy (all fields except cloudDelivery)
    - JSON-canonical representation of driver_manifest
    - JSON-canonical representation of return_capability_manifest

    Dict keys are sorted for stability.  Returns a lowercase hex string.
    """
    # Build a dict representing the movement/return-relevant parts of the policy.
    policy_relevant = {
        "schemaVersion": policy.schema_version,
        "deviceModelId": policy.device_model_id,
        "movementMethods": list(policy.movement_methods),
        "returnMethods": [dict(rm) for rm in policy.return_methods],
        "homeContact": policy.home_contact,
        "values": {
            name: {
                "unit": rv.unit,
                "safeMinimum": rv.safe_minimum,
                "modelDefault": rv.model_default,
                "modelCeiling": rv.model_ceiling,
            }
            for name, rv in policy.values.items()
        },
        "relations": [dict(r) for r in policy.relations],
        "battery": policy.battery,
        "directionalGuards": {k: dict(v) for k, v in policy.directional_guards.items()},
        "timing": policy.timing,
        "returnRetries": policy.return_retries,
        "localAlertSignal": policy.local_alert_signal,
        # cloudDelivery intentionally excluded
    }

    parts = [
        policy.device_model_id,
        json.dumps(policy_relevant, sort_keys=True, separators=(",", ":")),
        json.dumps(driver_manifest, sort_keys=True, separators=(",", ":")),
        json.dumps(return_capability_manifest, sort_keys=True, separators=(",", ":")),
    ]
    combined = "\x00".join(parts).encode("utf-8")
    return hashlib.sha256(combined).hexdigest()


# ===========================================================================
# Section 6: ValidationResult
# ===========================================================================


class ValidationResult:
    """Result of a semantic policy validation check."""

    __slots__ = ("key", "passed", "checked_at", "body_id", "limitations")

    def __init__(
        self,
        key: str,
        passed: bool,
        checked_at: str,
        body_id: str,
        limitations: List[str],
    ) -> None:
        object.__setattr__(self, "key", key)
        object.__setattr__(self, "passed", passed)
        object.__setattr__(self, "checked_at", checked_at)
        object.__setattr__(self, "body_id", body_id)
        object.__setattr__(self, "limitations", list(limitations))

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("ValidationResult is immutable")

    def __repr__(self) -> str:
        return (
            f"ValidationResult(key={self.key!r}, passed={self.passed}, "
            f"checked_at={self.checked_at!r})"
        )


# ===========================================================================
# Section 7: PolicySnapshot
# ===========================================================================


class PolicySnapshot:
    """
    Immutable container holding the parsed policy, resolved owner settings,
    validation key, and optional validation result.
    """

    __slots__ = (
        "parsed_policy",
        "owner_settings",
        "validation_key",
        "validation_result",
    )

    def __init__(
        self,
        parsed_policy: ParsedPolicy,
        owner_settings: OwnerSettings,
        validation_key: str,
        validation_result: Optional[ValidationResult],
    ) -> None:
        object.__setattr__(self, "parsed_policy", parsed_policy)
        object.__setattr__(self, "owner_settings", owner_settings)
        object.__setattr__(self, "validation_key", validation_key)
        object.__setattr__(self, "validation_result", validation_result)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("PolicySnapshot is immutable")

    def is_ready(self) -> bool:
        """
        Returns True if and only if the validation result is present, the
        result passed, and its key matches this snapshot's validation key.

        This check is entirely local — it does not consult any network state.
        """
        vr = self.validation_result
        if vr is None:
            return False
        if not vr.passed:
            return False
        if vr.key != self.validation_key:
            return False
        return True

    def __repr__(self) -> str:
        return (
            f"PolicySnapshot(device_model_id={self.parsed_policy.device_model_id!r}, "
            f"is_ready={self.is_ready()})"
        )


# ===========================================================================
# Section 8: Safety-state data models
# ===========================================================================


class MeasuredValue:
    """A scalar measurement with unit."""

    __slots__ = ("value", "unit")

    def __init__(self, value: float, unit: str) -> None:
        object.__setattr__(self, "value", value)
        object.__setattr__(self, "unit", unit)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("MeasuredValue is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {"value": self.value, "unit": self.unit}

    def __repr__(self) -> str:
        return f"MeasuredValue({self.value} {self.unit})"


class StepCompletion:
    """
    A durably persisted measured step completion within a Movement Session.
    """

    __slots__ = ("sequence", "completed_at", "linear_distance", "turn")

    def __init__(
        self,
        sequence: int,
        completed_at: str,
        linear_distance: MeasuredValue,
        turn: MeasuredValue,
    ) -> None:
        object.__setattr__(self, "sequence", sequence)
        object.__setattr__(self, "completed_at", completed_at)
        object.__setattr__(self, "linear_distance", linear_distance)
        object.__setattr__(self, "turn", turn)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("StepCompletion is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "sequence": self.sequence,
            "completedAt": self.completed_at,
            "linearDistance": self.linear_distance.to_dict(),
            "turn": self.turn.to_dict(),
        }

    def __repr__(self) -> str:
        return f"StepCompletion(seq={self.sequence})"


class DeparturePoint:
    """
    Session-relative zero departure point for route-based return.

    Serialises as:
    {"kind": "movement_session_zero", "establishedAt": ...,
     "linearDistance": {"value": 0, "unit": "..."}, "turn": {"value": 0, "unit": "..."}}
    """

    __slots__ = ("kind", "established_at", "linear_distance", "turn")

    def __init__(
        self,
        established_at: str,
        linear_distance: MeasuredValue,
        turn: MeasuredValue,
    ) -> None:
        object.__setattr__(self, "kind", "movement_session_zero")
        object.__setattr__(self, "established_at", established_at)
        object.__setattr__(self, "linear_distance", linear_distance)
        object.__setattr__(self, "turn", turn)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("DeparturePoint is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "kind": self.kind,
            "establishedAt": self.established_at,
            "linearDistance": self.linear_distance.to_dict(),
            "turn": self.turn.to_dict(),
        }

    def __repr__(self) -> str:
        return f"DeparturePoint(kind={self.kind!r}, established_at={self.established_at!r})"


class SessionTransition:
    """A phase transition record within a Movement Session."""

    __slots__ = ("phase", "reason", "occurred_at")

    def __init__(self, phase: str, reason: str, occurred_at: str) -> None:
        object.__setattr__(self, "phase", phase)
        object.__setattr__(self, "reason", reason)
        object.__setattr__(self, "occurred_at", occurred_at)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("SessionTransition is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "phase": self.phase,
            "reason": self.reason,
            "occurredAt": self.occurred_at,
        }

    def __repr__(self) -> str:
        return f"SessionTransition(phase={self.phase!r})"


class BatteryRecord:
    """A causal or checked battery reading record."""

    __slots__ = ("recorded_at", "value_percent", "is_causal", "reason")

    def __init__(
        self,
        recorded_at: str,
        value_percent: float,
        is_causal: bool,
        reason: str,
    ) -> None:
        object.__setattr__(self, "recorded_at", recorded_at)
        object.__setattr__(self, "value_percent", value_percent)
        object.__setattr__(self, "is_causal", is_causal)
        object.__setattr__(self, "reason", reason)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("BatteryRecord is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "recordedAt": self.recorded_at,
            "valuePercent": self.value_percent,
            "isCausal": self.is_causal,
            "reason": self.reason,
        }

    def __repr__(self) -> str:
        return f"BatteryRecord(value_percent={self.value_percent}, causal={self.is_causal})"


class GuardRecord:
    """A causal or checked directional guard reading record."""

    __slots__ = (
        "recorded_at",
        "direction",
        "is_safe",
        "is_causal",
        "resulting_phase",
    )

    def __init__(
        self,
        recorded_at: str,
        direction: str,
        is_safe: bool,
        is_causal: bool,
        resulting_phase: str,
    ) -> None:
        object.__setattr__(self, "recorded_at", recorded_at)
        object.__setattr__(self, "direction", direction)
        object.__setattr__(self, "is_safe", is_safe)
        object.__setattr__(self, "is_causal", is_causal)
        object.__setattr__(self, "resulting_phase", resulting_phase)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("GuardRecord is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "recordedAt": self.recorded_at,
            "direction": self.direction,
            "isSafe": self.is_safe,
            "isCausal": self.is_causal,
            "resultingPhase": self.resulting_phase,
        }

    def __repr__(self) -> str:
        return f"GuardRecord(direction={self.direction!r}, safe={self.is_safe})"


class MissedReturnAlert:
    """
    One immutable Missed Return Alert per Movement Session.
    Created when return is blocked or the absolute deadline is reached.
    """

    __slots__ = (
        "alert_id",
        "movement_session_id",
        "reason",
        "absolute_return_deadline",
        "return_status",
        "home_status",
        "created_at",
        "local_signal",
        "cloud_delivery",
    )

    def __init__(
        self,
        alert_id: str,
        movement_session_id: str,
        reason: str,
        absolute_return_deadline: str,
        return_status: str,
        home_status: str,
        created_at: str,
        local_signal: Dict[str, Any],
        cloud_delivery: Dict[str, Any],
    ) -> None:
        object.__setattr__(self, "alert_id", alert_id)
        object.__setattr__(self, "movement_session_id", movement_session_id)
        object.__setattr__(self, "reason", reason)
        object.__setattr__(self, "absolute_return_deadline", absolute_return_deadline)
        object.__setattr__(self, "return_status", return_status)
        object.__setattr__(self, "home_status", home_status)
        object.__setattr__(self, "created_at", created_at)
        object.__setattr__(self, "local_signal", local_signal)
        object.__setattr__(self, "cloud_delivery", cloud_delivery)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("MissedReturnAlert is immutable")

    def to_dict(self) -> Dict[str, Any]:
        return {
            "alertId": self.alert_id,
            "movementSessionId": self.movement_session_id,
            "reason": self.reason,
            "absoluteReturnDeadline": self.absolute_return_deadline,
            "returnStatus": self.return_status,
            "homeStatus": self.home_status,
            "createdAt": self.created_at,
            "localSignal": self.local_signal,
            "cloudDelivery": self.cloud_delivery,
        }

    def __repr__(self) -> str:
        return f"MissedReturnAlert(alert_id={self.alert_id!r}, reason={self.reason!r})"


class MovementSession:
    """
    The single active (or terminal) Movement Session owned by Safe Return Home.
    """

    __slots__ = (
        "session_id",
        "action_id",
        "body_id",
        "movement_method",
        "return_method",
        "return_kind",
        "policy_revision",
        "validation_key",
        "phase",
        "transitions",
        "departure_point",
        "step_completions",
        "absolute_return_deadline",
        "home_contact",
        "alert_id",
    )

    def __init__(
        self,
        session_id: str,
        action_id: str,
        body_id: str,
        movement_method: str,
        return_method: str,
        return_kind: str,
        policy_revision: str,
        validation_key: str,
        phase: str,
        transitions: List[SessionTransition],
        departure_point: Optional[DeparturePoint],
        step_completions: List[StepCompletion],
        absolute_return_deadline: Optional[str],
        home_contact: Optional[Dict[str, Any]],
        alert_id: Optional[str],
    ) -> None:
        object.__setattr__(self, "session_id", session_id)
        object.__setattr__(self, "action_id", action_id)
        object.__setattr__(self, "body_id", body_id)
        object.__setattr__(self, "movement_method", movement_method)
        object.__setattr__(self, "return_method", return_method)
        object.__setattr__(self, "return_kind", return_kind)
        object.__setattr__(self, "policy_revision", policy_revision)
        object.__setattr__(self, "validation_key", validation_key)
        object.__setattr__(self, "phase", phase)
        object.__setattr__(self, "transitions", list(transitions))
        object.__setattr__(self, "departure_point", departure_point)
        object.__setattr__(self, "step_completions", list(step_completions))
        object.__setattr__(self, "absolute_return_deadline", absolute_return_deadline)
        object.__setattr__(self, "home_contact", home_contact)
        object.__setattr__(self, "alert_id", alert_id)

    def __setattr__(self, name: str, value: object) -> None:
        raise AttributeError("MovementSession is immutable")

    def __repr__(self) -> str:
        return (
            f"MovementSession(session_id={self.session_id!r}, phase={self.phase!r})"
        )


# ===========================================================================
# Section 9: LocalStore
# ===========================================================================


class LocalStore:
    """
    Atomic versioned JSON store beside ANIMATES_CONFIG.

    The store file is written atomically: data is first written to a temp file
    in the same directory (with mode 0600), flushed and fsynced, then renamed
    into place (atomic on POSIX), and finally the directory is fsynced.

    The store persists no raw encoder counts, sampled poses, derived waypoints,
    routine sensor history, or second local ledger.
    """

    SCHEMA_VERSION = 1

    _EMPTY_STATE: Dict[str, Any] = {
        "schemaVersion": SCHEMA_VERSION,
        "policySnapshot": None,
        "ownerSettingsRequest": None,
        "validationResult": None,
        "activeSession": None,
        "terminalSummaries": [],
        "pendingAlerts": [],
    }

    def __init__(self, store_path: str) -> None:
        """
        Parameters
        ----------
        store_path:
            Absolute path to the JSON store file.
        """
        self._path: str = store_path
        self._state: Optional[Dict[str, Any]] = None

    def load(self) -> None:
        """
        Load state from disk.

        If the file does not exist, initialises empty state (does not write).
        Raises ValueError if the file exists but is corrupt or has an unknown
        or missing schemaVersion.
        """
        try:
            with open(self._path, "r", encoding="utf-8") as fh:
                raw = fh.read()
        except FileNotFoundError:
            self._state = dict(self._EMPTY_STATE)
            self._state["terminalSummaries"] = []
            self._state["pendingAlerts"] = []
            return

        if not raw.strip():
            # Empty file — treat as corrupt.
            raise ValueError("corrupt or unsupported state")

        try:
            data = json.loads(raw)
        except json.JSONDecodeError as exc:
            raise ValueError("corrupt or unsupported state") from exc

        if not isinstance(data, dict):
            raise ValueError("corrupt or unsupported state")

        schema_version = data.get("schemaVersion")
        if schema_version != self.SCHEMA_VERSION:
            raise ValueError("corrupt or unsupported state")

        self._state = data

    def save(self, new_state: dict) -> None:
        """
        Atomically write new_state to disk.

        Steps:
        1. Write to a temp file in the same directory (mode 0600).
        2. flush() and fsync().
        3. os.rename() (atomic on POSIX).
        4. fsync() the parent directory.

        Raises OSError if the write fails.
        Only updates self._state after a successful write.
        """
        store_dir = os.path.dirname(self._path)
        # Write to temp file in the same directory.
        fd, tmp_path = tempfile.mkstemp(dir=store_dir or ".", suffix=".tmp")
        try:
            os.chmod(tmp_path, 0o600)
            with os.fdopen(fd, "w", encoding="utf-8") as fh:
                json.dump(new_state, fh, separators=(",", ":"))
                fh.flush()
                os.fsync(fh.fileno())
            fd = -1  # fdopen took ownership; prevent double-close.
            os.rename(tmp_path, self._path)
            # fsync the parent directory to durably record the rename.
            dir_fd = os.open(store_dir or ".", os.O_RDONLY)
            try:
                os.fsync(dir_fd)
            finally:
                os.close(dir_fd)
        except Exception:
            if fd != -1:
                try:
                    os.close(fd)
                except OSError:
                    pass
            try:
                os.unlink(tmp_path)
            except OSError:
                pass
            raise
        self._state = new_state

    def get_state(self) -> Optional[Dict[str, Any]]:
        """Return the in-memory state (None if load() has not been called)."""
        return self._state


# ===========================================================================
# Section 10: store_path_from_config
# ===========================================================================


def store_path_from_config(config_path: str) -> str:
    """
    Return the store path: same directory as config_path, filename
    "return-home.json".

    Example:
        ~/.animates/config.json  →  ~/.animates/return-home.json
    """
    config_dir = os.path.dirname(config_path)
    return os.path.join(config_dir, "return-home.json")


# ===========================================================================
# Section 11: ReturnSupervisor
# ===========================================================================
#
# The one authority over Agent-Initiated Movement for one Body. Sibling
# movement capabilities use exactly six public operations: admit,
# authorize_effect, append_step_completion, append_state_transition,
# record_guard_stop, and movement_ended. Everything else is private.
#
# The store holds the only authoritative copy of the Movement Session. Each
# change is made on a deep copy and committed with LocalStore.save; memory
# follows the store only after the write succeeds. The one exception is the
# in-memory propulsion block, which is set before a stop so nothing can move
# between detecting a fault and stopping.

PHASE_ADMITTED = "admitted"
PHASE_MOVING = "moving"

# Mates Choose to Move: what movement_ended is told about the Movement_Loop.
LOOP_CONTINUE = "continue"
LOOP_END = "end"
# The terminal reason Bounded Movement gives when every step completed (bounded_movement.END_COMPLETE).
LOOP_COMPLETE_REASON = "complete"
# A sequence a guard stopped (bounded_movement.END_GUARD_STOP) also leaves its loop waiting: the
# Body stopped, recorded why, and the Mate chooses the next move from there (Mates Choose to Move).
LOOP_GUARD_STOP_REASON = "guard_stop"
LOOP_WAITING_REASONS = (LOOP_COMPLETE_REASON, LOOP_GUARD_STOP_REASON)
STALE_CONTINUATION = "stale continuation"
PHASE_RETURN_IN_PROGRESS = "return_in_progress"
PHASE_RETURNED = "returned"
PHASE_ALERTED = "alerted"
TERMINAL_PHASES = (PHASE_RETURNED, PHASE_ALERTED)
# How often, while an acknowledged Missed Return Alert waits and nothing is out,
# the board checks for Home Contact to resolve it (Requirement 4.13).
ALERT_HOME_CHECK_SECONDS = 60.0
# Resolved alerts kept on the board for the record, newest last.
RESOLVED_ALERTS_KEPT = 10

# Nonterminal changes a sibling may append. Entering return goes through
# movement_ended or a guard stop; terminal phases are internal.
_SIBLING_TRANSITIONS = {PHASE_ADMITTED: (PHASE_MOVING,)}

_KEEP_REFUSALS = 20
_AWAITING_RECOVERY = "an incomplete Movement Session awaits recovery"
_MALFORMED_SESSION = "the saved Movement Session is malformed"
RETURN_ALERT_OBSERVATION = "local.safety.return-alert"
# A bump on the way home is backed off this far and the route tried again, this many times, before the model's own
# return takes over (2026-11-25).
ROUTE_BUMP_RETRIES = 3
ROUTE_BACK_OFF_MM = 100.0
_KEEP_TERMINAL_SUMMARIES = 10

GuardCheck = Callable[[], Dict[str, Any]]
BATTERY_BELOW_FLOOR = "the battery is below the floor"


class AdmissionRefused(Exception):
    """Movement was refused. ``record`` is the committed refusal."""

    def __init__(self, reason: str, record: Optional[Dict[str, Any]] = None) -> None:
        super().__init__(reason)
        self.reason = reason
        self.record = record


class ReturnSupervisor(object):
    """
    Parameters
    ----------
    body_id:
        The Body this supervisor governs.
    snapshot:
        The active PolicySnapshot (parsed policy, owner settings, validation).
    store:
        A loaded LocalStore.
    driver:
        The model's DeviceDriver. Only this supervisor calls its effects.
    wall_clock:
        Returns the current UTC time as POSIX seconds (``time.time``).
    monotonic:
        Returns monotonic seconds for response-time checks (``time.monotonic``).
    new_id:
        Returns a fresh unique identifier.
    alert_sender:
        Delivers a Missed Return Alert payload; returns True only when the
        service acknowledged it. See ``controller_alert_sender``.
    sleep:
        Waits between guard and measurement samples during a return step.
    """

    def __init__(
        self,
        body_id: str,
        snapshot: PolicySnapshot,
        store: LocalStore,
        driver: DeviceDriver,
        wall_clock: Callable[[], float] = time.time,
        monotonic: Callable[[], float] = time.monotonic,
        new_id: Callable[[], str] = lambda: str(uuid.uuid4()),
        alert_sender: Optional[Callable[[Dict[str, Any]], bool]] = None,
        sleep: Callable[[float], None] = time.sleep,
    ) -> None:
        if store.get_state() is None:
            raise ValueError("load the store before constructing the supervisor")
        self._body_id = body_id
        self._snapshot = snapshot
        self._store = store
        self._driver = driver
        self._wall_clock = wall_clock
        self._monotonic = monotonic
        self._new_id = new_id
        # Delivers one Missed Return Alert; True only when the service acknowledged it.
        self._alert_sender = alert_sender
        self._sleep = sleep
        # When a delivery result could not be saved, wait this long before resending.
        self._delivery_floor = {}  # type: Dict[str, float]
        self._lock = threading.RLock()
        # In-memory propulsion block: set before a stop, cleared only when the
        # write that was missing commits. Never persisted.
        self._propulsion_blocked_reason = None  # type: Optional[str]
        # Set after a movement propulsion effect; cleared when its Step
        # Completion commits. One propulsion effect per bounded step.
        self._awaiting_completion = False
        # Timers and return progress live in memory only (the persistence
        # whitelist has no place for them); restart recovery rebuilds them.
        self._last_activity = monotonic()
        self._last_battery_poll = None  # type: Optional[float]
        self._last_alert_home_check = None  # type: Optional[float]
        self._self_return_attempts = 0
        self._last_self_return = None  # type: Optional[float]
        # Why return propulsion has stopped for this session, if it has.
        self._return_halted_reason = None  # type: Optional[str]
        active = store.get_state().get("activeSession")
        if active is not None:
            if not _session_shape_ok(active):
                # Never replace corrupt state with defaults: block and allow only Safe Stop.
                self._propulsion_blocked_reason = _MALFORMED_SESSION
            elif active.get("phase") not in TERMINAL_PHASES:
                # An incomplete session from before a restart. Recovery (Safe Stop,
                # then resume return) belongs to the internal restart path; until
                # it runs nothing may move.
                self._propulsion_blocked_reason = _AWAITING_RECOVERY

    # ------------------------------------------------------------------
    # 1. admit
    # ------------------------------------------------------------------

    def admit(
        self,
        action_context: Dict[str, Any],
        movement_method: str,
        return_method: str,
    ) -> str:
        """
        Admit movement and return the sole committed Movement Session ID.

        An ``actionContext`` with ``continuesActionId`` is a Continuation_Sequence:
        it is admitted only into this Body's session that is waiting away from
        Home after exactly that action, after a fresh battery check, and never
        creates a session. Anything else is refused as stale and nothing moves.
        """
        action_id = _require_text(action_context, "actionId")
        continues = action_context.get("continuesActionId")
        with self._lock:
            state = self._state()
            active = state.get("activeSession")
            if continues is not None:
                return self._admit_continuation(action_id, continues, movement_method, return_method)
            if active is not None and active.get("phase") not in TERMINAL_PHASES:
                if active.get("actionId") == action_id and _session_shape_ok(active):
                    return active["sessionId"]
                raise AdmissionRefused("another Movement Session is active for this Body")
            for refusal in state.get("refusals", []):
                if refusal.get("actionId") == action_id:
                    raise AdmissionRefused(refusal["reason"], refusal)
            if self._propulsion_blocked_reason is not None:
                raise AdmissionRefused(self._propulsion_blocked_reason)

            return_def = self._check_readiness(movement_method, return_method)

            reading, elapsed, problem = self._checked_battery()
            if problem is not None:
                record = {
                    "actionId": action_id,
                    "reason": problem,
                    "reading": _causal_reading(reading, elapsed),
                    "recordedAt": self._now_iso(),
                }
                new_state = copy.deepcopy(state)
                refusals = list(new_state.get("refusals", []))
                refusals.append(record)
                new_state["refusals"] = refusals[-_KEEP_REFUSALS:]
                # The causal reading commits before the refusal is reported.
                self._store.save(new_state)
                raise AdmissionRefused(problem, record)

            now = self._now_iso()
            session = {
                "sessionId": self._new_id(),
                "actionId": action_id,
                "bodyId": self._body_id,
                "movementMethod": movement_method,
                "returnMethod": return_method,
                "returnKind": return_def["kind"],
                "policyRevision": self._snapshot.parsed_policy.device_model_id,
                "validationKey": self._snapshot.validation_key,
                "phase": PHASE_ADMITTED,
                "transitions": [{"phase": PHASE_ADMITTED, "reason": "admitted", "occurredAt": now}],
                "departurePoint": None,
                "stepCompletions": [],
                "causalReadings": [],
                "returnReason": None,
                "firstReturnAt": None,
                "absoluteReturnDeadline": None,
                "homeContact": None,
                "alertId": None,
            }
            if return_def["kind"] == "route_based":
                session["departurePoint"] = DeparturePoint(
                    established_at=now,
                    linear_distance=MeasuredValue(0, ROUTE_LINEAR_UNIT),
                    turn=MeasuredValue(0, ROUTE_TURN_UNIT),
                ).to_dict()
            new_state = copy.deepcopy(state)
            if active is not None:
                summaries = list(new_state.get("terminalSummaries", []))
                summaries.append(_terminal_summary(active))
                new_state["terminalSummaries"] = summaries[-_KEEP_TERMINAL_SUMMARIES:]
            new_state["activeSession"] = session
            self._store.save(new_state)
            self._awaiting_completion = False
            self._reset_return_memory()
            self._last_activity = self._monotonic()
            return session["sessionId"]

    def _admit_continuation(self, action_id: str, continues: Any, movement_method: str, return_method: str) -> str:
        """The waiting session takes its loop's next sequence, or the continuation is stale."""
        active = self._state().get("activeSession")
        if (isinstance(active, dict) and _session_shape_ok(active) and active.get("actionId") == action_id
                and active.get("loopWaiting") is not True and active["phase"] == PHASE_MOVING):
            return active["sessionId"]  # an identical retry of an admitted continuation
        if not isinstance(continues, str) or not continues:
            raise AdmissionRefused(STALE_CONTINUATION + ": it names no previous sequence")
        if self._propulsion_blocked_reason is not None:
            raise AdmissionRefused("%s: %s" % (STALE_CONTINUATION, self._propulsion_blocked_reason))
        if not isinstance(active, dict) or not _session_shape_ok(active) or active["phase"] in TERMINAL_PHASES:
            raise AdmissionRefused(STALE_CONTINUATION + ": no Movement Session is waiting away from Home")
        if active["phase"] != PHASE_MOVING or active.get("loopWaiting") is not True:
            raise AdmissionRefused(STALE_CONTINUATION + ": the Movement Session is %s, not waiting" % active["phase"])
        if active.get("bodyId") != self._body_id or active.get("actionId") != continues:
            raise AdmissionRefused(STALE_CONTINUATION + ": the waiting Movement Session followed another sequence")
        if active["movementMethod"] != movement_method or active["returnMethod"] != return_method:
            raise AdmissionRefused(STALE_CONTINUATION + ": it uses other movement or return methods")
        self._check_readiness(movement_method, return_method)
        reading, elapsed, problem = self._checked_battery()
        if problem is not None:
            # Waiting away from Home with a battery problem: stop, save the cause, and go home.
            self._stop_then_record_battery(active, reading, elapsed, problem)
            self._advance_return()
            raise AdmissionRefused(problem)
        entry = {"phase": PHASE_MOVING, "reason": "loop_continued", "occurredAt": self._now_iso()}

        def take(s: Dict[str, Any]) -> None:
            s["actionId"] = action_id
            s["loopWaiting"] = False
            s["guardStopped"] = False  # a new sequence, admitted on its own
            # This sequence's steps number on from the loop's earlier ones, so return retraces them all.
            s["loopStepOffset"] = len(s["stepCompletions"])
            s["transitions"].append(entry)

        self._commit_session(active, take)
        self._awaiting_completion = False
        self._last_activity = self._monotonic()
        return active["sessionId"]

    # ------------------------------------------------------------------
    # 2. authorize_effect
    # ------------------------------------------------------------------

    def authorize_effect(
        self,
        movement_session_id: str,
        effect: Dict[str, Any],
        guard_check: Optional[GuardCheck] = None,
    ) -> Dict[str, Any]:
        """Validate and perform one Driver effect under the movement lock."""
        checked = validate_effect(effect)
        with self._lock:
            if checked["kind"] == EFFECT_STOP:
                # A Stop Effect needs no permissive guard and is always available.
                return self._perform(checked)

            session = self._active_session()
            refusal = self._propulsion_refusal(session, movement_session_id, checked)
            if refusal is not None:
                return {"performed": False, "refused": refusal}
            guard_direction = _guard_direction(checked)
            rule = self._snapshot.parsed_policy.directional_guards.get(guard_direction)
            if rule is None:
                return {"performed": False,
                        "refused": "the registry has no guard for direction %r" % guard_direction}

            # Every required guard, read and judged under registry rules.
            reading = self._read_guard(guard_direction, rule)
            problem = self._guard_problem(reading["reading"], guard_direction, rule, reading["elapsed"])
            if problem is None and guard_check is not None:
                # The final check: under the lock, directly before the effect,
                # with no other read, write, callback, or effect in between.
                started = self._monotonic()
                try:
                    final = guard_check()
                except Exception as exc:  # noqa: BLE001 - any failure is a failed guard
                    final = unavailable("guard check raised %s" % type(exc).__name__)
                reading = {"reading": final, "elapsed": self._monotonic() - started}
                problem = self._guard_problem(final, guard_direction, rule, reading["elapsed"])
            if problem is not None:
                stop = self._guard_stop(session, reading["reading"], checked["purpose"], problem)
                return {"performed": False, "refused": problem, "stop": stop}

            response = self._perform(checked)
            if checked["purpose"] == PURPOSE_MOVEMENT and response.get("performed"):
                self._awaiting_completion = True
                self._last_activity = self._monotonic()
            return response

    # ------------------------------------------------------------------
    # 3. append_step_completion
    # ------------------------------------------------------------------

    def append_step_completion(
        self,
        movement_session_id: str,
        completion: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Durably append one ordered measured Step Completion."""
        with self._lock:
            session = self._require_session(movement_session_id)
            entry = self._append_completion(session, completion)
            self._awaiting_completion = False
            self._last_activity = self._monotonic()
            return entry

    # ------------------------------------------------------------------
    # 4. append_state_transition
    # ------------------------------------------------------------------

    def append_state_transition(
        self,
        movement_session_id: str,
        transition: Dict[str, Any],
    ) -> Dict[str, Any]:
        """Durably append an allowed nonterminal shared-session transition."""
        target = _require_text(transition, "phase")
        reason = _require_text(transition, "reason")
        with self._lock:
            session = self._require_session(movement_session_id)
            last = session["transitions"][-1]
            if last["phase"] == target and last["reason"] == reason:
                return dict(last)  # identical retry
            if target not in _SIBLING_TRANSITIONS.get(session["phase"], ()):
                raise ValueError("%s cannot follow %s" % (target, session["phase"]))
            entry = {"phase": target, "reason": reason, "occurredAt": self._now_iso()}

            def apply(s: Dict[str, Any]) -> None:
                s["transitions"].append(entry)
                s["phase"] = target

            self._commit_session(session, apply)
            self._last_activity = self._monotonic()
            return dict(entry)

    # ------------------------------------------------------------------
    # 5. record_guard_stop
    # ------------------------------------------------------------------

    def record_guard_stop(
        self,
        movement_session_id: str,
        guard_reading: Dict[str, Any],
        resulting_phase: str,
    ) -> Dict[str, Any]:
        """Stop first, then durably record the causal guard and transition."""
        if not isinstance(guard_reading, dict):
            raise ValueError("a guard reading must be a dict")
        if resulting_phase not in (PHASE_MOVING, PHASE_RETURN_IN_PROGRESS, PHASE_ALERTED):
            # moving stops only this sequence: no more propulsion until movement_ended and a new
            # admission (Mates Choose to Move: the Mate replans from where it stopped);
            # return_in_progress ends outward movement; alerted is a Blocked Return Path, which
            # also creates the session's one alert.
            raise ValueError("a guard stop results in %s, %s or %s" % (PHASE_MOVING, PHASE_RETURN_IN_PROGRESS, PHASE_ALERTED))
        with self._lock:
            session = self._require_session(movement_session_id)
            for causal in session["causalReadings"]:
                if causal.get("kind") == "guard" and causal.get("reading") == guard_reading:
                    return {"stopped": causal.get("stopped"), "phase": session["phase"],
                            "repeated": True}
            return self._stop_then_record_guard(session, guard_reading, resulting_phase,
                                                "a guard stopped movement")

    # ------------------------------------------------------------------
    # 6. movement_ended
    # ------------------------------------------------------------------

    def movement_ended(
        self,
        movement_session_id: str,
        reason: str,
        loop: str = LOOP_END,
    ) -> Dict[str, Any]:
        """
        Durably enter return for the shared session and begin return processing.

        With ``loop="continue"`` (Mates Choose to Move), a sequence that completed
        every step, or that a guard stopped, leaves the session waiting away from
        Home for its loop's next sequence instead, still under the Idle_Timeout,
        battery floor and every other rule here. Any other reason, or any other
        loop value, ends the loop and returns.
        """
        if not isinstance(reason, str) or not reason:
            raise ValueError("movement_ended needs a reason")
        with self._lock:
            session = self._require_session(movement_session_id)
            if (loop == LOOP_CONTINUE and reason in LOOP_WAITING_REASONS and session["phase"] == PHASE_MOVING
                    and not self._awaiting_completion and self._propulsion_blocked_reason is None):
                if session.get("loopWaiting") is not True:
                    entry = {"phase": PHASE_MOVING, "reason": "loop_waiting", "occurredAt": self._now_iso()}

                    def wait(s: Dict[str, Any]) -> None:
                        s["loopWaiting"] = True
                        s["transitions"].append(entry)

                    self._commit_session(session, wait)
                # The Idle_Timeout counts from here: the Mate must look and choose in time.
                self._last_activity = self._monotonic()
                return dict(_return_state(self._active_session() or session), loopWaiting=True)
            if session["phase"] in (PHASE_ADMITTED, PHASE_MOVING):
                self._commit_session(session, lambda s: self._enter_return(s, reason))
                session = self._active_session()
            self._advance_return()
            return _return_state(self._active_session() or session)

    # ------------------------------------------------------------------
    # Private: state, readiness, effects, commits
    # ------------------------------------------------------------------

    def _state(self) -> Dict[str, Any]:
        state = self._store.get_state()
        assert state is not None
        return state

    def _active_session(self) -> Optional[Dict[str, Any]]:
        session = self._state().get("activeSession")
        return session if session is not None and _session_shape_ok(session) else None

    def _require_session(self, movement_session_id: str) -> Dict[str, Any]:
        session = self._active_session()
        if session is None or session["sessionId"] != movement_session_id:
            raise ValueError("that is not the active Movement Session")
        return session

    def _check_readiness(self, movement_method: str, return_method: str) -> Dict[str, Any]:
        policy = self._snapshot.parsed_policy
        if not self._snapshot.is_ready():
            raise AdmissionRefused("movement validation has not passed for the active policy")
        if movement_method not in policy.movement_methods:
            raise AdmissionRefused("the registry declares no movement method %r" % movement_method)
        return_def = None
        for candidate in policy.return_methods:
            if candidate.get("id") == return_method:
                return_def = candidate
        if return_def is None:
            raise AdmissionRefused("the registry declares no return method %r" % return_method)
        if movement_method not in return_def.get("compatibleMovementMethods", ()):
            raise AdmissionRefused("%r cannot return from %r" % (return_method, movement_method))
        if return_def.get("kind") not in ("route_based", "self_returning"):
            raise AdmissionRefused("the return method has no known kind")
        try:
            manifest = self._driver.manifest()
        except Exception:  # noqa: BLE001 - an unreadable manifest is not a matching Driver
            manifest = {}
        if (
            not isinstance(manifest, dict)
            or manifest.get("deviceModelId") != policy.device_model_id
            or movement_method not in manifest.get("movementMethods", ())
            or return_method not in manifest.get("returnMethods", ())
        ):
            raise AdmissionRefused("the Driver does not match this device model and methods")
        return return_def

    def _read_battery(self) -> Tuple[Dict[str, Any], float]:
        policy = self._snapshot.parsed_policy
        limit = _value_seconds(policy, policy.battery["responseTimeValue"])
        # Waking the link (after a reboot or a replug, up to a few seconds) is not
        # the reading: wake first, then time the reading alone. Requirement 3.1.
        try:
            wake = getattr(self._driver, "wake", None)
            if wake is not None:
                wake()
        except Exception:  # noqa: BLE001 - a failed wake shows up as a late or unavailable reading
            pass
        started = self._monotonic()
        try:
            reading = self._driver.read_battery(dict(policy.battery), limit)
        except Exception as exc:  # noqa: BLE001 - a failed read is an unavailable reading
            reading = unavailable("battery read raised %s" % type(exc).__name__)
        elapsed = self._monotonic() - started
        if not isinstance(reading, dict):
            reading = unavailable("the battery read returned no reading")
        return reading, elapsed

    def _checked_battery(self) -> Tuple[Dict[str, Any], float, Optional[str]]:
        """A battery reading and its problem; a late, unavailable or invalid one is read once more before it stops anything."""
        reading, elapsed = self._read_battery()
        problem = self._battery_problem(reading, elapsed)
        if problem is not None and problem != BATTERY_BELOW_FLOOR:
            reading, elapsed = self._read_battery()
            problem = self._battery_problem(reading, elapsed)
        return reading, elapsed, problem

    def _battery_problem(self, reading: Dict[str, Any], elapsed: float) -> Optional[str]:
        policy = self._snapshot.parsed_policy
        if elapsed > _value_seconds(policy, policy.battery["responseTimeValue"]):
            return "the battery reading was late"
        if reading.get("available") is not True:
            return "the battery reading was unavailable"
        percent = reading.get("percent")
        if (reading.get("valid") is not True or isinstance(percent, bool)
                or not isinstance(percent, (int, float)) or not math.isfinite(percent)):
            return "the battery reading was invalid"
        floor = self._snapshot.owner_settings.values.get(policy.battery["floorValue"])
        if floor is None or percent < floor:
            return BATTERY_BELOW_FLOOR
        return None

    def _propulsion_refusal(
        self,
        session: Optional[Dict[str, Any]],
        movement_session_id: str,
        effect: Dict[str, Any],
    ) -> Optional[str]:
        if self._propulsion_blocked_reason is not None:
            return self._propulsion_blocked_reason
        if not self._snapshot.is_ready():
            return "movement validation has not passed for the active policy"
        if session is None or session["sessionId"] != movement_session_id:
            return "that is not the active Movement Session"
        phase = session["phase"]
        if phase in TERMINAL_PHASES:
            return "this Movement Session has ended"
        if effect["purpose"] == PURPOSE_MOVEMENT:
            if phase == PHASE_RETURN_IN_PROGRESS:
                return "only return movement is allowed while returning"
            if session.get("loopWaiting") is True:
                return "the session is waiting for its loop's next sequence to be admitted"
            if session.get("guardStopped") is True:
                return "a guard stopped this sequence; the next one needs its own admission"
            if self._awaiting_completion:
                return "the previous step's completion has not been saved"
        elif phase != PHASE_RETURN_IN_PROGRESS:
            return "return movement is allowed only while returning"
        elif self._return_halted_reason is not None:
            return self._return_halted_reason
        return None

    def _perform(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        try:
            response = self._driver.perform_effect(effect)
        except Exception as exc:  # noqa: BLE001 - report the failure as a fact
            response = {"performed": False, "error": type(exc).__name__}
        if not isinstance(response, dict):
            response = {"performed": False, "error": "no response"}
        return response

    def _stop_then_record_guard(
        self,
        session: Optional[Dict[str, Any]],
        reading: Dict[str, Any],
        resulting_phase: str,
        why: str,
        stop_response: Optional[Dict[str, Any]] = None,
    ) -> Dict[str, Any]:
        # 1. Block propulsion in memory. 2. Stop is the next Movement Effect
        # (unless the caller has just performed it). 3. Only then commit the
        # causal reading and transition.
        self._propulsion_blocked_reason = why
        stop = stop_response if stop_response is not None else self._perform(stop_effect(why))
        if session is None:
            return {"stopped": bool(stop.get("stopped", stop.get("performed"))), "phase": None}
        stopped = bool(stop.get("stopped", stop.get("performed")))
        if resulting_phase == PHASE_MOVING and not stopped:
            resulting_phase = PHASE_RETURN_IN_PROGRESS  # a stop that didn't take never leaves a loop waiting
        causal = {
            "kind": "guard",
            "reading": copy.deepcopy(reading),
            "stopped": stopped,
            "resultingPhase": resulting_phase,
            "recordedAt": self._now_iso(),
        }

        def apply(s: Dict[str, Any], state: Dict[str, Any]) -> None:
            if s["phase"] in TERMINAL_PHASES:
                return  # a later reading never revives or rewrites an ended session
            s["causalReadings"].append(causal)
            if s["phase"] in (PHASE_ADMITTED, PHASE_MOVING):
                if resulting_phase == PHASE_MOVING:
                    # Stopped, and no more propulsion in this sequence; movement_ended decides
                    # whether the session waits for the loop's next sequence or returns.
                    s["guardStopped"] = True
                else:
                    self._enter_return(s, "guard_stop")
            if resulting_phase == PHASE_ALERTED:
                self._raise_alert(s, state, "blocked_return_path", "blocked")

        if resulting_phase == PHASE_ALERTED:
            # No later return propulsion, even if this write fails.
            self._return_halted_reason = "the return path is blocked"
        # A failed write leaves propulsion blocked; the stop has already happened.
        self._commit_session(session, apply, stop_on_failure=False, with_state=True)
        # The causal record is durable. Outward movement stays ended; return
        # movement may proceed under its own guards unless the path is blocked.
        self._propulsion_blocked_reason = None
        self._awaiting_completion = False
        return {"stopped": causal["stopped"], "phase": self._active_session()["phase"]}

    def _guard_stop(
        self,
        session: Optional[Dict[str, Any]],
        reading: Dict[str, Any],
        purpose: str,
        problem: str,
    ) -> Dict[str, Any]:
        """
        An unsafe guard while moving out stops that sequence, and movement_ended
        then decides whether its loop waits or the Body returns; on the way home
        it is a Blocked Return Path: the pending return movement cannot proceed.
        """
        resulting = PHASE_ALERTED if purpose == PURPOSE_RETURN else PHASE_MOVING
        return self._stop_then_record_guard(session, dict(reading, problem=problem), resulting, problem)

    def _guard_problem(
        self,
        reading: Any,
        guard_direction: str,
        rule: Dict[str, Any],
        elapsed: float,
    ) -> Optional[str]:
        """None when the reading is safe under the registry rule; otherwise why not."""
        policy = self._snapshot.parsed_policy
        if not isinstance(reading, dict):
            return "no guard reading"
        if elapsed > _value_seconds(policy, rule["responseTimeValue"]):
            return "the guard reading was late"
        if reading.get("available") is not True:
            return "the guard reading was unavailable"
        if reading.get("valid") is not True:
            return "the guard reading was invalid"
        if reading.get("direction") != guard_direction:
            return "the guard reading was for another direction"
        age = reading.get("ageSeconds")
        if isinstance(age, bool) or not isinstance(age, (int, float)) or not math.isfinite(age) or age < 0:
            return "the guard reading has no age"
        if age > _value_seconds(policy, rule["freshnessValue"]):
            return "the guard reading was stale"
        conditions = reading.get("conditions")
        if not isinstance(conditions, list) or not all(isinstance(c, str) for c in conditions):
            return "the guard reading lists no conditions"
        classification = rule.get("classification")
        stops = classification.get("stopConditions") if isinstance(classification, dict) else None
        if not isinstance(stops, list) or not stops:
            return "the registry classifies no stop conditions for %r" % guard_direction
        active = [c for c in conditions if c in stops]
        if active:
            return "unsafe: %s" % ", ".join(active)
        if reading.get("safe") is False:
            return "the Driver reported the path unsafe"
        return None

    def _raise_alert(self, s: Dict[str, Any], state: Dict[str, Any], reason: str, return_status: str) -> None:
        """Mutates copies into Alerted with the session's one Missed Return Alert."""
        if s["phase"] in TERMINAL_PHASES or s.get("alertId"):
            return
        policy = self._snapshot.parsed_policy
        signal = policy.local_alert_signal
        now = self._now_iso()
        alert_id = "return-alert:%s" % s["sessionId"]
        alert = MissedReturnAlert(
            alert_id=alert_id,
            movement_session_id=s["sessionId"],
            reason=reason,
            absolute_return_deadline=s.get("absoluteReturnDeadline") or "",
            return_status=return_status,
            home_status="unconfirmed",
            created_at=now,
            local_signal={
                "patternId": signal["patternId"],
                "declaredOutputs": list(signal["outputs"]),
                "reservedRepetitions": 0,
                "cap": int(policy.values[signal["repetitionCapValue"]].model_default),
                "lastAttemptAt": None,
            },
            cloud_delivery={"status": "pending", "attempts": 0, "nextAttemptAt": now, "acknowledgedAt": None},
        ).to_dict()
        s["phase"] = PHASE_ALERTED
        s["alertId"] = alert_id
        s["transitions"].append({"phase": PHASE_ALERTED, "reason": reason, "occurredAt": now})
        alerts = [a for a in state.get("pendingAlerts", []) if a.get("alertId") != alert_id]
        alerts.append(alert)
        state["pendingAlerts"] = alerts

    def _enter_return(self, session: Dict[str, Any], reason: str) -> None:
        """Mutates a session copy into Return_In_Progress with its one deadline."""
        if session["phase"] in (PHASE_RETURN_IN_PROGRESS,) + TERMINAL_PHASES:
            return
        policy = self._snapshot.parsed_policy
        now = self._wall_clock()
        deadline_seconds = _setting_seconds(self._snapshot, policy.timing["returnDeadlineValue"])
        session["phase"] = PHASE_RETURN_IN_PROGRESS
        if session.get("loopWaiting") is True:
            session["loopWaiting"] = False  # a returning session never takes another sequence
        session["returnReason"] = reason
        # The outing's own Step Completions end here; return's own follow (route retrace), numbered on from them:
        # a loop's sequence offset applies to its outward sequences only (2026-11-24: left in place, it refused
        # the first return step as out of order, and the return halted where it stood).
        session["returnFromStep"] = len(session["stepCompletions"])
        session.pop("loopStepOffset", None)
        session["firstReturnAt"] = _iso(now)
        session["absoluteReturnDeadline"] = _iso(now + deadline_seconds)
        session["transitions"].append(
            {"phase": PHASE_RETURN_IN_PROGRESS, "reason": reason, "occurredAt": _iso(now)})

    # ------------------------------------------------------------------
    # Internal: timers, restart recovery, and the two return strategies.
    # The Local Device Agent drives these through supervise() and
    # recover_after_restart(); siblings never call them.
    # ------------------------------------------------------------------

    def _reset_return_memory(self) -> None:
        self._last_battery_poll = None
        self._self_return_attempts = 0
        self._last_self_return = None
        self._return_halted_reason = None

    def _tick(self) -> None:
        """One supervision pass. Call at least once a second while away from Home."""
        with self._lock:
            if self._propulsion_blocked_reason in (_AWAITING_RECOVERY, _MALFORMED_SESSION):
                return  # nothing happens before restart recovery's Safe Stop
            self._service_alerts()
            session = self._active_session()
            if session is None or session["phase"] in TERMINAL_PHASES:
                return
            returning = session["phase"] == PHASE_RETURN_IN_PROGRESS
            if self._propulsion_blocked_reason is not None and not returning:
                return
            now = self._monotonic()
            policy = self._snapshot.parsed_policy
            poll_every = _value_seconds(policy, policy.battery["pollingIntervalValue"])
            if self._last_battery_poll is None or now - self._last_battery_poll >= poll_every:
                self._last_battery_poll = now
                reading, elapsed, problem = self._checked_battery()
                if problem is not None and session["phase"] in (PHASE_ADMITTED, PHASE_MOVING):
                    # Routine readings stay in memory; a stop-causing one is
                    # saved only after the Stop Effect.
                    self._stop_then_record_battery(session, reading, elapsed, problem)
                    session = self._active_session()
            if session is not None and session["phase"] in (PHASE_ADMITTED, PHASE_MOVING):
                idle_limit = _setting_seconds(self._snapshot, policy.timing["idleTimeoutValue"])
                if now - self._last_activity >= idle_limit:
                    self._commit_session(session, lambda s: self._enter_return(s, "idle_timeout"))
            self._advance_return()

    def _recover(self) -> Dict[str, Any]:
        """
        After a restart: Safe Stop is the next Movement Effect, before any
        write; then resume return with the saved deadline, or create the
        deadline if this is the session's first return.
        """
        with self._lock:
            raw = self._state().get("activeSession")
            if raw is None:
                return {"recovered": False, "reason": "no Movement Session"}
            if not _session_shape_ok(raw):
                self._perform(stop_effect("recovery: the saved Movement Session is malformed"))
                return {"recovered": False, "reason": "the saved Movement Session is malformed"}
            if raw["phase"] in TERMINAL_PHASES:
                return {"recovered": False, "reason": "the Movement Session has ended"}
            self._perform(stop_effect("recovery after restart"))
            self._propulsion_blocked_reason = None
            self._awaiting_completion = False
            self._reset_return_memory()
            if raw["phase"] in (PHASE_ADMITTED, PHASE_MOVING):
                self._commit_session(raw, lambda s: self._enter_return(s, "restart"))
            self._advance_return()
            return {"recovered": True, "state": _return_state(self._active_session() or raw)}

    def _stop_then_record_battery(
        self,
        session: Dict[str, Any],
        reading: Dict[str, Any],
        elapsed: float,
        problem: str,
    ) -> None:
        self._propulsion_blocked_reason = problem
        stop = self._perform(stop_effect(problem))
        causal = {
            "kind": "battery",
            "reading": _causal_reading(reading, elapsed),
            "problem": problem,
            "stopped": bool(stop.get("stopped", stop.get("performed"))),
            "resultingPhase": PHASE_RETURN_IN_PROGRESS,
            "recordedAt": self._now_iso(),
        }

        def apply(s: Dict[str, Any]) -> None:
            s["causalReadings"].append(causal)
            self._enter_return(s, "battery")

        self._commit_session(session, apply, stop_on_failure=False)
        self._propulsion_blocked_reason = None
        self._awaiting_completion = False

    def _halt_return(self, why: str) -> None:
        """Stop and allow no more return propulsion this session. Never guesses."""
        if self._return_halted_reason is None:
            self._return_halted_reason = why
            self._perform(stop_effect(why))

    def _advance_return(self) -> None:
        """Takes at most one bounded return step. Safe to call repeatedly."""
        session = self._active_session()
        if session is None or session["phase"] != PHASE_RETURN_IN_PROGRESS:
            return
        if self._confirm_home(session):
            return
        deadline = _parse_iso(session.get("absoluteReturnDeadline"))
        if deadline is None:
            self._halt_return("the session has no valid return deadline")
            return
        if self._wall_clock() >= deadline:
            self._deadline_alert(session)
            return
        if self._propulsion_blocked_reason is not None or self._return_halted_reason is not None:
            return
        if session["returnKind"] == "self_returning":
            self._advance_self_return(session)
        else:
            self._advance_route_return(session)

    def _confirm_home(self, session: Dict[str, Any]) -> bool:
        """
        Accepts Home Contact only from fresh, valid Driver evidence that names
        this Body and Movement Session and uses the registry's method. The
        evidence and the returned transition commit together.
        """
        policy = self._snapshot.parsed_policy
        # The registry declares no Home-contact timing of its own; the read is
        # a sensor packet like the battery's, so the battery response time bounds it.
        limit = _value_seconds(policy, policy.battery["responseTimeValue"])
        rule = dict(policy.home_contact, bodyId=self._body_id, movementSessionId=session["sessionId"])
        started = self._monotonic()
        try:
            evidence = self._driver.read_home_contact(rule, limit)
        except Exception:  # noqa: BLE001 - no evidence is not Home
            return False
        elapsed = self._monotonic() - started
        if _home_problem(evidence, policy.home_contact, self._body_id, session["sessionId"], elapsed, limit):
            return False
        now = self._now_iso()
        contact = {
            "method": policy.home_contact["method"],
            "confirmedAt": now,
            "ageSeconds": evidence["ageSeconds"],
        }

        def apply(s: Dict[str, Any]) -> None:
            if s["phase"] != PHASE_RETURN_IN_PROGRESS:
                return
            s["homeContact"] = contact
            s["phase"] = PHASE_RETURNED
            s["transitions"].append({"phase": PHASE_RETURNED, "reason": "home_contact", "occurredAt": now})

        try:
            self._commit_session(session, apply, stop_on_failure=False)
        except Exception:  # noqa: BLE001 - a failed commit leaves the session returning
            return False
        self._return_halted_reason = None
        self._propulsion_blocked_reason = None
        return True

    def _deadline_alert(self, session: Dict[str, Any]) -> None:
        """At the deadline without Home: stop, then commit the one alert before any signal or delivery."""
        self._return_halted_reason = "the absolute return deadline has passed"
        self._perform(stop_effect("the absolute return deadline has passed"))
        try:
            self._commit_session(
                session,
                lambda s, st: self._raise_alert(s, st, "return_deadline_reached", "deadline_reached"),
                stop_on_failure=False,
                with_state=True,
            )
        except Exception:  # noqa: BLE001 - retried on the next pass; nothing moves meanwhile
            pass

    def _service_alerts(self) -> None:
        for alert in list(self._state().get("pendingAlerts", [])):
            if isinstance(alert, dict) and isinstance(alert.get("alertId"), str):
                self._signal_alert(alert)
                self._deliver_alert(alert)
        self._resolve_alerts_at_home()

    def _resolve_alerts_at_home(self) -> None:
        """
        A Missed Return Alert stays active until Animates has acknowledged it and
        the board then confirms Home Contact while no Movement Session is out
        (Requirement 4.13). Then it ends by itself: the board drops it from its
        pending alerts and keeps a short record of it.
        """
        acknowledged = [a for a in self._state().get("pendingAlerts", [])
                        if isinstance(a, dict) and isinstance(a.get("alertId"), str)
                        and (a.get("cloudDelivery") or {}).get("status") == "acknowledged"]
        if not acknowledged:
            return
        session = self._active_session()
        if session is not None and session["phase"] not in TERMINAL_PHASES:
            return  # something is out: a later return decides, not this check
        now = self._monotonic()
        if self._last_alert_home_check is not None and now - self._last_alert_home_check < ALERT_HOME_CHECK_SECONDS:
            return
        self._last_alert_home_check = now
        policy = self._snapshot.parsed_policy
        limit = _value_seconds(policy, policy.battery["responseTimeValue"])
        session_id = acknowledged[-1].get("movementSessionId")
        rule = dict(policy.home_contact, bodyId=self._body_id, movementSessionId=session_id)
        try:
            wake = getattr(self._driver, "wake", None)
            if wake is not None:
                wake()
        except Exception:  # noqa: BLE001 - judged by the reading
            pass
        started = self._monotonic()
        try:
            evidence = self._driver.read_home_contact(rule, limit)
        except Exception:  # noqa: BLE001 - no evidence is not Home
            return
        elapsed = self._monotonic() - started
        if _home_problem(evidence, policy.home_contact, self._body_id, session_id, elapsed, limit):
            return
        resolved_at = self._now_iso()
        ids = {a["alertId"] for a in acknowledged}
        new_state = copy.deepcopy(self._state())
        new_state["pendingAlerts"] = [a for a in new_state.get("pendingAlerts", [])
                                      if not (isinstance(a, dict) and a.get("alertId") in ids)]
        record = [{"alertId": a["alertId"], "movementSessionId": a.get("movementSessionId"), "reason": a.get("reason"),
                   "createdAt": a.get("createdAt"), "resolvedAt": resolved_at, "resolvedBy": "home_contact"}
                  for a in acknowledged]
        kept = [r for r in new_state.get("resolvedAlerts", []) if isinstance(r, dict)]
        new_state["resolvedAlerts"] = (kept + record)[-RESOLVED_ALERTS_KEPT:]
        try:
            self._store.save(new_state)
        except Exception:  # noqa: BLE001 - tried again at the next check
            pass

    def _signal_alert(self, alert: Dict[str, Any]) -> None:
        """Reserve one repetition durably, then play it. Never more than the cap, across restarts."""
        policy = self._snapshot.parsed_policy
        signal = alert.get("localSignal") or {}
        cap = int(policy.values[policy.local_alert_signal["repetitionCapValue"]].model_default)
        reserved = signal.get("reservedRepetitions")
        if not isinstance(reserved, int) or reserved >= min(cap, int(signal.get("cap", cap))):
            return
        gap = _value_seconds(policy, policy.local_alert_signal["repetitionGapValue"])
        last = _parse_iso(signal.get("lastAttemptAt"))
        now = self._wall_clock()
        if last is not None and now - last < gap:
            return

        def reserve(a: Dict[str, Any]) -> None:
            a["localSignal"]["reservedRepetitions"] = reserved + 1
            a["localSignal"]["lastAttemptAt"] = _iso(now)

        if not self._commit_alert(alert["alertId"], reserve):
            return  # unreserved repetitions are never played
        outputs = [o for o in signal.get("declaredOutputs", []) if o in policy.local_alert_signal["outputs"]]
        try:
            self._driver.play_local_alert({"patternId": signal.get("patternId")}, outputs)
        except Exception:  # noqa: BLE001 - a failed repetition still counts toward the cap
            pass

    def _deliver_alert(self, alert: Dict[str, Any]) -> None:
        """Send the same alert until the service's acknowledgment is saved locally."""
        delivery = alert.get("cloudDelivery") or {}
        if delivery.get("status") == "acknowledged" or self._alert_sender is None:
            return
        now = self._wall_clock()
        due = _parse_iso(delivery.get("nextAttemptAt"))
        floor = self._delivery_floor.get(alert["alertId"])
        if (due is not None and now < due) or (floor is not None and now < floor):
            return
        try:
            acknowledged = self._alert_sender(_alert_payload(alert, self._body_id)) is True
        except Exception:  # noqa: BLE001 - any failure leaves the alert pending
            acknowledged = False
        attempts = int(delivery.get("attempts", 0)) + 1
        if acknowledged:
            def mark(a: Dict[str, Any]) -> None:
                a["cloudDelivery"].update(status="acknowledged", attempts=attempts, acknowledgedAt=_iso(now))
        else:
            wait = _delivery_delay(self._snapshot.parsed_policy.cloud_delivery, attempts)

            def mark(a: Dict[str, Any]) -> None:
                a["cloudDelivery"].update(status="pending", attempts=attempts, nextAttemptAt=_iso(now + wait))
        if self._commit_alert(alert["alertId"], mark):
            self._delivery_floor.pop(alert["alertId"], None)
        else:
            # Unsaved: stays pending and is redelivered (the service de-duplicates),
            # but not before the shortest retry delay.
            self._delivery_floor[alert["alertId"]] = now + _delivery_delay(
                self._snapshot.parsed_policy.cloud_delivery, 1)

    def _commit_alert(self, alert_id: str, mutate: Callable[[Dict[str, Any]], None]) -> bool:
        new_state = copy.deepcopy(self._state())
        for alert in new_state.get("pendingAlerts", []):
            if alert.get("alertId") == alert_id:
                mutate(alert)
                break
        else:
            return False
        try:
            self._store.save(new_state)
        except Exception:  # noqa: BLE001
            return False
        return True

    def _advance_self_return(self, session: Dict[str, Any]) -> None:
        policy = self._snapshot.parsed_policy
        retries = int(policy.values[policy.return_retries["countValue"]].model_default)
        interval = _value_seconds(policy, policy.return_retries["intervalValue"])
        now = self._monotonic()
        if self._self_return_attempts > retries:
            return  # the first command and every retry have been sent
        if self._last_self_return is not None and now - self._last_self_return < interval:
            return
        # Only the registry-declared return command; no route state is used.
        effect = validate_effect({
            "kind": EFFECT_PROPULSION,
            "purpose": PURPOSE_RETURN,
            "direction": "self_return",
            "parameters": {"returnMethod": session["returnMethod"]},
        })
        self._self_return_attempts += 1
        self._last_self_return = now
        self._perform(effect)

    def _can_self_return(self) -> bool:
        """Whether the model has a return of its own (Seek Dock) to fall back on when its route is blocked."""
        return any(method.get("kind") == "self_returning" for method in self._snapshot.parsed_policy.return_methods)

    def _route_blocked(self, session: Dict[str, Any], reading: Dict[str, Any], problem: str,
                       stop_response: Optional[Dict[str, Any]] = None) -> None:
        """
        A guard blocked the route home. A bump alone (not an edge, a lifted wheel or a reading that failed) is backed
        off and the route tried again, up to ROUTE_BUMP_RETRIES times: a Roomba bumps furniture all day. Otherwise,
        with a return of the model's own, stop, record the cause, and hand the rest of the way to it (the deadline
        alert still follows if that fails too); without one, it is a Blocked Return Path, as before.
        """
        # Only what stopped it counts: "unsafe: a, b" names the guard's own stop conditions, not every condition read
        # (a light bumper lit beside the path is read, but doesn't stop a drive home).
        stopped_by = [c.strip() for c in problem[len("unsafe:"):].split(",")] if problem.startswith("unsafe:") else []
        bump_only = bool(stopped_by) and all(c.startswith("bumperContact") for c in stopped_by)
        bumps = session.get("routeBumps") if isinstance(session.get("routeBumps"), int) else 0
        if bump_only and bumps < ROUTE_BUMP_RETRIES and "reverse" in self._snapshot.parsed_policy.directional_guards:
            self._stop_then_record_guard(session, dict(reading, problem=problem), PHASE_RETURN_IN_PROGRESS, problem,
                                         stop_response=stop_response)
            current = self._active_session()
            if current is not None:
                def back_off(s: Dict[str, Any]) -> None:
                    s["routeBumps"] = bumps + 1
                    s["routeBackOff"] = True
                self._commit_session(current, back_off, stop_on_failure=False)
            return
        if not self._can_self_return():
            if stop_response is None:
                self._guard_stop(session, reading, PURPOSE_RETURN, problem)
            else:
                self._stop_then_record_guard(session, dict(reading, problem=problem), PHASE_ALERTED, problem,
                                             stop_response=stop_response)
                self._return_halted_reason = "the return path is blocked"
            return
        self._stop_then_record_guard(session, dict(reading, problem=problem), PHASE_RETURN_IN_PROGRESS, problem,
                                     stop_response=stop_response)
        current = self._active_session()
        if current is not None and current.get("routeBlocked") is not True:
            self._commit_session(current, lambda s: s.__setitem__("routeBlocked", True), stop_on_failure=False)

    def _advance_route_return(self, session: Dict[str, Any]) -> None:
        if session.get("routeBlocked") is True:
            # The route home was blocked: the model's own return from here (Seek Dock and its retries).
            self._advance_self_return(session)
            return
        if session.get("routeBackOff") is True:
            # After a bump: back straight off a little under the reverse guard, then the route is planned again from there.
            self._commit_session(session, lambda s: s.__setitem__("routeBackOff", False), stop_on_failure=False)
            session = self._active_session() or session
            effect = validate_effect({"kind": EFFECT_PROPULSION, "purpose": PURPOSE_RETURN, "direction": "reverse",
                                      "parameters": {"targetLinearMm": ROUTE_BACK_OFF_MM, "speedMmPerS": 100.0,
                                                     "maxSeconds": ROUTE_BACK_OFF_MM / 100.0 * 2.0 + 2.0}})
            rule = self._snapshot.parsed_policy.directional_guards["reverse"]
            reading = self._read_guard("reverse", rule)
            problem = self._guard_problem(reading["reading"], "reverse", rule, reading["elapsed"])
            if problem is not None:
                self._route_blocked(session, reading["reading"], problem)
                return
            self._run_return_step(session, effect, "reverse", rule, _operation_target(effect) or {"linear": ROUTE_BACK_OFF_MM, "maxSeconds": 4.0})
            return
        completions = session["stepCompletions"]
        problem = _route_facts_problem(session.get("departurePoint"), completions)
        if problem is not None:
            self._halt_return(problem)
            return
        try:
            plan = self._driver.reconstruct_return(
                copy.deepcopy(session["departurePoint"]),
                copy.deepcopy(completions),
                self._route_policy(session),
            )
        except Exception as exc:  # noqa: BLE001 - an unplannable route halts return
            plan = {"valid": False, "reason": "reconstruction raised %s" % type(exc).__name__}
        if not isinstance(plan, dict) or plan.get("valid") is not True or not isinstance(plan.get("operations"), list):
            self._halt_return("the route home could not be rebuilt: %s"
                              % (plan.get("reason") if isinstance(plan, dict) else "no plan"))
            return
        if not plan["operations"]:
            return  # route complete; Home confirmation is task 5.1
        try:
            effect = validate_effect(plan["operations"][0])
        except ValueError as error:
            self._halt_return("the Driver planned an invalid return operation: %s" % error)
            return
        if effect["kind"] != EFFECT_PROPULSION or effect["purpose"] != PURPOSE_RETURN:
            self._halt_return("the Driver planned something other than return movement")
            return
        if effect["direction"] == "self_return":
            # Back at the origin, the Driver hands over to the model's own docking: the same
            # command and fixed retry schedule as a self-returning session.
            self._advance_self_return(session)
            return
        guard_direction = _guard_direction(effect)
        rule = self._snapshot.parsed_policy.directional_guards.get(guard_direction)
        if rule is None:
            self._halt_return("no registry guard covers return direction %r" % effect["direction"])
            return
        reading = self._read_guard(guard_direction, rule)
        problem = self._guard_problem(reading["reading"], guard_direction, rule, reading["elapsed"])
        if problem is not None:
            # Stop first; then save the cause, and either hand over to the model's own return or alert.
            self._route_blocked(session, reading["reading"], problem)
            return
        target = _operation_target(effect)
        if target is None:
            self._halt_return("the Driver planned a return operation without a bounded target and time cap")
            return
        self._run_return_step(session, effect, guard_direction, rule, target)

    def _run_return_step(
        self,
        session: Dict[str, Any],
        effect: Dict[str, Any],
        guard_direction: str,
        rule: Dict[str, Any],
        target: Dict[str, float],
    ) -> None:
        """
        Start one bounded step, then sample the guards and the measurement
        every monitoring interval until the target, a guard failure, a failed
        measurement, or the step's time cap. Stop is always the next effect;
        the measured step and any cause are saved only after it.
        """
        policy = self._snapshot.parsed_policy
        interval = _value_seconds(policy, rule["monitoringIntervalValue"])
        measure_rule = {"direction": effect["direction"]}
        try:
            baseline = self._driver.begin_step_measurement(measure_rule)
        except Exception as exc:  # noqa: BLE001
            self._halt_return("return measurement could not start: %s" % type(exc).__name__)
            return
        started = self._monotonic()
        response = self._perform(effect)
        guard_failure = None  # type: Optional[Tuple[Dict[str, Any], str]]
        failure = None  # type: Optional[str]
        if not response.get("performed"):
            failure = "the return operation did not start"
        while failure is None and guard_failure is None:
            self._sleep(interval)
            reading = self._read_guard(guard_direction, rule)
            problem = self._guard_problem(reading["reading"], guard_direction, rule, reading["elapsed"])
            if problem is not None:
                guard_failure = (reading["reading"], problem)
                break
            progress = self._measure(baseline, measure_rule)
            if progress is None:
                failure = "the return step could not be measured"
            elif _reached(progress, target):
                break
            elif self._monotonic() - started > target["maxSeconds"]:
                failure = "the return step ran past its time cap"
        why = guard_failure[1] if guard_failure is not None else (failure or "return step complete")
        stop = self._perform(stop_effect(why))
        stopped = bool(stop.get("stopped", stop.get("performed")))
        final = self._measure(baseline, measure_rule)
        if final is not None:
            try:
                # Whatever actually moved is a measured fact, even a partial step.
                self._append_completion(session, {
                    "sequence": len(session["stepCompletions"]) + 1,
                    "linearDistance": {"value": final[0], "unit": ROUTE_LINEAR_UNIT},
                    "turn": {"value": final[1], "unit": ROUTE_TURN_UNIT},
                })
            except (ValueError, OSError) as error:
                failure = failure or "the return step could not be saved: %s" % error
        else:
            failure = failure or "the return step could not be measured"
        if guard_failure is not None:
            current = self._active_session()
            if current is not None:
                try:
                    self._route_blocked(current, guard_failure[0], guard_failure[1], stop_response=stop)
                except OSError:
                    self._return_halted_reason = "the return path is blocked"  # propulsion stays frozen; the deadline alert follows
            return
        if not stopped:
            failure = failure or "the return step could not be stopped"
        if failure is not None:
            self._return_halted_reason = failure  # already stopped above

    def _measure(self, baseline: Any, rule: Dict[str, Any]) -> Optional[Tuple[float, float]]:
        try:
            measured = self._driver.measure_step_completion(baseline, rule)
        except Exception:  # noqa: BLE001 - an unreadable measurement is no measurement
            return None
        if not isinstance(measured, dict) or measured.get("valid") is not True:
            return None
        try:
            linear = _measured(measured.get("linearDistance"), ROUTE_LINEAR_UNIT, "linearDistance")
            turn = _measured(measured.get("turn"), ROUTE_TURN_UNIT, "turn")
        except ValueError:
            return None
        return float(linear["value"]), float(turn["value"])

    def _route_policy(self, session: Dict[str, Any]) -> Dict[str, Any]:
        outward = session.get("returnFromStep")
        return {
            "deviceModelId": self._snapshot.parsed_policy.device_model_id,
            "returnMethod": session["returnMethod"],
            "units": {"linearDistance": ROUTE_LINEAR_UNIT, "turn": ROUTE_TURN_UNIT},
            "settings": dict(self._snapshot.owner_settings.values),
            "guards": sorted(self._snapshot.parsed_policy.directional_guards),
            **({"outwardSteps": outward} if isinstance(outward, int) and not isinstance(outward, bool) else {}),
        }

    def _read_guard(self, direction: str, rule: Dict[str, Any]) -> Dict[str, Any]:
        """Reads one direction's guards and times the read. Judging is _guard_problem's."""
        policy = self._snapshot.parsed_policy
        limit = _value_seconds(policy, rule["responseTimeValue"])
        started = self._monotonic()
        try:
            reading = self._driver.read_guards(direction, dict(rule), limit)
        except Exception as exc:  # noqa: BLE001 - a failed read is an unsafe reading
            reading = unavailable("guard read raised %s" % type(exc).__name__)
        if not isinstance(reading, dict):
            reading = unavailable("the guard read returned no reading")
        return {"reading": reading, "elapsed": self._monotonic() - started}

    def _append_completion(self, session: Dict[str, Any], completion: Dict[str, Any]) -> Dict[str, Any]:
        if session["phase"] not in (PHASE_ADMITTED, PHASE_MOVING, PHASE_RETURN_IN_PROGRESS):
            raise ValueError("this Movement Session no longer accepts Step Completions")
        entry = _checked_completion(completion)
        existing = session["stepCompletions"]
        # In a Movement_Loop each sequence numbers its own steps from 1; the route numbers on across the loop.
        offset = session.get("loopStepOffset")
        if isinstance(offset, int) and not isinstance(offset, bool) and offset > 0:
            entry["sequence"] += offset
        index = entry["sequence"] - 1
        if index < len(existing):
            if _same_completion(existing[index], entry):
                return dict(existing[index])  # identical retry
            raise ValueError("sequence %d already has a different completion" % entry["sequence"])
        if index != len(existing):
            raise ValueError("the next Step Completion is sequence %d" % (len(existing) + 1))
        entry["completedAt"] = completion.get("completedAt") or self._now_iso()
        self._commit_session(session, lambda s: s["stepCompletions"].append(entry))
        return dict(entry)

    def _commit_session(
        self,
        session: Dict[str, Any],
        apply: Callable[..., None],
        stop_on_failure: bool = True,
        with_state: bool = False,
    ) -> None:
        """Applies a change to copies and commits it; memory follows only on success.
        With ``with_state`` the change also receives the whole state copy."""
        new_state = copy.deepcopy(self._state())
        target = new_state["activeSession"]
        if target is None or target.get("sessionId") != session["sessionId"]:
            raise ValueError("that is not the active Movement Session")
        if with_state:
            apply(target, new_state)  # type: ignore[call-arg]
        else:
            apply(target)
        try:
            self._store.save(new_state)
        except Exception:
            # The previous snapshot stays authoritative. Movement may still be
            # active, so stop and freeze propulsion until a required write commits.
            self._propulsion_blocked_reason = "a required safety write failed"
            if stop_on_failure:
                self._perform(stop_effect("a required safety write failed"))
            raise
        if self._propulsion_blocked_reason == "a required safety write failed":
            self._propulsion_blocked_reason = None

    def _now_iso(self) -> str:
        return _iso(self._wall_clock())


# ---------------------------------------------------------------------------
# Supervisor helpers
# ---------------------------------------------------------------------------

_SESSION_KEYS = (
    "sessionId", "actionId", "bodyId", "movementMethod", "returnMethod", "returnKind",
    "phase", "transitions", "stepCompletions", "causalReadings",
)
_PHASES = (PHASE_ADMITTED, PHASE_MOVING, PHASE_RETURN_IN_PROGRESS) + TERMINAL_PHASES


def _session_shape_ok(session: Any) -> bool:
    if not isinstance(session, dict):
        return False
    if any(key not in session for key in _SESSION_KEYS):
        return False
    if session["phase"] not in _PHASES or session["returnKind"] not in ("route_based", "self_returning"):
        return False
    if not all(isinstance(session[k], list) for k in ("transitions", "stepCompletions", "causalReadings")):
        return False
    if not session["transitions"]:
        return False
    if session["returnKind"] == "route_based":
        point = session.get("departurePoint")
        if not isinstance(point, dict) or point.get("kind") != "movement_session_zero":
            return False
    elif session.get("departurePoint") is not None:
        return False
    return True


def _require_text(source: Any, key: str) -> str:
    if not isinstance(source, dict):
        raise ValueError("expected a dict with %r" % key)
    value = source.get(key)
    if not isinstance(value, str) or not value:
        raise ValueError("%r must be a non-empty string" % key)
    return value


def _measured(raw: Any, unit: str, label: str) -> Dict[str, Any]:
    if not isinstance(raw, dict) or set(raw.keys()) != {"value", "unit"}:
        raise ValueError("%s must be exactly {value, unit}" % label)
    value = raw["value"]
    if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
        raise ValueError("%s must be a finite number" % label)
    if raw["unit"] != unit:
        raise ValueError("%s must be in %s" % (label, unit))
    return {"value": value, "unit": unit}


def _checked_completion(completion: Any) -> Dict[str, Any]:
    if not isinstance(completion, dict):
        raise ValueError("a Step Completion must be a dict")
    allowed = {"sequence", "linearDistance", "turn", "completedAt"}
    extra = set(completion.keys()) - allowed
    if extra:
        # No raw encoder value, sampled pose, waypoint, or model counter is stored.
        raise ValueError("a Step Completion carries only sequence, measured distance and turn (got %s)"
                         % sorted(extra))
    sequence = completion.get("sequence")
    if isinstance(sequence, bool) or not isinstance(sequence, int) or sequence < 1:
        raise ValueError("sequence must be a positive integer")
    return {
        "sequence": sequence,
        "linearDistance": _measured(completion.get("linearDistance"), ROUTE_LINEAR_UNIT, "linearDistance"),
        "turn": _measured(completion.get("turn"), ROUTE_TURN_UNIT, "turn"),
    }


def _same_completion(saved: Dict[str, Any], entry: Dict[str, Any]) -> bool:
    return (saved.get("sequence") == entry["sequence"]
            and saved.get("linearDistance") == entry["linearDistance"]
            and saved.get("turn") == entry["turn"])


def _guard_direction(effect: Dict[str, Any]) -> str:
    """
    The registry guard an effect runs under: the one it names, or its own
    direction. A Driver names the guard for movements the registry lists no
    guard for (a turn in place runs under the forward guards on a Roomba).
    """
    named = effect.get("parameters", {}).get("guardDirection")
    return named if isinstance(named, str) and named else effect["direction"]


def _causal_reading(reading: Dict[str, Any], elapsed: float) -> Dict[str, Any]:
    kept = {k: reading.get(k) for k in ("available", "valid", "percent", "reason") if k in reading}
    kept["responseSeconds"] = round(elapsed, 4)
    return kept


def _value_seconds(policy: ParsedPolicy, name: str) -> float:
    rv = policy.values[name]
    seconds = _to_seconds(rv.model_default, rv.unit)
    if seconds is None:
        raise ValueError("%s is not a time value" % name)
    return seconds


def _setting_seconds(snapshot: PolicySnapshot, name: str) -> float:
    rv = snapshot.parsed_policy.values[name]
    active = snapshot.owner_settings.values.get(name, rv.model_default)
    seconds = _to_seconds(active, rv.unit)
    if seconds is None:
        raise ValueError("%s is not a time value" % name)
    return seconds


def _iso(posix_seconds: float) -> str:
    moment = datetime.datetime.fromtimestamp(posix_seconds, tz=datetime.timezone.utc)
    return moment.strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def _parse_iso(text: Any) -> Optional[float]:
    if not isinstance(text, str):
        return None
    try:
        moment = datetime.datetime.strptime(text, "%Y-%m-%dT%H:%M:%S.%fZ")
    except ValueError:
        return None
    return moment.replace(tzinfo=datetime.timezone.utc).timestamp()


def _route_facts_problem(departure_point: Any, completions: Any) -> Optional[str]:
    """Route return uses only the zero origin and ordered measured completions."""
    if not isinstance(departure_point, dict) or departure_point.get("kind") != "movement_session_zero":
        return "the route has no zero Departure Point"
    for field, unit in (("linearDistance", ROUTE_LINEAR_UNIT), ("turn", ROUTE_TURN_UNIT)):
        origin = departure_point.get(field)
        if not isinstance(origin, dict) or origin.get("value") != 0 or origin.get("unit") != unit:
            return "the Departure Point is not the zero origin"
    if not isinstance(completions, list):
        return "the route's Step Completions are malformed"
    for position, entry in enumerate(completions, start=1):
        try:
            checked = _checked_completion(
                {k: v for k, v in entry.items() if k != "completedAt"} if isinstance(entry, dict) else entry)
        except ValueError as error:
            return "Step Completion %d is malformed: %s" % (position, error)
        if checked["sequence"] != position:
            return "the route's Step Completions are out of order"
    return None


def _home_problem(
    evidence: Any,
    home_rule: Dict[str, Any],
    body_id: str,
    session_id: str,
    elapsed: float,
    limit: float,
) -> Optional[str]:
    if not isinstance(evidence, dict):
        return "no Home evidence"
    if elapsed > limit:
        return "the Home evidence was late"
    if evidence.get("available") is not True or evidence.get("valid") is not True:
        return "the Home evidence was unavailable or invalid"
    if evidence.get("atHome") is not True:
        return "the evidence does not show Home"
    if evidence.get("method") != home_rule.get("method"):
        return "the evidence used another method"
    if evidence.get("bodyId") != body_id or evidence.get("movementSessionId") != session_id:
        return "the evidence belongs to another Body or Movement Session"
    age = evidence.get("ageSeconds")
    if isinstance(age, bool) or not isinstance(age, (int, float)) or not math.isfinite(age) or not 0 <= age <= limit:
        return "the Home evidence was stale"
    return None


_MAX_STEP_SECONDS = 60.0


def _operation_target(effect: Dict[str, Any]) -> Optional[Dict[str, float]]:
    """A return operation must name exactly one positive target and a time cap."""
    params = effect.get("parameters", {})

    def positive(name: str, ceiling: float) -> Optional[float]:
        value = params.get(name)
        if isinstance(value, bool) or not isinstance(value, (int, float)) or not math.isfinite(value):
            return None
        return float(value) if 0 < value <= ceiling else None

    cap = positive("maxSeconds", _MAX_STEP_SECONDS)
    linear = positive("targetLinearMm", 1e6)
    turn = positive("targetTurnDegrees", 360.0)
    if cap is None or (linear is None) == (turn is None):
        return None
    if linear is not None:
        return {"linear": linear, "maxSeconds": cap}
    return {"turn": turn, "maxSeconds": cap}  # type: ignore[dict-item]


def _reached(progress: Tuple[float, float], target: Dict[str, float]) -> bool:
    if "linear" in target:
        return abs(progress[0]) >= target["linear"]
    return abs(progress[1]) >= target["turn"]


def _delivery_delay(cloud_delivery: Dict[str, Any], failures: int) -> float:
    """After failure n: the registry's initial delays in order, then the recurring interval, uncapped."""
    initial = list(cloud_delivery["initialRetryDelays"])
    if 1 <= failures <= len(initial):
        return float(initial[failures - 1])
    return float(cloud_delivery["recurringRetryInterval"])


_ALERT_FACTS = ("alertId", "movementSessionId", "reason", "absoluteReturnDeadline",
                "returnStatus", "homeStatus", "createdAt")


def _alert_payload(alert: Dict[str, Any], body_id: str) -> Dict[str, Any]:
    """The immutable facts only, so every retry carries identical contents."""
    fact = {k: alert.get(k) for k in _ALERT_FACTS}
    fact["bodyId"] = body_id
    fact["summary"] = ("Missed return: the path home was blocked."
                       if alert.get("reason") == "blocked_return_path"
                       else "Missed return: not home by the deadline.")
    return {
        "key": alert["alertId"],
        "observationType": RETURN_ALERT_OBSERVATION,
        "at": alert.get("createdAt"),
        "fact": fact,
    }


def _terminal_summary(session: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "sessionId": session.get("sessionId"),
        "actionId": session.get("actionId"),
        "phase": session.get("phase"),
        "returnReason": session.get("returnReason"),
        "alertId": session.get("alertId"),
    }


def _return_state(session: Dict[str, Any]) -> Dict[str, Any]:
    return {
        "sessionId": session["sessionId"],
        "phase": session["phase"],
        "returnReason": session.get("returnReason"),
        "firstReturnAt": session.get("firstReturnAt"),
        "absoluteReturnDeadline": session.get("absoluteReturnDeadline"),
        # Return state is factual: it never claims Home contact.
        "atHome": session["phase"] == PHASE_RETURNED,
    }


# ---------------------------------------------------------------------------
# The local policy snapshot
# ---------------------------------------------------------------------------


def semantic_key(policy: ParsedPolicy, driver: DeviceDriver) -> str:
    """The Movement Return Validation key for this policy and this Driver."""
    manifest = driver.manifest()
    return compute_validation_key(policy, manifest, {"returnMethods": list(manifest.get("returnMethods", []))})


def snapshot_from_state(state: Dict[str, Any], driver: DeviceDriver) -> Optional[PolicySnapshot]:
    """
    Rebuilds the active PolicySnapshot from the local store:
    ``policySnapshot`` = {"policy": <registry entry>, "ownerSettings": {name: value}, "revision": n} and
    ``validationResult`` = {"key", "passed", "checkedAt", "bodyId", "limitations"}.
    None when no valid policy is saved. Without a matching passed validation
    the snapshot exists but is not ready, so nothing can be admitted.
    """
    stored = state.get("policySnapshot")
    result = state.get("validationResult")
    if not isinstance(stored, dict):
        return None
    try:
        policy = parse_policy(stored.get("policy"))
    except (ValueError, TypeError, KeyError):
        return None
    selections = stored.get("ownerSettings") if isinstance(stored.get("ownerSettings"), dict) else {}
    settings, problems = resolve_owner_settings(policy, selections, None)
    if problems:
        return None
    validation = None  # type: Optional[ValidationResult]
    if isinstance(result, dict):
        try:
            validation = ValidationResult(
                key=str(result["key"]), passed=result.get("passed") is True, checked_at=str(result.get("checkedAt")),
                body_id=str(result.get("bodyId")), limitations=list(result.get("limitations") or []))
        except (KeyError, TypeError):
            validation = None
    return PolicySnapshot(parsed_policy=policy, owner_settings=settings,
                          validation_key=semantic_key(policy, driver), validation_result=validation)


def _session_running(state: Dict[str, Any]) -> bool:
    active = state.get("activeSession")
    return isinstance(active, dict) and active.get("phase") not in TERMINAL_PHASES


def apply_policy_request(store: LocalStore, configuration: Dict[str, Any], now: float) -> Dict[str, Any]:
    """
    Applies the owner's request from the cloud (``GET /api/controller/return-policy``)
    only through local validation and one atomic write. The previous policy
    stays on any problem. Nothing changes while a movement is under way, and
    nothing is applied before the owner has saved a request (revision 0).
    """
    revision = configuration.get("revision")
    if configuration.get("supported") is not True or isinstance(revision, bool) or not isinstance(revision, int):
        return {"applied": False, "changed": False, "problem": "this device has no return policy"}
    if revision < 1:
        return {"applied": False, "changed": False, "problem": None}  # the owner hasn't turned it on
    state = store.get_state() or {}
    current = state.get("policySnapshot") or {}
    raw = configuration.get("policy")
    selections = configuration.get("ownerSettings") or {}
    if current.get("revision") == revision and current.get("policy") == raw and current.get("ownerSettings") == selections:
        return {"applied": True, "changed": False, "problem": None}
    if _session_running(state):
        return {"applied": False, "changed": False, "problem": "a movement is under way; the new settings apply after it ends"}
    try:
        policy = parse_policy(copy.deepcopy(raw))
    except (ValueError, TypeError, KeyError) as error:
        return {"applied": False, "changed": False, "problem": "the policy failed local validation: %s" % error}
    if not isinstance(selections, dict):
        return {"applied": False, "changed": False, "problem": "the owner's settings are malformed"}
    _, problems = resolve_owner_settings(policy, selections, None)
    owner_only = [n for n in selections if n not in policy.values or not policy.values[n].owner_adjustable]
    if problems or owner_only:
        named = [d.name for d in problems] + owner_only
        return {"applied": False, "changed": False, "problem": "settings refused locally: %s" % ", ".join(sorted(set(named)))}
    new_state = copy.deepcopy(state)
    new_state["policySnapshot"] = {"policy": raw, "ownerSettings": dict(selections), "revision": revision,
                                   "appliedAt": _iso(now)}
    try:
        store.save(new_state)
    except OSError:
        return {"applied": False, "changed": False, "problem": "the new settings couldn't be saved; the previous ones stay"}
    return {"applied": True, "changed": True, "problem": None}


def record_validation(store: LocalStore, evidence: Dict[str, Any], body_id: str, now: float) -> bool:
    """Saves a supervised validation result (see roomba_960_driver.validate). Never during a movement."""
    state = store.get_state() or {}
    if _session_running(state) or not isinstance(evidence.get("validationKey"), str):
        return False
    failed = [c.get("name") for c in evidence.get("checks", []) if not c.get("ok")]
    new_state = copy.deepcopy(state)
    new_state["validationResult"] = {
        "key": evidence["validationKey"],
        "passed": evidence.get("passed") is True,
        "checkedAt": _iso(now),
        "bodyId": body_id,
        "limitations": ["Failed: %s." % ", ".join(str(f) for f in failed)] if failed else [],
    }
    store.save(new_state)
    return True


def return_status_report(store: LocalStore, driver: DeviceDriver, now: float,
                         problem: Optional[str] = None) -> Dict[str, Any]:
    """The board's status for PUT /api/controller/return-policy/status: what it holds, nothing more."""
    state = store.get_state() or {}
    stored = state.get("policySnapshot") if isinstance(state.get("policySnapshot"), dict) else {}
    snapshot = snapshot_from_state(state, driver)
    result = state.get("validationResult") if isinstance(state.get("validationResult"), dict) else None
    if snapshot is not None and snapshot.is_ready():
        validation = {"state": "passed", "checkedAt": result.get("checkedAt") if result else None,
                      "limitations": list((result or {}).get("limitations") or [])}
    elif snapshot is not None and result is not None and result.get("key") == snapshot.validation_key:
        validation = {"state": "failed", "checkedAt": result.get("checkedAt"), "limitations": list(result.get("limitations") or [])}
    else:
        validation = {"state": "required", "checkedAt": None, "limitations": []}
    values = []
    if snapshot is not None:
        for name, rv in snapshot.parsed_policy.values.items():
            if rv.owner_adjustable:
                values.append({"name": name, "unit": rv.unit, "safeMinimum": rv.safe_minimum,
                               "modelDefault": rv.model_default, "modelCeiling": rv.model_ceiling,
                               "activeValue": snapshot.owner_settings.values.get(name, rv.model_default)})
    movement = None
    active = state.get("activeSession")
    if isinstance(active, dict) and _session_shape_ok(active):
        phase = active["phase"]
        movement = {
            "movementSessionId": active["sessionId"], "phase": phase, "returnKind": active["returnKind"],
            "returnReason": active.get("returnReason"),
            "homeStatus": "confirmed" if phase == PHASE_RETURNED else ("away" if phase not in TERMINAL_PHASES else "unknown"),
            "absoluteReturnDeadline": active.get("absoluteReturnDeadline"),
        }
    alert = None
    alerts = [a for a in state.get("pendingAlerts", []) if isinstance(a, dict)]
    if alerts:
        latest = alerts[-1]
        signal = latest.get("localSignal") or {}
        alert = {
            "alertId": latest.get("alertId"), "reason": latest.get("reason"),
            "absoluteReturnDeadline": latest.get("absoluteReturnDeadline"), "homeStatus": latest.get("homeStatus"),
            "localSignalStatus": "%s of %s played" % (signal.get("reservedRepetitions", 0), signal.get("cap", 0)),
            "cloudDeliveryStatus": (latest.get("cloudDelivery") or {}).get("status", "pending"),
        }
    if snapshot is None:
        failure = problem or "no return policy is saved on this board"
    elif not snapshot.is_ready():
        failure = problem or "a supervised check of this exact policy is needed"
    else:
        failure = problem
    return {
        "appliedRevision": int(stored.get("revision", 0) or 0),
        "status": {
            "policyState": "ready" if snapshot is not None and snapshot.is_ready() else "blocked",
            "policyFailure": failure if (snapshot is None or not snapshot.is_ready() or problem) else None,
            "validation": validation,
            "values": values,
            "movement": movement,
            "alert": alert,
            "reportedAt": _iso(now),
        },
    }


# ---------------------------------------------------------------------------
# Local Device Agent entry points (not sibling operations)
# ---------------------------------------------------------------------------


def supervise(supervisor: ReturnSupervisor) -> None:
    """
    One supervision pass: away-from-Home battery polling, Idle Timeout, the
    return deadline, and one bounded return step. The agent calls this at
    least once a second, well inside Maximum Idle Detection Delay.
    """
    supervisor._tick()  # noqa: SLF001 - the agent owns the timer, siblings do not


def recover_after_restart(supervisor: ReturnSupervisor) -> Dict[str, Any]:
    """Run once at startup, before anything else may move."""
    return supervisor._recover()  # noqa: SLF001


def note_movement(supervisor: ReturnSupervisor) -> None:
    """
    Observed movement (for example the Roomba's own Wi-Fi run phase) keeps an
    admitted or moving session from counting as idle. Memory only: an
    observation never writes or changes safety state.
    """
    with supervisor._lock:  # noqa: SLF001
        session = supervisor._active_session()  # noqa: SLF001
        if session is not None and session["phase"] in (PHASE_ADMITTED, PHASE_MOVING):
            supervisor._last_activity = supervisor._monotonic()  # noqa: SLF001


def session_phase(supervisor: ReturnSupervisor, movement_session_id: str) -> Optional[str]:
    """The saved phase of a Movement Session, for the agent's factual result."""
    with supervisor._lock:  # noqa: SLF001
        session = supervisor._active_session()  # noqa: SLF001
        if session is None or session["sessionId"] != movement_session_id:
            return None
        return session["phase"]


def waiting_session(supervisor: ReturnSupervisor) -> Optional[Tuple[str, str]]:
    """The Movement Session waiting away from Home for its loop's next sequence, as (session, last action), or None."""
    with supervisor._lock:  # noqa: SLF001
        if supervisor._propulsion_blocked_reason is not None:  # noqa: SLF001 - e.g. awaiting restart recovery
            return None
        session = supervisor._active_session()  # noqa: SLF001
        if session is None or session["phase"] != PHASE_MOVING or session.get("loopWaiting") is not True:
            return None
        return session["sessionId"], session["actionId"]


def note_departed_home(supervisor: ReturnSupervisor, movement_session_id: str) -> None:
    """Durably marks that a Movement Session began on the Home Base, so its zero origin is where Home is (Home zone)."""
    with supervisor._lock:  # noqa: SLF001
        session = supervisor._require_session(movement_session_id)  # noqa: SLF001
        if session.get("departedHome") is not True:
            supervisor._commit_session(session, lambda s: s.__setitem__("departedHome", True))  # noqa: SLF001


def route_so_far(supervisor: ReturnSupervisor, movement_session_id: str) -> Dict[str, Any]:
    """Whether a Movement Session began on the Home Base, and a copy of its ordered Step Completions."""
    with supervisor._lock:  # noqa: SLF001
        session = supervisor._require_session(movement_session_id)  # noqa: SLF001
        return {"departedHome": session.get("departedHome") is True,
                "completions": copy.deepcopy(session["stepCompletions"])}


def returning_session(supervisor: ReturnSupervisor) -> Optional[str]:
    """The Movement Session being taken home right now (Return_In_Progress), or None."""
    with supervisor._lock:  # noqa: SLF001
        session = supervisor._active_session()  # noqa: SLF001
        return session["sessionId"] if session is not None and session["phase"] == PHASE_RETURN_IN_PROGRESS else None


def end_waiting(supervisor: ReturnSupervisor, reason: str) -> bool:
    """Ends a waiting Movement_Loop: Safe Return Home starts return. False when nothing was waiting."""
    with supervisor._lock:  # noqa: SLF001
        waiting = waiting_session(supervisor)
        if waiting is None:
            return False
        supervisor.movement_ended(waiting[0], reason, loop=LOOP_END)
        return True


def controller_alert_sender(post: Callable[[str, Dict[str, Any]], Any]) -> Callable[[Dict[str, Any]], bool]:
    """
    Builds the alert sender from the agent's authenticated POST helper. It
    posts straight to the controller Observation endpoint, never through the
    agent's droppable telemetry queue; the alert ID is the idempotency key.
    """
    def send(payload: Dict[str, Any]) -> bool:
        post("/api/controller/observations", payload)
        return True  # any error, refusal, or timeout raises and leaves the alert pending

    return send
