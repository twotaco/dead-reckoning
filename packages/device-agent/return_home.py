"""
return_home.py — Safe Return Home: policy parsing, owner-setting resolution,
semantic validation key, atomic local store, and safety-state data models.

Python 3.7-compatible.  Standard library only.
"""
from __future__ import annotations

import hashlib
import json
import math
import os
import tempfile
from typing import Any, Dict, List, Optional, Tuple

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


def _require_bool(d: Dict[str, Any], key: str, context: str) -> bool:
    """Extract a required boolean field — rejects truthy non-bool values."""
    v = d.get(key)
    if not isinstance(v, bool):
        raise ValueError(f"{context}.{key} must be a bool (got {type(v).__name__!r})")
    return v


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
            owner_adjustable=_require_bool(vdef, "ownerAdjustable", name),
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
