"""
Rescue: getting a stranded Roomba back onto its dock with nobody there.

When a trip home ends in a missed-return alert, the board's record of where the Roomba is can no longer be trusted
(on 2026-11-25 Seek Dock drove it about for 5 minutes and none of that was measured). So a rescue uses nothing but
what the Roomba senses now:

1. Look: turn a full circle on the spot, reading the dock's infrared (packets 17 and 53) all the way round.
2. Seen: hand over to the Roomba's own Seek Dock, and wait for the home base (packet 34).
3. Not seen: drive a short leg forward and look again. A bump backs off and turns; an edge backs off and turns
   further; a lifted wheel ends the round. Driving never uses the light bumper (it reads furniture beside the
   path as blocked).
First and last: the Roomba's own Wi-Fi dock, its firmware's own way home, left to finish (up to 10 minutes). In the
rescues of 2026-11-25 it found the dock where the infrared search never heard it.

A round runs only when nothing else moves the Roomba. The agent runs rounds by itself after a missed-return alert,
and whenever the file RESCUE_FLAG appears (so a person or a maintainer can start one remotely, without a password).
"""

from __future__ import annotations

import math
import time
from typing import Any, Callable, Dict, Optional, Tuple

LOOK_STEP_DEG = 45.0          # the circle is turned in steps, looking after each
LOOK_SPEED = 80.0             # mm/s at each wheel while turning
LEG_MM = 600.0                # one exploring leg
LEG_SPEED = 150.0
BACK_OFF_MM = 100.0
EDGE_BACK_OFF_MM = 150.0      # straight back from an edge: the front cliff sensors come off the drop
EDGE_BACK_OFFS = 2
MAX_LEGS = 8                  # legs per round
SEEK_DOCK_WAIT_SECONDS = 90.0
WIFI_DOCK_START_SECONDS = 20.0
WIFI_DOCK_WAIT_SECONDS = 600.0   # its own dock run is left to finish: cut off at 3 minutes on 2026-11-25
WIFI_DOCK_PHASES = ("hmUsrDock", "hmMidMsn", "hmPostMsn", "charge")
POLL_SECONDS = 0.05
MIN_BATTERY_PERCENT = 15.0

HOME = "home"
NOT_HOME = "not_home"
LIFTED = "lifted"


class Rescue(object):
    """One rescue round at a time over the Roomba Driver. ``wifi_dock`` asks the Roomba's own Wi-Fi dock and
    ``wifi_phase`` reads its mission phase (both may be None); ``log`` takes one line."""

    def __init__(self, driver: Any, log: Callable[[str], None],
                 wifi_dock: Optional[Callable[[], None]] = None,
                 wifi_phase: Optional[Callable[[], Optional[str]]] = None,
                 monotonic: Callable[[], float] = time.monotonic,
                 sleep: Callable[[float], None] = time.sleep) -> None:
        self._driver = driver
        self._log = log
        self._wifi_dock = wifi_dock
        self._wifi_phase = wifi_phase
        self._monotonic = monotonic
        self._sleep = sleep
        self._turn_side = "left"
        self._moved = False
        self._ir_heard = set()  # type: set

    # ------------------------------------------------------------ the round

    def round(self) -> str:
        """One rescue round. HOME when it ends on the dock; NOT_HOME or LIFTED otherwise. Always stopped after."""
        self._moved = False
        try:
            return self._round()
        finally:
            if self._moved:
                self._stop("the rescue round ended")

    def _round(self) -> str:
        if self._home():
            return HOME
        wake = getattr(self._driver, "wake", None)
        if wake is not None:
            wake()
        battery = self._battery()
        if battery is not None and battery < MIN_BATTERY_PERCENT:
            self._log("Rescue: the battery is at %d%%, too low to search; staying put." % battery)
            return NOT_HOME
        # Off an edge before anything else: from the hearth on 2026-11-25 the Roomba's own run met the same edge
        # (its Error 6), and every turn and forward move was refused.
        cleared = self._clear_edge()
        if cleared == LIFTED:
            return LIFTED
        if cleared == "stuck":
            return NOT_HOME
        # The dock's infrared already in view: Seek Dock straight away (2026-11-25: a round asked its own Wi-Fi dock
        # first and it searched for minutes, while the dock was in view where it stood).
        if self._dock_seen():
            self._log("Rescue: the dock's infrared is in view; Seek Dock takes it from here.")
            if self._seek_dock():
                self._log("Rescue: it's on the dock.")
                return HOME
            self._log("Rescue: Seek Dock didn't reach the dock; trying the other ways.")
        # First the Roomba's own Wi-Fi dock: in the rescues of 2026-11-25 it found the dock where the infrared search
        # never heard it (once from across a cleared room, in 2 min 40 s).
        first = self._ask_wifi_dock("first")
        if first in (HOME, "running"):
            return HOME if first == HOME else NOT_HOME
        if wake is not None:
            wake()  # its own run ended away from the dock; it may have dozed off meanwhile
        for leg in range(MAX_LEGS + 1):
            seen = self._look()
            if seen == LIFTED:
                return LIFTED
            if seen:
                self._log("Rescue: the dock's infrared is in view; Seek Dock takes it from here.")
                if self._seek_dock():
                    self._log("Rescue: it's on the dock.")
                    return HOME
                self._log("Rescue: Seek Dock didn't reach the dock; searching on.")
            if leg == MAX_LEGS:
                break
            outcome = self._explore()
            if outcome == LIFTED:
                return LIFTED
            if outcome == HOME:
                return HOME
        # Then its own Wi-Fi dock once more, from wherever the search left it.
        if self._ask_wifi_dock("again") == HOME:
            return HOME
        self._log("Rescue: not home this round.")
        return NOT_HOME

    # ------------------------------------------------------------ steering by hand

    def drive(self, moves: Any, then: Optional[str] = None) -> Dict[str, Any]:
        """
        Moves someone steering from afar asked for, each guarded like a rescue move, then optionally Seek Dock or a
        rescue round. ``moves`` is a list of {"forward": mm} / {"reverse": mm} / {"left": degrees} / {"right": degrees}.
        Returns what happened: each move's outcome and distance, then whether the dock is in view and it's home.
        """
        problem = check_moves(moves)
        if problem is not None or then not in (None, "seek_dock", "rescue"):
            return {"refused": problem or "then must be seek_dock, rescue or nothing"}
        self._moved = False
        self._ir_heard = set()
        done = []  # type: list
        try:
            wake = getattr(self._driver, "wake", None)
            if wake is not None:
                wake()
            for move in moves:
                (direction, amount), = move.items()
                turning = direction in ("left", "right")
                speed = LOOK_SPEED if turning else (LEG_SPEED if direction == "forward" else 100.0)
                outcome, went = self._move(direction, float(amount), speed, watch_dock=False)
                done.append({"move": direction, "asked": amount, "went": round(went, 1), "outcome": outcome})
                if outcome != "done":
                    break
            after = None
            if then == "seek_dock" and all(d["outcome"] == "done" for d in done):
                after = "home" if self._seek_dock() else "seek dock didn't reach the dock"
            elif then == "rescue" and all(d["outcome"] == "done" for d in done):
                after = self._round()
        finally:
            if self._moved:
                self._stop("steering ended")
        infrared = None
        raw = getattr(self._driver, "infrared", None)
        if raw is not None:
            try:
                infrared = raw()
            except Exception:  # noqa: BLE001
                infrared = None
        return {"moves": done, "then": after, "dockInView": self._dock_seen(), "infrared": infrared,
                "sensors": self._conditions(),
                "onDock": self._home(), "battery": self._battery()}

    # ------------------------------------------------------------ the steps

    def _look(self) -> Any:
        """A full circle in LOOK_STEP_DEG steps; True as soon as the dock's infrared is seen."""
        self._ir_heard = set()
        if self._dock_seen():
            return True
        for _ in range(int(round(360.0 / LOOK_STEP_DEG))):
            outcome, _ = self._move("left", LOOK_STEP_DEG, LOOK_SPEED, watch_dock=True)
            if outcome == "dock":
                return True
            if outcome == LIFTED:
                return LIFTED
            if outcome == "failed":
                self._log("Rescue: a look was cut short (a turn failed).")
                return False
            if outcome == "edge":
                cleared = self._clear_edge()
                if cleared != "clear":
                    return LIFTED if cleared == LIFTED else False
            if self._dock_seen():
                return True
        self._log("Rescue: a full circle, no dock; infrared heard: %s." % (sorted(self._ir_heard) or "nothing"))
        return False

    def _clear_edge(self) -> str:
        """
        Backs straight away from an edge a front or side cliff sensor sees: a straight reverse is guarded by the rear
        floor sensors and moves the front ones off the drop. "clear", LIFTED, or "stuck" when a cliff still reads
        after EDGE_BACK_OFFS back-offs (dirty cliff sensors or a very dark floor read as a drop: the Roomba's Error 6).
        """
        for attempt in range(EDGE_BACK_OFFS + 1):
            conditions = self._conditions()
            if conditions is None:
                return "clear"  # nothing to judge by; the moves after are guarded anyway
            if any(c.startswith("wheelDrop") for c in conditions):
                return LIFTED
            if not any(c.startswith("cliff") for c in conditions):
                return "clear"
            if attempt == EDGE_BACK_OFFS:
                break
            self._log("Rescue: an edge under its front (%s); backing straight away from it."
                      % ", ".join(c for c in conditions if c.startswith("cliff")))
            outcome, _ = self._move("reverse", EDGE_BACK_OFF_MM, 100.0, watch_dock=False)
            if outcome == LIFTED:
                return LIFTED
        self._log("Rescue: it still reads an edge after backing away twice (dirty cliff sensors or a very dark floor?);"
                  " staying put.")
        return "stuck"

    def _conditions(self) -> Optional[list]:
        try:
            # Safe mode first: the floor sensors only report reliably while awake (on the dock they read as drops
            # until Safe mode wakes them, seen on the 960).
            self._driver.begin_step_measurement({})
            self._moved = True
            reading = self._driver.read_guards("reverse", {}, 0.1)
        except Exception:  # noqa: BLE001
            return None
        return list(reading.get("conditions") or []) if reading.get("available") else None

    def _explore(self) -> str:
        """One leg forward; a bump or an edge backs off and turns. "dock" stops it early: the next look sees it."""
        outcome, travelled = self._move("forward", LEG_MM, LEG_SPEED, watch_dock=True)
        self._log("Rescue: explored %d mm (%s)." % (round(travelled), outcome))
        if outcome == LIFTED:
            return LIFTED
        if outcome in ("bump", "edge"):
            back, _ = self._move("reverse", BACK_OFF_MM, 100.0, watch_dock=False)
            if back == LIFTED:
                return LIFTED
            # Always the same way: alternating left and right swung it between the same two headings and into the
            # same obstacle again (2026-11-25). Turning one way, four bumps try all four directions.
            turned, _ = self._move(self._turn_side, 135.0 if outcome == "edge" else 90.0, LOOK_SPEED, watch_dock=False)
            if turned == LIFTED:
                return LIFTED
        if self._home():
            return HOME
        return outcome

    def _move(self, direction: str, amount: float, speed: float, watch_dock: bool) -> Tuple[str, float]:
        """
        One guarded move: "done", "dock" (infrared seen), "bump", "edge", LIFTED, or "failed"; and how far it went
        (mm, or degrees for a turn). Always stopped before it returns.
        """
        driver = self._driver
        self._moved = True
        base = driver.begin_step_measurement({})
        if not isinstance(base, dict) or base.get("valid") is not True:
            return "failed", 0.0
        turning = direction in ("left", "right")
        expected = (math.radians(amount) * 235.0 / 2.0 if turning else amount) / speed
        response = driver.perform_effect({"kind": "propulsion", "purpose": "return", "direction": direction,
                                          "parameters": {"speedMmPerS": speed}})
        outcome, done = "failed", 0.0
        if response.get("performed"):
            started = self._monotonic()
            while True:
                self._sleep(POLL_SECONDS)
                reading = driver.read_guards(direction, {}, 0.1)
                if not reading.get("available"):
                    outcome = "failed"
                    break
                # At a cliff the Roomba drops to Passive by itself, which makes the reading invalid: the cliff it
                # names still decides (an edge is backed away from; a plain failure is not) (2026-11-25, the hearth).
                hazard = _hazard(direction, reading.get("conditions") or [])
                if hazard is not None:
                    outcome = hazard
                    break
                if not reading.get("valid"):
                    outcome = "failed"
                    break
                measured = driver.measure_step_completion(base, {})
                if measured.get("valid") is not True:
                    outcome = "failed"
                    break
                done = abs(measured["turn"]["value"] if turning else measured["linearDistance"]["value"])
                if done >= amount:
                    outcome = "done"
                    break
                if watch_dock and self._dock_code():
                    outcome = "dock"
                    break
                if self._monotonic() - started > expected * 2.0 + 2.0:
                    outcome = "failed"
                    break
        self._stop("rescue move %s" % outcome)
        return outcome, done

    def _seek_dock(self) -> bool:
        self._moved = True
        self._driver.perform_effect({"kind": "propulsion", "purpose": "return", "direction": "self_return",
                                     "parameters": {"dock": True}})
        deadline = self._monotonic() + SEEK_DOCK_WAIT_SECONDS
        while self._monotonic() < deadline:
            self._sleep(1.0)
            if self._home():
                return True
        return False

    def _ask_wifi_dock(self, when: str) -> str:
        """The Roomba's own Wi-Fi dock: HOME, "ended" (its run ended away from the dock, or none), or "running"."""
        if self._wifi_dock is None:
            return "ended"
        self._log("Rescue: asking the Roomba's own Wi-Fi dock (%s)." % when)
        outcome = self._wifi_docked()
        if outcome == HOME:
            self._log("Rescue: its own dock run got it home.")
            self._moved = False
        return outcome

    def _wifi_docked(self) -> str:
        self._moved = True
        release = getattr(self._driver, "release", None)
        if release is not None:
            release()  # Passive: the Roomba's own missions only run outside Safe mode
        try:
            self._wifi_dock()
        except Exception as error:  # noqa: BLE001 - best effort; the search goes on
            self._log("Rescue: the Wi-Fi dock couldn't be sent: %s" % error)
            return "ended"
        started = self._monotonic()
        while self._monotonic() - started < WIFI_DOCK_WAIT_SECONDS:
            self._sleep(2.0)
            if self._home():
                return HOME
            phase = self._wifi_phase() if self._wifi_phase is not None else None
            if self._monotonic() - started > WIFI_DOCK_START_SECONDS and phase not in WIFI_DOCK_PHASES:
                self._log("Rescue: its own dock run ended without the dock (it says %s)." % phase)
                return "ended"
        self._log("Rescue: its own dock run is still going after %d s; leaving it be." % WIFI_DOCK_WAIT_SECONDS)
        self._moved = False  # never stop the Roomba's own run: Safe mode would end it
        return "running"

    # ------------------------------------------------------------ readings

    def _home(self) -> bool:
        try:
            return self._driver.on_home_base() is True
        except Exception:  # noqa: BLE001
            return False

    def _dock_seen(self) -> bool:
        try:
            return self._driver.dock_nearby() is not None
        except Exception:  # noqa: BLE001
            return False

    def _dock_code(self) -> bool:
        raw = getattr(self._driver, "infrared", None)
        if raw is not None:
            try:
                values = raw()
            except Exception:  # noqa: BLE001
                values = None
            if values:
                self._ir_heard.update(v for v in values if v)
        read = getattr(self._driver, "dock_code", None)
        try:
            return bool(read()) if read is not None else False
        except Exception:  # noqa: BLE001
            return False

    def _battery(self) -> Optional[float]:
        try:
            reading = self._driver.read_battery({}, 0.5)
        except Exception:  # noqa: BLE001
            return None
        percent = reading.get("percent") if isinstance(reading, dict) and reading.get("valid") else None
        return float(percent) if isinstance(percent, (int, float)) else None

    def _stop(self, why: str) -> None:
        try:
            self._driver.perform_effect({"kind": "stop", "reason": why})
        except Exception:  # noqa: BLE001
            pass


MAX_STEER_MOVES = 6
MAX_STEER = {"forward": 1000.0, "reverse": 300.0, "left": 180.0, "right": 180.0}


def check_moves(moves: Any) -> Optional[str]:
    """Why a list of steering moves can't be driven, or None when it can."""
    if not isinstance(moves, list) or not 1 <= len(moves) <= MAX_STEER_MOVES:
        return "give 1 to %d moves" % MAX_STEER_MOVES
    for move in moves:
        if not isinstance(move, dict) or len(move) != 1:
            return "each move is one of forward, reverse, left or right with its amount"
        (direction, amount), = move.items()
        if direction not in MAX_STEER:
            return "%r isn't a move (forward, reverse, left, right)" % direction
        if isinstance(amount, bool) or not isinstance(amount, (int, float)) or not 0 < amount <= MAX_STEER[direction]:
            return "%s takes more than 0 and at most %d" % (direction, MAX_STEER[direction])
    return None


def _hazard(direction: str, conditions: Any) -> Optional[str]:
    """What stops a rescue move: a lifted wheel ends the round; an edge or a bump is backed away from."""
    if any(c.startswith("wheelDrop") for c in conditions):
        return LIFTED
    edges = [c for c in conditions if c.startswith("cliff")] if direction != "reverse" else \
        [c for c in conditions if c.startswith("rearFloor")]
    if edges:
        return "edge"
    if direction == "forward" and any(c.startswith("bumperContact") for c in conditions):
        return "bump"
    return None


class Keeper(object):
    """
    Decides when a rescue round runs: by itself, FIRST_DELAY after the Roomba is found stranded (a missed-return
    alert, idle, off the dock), then every INTERVAL, up to MAX_AUTO_ROUNDS per stranding; and at once whenever the
    flag file appears. ``stranded`` and ``busy`` are the agent's own checks.
    """

    FIRST_DELAY = 60.0
    INTERVAL = 15 * 60.0
    MAX_AUTO_ROUNDS = 8

    def __init__(self, rescue: Rescue, stranded: Callable[[], bool], busy: Callable[[], bool],
                 flag_present: Callable[[], bool], clear_flag: Callable[[], None],
                 log: Callable[[str], None], monotonic: Callable[[], float] = time.monotonic) -> None:
        self._rescue = rescue
        self._stranded = stranded
        self._busy = busy
        self._flag_present = flag_present
        self._clear_flag = clear_flag
        self._log = log
        self._monotonic = monotonic
        self._since = None  # type: Optional[float]
        self._rounds = 0
        self._last = None  # type: Optional[float]

    def tick(self) -> Optional[str]:
        """Runs a round if one is due; returns its outcome, or None when none ran."""
        asked = self._flag_present()
        if asked:
            self._clear_flag()
        if self._busy():
            return None
        stranded = self._stranded()
        now = self._monotonic()
        if not stranded:
            self._since, self._rounds, self._last = None, 0, None
            if not asked:
                return None
        elif self._since is None:
            self._since = now
            self._log("Rescue: it's stranded off its dock; a rescue starts in %d s if nobody else does." % self.FIRST_DELAY)
        due = stranded and self._rounds < self.MAX_AUTO_ROUNDS and (
            (self._last is None and now - self._since >= self.FIRST_DELAY)
            or (self._last is not None and now - self._last >= self.INTERVAL))
        if not asked and not due:
            return None
        if not asked:
            self._rounds += 1
        self._log("Rescue: round %s starts." % ("asked for" if asked else "%d of %d" % (self._rounds, self.MAX_AUTO_ROUNDS)))
        outcome = self._rescue.round()
        self._last = self._monotonic()
        self._log("Rescue: round ended: %s." % outcome)
        return outcome
