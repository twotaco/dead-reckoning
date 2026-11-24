"""
Movement loops on the board (Mates Choose to Move, task 5).

A Moving_Mate searches by looking, moving, and looking again. This module sits
between a claimed movement action and Bounded Movement's executor:

- a Continuation_Sequence runs only when Safe Return Home's session is still
  waiting away from Home after exactly the sequence it continues; otherwise it
  is reported stale and nothing moves (Requirements 5.4, 5.5);
- every sequence is followed by exactly one Look_Again: a still from the
  Body's camera, taken after the final Stop_Effect and before any return
  propulsion, sent with the measured result after the action's result
  (Requirements 4.1 to 4.3);
- a sequence a guard stopped leaves the loop waiting, like one that completed:
  the Mate hears why and where it stopped, and chooses the next move;
- a failed look is reported and the loop goes on; a look that cannot be
  delivered (after one retry), a used-up budget, or a sequence that ended any
  other way ends the loop, and Safe Return Home returns the Body
  (Requirements 4.7, 5.6);
- each Look_Again says when the dock is close or in view, and when the Body
  undocked by itself before the Mate's first step;
- an ``end-movement-loop`` action ends the loop with no movement.

Safe Return Home decides whether its session waits; this only says whether
the loop continues. Standard library only, Python 3.7 compatible.
"""
from __future__ import annotations

import copy
from typing import Any, Callable, Dict, Optional, Tuple

import return_home

LOOK_AGAIN = "local.telemetry.look-again"
END_LOOP_ACTION = "end-movement-loop"

# Bounded Movement's terminal reasons, as the Look_Again names them.
TERMINAL = {
    "complete": "completed",
    "guard_stop": "guard_failure",
    "hard_limit": "hard_limit",
    "failure": "execution_failure",
}

# execute(continues_action_id, loop, look_hook) -> the Sequence_Execution_Result
Execute = Callable[[Optional[str], str, Callable[[Dict[str, Any]], bool]], Dict[str, Any]]
# finish(sent, outcome, result) reports the action's result to Animates, with its factual summary.
Finish = Callable[[str, str, Dict[str, Any]], None]
# deliver(observation_type, fact, jpeg) -> True once Animates has the Observation.
Deliver = Callable[[str, Dict[str, Any], Optional[bytes]], bool]


def loop_of(command: Any) -> Dict[str, Any]:
    """The loop details the cloud put on a movement command; empty for a movement outside a loop."""
    loop = command.get("loop") if isinstance(command, dict) else None
    return loop if isinstance(loop, dict) else {}


def measured_totals(result: Dict[str, Any]) -> Tuple[float, float]:
    """The sequence's measured distance and turn, summed over its steps, as magnitudes."""
    distance = turn = 0.0
    for step in result.get("stepMeasurements") or []:
        try:
            distance += abs(float(step["linearDistance"]["value"]))
            turn += abs(float(step["turn"]["value"]))
        except (KeyError, TypeError, ValueError):
            continue
    return round(distance, 1), round(turn, 1)


DOCK_WORDS = {
    "close": " Its dock is close by (within about 30 cm): turning or backing up here can bump it.",
    "in view": " It can see its dock's signal.",
}


def look_again_fact(action_id: str, terminal: str, result: Dict[str, Any], facing: Optional[str],
                    picture: bool, look_failed: bool, dock: Optional[str] = None,
                    moves_left: Optional[int] = None) -> Dict[str, Any]:
    """The Look_Again's facts: how the sequence ended and what was measured. What the picture shows is the Mate's to say."""
    distance, turn = measured_totals(result)
    ending = {
        "completed": "finished every step",
        "guard_failure": "a sensor check stopped it",
        "hard_limit": "it reached the hard time limit",
        "execution_failure": "it stopped after a failure",
        "stale": "it did not run: the Body was no longer where the move was planned from",
        "returning": ("it did not run, and its wheels were not tried: it is on its way home, and takes no new move "
                      "until it is home or its way home gives up within 5 minutes"),
    }.get(terminal, terminal)
    if terminal == "guard_failure" and result.get("homeZone"):
        ending = "it stopped short of its home: it was too close to turn or move nearer"
    looked = "" if picture else (" The picture after it could not be taken." if look_failed else " No picture was taken.")
    undocked = "First it backed off its dock and turned around by itself. " if result.get("undock") else ""
    partial = any(step.get("partial") for step in result.get("stepMeasurements") or [] if isinstance(step, dict))
    stopped_part_way = " The step it stopped in was measured part-way." if partial else ""
    near = DOCK_WORDS.get(dock or "", "")
    if moves_left == 0:
        near += " That was the last move this search allows: it is going home by itself now."
    elif moves_left is not None and moves_left <= 3:
        near += " %d move%s left in this search; after the last one it goes home by itself." % (moves_left, "" if moves_left == 1 else "s")
    fact = {
        "capability": LOOK_AGAIN,
        "askedFor": action_id,
        "terminalReason": terminal,
        "measured": {"linearDistance": {"value": distance, "unit": "millimetres"},
                     "turn": {"value": turn, "unit": "degrees"}},
        "summary": ("%sMoved %s mm and turned %s degrees; %s.%s%s%s"
                    % (undocked, distance, turn, ending, stopped_part_way, looked, near))[:400],
    }
    if dock in DOCK_WORDS:
        fact["dock"] = dock
    if facing is not None:
        fact["facing"] = facing
    if look_failed:
        fact["lookFailed"] = True
    return fact


class MovementLoop(object):
    """
    Parameters
    ----------
    supervisor:
        Safe Return Home's ReturnSupervisor for this Body.
    take_still:
        Takes one JPEG from the Body's camera, or returns None. None when the Body has no camera.
    deliver:
        Sends one Observation straight to Animates (never a droppable queue).
    facing:
        The camera's facing from the Body's configuration, if known.
    """

    def __init__(self, supervisor: Any, take_still: Optional[Callable[[], Optional[bytes]]], deliver: Deliver,
                 facing: Optional[str] = None, dock_nearby: Optional[Callable[[], Optional[str]]] = None) -> None:
        self._supervisor = supervisor
        self._take_still = take_still
        self._deliver = deliver
        self._facing = facing
        self._dock_nearby = dock_nearby

    def _dock(self) -> Optional[str]:
        if self._dock_nearby is None:
            return None
        try:
            return self._dock_nearby()
        except Exception:  # noqa: BLE001 - not knowing is said as nothing
            return None

    def run_sequence(self, action_id: str, command: Dict[str, Any], execute: Execute, finish: Finish) -> Dict[str, Any]:
        """Stale check, the sequence through Bounded Movement, then its one Look_Again. Returns the factual result."""
        loop = loop_of(command)
        continues = loop.get("continuesActionId")
        if isinstance(continues, str) and continues:
            stale = self.stale_reason(continues)
            if stale is not None:
                result = {"terminalReason": "stale", "movementSessionId": None, "requestedEffects": [],
                          "stepMeasurements": [], "failures": [stale]}
                finish("not_sent", "failed", result)
                # The Mate hears it as a Look_Again, so the loop ends in the Channel too. No picture: nothing moved.
                self._deliver(LOOK_AGAIN, look_again_fact(action_id, "stale", result, self._facing, False, False), None)
                return result
        else:
            continues = None
        # The last sequence the budget allows ends the loop: there is no next one to wait for.
        sequence, budget = loop.get("sequence"), loop.get("budget")
        last = isinstance(sequence, int) and isinstance(budget, int) and sequence >= budget
        intent = return_home.LOOP_END if (not loop or last) else return_home.LOOP_CONTINUE
        moves_left = budget - sequence if isinstance(sequence, int) and isinstance(budget, int) else None
        looked = {}  # type: Dict[str, Any]

        def look(result: Dict[str, Any]) -> bool:
            # After the final Stop_Effect, before movement_ended: no return propulsion can come before it.
            looked["result"] = copy.deepcopy(result)
            if self._take_still is None:
                looked["jpeg"] = None
                return True
            try:
                looked["jpeg"] = self._take_still()
            except Exception:  # noqa: BLE001 - a camera failure is a failed look
                looked["jpeg"] = None
            looked["failed"] = looked["jpeg"] is None
            return not looked["failed"]

        result = execute(continues, intent, look)
        if loop and last:
            result["lastMove"] = True
        moved = any(effect.get("effect") == "propulsion" for effect in result.get("requestedEffects") or []
                    if isinstance(effect, dict))
        # A movement is never claimed successful: what it found is for the Look_Again and the Mate.
        finish("sent" if moved else "not_sent", "inconclusive" if moved else "failed", result)
        terminal = TERMINAL.get(str(result.get("terminalReason")), "execution_failure")
        if str(result.get("terminalReason", "")).startswith("admission refused: " + return_home.STALE_CONTINUATION):
            terminal = "stale"
        if "another Movement Session is active" in str(result.get("terminalReason", "")):
            terminal = "returning"
        if "result" not in looked:
            # The executor ended without running the hook (nothing was admitted): look now, nothing is moving.
            look(result)
        fact = look_again_fact(action_id, terminal, result, self._facing, looked.get("jpeg") is not None,
                               looked.get("failed") is True, self._dock(), moves_left)
        delivered = False
        for _ in range(2):  # one retry: a dropped connection shouldn't end the outing
            try:
                delivered = self._deliver(LOOK_AGAIN, fact, looked.get("jpeg")) is True
            except Exception:  # noqa: BLE001 - an undelivered look is reported by ending the loop
                delivered = False
            if delivered:
                break
        if not delivered:
            return_home.end_waiting(self._supervisor, "look_again_undelivered")
        return result

    def stale_reason(self, continues: str) -> Optional[str]:
        """Why a continuation must not move, or None when its session is waiting after exactly that sequence."""
        waiting = return_home.waiting_session(self._supervisor)
        if waiting is None:
            return "%s: no Movement Session is waiting away from Home" % return_home.STALE_CONTINUATION
        if waiting[1] != continues:
            return "%s: the waiting Movement Session followed another sequence" % return_home.STALE_CONTINUATION
        return None

    def end_loop(self) -> bool:
        """An end-movement-loop action: no movement, and Safe Return Home takes the Body home. False when nothing waited."""
        return return_home.end_waiting(self._supervisor, "loop_ended")

