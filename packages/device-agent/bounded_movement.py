"""
Bounded Movement from Mates: the Local Device Agent's half.

A Mate proposes a short ordered sequence of straight drives and turns for its
own Body. Animates validates it, stores the exact approved command bytes and
their SHA-256, and dispatches those bytes once. This module:

1. verifies the received bytes against the digest before parsing anything;
2. independently validates every step and total against the policy and
   owner settings this board has applied locally (a later tighter setting
   refuses; a later looser one never expands the approved command);
3. executes the steps in order through the Safe Return Home ReturnSupervisor
   it imports, calling only its six operations: admit, authorize_effect,
   append_step_completion, append_state_transition, record_guard_stop, and
   movement_ended; and
4. reports one factual Sequence Execution Result.

Safe Return Home owns the Movement Session, its zero Departure Point, the
store, return, Home evidence, recovery, and alerts. This module has no session
store, no return route, and never asks the Driver to move: every effect goes
through ``authorize_effect``. It reads guards and measurements from the Driver,
which are not movement.

Python 3.7-compatible standard library only.
"""
from __future__ import annotations

import copy
import hashlib
import json
import math
import os
import re
import threading
import time
from typing import Any, Callable, Dict, List, Optional, Tuple

from device_driver import (
    EFFECT_PROPULSION,
    EFFECT_STOP,
    PURPOSE_MOVEMENT,
    ROUTE_LINEAR_UNIT,
    ROUTE_TURN_UNIT,
)
from return_home import PHASE_MOVING, AdmissionRefused

CAPABILITY = "local.action.bounded-movement-sequence"
COMMAND_ACTION = "bounded-movement-sequence"
COMMAND_SCHEMA_VERSION = 1
POLICY_SCHEMA_VERSION = 1

KNOWN_AGGREGATE_RULE = "sum_of_linear_distance_contributions"
KNOWN_TIME_RULE = "sum_of_per_step_planned_times"
TURN_UNIT = "degrees"
SPEED_UNIT = "mm/s"
DISTANCE_UNIT = "mm"
TIME_UNIT = "seconds"
STEP_UNIT = "steps"
REQUIRED_VALUES = {
    "speed": SPEED_UNIT,
    "stepCount": STEP_UNIT,
    "aggregateDistance": DISTANCE_UNIT,
    "plannedMovementTime": TIME_UNIT,
}

# Terminal reasons handed to movement_ended. Safe Return Home records them as
# the return reason; none of them says whether the Body got anywhere.
END_COMPLETE = "complete"
END_GUARD_STOP = "guard_stop"
END_HARD_LIMIT = "hard_limit"
END_FAILURE = "failure"

# Undocking (Mates Choose to Move): a sequence that starts on the Home Base always backs
# straight out and turns around first, so the Mate's own steps start clear of the dock.
# Measured on the 960 on 2026-11-24: its light bumper stops seeing the dock about 6 cm out,
# and a half turn 20 cm out stayed clear; a 30-degree turn 10 cm out swung its side onto
# the dock's plate and moved the dock. So it backs out 25 cm, never less than 20.
UNDOCK_REVERSE_MM = 250.0
UNDOCK_TURN_DEGREES = 180.0
UNDOCK_SPEED_MM_PER_S = 100.0
# The Home zone: in a session that began on the Home Base, within this distance of where
# the Body sat on it, no turn starts and no straight move may bring it closer; either is
# stopped as a guard stop before it can strike the dock. Return is the model's own docking.
HOME_ZONE_MM = 200.0
HOME_ZONE_CONDITION = "homeZone"

_HEX64 = re.compile(r"^[0-9a-f]{64}$")
_REVISION = re.compile(r"^[A-Za-z0-9._:-]{1,64}$")
_ID = re.compile(r"^[A-Za-z0-9._:-]{1,128}$")

_POLICY_KEYS = ("schemaVersion", "deviceModelId", "registryRevision", "enabledDirections", "directionValues",
                "values", "relations", "normalization", "driverGeometry", "compatibleReturn")
_BINDING_KEYS = ("commandSchemaVersion", "proposalId", "actionBoundsId", "bodyId", "providerId", "mateId",
                 "capability", "registryRevision", "driverRevision", "validationKey", "compatibleReturn",
                 "settings", "sequence", "plan", "aggregateDistance", "plannedMovementTime")


def _is_number(value: Any) -> bool:
    return not isinstance(value, bool) and isinstance(value, (int, float)) and math.isfinite(value)


def _exact_keys(value: Any, keys: Tuple[str, ...]) -> bool:
    return isinstance(value, dict) and set(value.keys()) == set(keys)


def stable_json(value: Any) -> str:
    """Sorted keys, no spaces: the same shape TypeScript's stableJson produces."""
    return json.dumps(value, sort_keys=True, separators=(",", ":"), ensure_ascii=False, allow_nan=False)


# ---------------------------------------------------------------------------
# Registry policy and owner settings
# ---------------------------------------------------------------------------


def policy_problems(raw: Any) -> List[str]:
    """Every reason this bounded-movement registry policy can't be used; empty when it can."""
    problems = []  # type: List[str]
    if not isinstance(raw, dict):
        return ["the movement policy is not an object"]
    extra = sorted(set(raw.keys()) - set(_POLICY_KEYS))
    missing = sorted(set(_POLICY_KEYS) - set(raw.keys()))
    if extra:
        problems.append("the movement policy has unknown fields: %s" % ", ".join(extra))
    if missing:
        problems.append("the movement policy lacks: %s" % ", ".join(missing))
        return problems
    if raw["schemaVersion"] != POLICY_SCHEMA_VERSION:
        problems.append("the movement policy schema version is not %d" % POLICY_SCHEMA_VERSION)
    if not isinstance(raw["deviceModelId"], str) or not raw["deviceModelId"]:
        problems.append("the movement policy names no Device Model")
    if not isinstance(raw["registryRevision"], str) or not _REVISION.match(raw["registryRevision"]):
        problems.append("the movement policy has no valid registry revision")

    values = raw["values"]
    if not isinstance(values, dict) or not values:
        problems.append("the movement policy has no values")
        values = {}
    for name, definition in values.items():
        if not isinstance(definition, dict) or not isinstance(definition.get("unit"), str):
            problems.append("value %s has no unit" % name)
            continue
        bounds = [definition.get(k) for k in ("safeMinimum", "modelDefault", "modelCeiling")]
        if not all(_is_number(b) for b in bounds):
            problems.append("value %s needs finite Safe Minimum, Model Default and Model Ceiling" % name)
        elif not bounds[0] <= bounds[1] <= bounds[2]:
            problems.append("value %s must have Safe Minimum <= Model Default <= Model Ceiling" % name)
    for name, unit in REQUIRED_VALUES.items():
        if name not in values:
            problems.append("the movement policy lacks the %s value" % name)
        elif isinstance(values[name], dict) and values[name].get("unit") != unit:
            problems.append("value %s must be in %s" % (name, unit))

    enabled = raw["enabledDirections"]
    named = raw["directionValues"]
    if not _exact_keys(enabled, ("straight", "turn")) or not _exact_keys(named, ("straight", "turn")):
        problems.append("enabledDirections and directionValues must each name straight and turn")
    else:
        if not enabled["straight"] and not enabled["turn"]:
            problems.append("the movement policy enables no direction")
        for kind, unit in (("straight", DISTANCE_UNIT), ("turn", TURN_UNIT)):
            directions = enabled[kind]
            if not isinstance(directions, list) or not all(isinstance(d, str) and d for d in directions):
                problems.append("enabledDirections.%s must be a list of names" % kind)
                continue
            if not isinstance(named[kind], dict):
                problems.append("directionValues.%s must map directions to values" % kind)
                continue
            for direction in directions:
                value_name = named[kind].get(direction)
                if value_name not in values:
                    problems.append("%s %s has no per-step limit value" % (kind, direction))
                elif isinstance(values[value_name], dict) and values[value_name].get("unit") != unit:
                    problems.append("the %s %s limit must be in %s" % (kind, direction, unit))

    relations = raw["relations"]
    if not isinstance(relations, list):
        problems.append("relations must be a list")
    else:
        for relation in relations:
            if not _exact_keys(relation, ("id", "kind", "left", "right")) or relation.get("kind") != "lte":
                problems.append("a relation must be exactly {id, kind: lte, left, right}")
                continue
            left, right = values.get(relation["left"]), values.get(relation["right"])
            if not isinstance(left, dict) or not isinstance(right, dict):
                problems.append("relation %s names an unknown value" % relation["id"])
            elif left.get("unit") != right.get("unit"):
                problems.append("relation %s compares different units" % relation["id"])

    normalization = raw["normalization"]
    if not _exact_keys(normalization, ("aggregateDistanceRule", "plannedTimeRule")) \
            or normalization["aggregateDistanceRule"] != KNOWN_AGGREGATE_RULE \
            or normalization["plannedTimeRule"] != KNOWN_TIME_RULE:
        problems.append("the movement policy names an unsupported normalization rule")

    geometry = raw["driverGeometry"]
    if not _exact_keys(geometry, ("encoderMmPerTick", "wheelbaseMm")) \
            or not all(_is_number(geometry[k]) and geometry[k] > 0 for k in geometry):
        problems.append("driverGeometry needs a positive encoder conversion and wheelbase")

    compatible = raw["compatibleReturn"]
    if not _exact_keys(compatible, ("movementMethod", "returnKind", "requiredDriverMethods",
                                    "requiredHomeEvidenceMethod")) \
            or not isinstance(compatible["movementMethod"], str) \
            or compatible["returnKind"] not in ("route_based", "self_returning") \
            or not isinstance(compatible["requiredDriverMethods"], list) \
            or not isinstance(compatible["requiredHomeEvidenceMethod"], str):
        problems.append("compatibleReturn is incomplete")
    return problems


def settings_problems(policy: Dict[str, Any], settings: Any) -> List[str]:
    """Every reason an applied settings snapshot doesn't fit the policy; empty when it fits."""
    if not _exact_keys(settings, ("settings",)) or not isinstance(settings["settings"], dict):
        return ["the movement settings must be exactly {settings}"]
    problems = []
    entries = settings["settings"]
    for name, definition in policy["values"].items():
        entry = entries.get(name)
        if not isinstance(entry, dict):
            problems.append("setting %s is missing" % name)
            continue
        value = entry.get("activeValue")
        if entry.get("unit") != definition["unit"] or not _is_number(value) \
                or not definition["safeMinimum"] <= value <= definition["modelCeiling"]:
            problems.append("setting %s must be a %s value from %s to %s" % (
                name, definition["unit"], definition["safeMinimum"], definition["modelCeiling"]))
    unknown = sorted(set(entries.keys()) - set(policy["values"].keys()))
    if unknown:
        problems.append("settings the policy doesn't define: %s" % ", ".join(unknown))
    for relation in policy["relations"]:
        left = (entries.get(relation["left"]) or {}).get("activeValue")
        right = (entries.get(relation["right"]) or {}).get("activeValue")
        if _is_number(left) and _is_number(right) and left > right:
            problems.append("setting %s must not exceed %s" % (relation["left"], relation["right"]))
    return problems


def _active(settings: Dict[str, Any], name: str) -> float:
    return settings["settings"][name]["activeValue"]


# ---------------------------------------------------------------------------
# Independent local sequence validation
# ---------------------------------------------------------------------------


class PlannedStep(object):
    """One step as this board will execute it, derived from the verified sequence."""

    __slots__ = ("position", "kind", "direction", "travel", "unit", "speed", "planned_seconds")

    def __init__(self, position: int, kind: str, direction: str, travel: float, unit: str,
                 speed: float, planned_seconds: float) -> None:
        self.position = position  # 1-based, as the Step Completion sequence
        self.kind = kind
        self.direction = direction
        self.travel = travel
        self.unit = unit
        self.speed = speed
        self.planned_seconds = planned_seconds

    def to_dict(self) -> Dict[str, Any]:
        return {"position": self.position, "kind": self.kind, "direction": self.direction,
                "travel": {"value": self.travel, "unit": self.unit},
                "speed": {"value": self.speed, "unit": SPEED_UNIT}}


def _quantity(raw: Any, path: str, unit: str, problems: List[str]) -> Optional[float]:
    if not _exact_keys(raw, ("value", "unit")):
        problems.append("%s must be exactly {value, unit}" % path)
        return None
    value = raw["value"]
    ok = True
    if not _is_number(value) or value <= 0:
        problems.append("%s.value must be a positive finite number" % path)
        ok = False
    if raw["unit"] != unit:
        problems.append("%s.unit must be %s" % (path, unit))
        ok = False
    return float(value) if ok else None


def plan_sequence(policy: Dict[str, Any], settings: Dict[str, Any],
                  sequence: Any) -> Tuple[List[PlannedStep], List[str]]:
    """
    Validates a sequence against a policy and settings snapshot and derives the
    steps to execute. Any problem refuses the whole sequence; every problem
    found is reported.
    """
    problems = list(settings_problems(policy, settings))
    if problems:
        return [], problems
    if not _exact_keys(sequence, ("steps",)):
        return [], ["the sequence must be exactly {steps}"]
    raw_steps = sequence["steps"]
    if not isinstance(raw_steps, list) or not raw_steps:
        return [], ["the sequence must have at least one step"]
    step_limit = _active(settings, "stepCount")
    if len(raw_steps) > step_limit:
        problems.append("the sequence has %d steps; at most %d are allowed" % (len(raw_steps), step_limit))

    speed_floor = policy["values"]["speed"]["safeMinimum"]
    speed_limit = _active(settings, "speed")
    half_wheelbase = policy["driverGeometry"]["wheelbaseMm"] / 2.0
    steps = []  # type: List[PlannedStep]
    aggregate = 0.0
    total_time = 0.0
    for index, raw in enumerate(raw_steps):
        path = "steps[%d]" % index
        if not isinstance(raw, dict) or raw.get("kind") not in ("straight", "turn"):
            problems.append("%s.kind must be straight or turn" % path)
            continue
        kind = raw["kind"]
        travel_key = "distance" if kind == "straight" else "headingChange"
        if not _exact_keys(raw, ("kind", "direction", travel_key, "speed")):
            problems.append("%s must have exactly kind, direction, %s, speed" % (path, travel_key))
            continue
        direction = raw["direction"]
        if not isinstance(direction, str) or direction not in policy["enabledDirections"][kind]:
            problems.append("%s.direction must be one of %s" % (path, ", ".join(policy["enabledDirections"][kind])))
            continue
        speed = _quantity(raw["speed"], path + ".speed", SPEED_UNIT, problems)
        if speed is not None and not speed_floor <= speed <= speed_limit:
            problems.append("%s.speed must be from %s to %s mm/s" % (path, speed_floor, speed_limit))
            speed = None
        limit_name = policy["directionValues"][kind][direction]
        unit = policy["values"][limit_name]["unit"]
        travel = _quantity(raw[travel_key], "%s.%s" % (path, travel_key), unit, problems)
        limit = _active(settings, limit_name)
        if travel is not None and travel > limit:
            problems.append("%s.%s must be at most %s %s" % (path, travel_key, limit, unit))
            travel = None
        if speed is None or travel is None:
            continue
        linear = travel if kind == "straight" else 0.0
        seconds = travel / speed if kind == "straight" else math.radians(travel) * half_wheelbase / speed
        if not math.isfinite(seconds) or not math.isfinite(aggregate + linear) or not math.isfinite(total_time + seconds):
            problems.append("%s overflows" % path)
            continue
        aggregate += linear
        total_time += seconds
        steps.append(PlannedStep(index + 1, kind, direction, travel, unit, speed, seconds))

    if aggregate > _active(settings, "aggregateDistance"):
        problems.append("the sequence covers %s mm; at most %s mm is allowed"
                        % (round(aggregate, 3), _active(settings, "aggregateDistance")))
    if total_time > _active(settings, "plannedMovementTime"):
        problems.append("the sequence takes %s s; at most %s s is allowed"
                        % (round(total_time, 3), _active(settings, "plannedMovementTime")))
    return (steps if not problems else []), problems


# ---------------------------------------------------------------------------
# The board's applied configuration and readiness
# ---------------------------------------------------------------------------


class MovementPolicyStore(object):
    """
    The board's applied movement configuration and Movement Validation result,
    in one small atomic file. It holds policy, not movement: Safe Return Home's
    store keeps the only Movement Session.
    """

    def __init__(self, path: str) -> None:
        self.path = path
        self._state = None  # type: Optional[Dict[str, Any]]
        self.unreadable = False

    def load(self) -> Dict[str, Any]:
        try:
            with open(self.path, encoding="utf-8") as handle:
                state = json.load(handle)
            if not isinstance(state, dict) or state.get("schemaVersion") != 1:
                raise ValueError("not a movement policy file")
            self.unreadable = False
        except FileNotFoundError:
            state = {"schemaVersion": 1, "configuration": None, "validation": None}
            self.unreadable = False
        except (OSError, ValueError):
            # Never replace an unreadable file with defaults: movement stays unavailable.
            self.unreadable = True
            state = {"schemaVersion": 1, "configuration": None, "validation": None}
        self._state = state
        return copy.deepcopy(state)

    def get(self) -> Dict[str, Any]:
        if self._state is None:
            self.load()
        return copy.deepcopy(self._state)

    def save(self, state: Dict[str, Any]) -> None:
        """Writes the whole state atomically; the previous file stays if anything fails."""
        folder = os.path.dirname(self.path) or "."
        temporary = os.path.join(folder, ".%s.tmp" % os.path.basename(self.path))
        fd = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            with os.fdopen(fd, "w", encoding="utf-8") as handle:
                json.dump(state, handle, sort_keys=True)
                handle.flush()
                os.fsync(handle.fileno())
            os.replace(temporary, self.path)
        except BaseException:
            try:
                os.remove(temporary)
            except OSError:
                pass
            raise
        self._state = copy.deepcopy(state)
        self.unreadable = False


def apply_movement_configuration(store: MovementPolicyStore, configuration: Any, now: float) -> Dict[str, Any]:
    """
    Applies what Animates says the owner wants, only after checking it locally.
    Returns {"applied": bool, "changed": bool, "problem": str or None}. A bad
    request or a failed write keeps the complete previous configuration.
    """
    state = store.get()
    if store.unreadable:
        return {"applied": False, "changed": False, "problem": "the board's movement settings file is unreadable"}
    if not isinstance(configuration, dict) or configuration.get("configured") is not True:
        return {"applied": False, "changed": False, "problem": None}
    revision = configuration.get("revision")
    if isinstance(revision, bool) or not isinstance(revision, int) or revision < 0:
        return {"applied": False, "changed": False, "problem": "Animates sent no valid revision"}
    if configuration.get("supported") is not True:
        return {"applied": False, "changed": False, "problem": "this Device Model has no bounded movement policy"}
    policy = configuration.get("policy")
    problems = policy_problems(policy)
    settings = configuration.get("settings")
    if not problems:
        problems = settings_problems(policy, settings)
    provider_id = configuration.get("providerId")
    if not isinstance(provider_id, str) or not _ID.match(provider_id):
        problems.append("Animates sent no Body identity")
    enabled = configuration.get("enabled")
    if not isinstance(enabled, bool):
        problems.append("Animates sent no enablement")
    if problems:
        return {"applied": False, "changed": False, "problem": "; ".join(problems[:4])}
    wanted = {"revision": revision, "enabled": enabled, "policy": policy, "settings": settings,
              "providerId": provider_id}
    current = state.get("configuration")
    if isinstance(current, dict) and all(current.get(k) == wanted[k] for k in wanted):
        return {"applied": True, "changed": False, "problem": None}
    new_state = copy.deepcopy(state)
    new_state["configuration"] = dict(wanted, appliedAt=_iso(now))
    try:
        store.save(new_state)
    except OSError as error:
        return {"applied": False, "changed": False, "problem": "the settings could not be saved (%s)" % type(error).__name__}
    return {"applied": True, "changed": True, "problem": None}


def _iso(posix_seconds: float) -> str:
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(posix_seconds)) + (".%03dZ" % int((posix_seconds % 1) * 1000))


def _movement_manifest(manifest: Dict[str, Any]) -> Dict[str, Any]:
    """The Driver manifest without its revision name: a version string alone neither invalidates nor validates."""
    return {k: v for k, v in manifest.items() if k != "driverRevision"}


def movement_validation_key(policy: Dict[str, Any], manifest: Dict[str, Any], compatible_return_id: str,
                            return_validation_key: str) -> str:
    """
    The semantic key a Movement Validation proves. It covers the movement-affecting
    registry policy, the Driver's movement manifest, and the Compatible Return
    Capability (Safe Return Home's own validation key for the shared policy).
    """
    payload = {
        "deviceModelId": policy["deviceModelId"],
        "policy": {k: v for k, v in policy.items() if k != "registryRevision"},
        "driverManifest": _movement_manifest(manifest),
        "compatibleReturn": {"id": compatible_return_id, "returnValidationKey": return_validation_key},
    }
    return hashlib.sha256(stable_json(payload).encode("utf-8")).hexdigest()


def compatible_return_id(policy: Dict[str, Any], return_policy: Any) -> Optional[str]:
    """The Safe Return Home return method this movement policy returns by, when one matches."""
    wanted = policy["compatibleReturn"]
    for method in return_policy.return_methods:
        if method.get("kind") == wanted["returnKind"] and wanted["movementMethod"] in method.get("compatibleMovementMethods", ()):
            return method.get("id")
    return None


class LocalMovementState(object):
    """What this board holds right now, and whether bounded movement may run."""

    def __init__(self) -> None:
        self.configuration = None  # type: Optional[Dict[str, Any]]
        self.policy = None  # type: Optional[Dict[str, Any]]
        self.settings = None  # type: Optional[Dict[str, Any]]
        self.provider_id = None  # type: Optional[str]
        self.enabled = False
        self.revision = 0
        self.registry_revision = None  # type: Optional[str]
        self.driver_revision = None  # type: Optional[str]
        self.validation_key = None  # type: Optional[str]
        self.validation = None  # type: Optional[Dict[str, Any]]
        self.compatible_return = None  # type: Optional[Dict[str, str]]
        self.guard_directions = {}  # type: Dict[str, str]
        self.failures = []  # type: List[str]
        self.validation_failures = []  # type: List[str]

    @property
    def readiness(self) -> str:
        if not self.failures and not self.validation_failures:
            return "available"
        if not self.failures:
            return "validation_required"
        return "unavailable"


def movement_state(store: MovementPolicyStore, driver: Any, return_snapshot: Any) -> LocalMovementState:
    """
    Works out readiness from the applied configuration, the Driver, and Safe
    Return Home's active snapshot. Every missing prerequisite is listed.
    """
    local = LocalMovementState()
    saved = store.get()
    if store.unreadable:
        local.failures.append("the board's movement settings file is unreadable")
        return local
    configuration = saved.get("configuration")
    if not isinstance(configuration, dict):
        local.failures.append("the owner's movement settings haven't been applied on this board")
        return local
    local.configuration = configuration
    local.revision = configuration.get("revision") or 0
    local.enabled = configuration.get("enabled") is True
    local.provider_id = configuration.get("providerId")
    policy = configuration.get("policy")
    problems = policy_problems(policy)
    if problems:
        local.failures.extend(problems[:4])
        return local
    local.policy = policy
    local.registry_revision = policy["registryRevision"]
    settings_issues = settings_problems(policy, configuration.get("settings"))
    if settings_issues:
        local.failures.extend(settings_issues[:4])
    else:
        local.settings = configuration["settings"]
    if not local.enabled:
        local.failures.append("the owner has not enabled bounded movement")

    try:
        manifest = driver.manifest() if driver is not None else None
    except Exception:  # noqa: BLE001 - an unreadable manifest is no matching Driver
        manifest = None
    if not isinstance(manifest, dict):
        local.failures.append("no Driver is connected")
        return local
    local.driver_revision = manifest.get("driverRevision") if isinstance(manifest.get("driverRevision"), str) else None
    movement_method = policy["compatibleReturn"]["movementMethod"]
    if manifest.get("deviceModelId") != policy["deviceModelId"] or movement_method not in manifest.get("movementMethods", ()):
        local.failures.append("the Driver doesn't drive this Device Model's %s movement" % movement_method)
    guard_directions = manifest.get("guardDirections") if isinstance(manifest.get("guardDirections"), dict) else {}

    if return_snapshot is None:
        local.failures.append("Safe Return Home doesn't govern this Body yet")
        return local
    return_policy = return_snapshot.parsed_policy
    if return_policy.device_model_id != policy["deviceModelId"]:
        local.failures.append("the return policy is for another Device Model")
    if not return_snapshot.is_ready():
        local.failures.append("Safe Return Home's own supervised check hasn't passed")
    return_id = compatible_return_id(policy, return_policy)
    if return_id is None or return_id not in manifest.get("returnMethods", ()):
        local.failures.append("no compatible return method is available")
        return local
    local.compatible_return = {"id": return_id, "kind": policy["compatibleReturn"]["returnKind"]}
    for kind in ("straight", "turn"):
        for direction in policy["enabledDirections"][kind]:
            guard = guard_directions.get(direction)
            if guard == "turn" and guard not in return_policy.directional_guards:
                guard = "forward"  # a policy without its own turn guard: turns read the forward one, as before
            if not isinstance(guard, str) or guard not in return_policy.directional_guards:
                local.failures.append("no guard rule covers %s %s" % (kind, direction))
            else:
                local.guard_directions[direction] = guard

    local.validation_key = movement_validation_key(policy, manifest, return_id, return_snapshot.validation_key)
    validation = saved.get("validation")
    if not isinstance(validation, dict) or validation.get("semanticKey") != local.validation_key:
        local.validation_failures.append("a supervised movement check of this exact policy is needed")
    elif validation.get("result") != "passed":
        local.validation = validation
        local.validation_failures.append("the supervised movement check failed")
    else:
        local.validation = validation
    return local


def record_movement_validation(store: MovementPolicyStore, semantic_key: str, passed: bool,
                               checks: List[Dict[str, Any]], limitations: Optional[str], body_id: str,
                               now: float) -> None:
    """Saves one supervised Movement Validation result for a semantic key."""
    if not isinstance(semantic_key, str) or not _HEX64.match(semantic_key):
        raise ValueError("a Movement Validation needs a 64-character key")
    state = store.get()
    state["validation"] = {
        "semanticKey": semantic_key,
        "result": "passed" if passed else "failed",
        "checks": [{"name": str(c.get("name"))[:80], "ok": bool(c.get("ok")),
                    **({"detail": str(c["detail"])[:200]} if c.get("detail") is not None else {})}
                   for c in checks[:24]],
        "limitations": limitations[:500] if isinstance(limitations, str) else None,
        "validatedAt": _iso(now),
        "bodyId": body_id,
    }
    store.save(state)


def movement_status_report(local: LocalMovementState, execution: Optional[Dict[str, Any]] = None,
                           problem: Optional[str] = None) -> Dict[str, Any]:
    """The board's report for PUT /api/controller/movement-capability/status."""
    failures = list(local.failures) + list(local.validation_failures)
    if problem:
        failures.insert(0, problem)
    report = {
        "appliedRevision": local.revision,
        "registryRevision": local.registry_revision or "none",
        "driverRevision": local.driver_revision or "none",
        "validationKey": local.validation_key,
        "compatibleReturnCapabilityId": (local.compatible_return or {}).get("id"),
        "readiness": local.readiness if not problem else ("unavailable" if local.readiness == "available" else local.readiness),
        "readinessFailures": [f[:200] for f in failures[:16]],
        "validation": None,
        "execution": execution,
    }
    if local.validation is not None and local.validation.get("semanticKey") == local.validation_key:
        report["validation"] = {k: local.validation[k] for k in ("semanticKey", "result", "checks", "limitations",
                                                                 "validatedAt")}
    return report


# ---------------------------------------------------------------------------
# Dispatch verification
# ---------------------------------------------------------------------------


class Verification(object):
    """The outcome of checking one claimed command. ``steps`` is set only when ``ok``."""

    def __init__(self, failures: List[str], binding: Optional[Dict[str, Any]] = None,
                 steps: Optional[List[PlannedStep]] = None, digest: Optional[str] = None) -> None:
        self.failures = failures
        self.binding = binding
        self.steps = steps or []
        self.digest = digest

    @property
    def ok(self) -> bool:
        return not self.failures and bool(self.steps)


def _strict_json(text: str) -> Any:
    def pairs(items: List[Tuple[str, Any]]) -> Dict[str, Any]:
        seen = {}  # type: Dict[str, Any]
        for key, value in items:
            if key in seen:
                raise ValueError("duplicate field %s" % key)
            seen[key] = value
        return seen

    def no_constants(name: str) -> Any:
        raise ValueError("%s is not JSON" % name)

    return json.loads(text, object_pairs_hook=pairs, parse_constant=no_constants)


def verify_claim(claimed: Dict[str, Any], local: LocalMovementState) -> Verification:
    """
    Verifies the received approved-command bytes against their digest before
    parsing, then checks identity, revisions, readiness, and every step and
    total against this board's own applied policy and settings. Every failure
    found is listed; nothing may be admitted or moved unless the list is empty.
    """
    text = claimed.get("approvedCommandJson")
    digest = claimed.get("approvedCommandSha256")
    command = claimed.get("command") if isinstance(claimed.get("command"), dict) else {}
    if not isinstance(text, str) or not isinstance(digest, str) or not _HEX64.match(digest):
        return Verification(["the claim carries no approved command and digest"])
    actual = hashlib.sha256(text.encode("utf-8")).hexdigest()
    if actual != digest:
        return Verification(["the approved command does not match its digest"], digest=digest)
    if command.get("sha256") != digest:
        return Verification(["the claim's command names a different digest"], digest=digest)
    try:
        binding = _strict_json(text)
    except ValueError as error:
        return Verification(["the approved command is not strict JSON (%s)" % error], digest=digest)

    failures = []  # type: List[str]
    if not isinstance(binding, dict):
        return Verification(["the approved command is not an object"], digest=digest)
    extra = sorted(set(binding.keys()) - set(_BINDING_KEYS))
    missing = sorted(set(_BINDING_KEYS) - set(binding.keys()))
    if extra:
        failures.append("the approved command has unknown fields: %s" % ", ".join(extra))
    if missing:
        failures.append("the approved command lacks: %s" % ", ".join(missing))
        return Verification(failures, digest=digest)
    if binding["commandSchemaVersion"] != COMMAND_SCHEMA_VERSION:
        failures.append("the approved command schema version is not %d" % COMMAND_SCHEMA_VERSION)
    if binding["capability"] != CAPABILITY:
        failures.append("the approved command is for another capability")
    for key in ("proposalId", "actionBoundsId", "mateId", "bodyId", "providerId"):
        if not isinstance(binding[key], str) or not _ID.match(binding[key]):
            failures.append("the approved command has no valid %s" % key)
    if binding["bodyId"] != binding["providerId"]:
        failures.append("the approved command's Body is not its device")
    if local.provider_id is None or binding["providerId"] != local.provider_id:
        failures.append("the approved command is for another Body")

    # Readiness, as this board sees it now.
    failures.extend(local.failures)
    failures.extend(local.validation_failures)
    if local.policy is not None:
        if binding["registryRevision"] != local.registry_revision:
            failures.append("the approved command was made under another registry revision")
    if binding["driverRevision"] != local.driver_revision:
        failures.append("the approved command was made for another Driver revision")
    if local.validation_key is None or binding["validationKey"] != local.validation_key:
        failures.append("the approved command was made under another Movement Validation")
    if binding["compatibleReturn"] != local.compatible_return:
        failures.append("the approved command names another return capability")

    steps = []  # type: List[PlannedStep]
    if local.policy is not None and local.settings is not None:
        # The board's own active limits: a later tighter setting refuses here.
        steps, problems = plan_sequence(local.policy, local.settings, binding["sequence"])
        failures.extend("now: %s" % p for p in problems)
        # The snapshot the command was approved under: the sequence must also
        # satisfy it, so nothing outside what was approved can run.
        _, approved_problems = plan_sequence(local.policy, binding["settings"], binding["sequence"])
        failures.extend("as approved: %s" % p for p in approved_problems)
    for key in ("plan", "aggregateDistance", "plannedMovementTime"):
        if not isinstance(binding[key], dict):
            failures.append("the approved command's %s is malformed" % key)
    if failures:
        return Verification(failures, binding=binding, digest=digest)
    return Verification([], binding=binding, steps=steps, digest=digest)


# ---------------------------------------------------------------------------
# Guard evaluation (registry rules from Safe Return Home's shared policy)
# ---------------------------------------------------------------------------


_TIME_UNITS = {"milliseconds": 0.001, "seconds": 1.0}


def value_seconds(return_policy: Any, name: str) -> float:
    """A registry time value in seconds. Fixed values use their Model Default."""
    value = return_policy.values[name]
    scale = _TIME_UNITS.get(value.unit)
    if scale is None:
        raise ValueError("%s is not a time value" % name)
    return value.model_default * scale


def guard_problem(reading: Any, direction: str, rule: Dict[str, Any], return_policy: Any,
                  elapsed: float) -> Optional[str]:
    """None when every required reading is safe under the registry rule; otherwise why not."""
    if not isinstance(reading, dict):
        return "no guard reading"
    if elapsed > value_seconds(return_policy, rule["responseTimeValue"]):
        return "the guard reading was late"
    if reading.get("available") is not True:
        return "the guard reading was unavailable"
    if reading.get("valid") is not True:
        return "the guard reading was invalid"
    if reading.get("direction") != direction:
        return "the guard reading was for another direction"
    age = reading.get("ageSeconds")
    if not _is_number(age) or age < 0:
        return "the guard reading has no age"
    if age > value_seconds(return_policy, rule["freshnessValue"]):
        return "the guard reading was stale"
    conditions = reading.get("conditions")
    if not isinstance(conditions, list) or not all(isinstance(c, str) for c in conditions):
        return "the guard reading lists no conditions"
    classification = rule.get("classification")
    stops = classification.get("stopConditions") if isinstance(classification, dict) else None
    if not isinstance(stops, list) or not stops:
        return "the registry classifies no stop conditions for %s" % direction
    active = [c for c in conditions if c in stops]
    if active:
        return "unsafe: %s" % ", ".join(active)
    if reading.get("safe") is False:
        return "the Driver reported the path unsafe"
    return None


# ---------------------------------------------------------------------------
# Ordered measured execution
# ---------------------------------------------------------------------------


class BoundedSequenceExecutor(object):
    """
    Runs one verified sequence through the imported ReturnSupervisor.

    Parameters
    ----------
    supervisor:
        Safe Return Home's ReturnSupervisor. Only its six operations are used.
    driver:
        The same Driver the supervisor uses. Only guard and measurement reads
        are made here; every effect goes through ``authorize_effect``.
    return_policy:
        Safe Return Home's parsed shared policy, for guard rules and timing.
    local:
        This board's verified movement state (methods, guard directions).
    monotonic, wall_clock, sleep:
        Time sources, injectable for tests.
    interrupted:
        Optional; True once Safe Return Home has ended the session by itself
        (battery, idle). The agent supplies it.
    """

    def __init__(self, supervisor: Any, driver: Any, return_policy: Any, local: LocalMovementState,
                 monotonic: Callable[[], float] = time.monotonic,
                 wall_clock: Callable[[], float] = time.time,
                 sleep: Callable[[float], None] = time.sleep,
                 interrupted: Optional[Callable[[], bool]] = None) -> None:
        self._supervisor = supervisor
        self._driver = driver
        self._policy = return_policy
        self._local = local
        self._monotonic = monotonic
        self._wall = wall_clock
        self._sleep = sleep
        self._interrupted = interrupted
        self._lock = threading.Lock()
        self._terminal = None  # type: Optional[str]
        self._ended = None  # type: Optional[Dict[str, Any]]
        self._session = None  # type: Optional[str]
        self._propelled = False
        self._loop = None  # type: Optional[str]
        self._completion_offset = 0  # undock steps come first in the session's Step Completions
        self._undocking = False
        # A session that began on the Home Base: its Step Completions so far, oldest first (the Home zone); else None.
        self._home_route = None  # type: Optional[List[Dict[str, Any]]]
        self._look_again = None  # type: Optional[Callable[[Dict[str, Any]], bool]]
        self.status = {"state": "verifying", "activeStep": None, "stopState": None,
                       "terminalReason": None, "movementSessionId": None}
        self._result = {
            "approvedCommandSha256": None,
            "movementSessionId": None,
            "startedAt": None,
            "endedAt": None,
            "requestedEffects": [],
            "observedEffectResponses": [],
            "stepMeasurements": [],
            "durableStepCompletionIds": [],
            "causalGuardReadingIds": [],
            "sessionTransitions": [],
            "terminalReason": None,
        }  # type: Dict[str, Any]

    # -- public

    def execute(self, action_id: str, verification: Verification, hard_deadline: float,
                continues_action_id: Optional[str] = None, loop: Optional[str] = None,
                look_again: Optional[Callable[[Dict[str, Any]], bool]] = None,
                home_route: Optional[List[Dict[str, Any]]] = None) -> Dict[str, Any]:
        """
        Runs the steps in order; returns the factual Sequence Execution Result.

        In a Movement_Loop, ``continues_action_id`` names the loop's previous sequence, so Safe
        Return Home admits this one into the session waiting after it, and ``loop`` ("continue" or
        "end") is passed on to ``movement_ended``. Safe Return Home decides whether to wait.
        ``look_again`` takes the Look_Again after the final Stop_Effect and before ``movement_ended``,
        so no return propulsion comes first; a failed look is reported and the loop goes on.
        A new session that starts on the Home Base first backs out and turns around (undocking).
        """
        self._loop = loop
        self._look_again = look_again
        # A continuation in a session that began on the Home Base: its route so far, from the agent.
        self._home_route = copy.deepcopy(home_route) if home_route is not None else None
        self._result["approvedCommandSha256"] = verification.digest
        if not verification.ok:
            return self._finish_without_session("refused: " + "; ".join(verification.failures[:6]))
        movement_method = self._local.policy["compatibleReturn"]["movementMethod"]
        return_method = self._local.compatible_return["id"]
        try:
            context = {"actionId": action_id}
            if continues_action_id is not None:
                context["continuesActionId"] = continues_action_id
            session = self._supervisor.admit(context, movement_method, return_method)
        except AdmissionRefused as refused:
            return self._finish_without_session("admission refused: %s" % refused.reason)
        except Exception as error:  # noqa: BLE001 - no session committed, so nothing moved
            return self._finish_without_session("admission failed: %s" % type(error).__name__)
        self._session = session
        self._result["movementSessionId"] = session
        self._result["startedAt"] = _iso(self._wall())
        self.status.update(state="admitted", movementSessionId=session)
        if continues_action_id is not None:
            # The waiting session is already moving: it took this sequence when it was admitted.
            for step in verification.steps:
                reason = self._run_step(step, hard_deadline)
                if reason is not None:
                    return self._end(reason)
            return self._end(END_COMPLETE)
        try:
            entry = self._supervisor.append_state_transition(
                session, {"phase": PHASE_MOVING, "reason": "bounded movement sequence"})
            self._result["sessionTransitions"].append({"phase": entry.get("phase"), "occurredAt": entry.get("occurredAt")})
        except Exception as error:  # noqa: BLE001 - the moving transition must commit before propulsion
            self._fail_stop("the moving transition was not saved (%s)" % type(error).__name__)
            return self._end(END_FAILURE)
        if self._should_undock(verification.steps):
            reason = self._undock(hard_deadline)
            if reason is not None:
                return self._end(reason)
        for step in verification.steps:
            reason = self._run_step(step, hard_deadline)
            if reason is not None:
                return self._end(reason)
        return self._end(END_COMPLETE)

    def signal_terminal(self, reason: str) -> Dict[str, Any]:
        """Any terminal signal resolves to the one terminal operation for this sequence."""
        if self._session is None:
            return copy.deepcopy(self._result)
        return self._end(reason)

    # -- undocking

    def _should_undock(self, steps: List[PlannedStep]) -> bool:
        """On the Home Base, always: whatever the Mate planned, it starts clear of the dock."""
        on_home_base = getattr(self._driver, "on_home_base", None)
        if on_home_base is None or "reverse" not in self._local.guard_directions:
            return False
        try:
            return on_home_base() is True
        except Exception:  # noqa: BLE001 - not knowing is not being on the dock
            return False

    def _undock(self, hard_deadline: float) -> Optional[str]:
        """Backs straight out and turns around, as steps of their own before the Mate's; None when done."""
        turn = next((d for d in ("right", "left") if d in self._local.guard_directions), None)
        steps = [PlannedStep(1, "straight", "reverse", UNDOCK_REVERSE_MM, DISTANCE_UNIT, UNDOCK_SPEED_MM_PER_S,
                             UNDOCK_REVERSE_MM / UNDOCK_SPEED_MM_PER_S)]
        if turn is not None:
            steps.append(PlannedStep(2, "turn", turn, UNDOCK_TURN_DEGREES, TURN_UNIT, UNDOCK_SPEED_MM_PER_S, 4.0))
        measured = []  # type: List[Dict[str, Any]]
        self._result["undock"] = measured
        self._home_route = []  # this session began on the Home Base: the zone applies from here on
        self._undocking = True
        for step in steps:
            reason = self._run_step(step, hard_deadline, into=measured)
            if reason is not None:
                return reason
        self._undocking = False
        self._completion_offset = len(steps)
        return None

    # -- the Home zone

    def _zone_route(self) -> Optional[List[Dict[str, Any]]]:
        """The session's Step Completions so far when it began on the Home Base (the zone applies), else None."""
        if self._undocking or self._home_route is None:
            return None
        return self._home_route

    def _zone_stop(self, step: PlannedStep, distance: float, measurements: List[Dict[str, Any]],
                   baseline: Optional[Dict[str, Any]]) -> str:
        """Stops before the Body can strike its dock: an ordinary guard stop, with the zone as its condition."""
        reading = {"available": True, "valid": True, "direction": self._local.guard_directions.get(step.direction),
                   "conditions": [HOME_ZONE_CONDITION], "distanceFromHomeMm": round(distance, 1),
                   "ageSeconds": 0.0, "at": _iso(self._wall())}
        self._result["homeZone"] = True
        self._guard_failure(reading, "too close to its home (%.0f mm, within %.0f mm)" % (distance, HOME_ZONE_MM))
        if baseline is not None:
            self._record_partial(step, baseline, measurements)
        return END_GUARD_STOP

    # -- one step

    def _checked_guard(self, direction: str, rule: Dict[str, Any], limit: float) -> Tuple[Any, Optional[str]]:
        """One guard reading and its judgement; a late, stale or unreadable one is read once more before it stops anything."""
        reading, elapsed = self._read_guard(direction, rule, limit)
        problem = guard_problem(reading, direction, rule, self._policy, elapsed)
        if problem is not None and not problem.startswith("unsafe"):
            reading, elapsed = self._read_guard(direction, rule, limit)
            problem = guard_problem(reading, direction, rule, self._policy, elapsed)
        return reading, problem

    def _record_partial(self, step: PlannedStep, baseline: Dict[str, Any], into: List[Dict[str, Any]]) -> None:
        """What a step stopped part-way actually did, measured after the stop, so nothing after it plans from a guess."""
        fact = _measurement_fact(self._driver.measure_step_completion(baseline, {}))
        if fact is None:
            return
        into.append(dict(fact, position=step.position, partial=True))
        if self._home_route is not None:
            self._home_route.append({"linearDistance": fact["linearDistance"], "turn": fact["turn"]})
        try:
            self._supervisor.append_step_completion(self._session, {
                "sequence": step.position + self._completion_offset, "linearDistance": fact["linearDistance"],
                "turn": fact["turn"], "completedAt": _iso(self._wall())})
        except Exception:  # noqa: BLE001 - the stop has happened; the measurement stays in the result
            pass

    def _run_step(self, step: PlannedStep, hard_deadline: float,
                  into: Optional[List[Dict[str, Any]]] = None) -> Optional[str]:
        measurements = self._result["stepMeasurements"] if into is None else into
        session = self._session
        assert session is not None
        self.status.update(state="step_ready", activeStep=step.position, stopState=None)
        guard_direction = self._local.guard_directions[step.direction]
        rule = self._policy.directional_guards[guard_direction]
        response_limit = value_seconds(self._policy, rule["responseTimeValue"])
        interval = value_seconds(self._policy, rule["monitoringIntervalValue"])

        baseline = self._driver.begin_step_measurement({})
        if not isinstance(baseline, dict) or baseline.get("valid") is not True:
            self._fail_stop("step %d: the measurement could not start" % step.position)
            return END_FAILURE

        home = self._zone_route()
        start_pose = _pose(home) if home is not None else None
        if start_pose is not None and math.hypot(start_pose[0], start_pose[1]) < HOME_ZONE_MM and step.kind != "straight":
            # No turn starts inside the Home zone: a turning Body sweeps its sides across the dock.
            return self._zone_stop(step, math.hypot(start_pose[0], start_pose[1]), measurements, None)

        # Every required reading before the pending propulsion.
        reading, problem = self._checked_guard(guard_direction, rule, response_limit)
        if problem is not None:
            self._guard_failure(reading, problem)
            return END_GUARD_STOP
        if self._monotonic() >= hard_deadline:
            self._fail_stop("the hard time limit was reached before step %d" % step.position, END_HARD_LIMIT)
            return END_HARD_LIMIT

        target_key = "targetLinearMm" if step.kind == "straight" else "targetTurnDegrees"
        effect = {"kind": EFFECT_PROPULSION, "purpose": PURPOSE_MOVEMENT, "direction": step.direction,
                  "parameters": {"speedMmPerS": step.speed, "guardDirection": guard_direction,
                                 target_key: step.travel}}
        with self._lock:
            if self._terminal is not None:
                return self._terminal
            self._record_effect(effect)
            # The final guard runs under Safe Return Home's movement lock, directly before the effect.
            response = self._supervisor.authorize_effect(
                session, effect, guard_check=lambda: self._driver.read_guards(guard_direction, rule, response_limit))
        self._record_response(response)
        if response.get("performed") is not True:
            if isinstance(response.get("stop"), dict):
                # The supervisor's final guard refused it: it stopped first, then saved the cause.
                self._result["causalGuardReadingIds"].append("%s:guard:%d" % (session, step.position))
                self.status.update(state="refused", stopState="stopped" if response["stop"].get("stopped") else "failed")
                return END_GUARD_STOP
            self._fail_stop("step %d was refused: %s" % (step.position, response.get("refused") or response.get("error")))
            return END_FAILURE
        self._propelled = True
        self.status.update(state="moving")

        sign = -1.0 if step.direction in ("reverse", "right") else 1.0
        # One monitoring interval of travel at this speed: anything more the wrong way is not noise.
        tolerance_mm = step.speed * interval
        tolerance = tolerance_mm if step.kind == "straight" else math.degrees(
            tolerance_mm / (self._local.policy["driverGeometry"]["wheelbaseMm"] / 2.0))
        last_valid = None  # type: Optional[Dict[str, Any]]
        while True:
            self._sleep(interval)
            if self._interrupted is not None and self._interrupted():
                self._fail_stop("the Movement Session ended by itself during step %d" % step.position)
                return END_FAILURE
            if self._monotonic() >= hard_deadline:
                self._fail_stop("the hard time limit was reached during step %d" % step.position, END_HARD_LIMIT)
                return END_HARD_LIMIT
            reading, problem = self._checked_guard(guard_direction, rule, response_limit)
            if problem is not None:
                self._guard_failure(reading, problem)
                self._record_partial(step, baseline, measurements)
                return END_GUARD_STOP
            measured = self._driver.measure_step_completion(baseline, {})
            fact = _measurement_fact(measured)
            if fact is None:
                self._fail_stop("step %d: the measurement was unavailable or invalid" % step.position)
                return END_FAILURE
            last_valid = fact
            if start_pose is not None and step.kind == "straight":
                before = math.hypot(start_pose[0], start_pose[1])
                x, y, _ = _advance(start_pose, fact["linearDistance"]["value"], 0.0)
                now = math.hypot(x, y)
                if now < HOME_ZONE_MM and now < before:
                    return self._zone_stop(step, now, measurements, baseline)
            progress = sign * (fact["linearDistance"]["value"] if step.kind == "straight" else fact["turn"]["value"])
            if progress < -tolerance:
                self._fail_stop("step %d moved the wrong way" % step.position)
                return END_FAILURE
            if progress >= step.travel:
                break

        # The first valid measurement at or past the target: Stop Effect is the next Movement Effect.
        self.status.update(state="stopping")
        stop = self._stop("step %d reached its target" % step.position)
        if not (stop.get("stopped") or stop.get("performed")):
            self.status.update(stopState="failed")
            return END_FAILURE
        self.status.update(stopState="stopped")
        self._sleep(interval)  # let the wheels come to rest before the final measurement
        final = _measurement_fact(self._driver.measure_step_completion(baseline, {}))
        fact = final if final is not None else last_valid
        assert fact is not None
        measurements.append(dict(fact, position=step.position))
        completion = {"sequence": step.position + self._completion_offset, "linearDistance": fact["linearDistance"],
                      "turn": fact["turn"], "completedAt": _iso(self._wall())}
        self.status.update(state="saving_completion")
        try:
            self._supervisor.append_step_completion(session, completion)
        except Exception as error:  # noqa: BLE001 - no later propulsion until a completion commits
            self._fail_stop("step %d's completion was not saved (%s)" % (step.position, type(error).__name__))
            return END_FAILURE
        self._result["durableStepCompletionIds"].append("%s:%d" % (session, step.position + self._completion_offset))
        if self._home_route is not None:
            self._home_route.append(completion)
        return None

    # -- helpers

    def _read_guard(self, direction: str, rule: Dict[str, Any], limit: float) -> Tuple[Any, float]:
        started = self._monotonic()
        try:
            reading = self._driver.read_guards(direction, rule, limit)
        except Exception as error:  # noqa: BLE001 - a failed read is an unavailable reading
            reading = {"available": False, "valid": False, "reason": type(error).__name__}
        return reading, self._monotonic() - started

    def _guard_failure(self, reading: Any, problem: str) -> None:
        """Terminal in memory first; then Safe Return Home stops before it writes the cause."""
        session = self._session
        assert session is not None
        with self._lock:
            if self._terminal is None:
                self._terminal = END_GUARD_STOP
        self.status.update(state="stopping")
        causal = dict(reading if isinstance(reading, dict) else {}, problem=problem)
        try:
            outcome = self._supervisor.record_guard_stop(session, causal, PHASE_MOVING)
            self._result["causalGuardReadingIds"].append("%s:guard:%d" % (session, len(self._result["causalGuardReadingIds"]) + 1))
            self.status.update(stopState="stopped" if outcome.get("stopped") else "failed")
            self._result["observedEffectResponses"].append({"effect": "stop", "cause": problem,
                                                             "stopped": bool(outcome.get("stopped"))})
        except Exception as error:  # noqa: BLE001 - the supervisor has stopped first; record what happened
            self.status.update(stopState="unknown")
            self._result["observedEffectResponses"].append({"effect": "stop", "cause": problem,
                                                             "error": type(error).__name__})

    def _stop(self, why: str) -> Dict[str, Any]:
        effect = {"kind": EFFECT_STOP, "reason": why}
        self._record_effect(effect)
        try:
            response = self._supervisor.authorize_effect(self._session, effect)
        except Exception as error:  # noqa: BLE001 - a stop that raised is a failed stop
            response = {"performed": False, "error": type(error).__name__}
        self._record_response(response)
        return response

    def _fail_stop(self, why: str, reason: str = END_FAILURE) -> None:
        """Execution failure or hard limit: no later propulsion, and Stop Effect next."""
        with self._lock:
            if self._terminal is None:
                self._terminal = reason
        self.status.update(state="stopping")
        stop = self._stop(why)
        self.status.update(stopState="stopped" if (stop.get("stopped") or stop.get("performed")) else "failed")
        self._result.setdefault("failures", []).append(why)

    def _record_effect(self, effect: Dict[str, Any]) -> None:
        if effect["kind"] == EFFECT_STOP:
            self._result["requestedEffects"].append({"effect": "stop", "reason": effect["reason"][:80]})
        else:
            parameters = effect["parameters"]
            target = parameters.get("targetLinearMm", parameters.get("targetTurnDegrees"))
            self._result["requestedEffects"].append({"effect": "propulsion", "direction": effect["direction"],
                                                     "target": target, "speed": parameters["speedMmPerS"]})

    def _record_response(self, response: Any) -> None:
        if not isinstance(response, dict):
            response = {"performed": False, "error": "no response"}
        kept = {k: response[k] for k in ("performed", "stopped", "refused", "error") if k in response}
        self._result["observedEffectResponses"].append(kept)

    def _finish_without_session(self, reason: str) -> Dict[str, Any]:
        self._result["terminalReason"] = reason
        self._result["endedAt"] = _iso(self._wall())
        self.status.update(state="not_started", terminalReason=reason)
        return copy.deepcopy(self._result)

    def _end(self, reason: str) -> Dict[str, Any]:
        """The one terminal operation: movement_ended is called once, after every required commit."""
        with self._lock:
            if self._ended is not None:
                return copy.deepcopy(self._ended)
            if self._terminal is None:
                self._terminal = reason
            final_reason = self._terminal
            self.status.update(state="ending", terminalReason=final_reason)
            if self._look_again is not None:
                self._result["terminalReason"] = final_reason
                try:
                    # A failed look is reported to the Mate, and the loop goes on: it can move or look again.
                    self._look_again(copy.deepcopy(self._result))
                except Exception:  # noqa: BLE001 - the look's own failure is in its Look_Again
                    pass
            try:
                returned = (self._supervisor.movement_ended(self._session, final_reason) if self._loop is None
                            else self._supervisor.movement_ended(self._session, final_reason, loop=self._loop))
                self._result["sessionTransitions"].append({"phase": returned.get("phase") if isinstance(returned, dict) else None,
                                                           "reason": final_reason})
                self.status.update(state="ended")
            except Exception as error:  # noqa: BLE001 - Safe Return Home recovers from its durable state
                self._result["sessionTransitions"].append({"phase": None, "reason": final_reason,
                                                           "error": type(error).__name__})
                self.status.update(state="end_failed")
            self._result["terminalReason"] = final_reason
            self._result["endedAt"] = _iso(self._wall())
            self._ended = copy.deepcopy(self._result)
            return copy.deepcopy(self._ended)

    @property
    def propelled(self) -> bool:
        """True once any Propulsive Movement Effect was performed."""
        return self._propelled


def _advance(pose: Tuple[float, float, float], linear: float, turn_degrees: float) -> Tuple[float, float, float]:
    """One Step Completion's effect on a pose: it turns (degrees, left positive), then drives (mm, forward positive)."""
    x, y, heading = pose
    heading += math.radians(turn_degrees)
    return x + linear * math.cos(heading), y + linear * math.sin(heading), heading


def _pose(completions: List[Dict[str, Any]]) -> Tuple[float, float, float]:
    """Where the Body is from its zero origin, by its ordered Step Completions."""
    pose = (0.0, 0.0, 0.0)
    for entry in completions:
        try:
            pose = _advance(pose, float(entry["linearDistance"]["value"]), float(entry["turn"]["value"]))
        except (KeyError, TypeError, ValueError):
            continue
    return pose


def _measurement_fact(measured: Any) -> Optional[Dict[str, Any]]:
    """A measurement in registry units, or None when it is unavailable, malformed, or the wrong unit."""
    if not isinstance(measured, dict) or measured.get("valid") is not True:
        return None
    linear, turn = measured.get("linearDistance"), measured.get("turn")
    for quantity, unit in ((linear, ROUTE_LINEAR_UNIT), (turn, ROUTE_TURN_UNIT)):
        if not _exact_keys(quantity, ("value", "unit")) or quantity["unit"] != unit or not _is_number(quantity["value"]):
            return None
    return {"linearDistance": {"value": linear["value"], "unit": ROUTE_LINEAR_UNIT},
            "turn": {"value": turn["value"], "unit": ROUTE_TURN_UNIT}}


# ---------------------------------------------------------------------------
# The factual result for the existing action path
# ---------------------------------------------------------------------------

MAX_RESPONSE_CHARS = 3800  # the action result's response must stay under 4,000 characters


def result_response(result: Dict[str, Any], summary: str) -> Dict[str, Any]:
    """The action result's response: a summary plus the factual result, trimmed to fit."""
    trimmed = copy.deepcopy(result)
    response = {"summary": summary[:300], "sequenceExecutionResult": trimmed}
    for key in ("observedEffectResponses", "requestedEffects", "failures", "stepMeasurements"):
        if len(stable_json(response)) <= MAX_RESPONSE_CHARS:
            break
        if isinstance(trimmed.get(key), list):
            kept = trimmed[key][-6:]
            trimmed[key] = kept
            trimmed[key + "Trimmed"] = True
    while len(stable_json(response)) > MAX_RESPONSE_CHARS and trimmed.get("failures"):
        trimmed["failures"] = [f[:80] for f in trimmed["failures"]][:3]
        if len(stable_json(response)) > MAX_RESPONSE_CHARS:
            trimmed.pop("failures")
    if len(stable_json(response)) > MAX_RESPONSE_CHARS:
        trimmed["terminalReason"] = str(trimmed.get("terminalReason"))[:300]
    return response


def _own_steps_done(result: Dict[str, Any]) -> int:
    """The Mate's own steps saved, not counting the undock's (its steps come first in the session)."""
    return max(0, len(result.get("durableStepCompletionIds") or []) - len(result.get("undock") or []))


def describe_result(result: Dict[str, Any], steps: int) -> str:
    """One plain sentence of facts: what was asked, what was done, how it ended. No claim it got anywhere."""
    done = _own_steps_done(result)
    reason = result.get("terminalReason") or "unknown"
    if result.get("movementSessionId") is None:
        if "another Movement Session is active" in reason:
            # 2026-11-24: told only "Nothing moved", a Mate concluded its wheels were jammed. Its wheels were never tried.
            return ("Nothing moved, and its wheels were not tried: it is on its way home (Safe Return Home is taking it), "
                    "and takes no new move until it is home, or until its way home gives up within 5 minutes.")
        return "Nothing moved: %s." % reason
    ending = {
        END_COMPLETE: "all steps were stopped, measured and saved",
        END_GUARD_STOP: "a sensor check stopped it",
        END_HARD_LIMIT: "it reached the hard time limit",
        END_FAILURE: "it stopped after a failure",
    }.get(reason, reason)
    why = " That was the last move this search allows." if result.get("lastMove") else ""
    return ("Ran %d of %d steps; %s.%s Safe Return Home now takes it home." % (done, steps, ending, why))


def describe_loop_result(result: Dict[str, Any], steps: int, phase: Optional[str]) -> str:
    """The same facts as describe_result, for a sequence in a Movement_Loop: it may wait for the next one."""
    if result.get("movementSessionId") is None or phase != "moving":
        return describe_result(result, steps)
    done = _own_steps_done(result)
    return "Ran %d of %d steps; all steps were stopped, measured and saved. It waits where it stopped for the next move." % (done, steps)


# ---------------------------------------------------------------------------
# Supervised Movement Validation (task 5.1)
# ---------------------------------------------------------------------------

CHECK_LIMITATIONS = ("A guard stop while moving and a failed stop were checked against the simulated Roomba, "
                     "not on this one.")


def validation_sequence(policy: Dict[str, Any], settings: Dict[str, Any]) -> Dict[str, Any]:
    """
    The short sequence a supervised check drives after its undock: forward, turn,
    forward, away from the dock. (Its old back out, turn, forward, from the dock,
    swung the Body's side onto the dock's plate on 2026-11-24.) The undock backs
    straight out first, so reverse is driven and measured too. Each value is at
    least the Safe Minimum and inside the active limits.
    """
    def value(name: str, wanted: float) -> float:
        definition = policy["values"][name]
        return max(definition["safeMinimum"], min(wanted, _active(settings, name)))

    speed = value("speed", 100.0)
    steps = []
    enabled = policy["enabledDirections"]
    ahead = [("straight", d) for d in enabled["straight"] if d == "forward"]
    order = ahead + [("turn", d) for d in enabled["turn"][:1]] + ahead
    for kind, direction in order:
        limit_name = policy["directionValues"][kind][direction]
        unit = policy["values"][limit_name]["unit"]
        travel = value(limit_name, 100.0 if kind == "straight" else 30.0)
        key = "distance" if kind == "straight" else "headingChange"
        steps.append({"kind": kind, "direction": direction, key: {"value": travel, "unit": unit},
                      "speed": {"value": speed, "unit": SPEED_UNIT}})
    return {"steps": steps[:int(_active(settings, "stepCount"))]}


def movement_check_results(steps: List[PlannedStep], result: Dict[str, Any], session: Optional[Dict[str, Any]],
                           local: LocalMovementState, return_policy: Any) -> List[Dict[str, Any]]:
    """
    Judges one supervised run: every step stopped at its target and was saved in
    order with measured facts only, the route record is the zero origin plus those
    completions, no routine reading was saved, and Safe Return Home got it Home.
    """
    checks = []  # type: List[Dict[str, Any]]

    def check(name: str, ok: bool, detail: str) -> None:
        checks.append({"name": name, "ok": bool(ok), "detail": detail[:200]})

    check("revisions", local.driver_revision is not None and local.registry_revision is not None,
          "Driver %s, registry %s" % (local.driver_revision, local.registry_revision))
    check("sequence", result.get("terminalReason") == END_COMPLETE,
          "ended: %s" % result.get("terminalReason"))
    measurements = {m.get("position"): m for m in result.get("stepMeasurements") or []}
    for step in steps:
        guard = local.guard_directions.get(step.direction)
        rule = return_policy.directional_guards.get(guard) if guard else None
        interval = value_seconds(return_policy, rule["monitoringIntervalValue"]) if rule else 0.05
        measured = measurements.get(step.position)
        if measured is None:
            check("step %d %s" % (step.position, step.direction), False, "no measured completion")
            continue
        sign = -1.0 if step.direction in ("reverse", "right") else 1.0
        if step.kind == "straight":
            travel = sign * measured["linearDistance"]["value"]
            overrun = 3 * step.speed * interval
        else:
            travel = sign * measured["turn"]["value"]
            overrun = 3 * math.degrees(step.speed * interval / (local.policy["driverGeometry"]["wheelbaseMm"] / 2.0))
        check("step %d %s" % (step.position, step.direction), step.travel <= travel <= step.travel + overrun,
              "planned %s %s, measured %s" % (step.travel, step.unit, round(travel, 1)))
    stops = [r for r in result.get("observedEffectResponses") or [] if "stopped" in r]
    check("stops", bool(stops) and all(r.get("stopped") for r in stops), "%d stop(s) answered" % len(stops))
    if session is None:
        check("route record", False, "no Movement Session")
        check("home", False, "no Movement Session")
        return checks
    completions = session.get("stepCompletions") or []
    undock = result.get("undock") or []
    outward = completions[len(undock):len(undock) + len(steps)]
    check("clear of home", not result.get("homeZone") and (bool(undock) or not session.get("departedHome")),
          "undocked %d step(s) first and stayed clear of its home" % len(undock) if not result.get("homeZone")
          else "it was stopped for coming too close to its home")
    point = session.get("departurePoint") or {}
    facts_only = all(set(c) <= {"sequence", "linearDistance", "turn", "completedAt"} for c in completions)
    check("route record", point.get("kind") == "movement_session_zero" and facts_only
          and [c.get("sequence") for c in outward] == list(range(len(undock) + 1, len(undock) + len(steps) + 1)),
          "zero origin and %d ordered completions" % len(outward))
    causal = session.get("causalReadings") or []
    check("routine readings", not causal, "no guard or battery reading was saved" if not causal
          else "%d reading(s) that stopped it were saved" % len(causal))
    check("home", session.get("phase") == "returned",
          "Safe Return Home ended in %s" % session.get("phase"))
    return checks
