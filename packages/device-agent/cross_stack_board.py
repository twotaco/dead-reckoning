"""
A deterministic stand-in board for the bounded-movement cross-stack test
(apps/api/src/bounded-movement.cross-stack.test.ts, task 8.2).

It runs the real agent modules (animates_agent's SafeReturnHome, BoundedMovement
and ActionRunner, return_home's supervisor, bounded_movement) against a small
simulated Roomba and fake time. It never opens a serial port, Wi-Fi, or the
network: the test passes in what the server would send and reads back what the
board would report. Standard library only.

    python3 cross_stack_board.py report < input.json
    python3 cross_stack_board.py run < input.json
"""
from __future__ import annotations

import json
import math
import os
import sys
import time as _real_time
from typing import Any, Dict, List

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


class Clock(object):
    """Fake time for the agent, the supervisor and the executor."""

    def __init__(self) -> None:
        self.wall = 1_800_000_000.0
        self.mono = 1000.0

    def time(self) -> float:
        return self.wall

    def monotonic(self) -> float:
        return self.mono

    def sleep(self, seconds: float) -> None:
        self.wall += seconds
        self.mono += seconds

    def __getattr__(self, name: str) -> Any:
        return getattr(_real_time, name)


def load(directory: str):
    os.environ["ANIMATES_CONFIG"] = os.path.join(directory, "config.json")
    import animates_agent  # noqa: E402 - after ANIMATES_CONFIG, which places the ledger
    import bounded_movement  # noqa: E402
    import return_home  # noqa: E402
    from device_driver import DeviceDriver  # noqa: E402
    return animates_agent, bounded_movement, return_home, DeviceDriver


def simulated_driver(DeviceDriver: Any, clock: Clock, unsafe_at: int = 0):
    class SimulatedRoomba(DeviceDriver):
        """Wheels at the commanded speed, scripted guards, and a dock it reaches with Seek Dock."""

        def __init__(self) -> None:
            self.linear_rate = self.turn_rate = 0.0
            self.linear = self.turn = 0.0
            self.since = clock.mono
            self.guard_reads = 0
            self.at_home = True
            self.docking_at = None

        def _advance(self) -> None:
            dt = clock.mono - self.since
            self.since = clock.mono
            self.linear += self.linear_rate * dt
            self.turn += self.turn_rate * dt
            if self.docking_at is not None and clock.mono >= self.docking_at:
                self.at_home = True

        def manifest(self) -> Dict[str, Any]:
            return {"deviceModelId": "roomba-960", "driverRevision": "simulated-1",
                    "movementMethods": ["direct_drive", "wifi_cleaning"],
                    "returnMethods": ["drive_direct_return", "seek_dock"],
                    "guardDirections": {"forward": "forward", "reverse": "reverse", "left": "forward",
                                        "right": "forward"},
                    "alertOutputs": ["sound", "lights"]}

        def read_battery(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
            return {"available": True, "valid": True, "percent": 90.0, "ageSeconds": 0.01}

        def read_guards(self, direction: str, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
            self.guard_reads += 1
            unsafe = unsafe_at and self.guard_reads >= unsafe_at
            return {"available": True, "valid": True, "direction": direction, "ageSeconds": 0.01,
                    "conditions": ["cliffFrontLeft"] if unsafe else []}

        def perform_effect(self, effect: Dict[str, Any]) -> Dict[str, Any]:
            self._advance()
            if effect["kind"] == "stop":
                self.linear_rate = self.turn_rate = 0.0
                return {"performed": True, "stopped": True}
            if effect["direction"] == "self_return":
                self.docking_at = clock.mono + 4.0
                return {"performed": True}
            self.at_home = False
            speed = effect["parameters"]["speedMmPerS"]
            sign = -1 if effect["direction"] in ("reverse", "right") else 1
            if effect["direction"] in ("forward", "reverse"):
                self.linear_rate = sign * speed
            else:
                self.turn_rate = sign * math.degrees(speed / 117.5)
            return {"performed": True}

        def begin_step_measurement(self, rule: Dict[str, Any]) -> Dict[str, Any]:
            self._advance()
            return {"valid": True, "linear": self.linear, "turn": self.turn}

        def measure_step_completion(self, state: Dict[str, Any], rule: Dict[str, Any]) -> Dict[str, Any]:
            self._advance()
            return {"valid": True, "linearDistance": {"value": round(self.linear - state["linear"], 1), "unit": "mm"},
                    "turn": {"value": round(self.turn - state["turn"], 1), "unit": "degrees"}}

        def reconstruct_return(self, departure_point, completions, policy):
            # Straight to the model's own docking; the route itself is Safe Return Home's tested elsewhere.
            return {"valid": True, "operations": [{"kind": "propulsion", "purpose": "return",
                                                   "direction": "self_return", "parameters": {}}]}

        def read_home_contact(self, rule: Dict[str, Any], timeout_seconds: float) -> Dict[str, Any]:
            self._advance()
            return {"available": True, "valid": True, "atHome": self.at_home, "method": rule.get("method"),
                    "bodyId": rule.get("bodyId"), "movementSessionId": rule.get("movementSessionId"),
                    "ageSeconds": 0.01}

        def play_local_alert(self, pattern: Dict[str, Any], outputs: List[str]) -> Dict[str, Any]:
            return {"played": True, "outputs": list(outputs)}

    return SimulatedRoomba()


def board(directory: str, clock: Clock, unsafe_at: int = 0):
    animates_agent, bm, return_home, DeviceDriver = load(directory)
    animates_agent.time = clock  # the ActionRunner's own clock
    animates_agent.start_background = lambda target: target()  # report in this thread
    driver = simulated_driver(DeviceDriver, clock, unsafe_at)
    config = {"server": "http://animates.invalid", "token": "t" * 40, "bodyId": "this-body"}
    safety = animates_agent.SafeReturnHome(config, driver, os.path.join(directory, "return-home.json"), clock=clock)
    return animates_agent, bm, return_home, driver, config, safety


def report(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Applies what the server sends, as a validated board would hold it, and returns its status report."""
    clock = Clock()
    animates_agent, bm, return_home, driver, config, safety = board(payload["dir"], clock)
    store = return_home.LocalStore(os.path.join(payload["dir"], "return-home.json"))
    store.load()
    outcome = return_home.apply_policy_request(store, payload["returnConfiguration"], clock.time())
    assert outcome["applied"], outcome
    policy = return_home.parse_policy(payload["returnConfiguration"]["policy"])
    # Safe Return Home's own supervised check, as roomba_960_driver all --arm --store would save it.
    assert return_home.record_validation(store, {"validationKey": return_home.semantic_key(policy, driver),
                                                 "passed": True, "checks": []}, "this-body", clock.time())
    safety.start()
    movement = animates_agent.BoundedMovement(config, safety, os.path.join(payload["dir"], "movement-policy.json"),
                                              clock=clock)
    applied = bm.apply_movement_configuration(movement.store, payload["movementConfiguration"], clock.time())
    assert applied["applied"], applied
    if payload.get("movementCheck", True):
        local = movement.local()
        # The supervised movement check, as animates_agent.py movement-check --arm records it.
        bm.record_movement_validation(movement.store, local.validation_key, True,
                                      [{"name": "home", "ok": True, "detail": "simulated"}], None, "this-body",
                                      clock.time())
    return bm.movement_status_report(movement.local())


def run(payload: Dict[str, Any]) -> Dict[str, Any]:
    """Runs one claimed action through the real ActionRunner, then lets Safe Return Home finish the return."""
    clock = Clock()
    animates_agent, bm, return_home, driver, config, safety = board(payload["dir"], clock, payload.get("unsafeAt", 0))
    safety.start()
    movement = animates_agent.BoundedMovement(config, safety, os.path.join(payload["dir"], "movement-policy.json"),
                                              clock=clock)
    if payload.get("movementConfiguration") is not None:
        # The board already applied newer settings than the ones the command was approved under.
        bm.apply_movement_configuration(movement.store, payload["movementConfiguration"], clock.time())
    finished = []  # type: List[Dict[str, Any]]

    class Runner(animates_agent.ActionRunner):
        def claim(self):
            return None

        def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
            finished.append({"claimId": claimed["claimId"], "sent": sent, "outcome": outcome,
                             "response": response if response is not None else {"summary": summary}})
            if not keep_ledger:
                self.clear_ledger()

    movement.report = lambda: None  # the test reports the status itself
    runner = Runner(config, None, safety=safety, movement=movement)
    runner.run(payload["claim"])
    session_id = (movement.execution or {}).get("movementSessionId")
    phase = None
    for _ in range(400):
        phase = return_home.session_phase(safety.supervisor, session_id) if session_id else None
        if phase in (None, "returned", "alerted"):
            break
        return_home.supervise(safety.supervisor)
        clock.sleep(1.0)
    if movement.execution is not None:
        movement.execution = dict(movement.execution, returnState=phase)
    session = (safety.store.get_state() or {}).get("activeSession") or {}
    return {
        "finish": finished[0] if finished else None,
        "phase": phase,
        "statusReport": bm.movement_status_report(movement.local(), movement.execution),
        "session": {k: session.get(k) for k in ("departurePoint", "stepCompletions", "causalReadings", "returnReason")},
        "ledgerLeft": os.path.exists(animates_agent.ACTION_LEDGER),
    }


def main() -> int:
    command = sys.argv[1] if len(sys.argv) > 1 else ""
    payload = json.load(sys.stdin)
    if command == "report":
        print(json.dumps(report(payload)))
    elif command == "run":
        print(json.dumps(run(payload)))
    else:
        print("usage: cross_stack_board.py report|run < input.json", file=sys.stderr)
        return 2
    return 0


if __name__ == "__main__":
    sys.exit(main())
