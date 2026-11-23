"""
device_driver.py — the model-neutral Driver protocol for Safe Return Home.

A Driver performs one device model's mechanisms: battery and guard reads,
movement and Stop Effects, transient step measurement, route reconstruction,
Home-evidence reads, and local alert output. It returns factual values and
decides nothing: the ReturnSupervisor owns the Driver instance, persistence,
policy, Home confirmation, and every decision about what may move.

Python 3.7-compatible.  Standard library only.
"""
from __future__ import annotations

from typing import Any, Dict, List

# ---------------------------------------------------------------------------
# Effect kinds and purposes
# ---------------------------------------------------------------------------

EFFECT_PROPULSION = "propulsion"
EFFECT_STOP = "stop"
EFFECT_KINDS = (EFFECT_PROPULSION, EFFECT_STOP)

# Outward movement requested by a sibling capability, or movement that returns Home.
PURPOSE_MOVEMENT = "movement"
PURPOSE_RETURN = "return"
EFFECT_PURPOSES = (PURPOSE_MOVEMENT, PURPOSE_RETURN)

# Route facts are stored in these platform units, whatever the model measures in.
ROUTE_LINEAR_UNIT = "mm"
ROUTE_TURN_UNIT = "degrees"


def stop_effect(reason: str) -> Dict[str, Any]:
    """The one Stop Effect shape. A Stop Effect never needs a permissive guard."""
    return {"kind": EFFECT_STOP, "reason": reason}


def validate_effect(effect: Any) -> Dict[str, Any]:
    """
    Check an effect's shape and return a copy. Raises ValueError when malformed.

    A propulsion effect names its purpose and direction; its model-specific
    parameters (distance, speed, command) travel in "parameters" untouched.
    """
    if not isinstance(effect, dict):
        raise ValueError("an effect must be a dict")
    kind = effect.get("kind")
    if kind not in EFFECT_KINDS:
        raise ValueError("effect kind must be one of %s" % (EFFECT_KINDS,))
    if kind == EFFECT_STOP:
        reason = effect.get("reason")
        if not isinstance(reason, str) or not reason:
            raise ValueError("a Stop Effect needs a reason")
        return {"kind": EFFECT_STOP, "reason": reason}
    purpose = effect.get("purpose")
    if purpose not in EFFECT_PURPOSES:
        raise ValueError("a propulsion effect's purpose must be one of %s" % (EFFECT_PURPOSES,))
    direction = effect.get("direction")
    if not isinstance(direction, str) or not direction:
        raise ValueError("a propulsion effect needs a direction")
    parameters = effect.get("parameters", {})
    if not isinstance(parameters, dict):
        raise ValueError("effect parameters must be a dict")
    return {
        "kind": EFFECT_PROPULSION,
        "purpose": purpose,
        "direction": direction,
        "parameters": dict(parameters),
    }


def unavailable(reason: str) -> Dict[str, Any]:
    """A factual 'no reading' value. Drivers return this instead of raising."""
    return {"available": False, "valid": False, "reason": reason}


# ---------------------------------------------------------------------------
# The protocol
# ---------------------------------------------------------------------------


class DeviceDriver(object):
    """
    Base class for one device model's Driver.

    Every read returns a dict. A reading that could not be taken returns
    ``unavailable(reason)``; a reading taken but out of range sets
    ``"valid": False``. Drivers never raise for a device-side failure, so the
    supervisor can treat every failure as a fact to evaluate.

    Expected shapes:

    manifest():
        {"deviceModelId": str, "driverRevision": str,
         "movementMethods": [str], "returnMethods": [str]}

    read_battery(rule, timeout_seconds):
        {"available": bool, "valid": bool, "percent": float, ...}

    read_guards(direction, rule, timeout_seconds):
        {"available": bool, "valid": bool, "safe": bool, "direction": str,
         "conditions": [str], ...}

    perform_effect(effect):
        {"performed": bool, ...}; a Stop Effect reports "stopped": bool.
        A propulsion effect STARTS motion and returns; the caller samples
        guards and measurement and ends it with a Stop Effect. A model's own
        return command (direction "self_return") is fire-and-forget.

    measure_step_completion(state, rule):
        {"valid": bool, "linearDistance": {"value", "unit"},
         "turn": {"value", "unit"}}

    reconstruct_return(departure_point, ordered_step_completions, policy):
        {"valid": bool, "operations": [effect], "reason": str}
        Each operation's parameters name exactly one target, either
        "targetLinearMm" or "targetTurnDegrees" (positive), plus
        "speedMmPerS", "maxSeconds" (the step's hard time cap), and, when its
        direction has no registry guard of its own, "guardDirection".

    read_home_contact(rule, timeout_seconds):
        {"available": bool, "valid": bool, "atHome": bool, ...}

    play_local_alert(pattern, outputs):
        {"played": bool, ...}

    wake():
        {"awake": bool}. Opens and wakes the device's link if it isn't already,
        so a timed reading measures the reading, not the wake-up. The supervisor
        calls it just before a timed battery reading. Moves nothing.

    rest_at_home():
        {"rested": bool, ...}. Called often while the agent runs. When the
        Body is at home and nothing is moving, the Driver puts the device back
        in the state in which it charges. It never starts a connection or
        moves anything. Drivers whose devices need nothing keep the default.
    """

    def manifest(self) -> Dict[str, Any]:
        raise NotImplementedError

    def read_battery(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        raise NotImplementedError

    def read_guards(
        self,
        direction: str,
        rule: Dict[str, Any],
        timeout_seconds: float,
    ) -> Dict[str, Any]:
        raise NotImplementedError

    def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
        raise NotImplementedError

    def begin_step_measurement(self, measurement_rule: Dict[str, Any]) -> Dict[str, Any]:
        raise NotImplementedError

    def measure_step_completion(
        self,
        measurement_state: Dict[str, Any],
        measurement_rule: Dict[str, Any],
    ) -> Dict[str, Any]:
        raise NotImplementedError

    def reconstruct_return(
        self,
        departure_point: Dict[str, Any],
        ordered_step_completions: List[Dict[str, Any]],
        policy: Dict[str, Any],
    ) -> Dict[str, Any]:
        raise NotImplementedError

    def read_home_contact(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
        raise NotImplementedError

    def play_local_alert(self, pattern: Dict[str, Any], outputs: List[str]) -> Dict[str, Any]:
        raise NotImplementedError

    def wake(self) -> Dict[str, Any]:
        return {"awake": True}

    def rest_at_home(self) -> Dict[str, Any]:
        return {"rested": False}
