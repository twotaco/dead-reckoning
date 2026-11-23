"""A board's voice and sense of motion: the speaker, microphones, button, lights and accelerometer on a board.

Companion module of the Animates device agent (animates_agent.py), as Safe Return Home's modules are. Everything here
starts only when its part is found, and a board without these parts runs none of it. The board never makes speech or
transcripts itself: it plays audio the World's speech service made, and records only while the owner allows listening.

Standard library only, plus the command-line tools `aplay` and `arecord` (package alsa-utils), so it runs on a
Raspberry Pi Zero W. How the parts are wired (the sound card's name, the button's GPIO line, the lights' SPI device and
how many there are) comes from the registry entry's `match` and `wiring`, and a board's own config.json
(`voiceWiring`) may override any of it: each is "to check" on the real board, not a fact of this code.
"""
from __future__ import annotations

import array
import collections
import fcntl
import http.client
import io
import json
import math
import os
import queue
import re
import shutil
import struct
import subprocess
import threading
import time
import urllib.error
import urllib.request

# ── What the audio is ───────────────────────────────────────────────────────
SAMPLE_RATE = 16000  # raw 16-bit little-endian mono PCM, as the speech service makes it and transcribes it
BYTES_PER_SECOND = SAMPLE_RATE * 2
RAW_FORMAT = ["-t", "raw", "-f", "S16_LE", "-r", str(SAMPLE_RATE), "-c", "1"]
RECORDING_TYPE = "audio/L16;rate=16000"
# A line is played while it downloads: the board starts the player once it holds this much of the line (or all of it,
# if shorter), then hands each piece on as it arrives. A quarter second costs little to wait for and means a player
# never opens the sound card for a reply that fails before any audio comes.
PREBUFFER_BYTES = BYTES_PER_SECOND // 4
STREAM_CHUNK_BYTES = 4096  # about an eighth of a second of speech per read
# A line may take as long as the audio received so far lasts, plus this, from the moment it starts to arrive. A download
# that stalls, or a player that hangs, ends there and the player is stopped.
STREAM_SLACK_SECONDS = 15
STREAM_WATCH_SECONDS = 0.25  # how often the watch on a playing line looks at that deadline

# ── Rules from the requirements, in one place ───────────────────────────────
MAX_RECORDING_SECONDS = 15  # Requirement 4.4
AFTER_SPEAKING_SECONDS = 1.0  # no recording while a line plays or for a second after (Requirement 4.5)
SETTINGS_SECONDS = 30  # how often the owner's switches are read (Requirement 3.7: within a minute)
LIGHT_TRY_SECONDS = 3  # how long the owner's Try it shows a colour (Requirement 7.3)
MOTION_EVERY_SECONDS = 10  # at most one Motion_Event of each kind this often (Requirement 6.4)
MOTION_QUIET_AFTER_SECONDS = 3  # nothing sent while the Roomba moves or a line plays, or for this long after (6.5)
CHECK_RECORD_SECONDS = 1  # the microphones' check
CHECK_RECORD_SHARE = 0.9  # passes when at least this share of the expected bytes arrive
MOTION_HERTZ = 50  # accelerometer samples a second: enough for a knock, light enough for a Pi Zero (Requirement 6)

# ── The capabilities, as the registry names them ────────────────────────────
SPEAK = "respeaker.speaker.speak"
HEARD = "respeaker.microphone.transcript"
BUTTON = "respeaker.button.press"
LIGHTS = "respeaker.leds.show"
MOTION = {"knocked": "i2c.event.knocked", "tipped": "i2c.event.tipped", "lifted": "i2c.event.lifted", "carried": "i2c.event.carried"}
MOTION_SUMMARY = {
    "knocked": "The board measured a knock.",
    "tipped": "The board measured being tipped over.",
    "lifted": "The board measured being lifted.",
    "carried": "The board measured being carried.",
}

# Colours of the lights, as red, green, blue, and their brightness (0 to 31). Listening and speaking differ.
COLOURS = {"listening": (0, 40, 255), "speaking": (0, 255, 40)}
LIGHT_BRIGHTNESS = 6
# The lights' SPI clock. A Pi's SPI device may default to 125 MHz, far above what the lights take, and then some colours
# arrive garbled (seen on a Pi Zero W: an all-red frame lit one light of three). 1 MHz sends a frame in well under 1 ms.
LIGHT_SPI_HZ = 1_000_000
SPI_IOC_WR_MAX_SPEED_HZ = 0x40046B04


def spi_speed(handle, hertz: int = LIGHT_SPI_HZ) -> None:
    """Sets the SPI clock for writes through this open device."""
    fcntl.ioctl(handle, SPI_IOC_WR_MAX_SPEED_HZ, struct.pack("I", hertz))


def iso_millis(seconds: float) -> str:
    """A UTC time to the millisecond, as the server reads one: 2026-11-23T10:00:00.123Z."""
    whole = int(seconds)
    return time.strftime("%Y-%m-%dT%H:%M:%S", time.gmtime(whole)) + ".%03dZ" % int(round((seconds - whole) * 1000) % 1000)


def log(message: str) -> None:
    import sys
    print(f"[animates voice] {message}", file=sys.stderr, flush=True)


# ════════════════════════════════════════════════════════ finding the part ═══

def parse_cards(listing: str) -> list:
    """Sound cards from `aplay -l`: [{"card": 1, "id": "seeed2micvoicec", "name": "..."}], once per card."""
    cards, seen = [], set()
    for match in re.finditer(r"^card (\d+): (\S+) \[([^\]]*)\]", listing, re.MULTILINE):
        number = int(match.group(1))
        if number not in seen:
            seen.add(number)
            cards.append({"card": number, "id": match.group(2), "name": match.group(3).strip()})
    return cards


def list_cards(run=subprocess.run) -> list:
    if not shutil.which("aplay"):
        return []
    try:
        listing = run(["aplay", "-l"], capture_output=True, text=True, timeout=10)
    except (OSError, subprocess.SubprocessError):
        return []
    return parse_cards((listing.stdout or "") + (listing.stderr or ""))


def wiring_of(rule: dict | None, config: dict | None = None) -> dict:
    """How the part is wired: the registry's `wiring`, then the board's own `voiceWiring` over it."""
    wiring = dict(rule.get("wiring") or {}) if isinstance(rule, dict) else {}
    own = (config or {}).get("voiceWiring") if isinstance(config, dict) else None
    if isinstance(own, dict):
        wiring.update(own)
    return wiring


def match_audio(rules: list, cards: list, config: dict | None = None) -> list:
    """Each sound card a registry rule names (its `soundCard`, matched to the card's id or name, ignoring case)."""
    own = (config or {}).get("voiceWiring") if isinstance(config, dict) else None
    wanted_card = own.get("soundCard") if isinstance(own, dict) else None
    found = []
    for rule in rules:
        if rule.get("via") != "audio" or not isinstance(rule.get("match"), dict):
            continue
        name = str(wanted_card or rule["match"].get("soundCard") or "").lower()
        for card in cards:
            if name and name in (card["id"].lower(), card["name"].lower()):
                found.append({"model": rule["model"], "card": card, "wiring": wiring_of(rule, config)})
    return found


# ════════════════════════════════════════════════════════ the speaker ═══

def tone(seconds: float = 1.0, hertz: int = 440, level: float = 0.2) -> bytes:
    """A plain sine tone as raw PCM, for the speaker's check (Requirement 9.1)."""
    samples = array.array("h", (int(level * 32767 * math.sin(2 * math.pi * hertz * n / SAMPLE_RATE))
                                for n in range(int(seconds * SAMPLE_RATE))))
    if samples.itemsize != 2:  # pragma: no cover - every platform the agent runs on has 2-byte shorts
        raise RuntimeError("short is not 16 bits here")
    return samples.tobytes()


def content_length(response) -> int | None:
    """The length the server said a reply has, or None. A download that ends short of it was cut off: http.client may
    hand back an empty read then rather than raise."""
    headers = getattr(response, "headers", None)
    try:
        value = headers.get("content-length") if headers is not None else None
        return int(value) if value is not None else None
    except (AttributeError, TypeError, ValueError):
        return None


class Speaker:
    """Plays raw PCM through `aplay`, one line at a time, and can be stopped. Remembers when it last played."""

    def __init__(self, device: str, popen=subprocess.Popen, clock=time.monotonic):
        self.device = device
        self.popen = popen
        self.clock = clock
        self.lock = threading.Lock()
        self.process = None
        self.playing = False
        self.last_end = -1e9
        self.stopped = False

    def command(self) -> list:
        return ["aplay", "-q", "-D", self.device] + RAW_FORMAT + ["-"]

    def play(self, audio: bytes) -> tuple[bool, str]:
        """Plays it to the end. True with "played" only when the player exited without error; never "heard"."""
        with self.lock:
            self.playing, self.stopped = True, False
            try:
                self.process = self.popen(self.command(), stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                try:
                    _, error = self.process.communicate(audio, timeout=max(10.0, len(audio) / BYTES_PER_SECOND + 10))
                except subprocess.TimeoutExpired:
                    self.process.kill()
                    return False, "The player didn't finish in time."
                if self.stopped:
                    return False, "It was stopped: the owner turned speaking off."
                if self.process.returncode != 0:
                    said = (error or b"").decode("utf-8", "replace").strip().splitlines()
                    return False, f"The player exited with status {self.process.returncode}" + (f": {said[-1][:120]}" if said else ".")
                return True, "Played the line through the speaker."
            except OSError as error:
                return False, f"The player couldn't start: {error.strerror or error}."
            finally:
                self.process = None
                self.playing = False
                self.last_end = self.clock()

    def play_stream(self, first: bytes, source, expected: int | None = None, on_start=None) -> tuple[bool, str, bool]:
        """
        Plays a line while it downloads: `first` is what has arrived already, `source` (a file-like `read`) the rest,
        `expected` its length when the server said it. `on_start` runs once, just before the first audio is handed to
        the player. Returns (played, what happened, sent): played is True only when the whole line arrived and the
        player exited without error; sent is True when the player was handed some of it and the line was then cut
        short or stopped, since a line partly heard went ahead.
        """
        with self.lock:
            self.playing, self.stopped = True, False
            received, began, cut = len(first), False, None
            start = self.clock()
            deadline = [start + received / BYTES_PER_SECOND + STREAM_SLACK_SECONDS]
            timed_out, done = threading.Event(), threading.Event()

            def watch() -> None:
                # A read or write that blocks is ended here: the player is killed and the download closed.
                while not done.wait(STREAM_WATCH_SECONDS):
                    if self.clock() > deadline[0]:
                        timed_out.set()
                        self.kill()
                        try:
                            source.close()
                        except Exception:  # noqa: BLE001 - a courtesy; a blocked read also ends at its socket timeout
                            pass
                        return
            try:
                try:
                    self.process = self.popen(self.command(), stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE)
                except OSError as error:
                    return False, f"The player couldn't start: {error.strerror or error}.", False
                threading.Thread(target=watch, daemon=True).start()
                chunk, ended, refused = first, False, False
                while not self.stopped and not timed_out.is_set():
                    if not began:
                        began = True
                        if on_start is not None:
                            on_start()
                    try:
                        self.process.stdin.write(chunk)
                        self.process.stdin.flush()
                    except (OSError, ValueError):
                        refused = True  # the player went away: stopped, timed out, or it failed (sorted out below)
                        break
                    try:
                        chunk = source.read(STREAM_CHUNK_BYTES)
                    except (OSError, ValueError, http.client.HTTPException) as error:
                        cut = error
                        break
                    if not chunk:
                        ended = True
                        break
                    received += len(chunk)
                    deadline[0] = start + received / BYTES_PER_SECOND + STREAM_SLACK_SECONDS
                    if self.clock() > deadline[0]:
                        timed_out.set()
                # The whole line arrived: the download ended without an error, at the length the server said.
                whole = ended and (expected is None or received >= expected)
                if self.stopped or timed_out.is_set() or not whole:
                    self.kill()
                try:
                    _, error = self.process.communicate(timeout=max(0.5, deadline[0] - self.clock()))
                except subprocess.TimeoutExpired:
                    timed_out.set()
                    self.kill()
                    error = b""
                except (OSError, ValueError):
                    error = b""
                if self.stopped:
                    return False, "It was stopped: the owner turned speaking off.", began
                if timed_out.is_set():
                    if whole or refused:  # it was the player, not the download, that stopped moving
                        return False, "The player didn't finish in time.", began
                    return False, "The audio stopped arriving before the end of the line.", began
                if refused and self.process.returncode == 0:
                    return False, "The player stopped taking the line before its end.", False
                if not whole and not refused:
                    log(f"A line's audio stopped arriving: {cut or f'{received} of {expected} bytes'}")
                    return False, "The audio stopped arriving before the end of the line.", began
                if self.process.returncode != 0:
                    said = (error or b"").decode("utf-8", "replace").strip().splitlines()
                    return False, f"The player exited with status {self.process.returncode}" + (f": {said[-1][:120]}" if said else "."), False
                return True, "Played the line through the speaker.", True
            finally:
                done.set()
                self.process = None
                self.playing = False
                self.last_end = self.clock()

    def kill(self) -> None:
        process = self.process
        if process is not None:
            try:
                process.kill()
            except OSError:
                pass

    def stop(self) -> None:
        process = self.process
        if process is not None or self.playing:
            self.stopped = True
        if process is not None:
            try:
                process.terminate()
            except OSError:
                pass

    def busy(self, after: float = AFTER_SPEAKING_SECONDS) -> bool:
        """While it plays, and for `after` seconds once it has stopped."""
        return self.playing or self.clock() - self.last_end < after


# ════════════════════════════════════════════════════════ the microphones ═══

class Recorder:
    """Raw PCM from `arecord`, read in chunks until stopped. Opens the microphones only while it runs."""

    def __init__(self, device: str, popen=subprocess.Popen):
        self.device = device
        self.popen = popen
        self.process = None

    def command(self) -> list:
        return ["arecord", "-q", "-D", self.device] + RAW_FORMAT

    def start(self) -> None:
        self.process = self.popen(self.command(), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL)

    def read(self, count: int) -> bytes:
        process = self.process
        if process is None or process.stdout is None:
            return b""
        return process.stdout.read(count)

    def stop(self) -> None:
        process, self.process = self.process, None
        if process is not None:
            try:
                process.terminate()
                process.wait(timeout=5)
            except (OSError, subprocess.SubprocessError):
                try:
                    process.kill()
                except OSError:
                    pass

    @property
    def open(self) -> bool:
        return self.process is not None


def loudness(frame: bytes) -> float:
    """Root mean square of a frame of 16-bit samples."""
    samples = array.array("h")
    samples.frombytes(frame[: len(frame) - len(frame) % 2])
    if not samples:
        return 0.0
    return math.sqrt(sum(s * s for s in samples) / len(samples))


class PhraseFinder:
    """
    Listening all the time (Requirement 4.3): a plain loudness test, with no speech recognition. It keeps the last half
    second, starts a phrase when the loudness rises well above a floor it learns from quiet frames, and ends it after
    1.5 seconds of quiet or at 15 seconds. The thresholds are first values, to be tuned on the real board (task 7.4).
    """
    FRAME_SECONDS = 0.03
    PRE_ROLL_SECONDS = 0.5
    END_QUIET_SECONDS = 1.5
    RISE = 3.0  # how many times the floor a frame must be to start a phrase
    MIN_LEVEL = 300.0  # never start below this, however quiet the room
    FLOOR_LEARNING = 0.05  # how fast the floor follows quiet frames

    def __init__(self):
        self.frame_bytes = int(self.FRAME_SECONDS * SAMPLE_RATE) * 2
        self.floor = None
        self.ring: list = []
        self.phrase: list | None = None
        self.quiet = 0.0

    def threshold(self) -> float:
        return max(self.MIN_LEVEL, (self.floor or 0.0) * self.RISE)

    def feed(self, frame: bytes) -> bytes | None:
        """One frame in; a whole phrase out when one ends, else None."""
        level = loudness(frame)
        seconds = len(frame) / BYTES_PER_SECOND
        if self.phrase is None:
            if level >= self.threshold() and self.floor is not None:
                self.phrase = list(self.ring) + [frame]
                self.ring, self.quiet = [], 0.0
                return None
            self.floor = level if self.floor is None else self.floor + self.FLOOR_LEARNING * (level - self.floor)
            self.ring.append(frame)
            while sum(len(f) for f in self.ring) > self.PRE_ROLL_SECONDS * BYTES_PER_SECOND:
                self.ring.pop(0)
            return None
        self.phrase.append(frame)
        self.quiet = self.quiet + seconds if level < self.threshold() else 0.0
        size = sum(len(f) for f in self.phrase)
        if self.quiet >= self.END_QUIET_SECONDS or size >= MAX_RECORDING_SECONDS * BYTES_PER_SECOND:
            phrase, self.phrase, self.quiet = b"".join(self.phrase), None, 0.0
            return phrase[: MAX_RECORDING_SECONDS * BYTES_PER_SECOND]
        return None

    def reset(self) -> None:
        self.ring, self.phrase, self.quiet = [], None, 0.0


# ════════════════════════════════════════════════════════ the button ═══

GPIO_REQUEST_INPUT = 1 << 0
GPIO_REQUEST_BIAS_PULL_UP = 1 << 5
GPIO_HANDLE_REQUEST = 0xC16CB403  # _IOWR(0xB4, 0x03, struct gpiohandle_request), 364 bytes
GPIO_HANDLE_GET_VALUES = 0xC040B408  # _IOWR(0xB4, 0x08, struct gpiohandle_data), 64 bytes
GPIO_CHIP_INFO = 0x8044B401  # _IOR(0xB4, 0x01, struct gpiochip_info), 68 bytes


def gpio_chip_label(path: str, opener=os.open, ioctl=None) -> str | None:
    import fcntl
    ioctl = ioctl or fcntl.ioctl
    try:
        fd = opener(path, os.O_RDONLY)
    except OSError:
        return None
    try:
        info = bytearray(68)
        ioctl(fd, GPIO_CHIP_INFO, info)
        return bytes(info[32:64]).split(b"\0", 1)[0].decode("ascii", "replace")
    except OSError:
        return None
    finally:
        os.close(fd)


class IoctlButton:
    """
    The button read through the kernel's GPIO character device (its first, simplest interface), with the pull-up the
    board's wiring asks for. Which way of reading works on a given board is to check (task 7.3); `GpiomonButton` is the
    other way.
    """
    method = "ioctl"

    def __init__(self, chip: str, line: int, active_low: bool = True, opener=os.open, ioctl=None):
        import fcntl
        self.ioctl = ioctl or fcntl.ioctl
        self.active_low = active_low
        chip_fd = opener(chip, os.O_RDONLY)
        try:
            request = bytearray(364)
            struct.pack_into("I", request, 0, line)  # lineoffsets[0]
            struct.pack_into("I", request, 256, GPIO_REQUEST_INPUT | GPIO_REQUEST_BIAS_PULL_UP)  # flags
            request[324:324 + len(b"animates-button")] = b"animates-button"  # consumer_label
            struct.pack_into("I", request, 356, 1)  # lines
            self.ioctl(chip_fd, GPIO_HANDLE_REQUEST, request)
            self.fd = struct.unpack_from("i", request, 360)[0]
        finally:
            os.close(chip_fd)

    def pressed(self) -> bool:
        data = bytearray(64)
        self.ioctl(self.fd, GPIO_HANDLE_GET_VALUES, data)
        return (data[0] == 0) if self.active_low else (data[0] == 1)

    def close(self) -> None:
        try:
            os.close(self.fd)
        except OSError:
            pass


def gpio_level(text: str) -> int | None:
    """A line's level as libgpiod's tools print it: "1" or "0" (version 1), or "17"=active / inactive (version 2)."""
    found = re.search(r"(inactive|active|[01])\s*$", text.strip())
    if not found:
        return None
    return {"active": 1, "inactive": 0}.get(found.group(1), None) if found.group(1).endswith("active") else int(found.group(1))


def gpio_edge(line: str) -> int | None:
    """The level after one `gpiomon` event: 1 after a rising edge, 0 after a falling one, None for anything else."""
    lowered = line.lower()
    if "rising" in lowered:
        return 1
    if "falling" in lowered:
        return 0
    return None


class GpiomonButton:
    """
    The button read by libgpiod's command-line tools: its level once with `gpioget`, then every change from one
    long-running `gpiomon`, so nothing is started over and over on a small board. Version 2 of the tools first, then
    version 1; which one a board has, and whether this or `IoctlButton` works there, is to check (task 7.3).
    """
    method = "gpiomon"
    COMMANDS = {
        "v2": (lambda chip, line: ["gpioget", "-c", chip, "--bias=pull-up", str(line)],
               lambda chip, line: ["gpiomon", "-c", chip, "--bias=pull-up", "-e", "both", str(line)]),
        "v1": (lambda chip, line: ["gpioget", "-B", "pull-up", chip, str(line)],
               lambda chip, line: ["gpiomon", "-B", "pull-up", chip, str(line)]),
    }

    def __init__(self, chip: str, line: int, active_low: bool = True, run=subprocess.run, popen=subprocess.Popen,
                 start_thread=None):
        self.chip = os.path.basename(chip)
        self.line = line
        self.active_low = active_low
        self.level = None
        self.process = None
        for style, (get, watch) in self.COMMANDS.items():
            try:
                answer = run(get(self.chip, line), capture_output=True, text=True, timeout=5)
            except (OSError, subprocess.SubprocessError):
                continue
            level = gpio_level(answer.stdout or "") if answer.returncode == 0 else None
            if level is not None:
                self.level = level
                self.process = popen(watch(self.chip, line), stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True)
                (start_thread or (lambda target: threading.Thread(target=target, daemon=True).start()))(self.follow)
                return
        raise OSError("gpioget could not read the button")

    def follow(self) -> None:
        process = self.process
        if process is None or process.stdout is None:
            return
        for line in process.stdout:
            level = gpio_edge(line)
            if level is not None:
                self.level = level
        self.process = None  # gpiomon ended: the button can't be read any more

    def pressed(self) -> bool:
        if self.process is None or self.level is None:
            raise OSError("gpiomon is not running")
        return (self.level == 0) if self.active_low else (self.level == 1)

    def close(self) -> None:
        process, self.process = self.process, None
        if process is not None:
            try:
                process.terminate()
            except OSError:
                pass


def find_gpio_chip(root: str = "", label=gpio_chip_label) -> str:
    """The SoC's own GPIO chip (its label names the pin controller); /dev/gpiochip0 when none says so."""
    import glob
    chips = sorted(glob.glob(root + "/dev/gpiochip*"))
    for chip in chips:
        name = label(chip) or ""
        if "pinctrl" in name or "bcm2835" in name.lower() or "bcm2711" in name.lower():
            return chip
    return chips[0] if chips else root + "/dev/gpiochip0"


def open_button(wiring: dict, root: str = "", ioctl_button=IoctlButton, gpiomon_button=GpiomonButton, chip_finder=find_gpio_chip):
    """The button, read the way the wiring names (`buttonMethod`), or the first way that works: ioctl, then gpioget."""
    line = int(wiring.get("buttonGpio", 17))
    active_low = wiring.get("buttonActiveLow", True) is not False
    chip = wiring.get("buttonChip") or chip_finder(root)
    order = [wiring["buttonMethod"]] if wiring.get("buttonMethod") in ("ioctl", "gpiomon") else ["ioctl", "gpiomon"]
    errors = []
    for method in order:
        try:
            button = (ioctl_button if method == "ioctl" else gpiomon_button)(chip, line, active_low)
            button.pressed()
            return button, None
        except (OSError, ValueError) as error:
            errors.append(f"{method}: {getattr(error, 'strerror', None) or error}")
    return None, "; ".join(errors)


# ════════════════════════════════════════════════════════ the lights ═══

def apa102_frame(count: int, colour: tuple | None, brightness: int = LIGHT_BRIGHTNESS) -> bytes:
    """APA102 bytes: a start frame, one frame per light (brightness, blue, green, red), and an end frame."""
    red, green, blue = colour if colour is not None else (0, 0, 0)
    level = max(0, min(31, brightness if colour is not None else 0))
    lights = bytes([0xE0 | level, blue & 0xFF, green & 0xFF, red & 0xFF]) * count
    return b"\x00\x00\x00\x00" + lights + b"\xff" * max(4, (count + 15) // 16)


class Lights:
    """The board's coloured lights on SPI. Sets a colour only when it changes; off is no colour."""

    def __init__(self, device: str, count: int, opener=None, speed=None):
        self.device = device
        self.count = count
        self.opener = opener or (lambda path: open(path, "wb", buffering=0))
        # The real device is slowed to the lights' clock; a stand-in opener has no clock to set unless one is given.
        self.speed = speed or (spi_speed if opener is None else (lambda handle: None))
        self.colour = "unset"
        self.lock = threading.Lock()

    def write(self, name: str | None) -> None:
        with self.lock:
            with self.opener(self.device) as handle:
                self.speed(handle)
                handle.write(apa102_frame(self.count, COLOURS.get(name) if name else None))
            self.colour = name

    def show(self, name: str | None) -> None:
        if name == self.colour:
            return
        try:
            self.write(name)
        except OSError as error:
            log(f"The lights couldn't be set: {error.strerror or error}")


# ════════════════════════════════════════════════════════ the accelerometer ═══

ADXL345_ID = 0xE5
ADXL345_SCALE = 1 / 128.0  # g per count at ±4 g, 10-bit, right-justified
# One reader of the accelerometer at a time: a register is chosen by one write and read by the next read, so the
# motion loop and a check must not interleave.
I2C_LOCK = threading.Lock()


def adxl345_identify(bus: str, address: int, i2c) -> bool:
    with I2C_LOCK:
        device = i2c(bus, address)
        try:
            return device.read(0x00, 1)[0] == ADXL345_ID
        except OSError:
            return False
        finally:
            device.close()


def adxl345_start(device) -> None:
    device.write(0x31, 0x01)  # DATA_FORMAT: ±4 g, 10-bit, right-justified
    device.write(0x2C, 0x09)  # BW_RATE: 50 Hz
    device.write(0x2D, 0x08)  # POWER_CTL: measuring


def adxl345_read(device) -> tuple:
    with I2C_LOCK:
        raw = device.read(0x32, 6)
    x, y, z = struct.unpack("<hhh", raw)
    return x * ADXL345_SCALE, y * ADXL345_SCALE, z * ADXL345_SCALE


def adxl345_checks(bus: str, address: int, i2c, wait=time.sleep, busy=lambda: False) -> list:
    """
    Each motion sense's check: one reading at rest, near one g in total (Requirement 9.5). While the board is moving
    or speaking it is not at rest, so there is no check then, and nothing changes.
    """
    if busy():
        return []
    device = i2c(bus, address)
    try:
        with I2C_LOCK:
            adxl345_start(device)
        wait(0.05)
        x, y, z = adxl345_read(device)
        total = math.sqrt(x * x + y * y + z * z)
        ok = 0.8 <= total <= 1.2
        result = f"Read {total:.2f} g in total at rest." if ok else f"Read {total:.2f} g in total, not about one g at rest."
    except OSError as error:
        ok, result = False, f"No reading: {error.strerror or error}"
    finally:
        device.close()
    return [{"capability": name, "ok": ok, "result": result} for name in MOTION.values()]


def adxl345_driver(i2c, busy=lambda: False) -> dict:
    """The driver the agent adds to its I2C_DRIVERS, so find_i2c identifies the chip and checks it."""
    return {"identify": lambda bus, address: adxl345_identify(bus, address, i2c),
            "checks": lambda bus, address: adxl345_checks(bus, address, i2c, busy=busy),
            "motion": True}


def magnitude(sample: tuple) -> float:
    return math.sqrt(sum(value * value for value in sample))


def angle_between(a: tuple, b: tuple) -> float:
    la, lb = magnitude(a), magnitude(b)
    if la == 0 or lb == 0:
        return 0.0
    cosine = max(-1.0, min(1.0, sum(x * y for x, y in zip(a, b)) / (la * lb)))
    return math.degrees(math.acos(cosine))


class Window:
    """
    A sliding window of timed values, kept incrementally so a small board does no rescanning: a running sum, and the
    largest and smallest values in deques that each value enters and leaves once.
    """

    def __init__(self, seconds: float):
        self.seconds = seconds
        self.items = collections.deque()  # (t, value)
        self.total = 0.0
        self.high = collections.deque()  # (t, value), values falling
        self.low = collections.deque()  # (t, value), values rising

    def push(self, now: float, value: float) -> None:
        self.items.append((now, value))
        self.total += value
        while self.high and self.high[-1][1] <= value:
            self.high.pop()
        self.high.append((now, value))
        while self.low and self.low[-1][1] >= value:
            self.low.pop()
        self.low.append((now, value))
        cutoff = now - self.seconds
        while self.items and self.items[0][0] < cutoff:
            self.total -= self.items.popleft()[1]
        while self.high and self.high[0][0] < cutoff:
            self.high.popleft()
        while self.low and self.low[0][0] < cutoff:
            self.low.popleft()

    def spread(self) -> float:
        return self.high[0][1] - self.low[0][1] if self.items else 0.0

    def largest(self) -> float:
        return self.high[0][1] if self.items else 0.0

    def mean(self) -> float:
        return self.total / len(self.items) if self.items else 0.0

    def span(self) -> float:
        return self.items[-1][0] - self.items[0][0] if len(self.items) >= 2 else 0.0

    def clear(self) -> None:
        self.items.clear()
        self.high.clear()
        self.low.clear()
        self.total = 0.0


class MotionClassifier:
    """
    Turns accelerometer samples (in g, with their time in seconds) into Motion_Events, each a measurement of the board
    and nothing about its cause (Requirement 6). Every threshold is a first value with its reason, to be tuned on the
    real board with the Roomba running and still (task 7.4). Pure: no clock, no I/O; each sample costs a fixed, small
    amount of work, since every window is kept incrementally.
    """
    KNOCK_JUMP_G = 1.5  # the magnitude changes by more than this…
    KNOCK_WINDOW_S = 0.05  # …within this long: a short, sharp spike
    STILL_WINDOW_S = 1.0  # how long the board must be still to take its resting direction
    STILL_SPREAD_G = 0.05  # "still": no axis varies by more than this over that second
    TIP_DEGREES = 45.0  # tipped: the gravity direction moved this far from the resting one…
    TIP_HOLD_S = 1.0  # …and stayed so for this long
    LIFT_CHANGE_G = 0.15  # lifted: the vertical component changed by more than this…
    LIFT_HOLD_S = 0.5  # …for this long…
    LIFT_LEVEL_DEGREES = 15.0  # …while it stayed within this of level
    CARRY_WINDOW_S = 0.5  # carried: over each half second…
    CARRY_SPREAD_G = 0.08  # …the magnitude varies by more than this…
    CARRY_HOLD_S = 3.0  # …for this long

    def __init__(self):
        self.knock = Window(self.KNOCK_WINDOW_S)
        self.axes = [Window(self.STILL_WINDOW_S) for _ in range(3)]
        self.size_second = Window(self.STILL_WINDOW_S)
        self.carry = Window(self.CARRY_WINDOW_S)
        self.rest = None  # the gravity direction at the last still moment
        self.tip_since = None
        self.lift_since = None
        self.lift_peak = 0.0
        self.carry_since = None
        self.carry_peak = 0.0
        self.knock_until = -1.0

    def feed(self, now: float, sample: tuple) -> list:
        """One sample in; the events it completes out, each (kind, peak g, milliseconds)."""
        size = magnitude(sample)
        self.knock.push(now, size)
        self.size_second.push(now, size)
        self.carry.push(now, size)
        for axis, value in zip(self.axes, sample):
            axis.push(now, value)
        events = []

        # Knocked: a short, sharp spike.
        if len(self.knock.items) >= 2 and self.knock.spread() > self.KNOCK_JUMP_G and now >= self.knock_until:
            events.append(("knocked", round(self.knock.largest(), 2), int(round(self.knock.span() * 1000)) or 10))
            self.knock_until = now + 0.5

        # The resting direction, taken whenever the board has been still for a second.
        spans = self.axes[0].span() >= self.STILL_WINDOW_S * 0.9
        average = tuple(axis.mean() for axis in self.axes)
        # Still: neither the size nor the direction of what it measures changes, on any axis, for a second.
        still = spans and all(axis.spread() < self.STILL_SPREAD_G for axis in self.axes)
        if self.rest is None:
            if still:
                self.rest = average
            return events

        tilt = angle_between(average, self.rest)
        # Tipped: the gravity direction, averaged over a second, far from the resting one, and staying so.
        if spans and tilt > self.TIP_DEGREES:
            self.tip_since = now if self.tip_since is None else self.tip_since
            if now - self.tip_since >= self.TIP_HOLD_S:
                events.append(("tipped", round(self.size_second.largest(), 2), int(round((now - self.tip_since) * 1000))))
                self.rest, self.tip_since = (average if still else None), None
                if self.rest is None:
                    return events
        else:
            self.tip_since = None

        # Lifted: the vertical component changes and stays changed while the board stays level.
        rest_size = magnitude(self.rest) or 1.0
        vertical = sum(a * b for a, b in zip(sample, self.rest)) / rest_size
        if abs(vertical - rest_size) > self.LIFT_CHANGE_G and angle_between(sample, self.rest) <= self.LIFT_LEVEL_DEGREES:
            if self.lift_since is None:
                self.lift_since, self.lift_peak = now, 0.0
            self.lift_peak = max(self.lift_peak, size)
            if now - self.lift_since >= self.LIFT_HOLD_S:
                events.append(("lifted", round(self.lift_peak, 2), int(round((now - self.lift_since) * 1000))))
                self.lift_since = None
        else:
            self.lift_since = None

        # Carried: the magnitude keeps varying for three seconds.
        if len(self.carry.items) >= 2 and self.carry.spread() > self.CARRY_SPREAD_G:
            if self.carry_since is None:
                self.carry_since, self.carry_peak = now, 0.0
            self.carry_peak = max(self.carry_peak, size)
            if now - self.carry_since >= self.CARRY_HOLD_S:
                events.append(("carried", round(self.carry_peak, 2), int(round((now - self.carry_since) * 1000))))
                self.carry_since = None
        else:
            self.carry_since = None

        # A still moment becomes the new resting direction, except while a tip is being timed: a board that fell over and
        # lies still is tipped, not newly at rest. After the tip is reported, its new position is the rest.
        if still and self.tip_since is None and angle_between(average, self.rest) <= self.TIP_DEGREES:
            self.rest = average
        return events


class MotionGate:
    """
    What the board sends of what it measured: at most one event of each kind every ten seconds, and nothing while its
    own Roomba moves or a line plays, or for three seconds after either. A held-back event is dropped, never sent later.
    """

    def __init__(self, clock=time.monotonic):
        self.clock = clock
        self.last_sent: dict = {}
        self.busy_until = -1e9
        self.reasons: set = set()
        self.lock = threading.Lock()

    def hold(self, reason: str) -> None:
        with self.lock:
            self.reasons.add(reason)

    def release(self, reason: str) -> None:
        with self.lock:
            self.reasons.discard(reason)
            self.busy_until = max(self.busy_until, self.clock() + MOTION_QUIET_AFTER_SECONDS)

    def settle(self) -> None:
        """Something that shakes the board just ended: send nothing for the next few seconds."""
        with self.lock:
            self.busy_until = max(self.busy_until, self.clock() + MOTION_QUIET_AFTER_SECONDS)

    def allows(self, kind: str, extra_busy: bool = False) -> bool:
        now = self.clock()
        with self.lock:
            if self.reasons or extra_busy:
                self.busy_until = max(self.busy_until, now + MOTION_QUIET_AFTER_SECONDS)
                return False
            if now < self.busy_until:
                return False
            if now - self.last_sent.get(kind, -1e9) < MOTION_EVERY_SECONDS:
                return False
            self.last_sent[kind] = now
            return True


# ════════════════════════════════════════════════════════ the board's voice ═══

class VoiceAndMotion:
    """
    Wires the parts into the agent once they are found: reads the owner's settings, plays Speak_Actions, records while
    allowed, reads the button and the accelerometer, and sets the lights. Each part's loop runs in its own thread and
    catches its own failures, so nothing here can stop the Roomba's agent (Requirement 8.1).
    """

    def __init__(self, config: dict, send, call, roomba_moving=lambda: False, popen=subprocess.Popen, clock=time.monotonic,
                 sleep=time.sleep, start_thread=None, uploader=None, button_opener=open_button, lights_factory=Lights,
                 i2c=None):
        self.config = config
        self.send = send  # ObservationSender.send(observation_type, fact)
        self.call = call  # animates_agent.call
        self.roomba_moving = roomba_moving
        self.popen = popen
        self.clock = clock
        self.sleep = sleep
        self.start_thread = start_thread or (lambda target: threading.Thread(target=target, daemon=True).start())
        self.upload = uploader or self._upload
        self.button_opener = button_opener
        self.lights_factory = lights_factory
        self.i2c = i2c
        self.settings = None  # the last answer from Animates; None until the first one
        self.settings_lock = threading.Lock()
        self.speaker = None
        self.recorder = None
        self.lights = None
        self.button = None
        self.motion = None  # (bus, address)
        self.gate = MotionGate(clock)
        self.lines = queue.Queue()
        self.started = set()
        self.device = None

    # ── settings ──
    def read_settings(self) -> dict | None:
        try:
            answer = self.call(self.config["server"], "GET", "/api/controller/voice-settings", token=self.config["token"])
            settings = answer.get("voiceSettings") if isinstance(answer, dict) else None
        except Exception as error:  # noqa: BLE001 - offline, refused, or an older server: listening is off
            log(f"Couldn't read the voice settings: {error}")
            settings = None
        with self.settings_lock:
            if settings is None:
                # Offline: speaking keeps the last answer; listening is off, the safe default (Requirement 4.1).
                last = dict(self.settings or {})
                last["listen"] = {"present": False, "enabled": False}
                self.settings = last if self.settings is not None else None
            else:
                self.settings = settings
        if not self.speak_enabled() and self.speaker is not None:
            self.speaker.stop()  # Requirement 3.6: the owner switched speaking off while a line plays
        return self.settings

    def listen_enabled(self) -> bool:
        """Listening is allowed: the owner's switch is on, and the device is a Mate's Body (what it hears is that Mate's)."""
        with self.settings_lock:
            settings = self.settings or {}
            listen = settings.get("listen") or {}
            return listen.get("enabled") is True and settings.get("embodied") is not False

    def speak_enabled(self) -> bool:
        with self.settings_lock:
            speak = (self.settings or {}).get("speak") or {}
            return speak.get("enabled") is True

    def quiet_now(self) -> bool:
        with self.settings_lock:
            return (self.settings or {}).get("quietNow") is True

    def speak_allowed(self) -> bool:
        """Speaking switched on and not quiet hours: when the board may make a sound at all, a test tone included."""
        return self.speak_enabled() and not self.quiet_now()

    def listening_mode(self) -> str:
        with self.settings_lock:
            return "always" if (self.settings or {}).get("listening") == "always" else "button"

    def settings_forever(self) -> None:
        while True:
            self.read_settings()
            self.sleep(SETTINGS_SECONDS)

    # ── parts found ──
    def update(self, found: dict) -> None:
        """Called after each inventory: starts what a newly found part needs, once."""
        try:
            for item in found.get("parts", []):
                if item.get("model") is None:
                    continue
                audio = item.get("_audio")
                if isinstance(audio, dict) and "voice" not in self.started:
                    self.started.add("voice")
                    self.start_voice(audio)
                motion = item.get("_motion")
                if isinstance(motion, dict) and "motion" not in self.started:
                    self.started.add("motion")
                    self.start_motion(motion["bus"], motion["address"])
        except Exception as error:  # noqa: BLE001 - a broken part never stops the agent
            log(f"Couldn't start the voice and motion parts: {error}")

    def start_voice(self, audio: dict) -> None:
        wiring = audio.get("wiring") or {}
        self.device = wiring.get("device") or f"plughw:{audio['card']},0"
        self.speaker = Speaker(self.device, self.popen, self.clock)
        self.recorder = Recorder(self.device, self.popen)
        try:
            self.lights = self.lights_factory(wiring.get("ledSpi", "/dev/spidev0.0"), int(wiring.get("ledCount", 3)))
        except (OSError, ValueError) as error:
            log(f"No lights: {error}")
            self.lights = None
        self.button, problem = self.button_opener(wiring)
        if problem:
            log(f"The button can't be read ({problem}); hold-to-talk is off.")
        self.start_thread(self.guarded(self.settings_forever))
        self.start_thread(self.guarded(self.speak_forever))
        self.start_thread(self.guarded(self.listen_forever))

    def start_motion(self, bus: str, address: int) -> None:
        self.motion = (bus, address)
        self.start_thread(self.guarded(self.motion_forever))

    def guarded(self, loop):
        def run() -> None:
            while True:
                try:
                    loop()
                    return
                except Exception as error:  # noqa: BLE001 - log, wait, and carry on; the Roomba's agent is untouched
                    log(f"{getattr(loop, '__name__', 'a part')} stopped: {error}; starting it again in a minute.")
                    self.sleep(60)
        return run

    # ── speaking ──
    def speak(self, claimed: dict, report) -> None:
        """Takes a claimed Speak_Action; it plays in its own thread, so a running Roomba never waits for it."""
        if self.speaker is None:
            return report(claimed, "not_sent", "failed", "This board has no speaker.")
        self.lines.put((claimed, report))

    def speak_forever(self) -> None:
        while True:
            claimed, report = self.lines.get()
            self.play_line(claimed, report)

    def open_audio(self, claimed: dict):
        """Opens the line's audio, to be read as it arrives; the caller closes it."""
        request = urllib.request.Request(f"{self.config['server'].rstrip('/')}/api/controller/speech/{claimed['actionId']}")
        request.add_header("authorization", f"Bearer {self.config['token']}")
        return urllib.request.urlopen(request, timeout=30)

    def play_line(self, claimed: dict, report, fetch=None) -> None:
        """Requirement 2.11 and 8.3: `sent`/`successful`, with the speaker's reading as evidence, only when the whole line
        arrived and the player exited without error; never "heard". The line plays while it downloads. `fetch` (tests)
        returns the audio, as bytes or as something to read."""
        self.read_settings()
        if not self.speak_enabled():
            return report(claimed, "not_sent", "failed", "Speaking is turned off by the owner, so the line wasn't played.")
        if self.quiet_now():
            return report(claimed, "not_sent", "failed", "It is quiet hours, so the line wasn't played.")
        source, began = None, {}
        try:
            try:
                opened = (fetch or self.open_audio)(claimed)
                if isinstance(opened, (bytes, bytearray)):
                    source, expected = io.BytesIO(bytes(opened)), len(opened)
                else:
                    source, expected = opened, content_length(opened)
                # The first quarter second, before the player starts: a reply that fails now plays nothing.
                first, opened_at = b"", self.clock()
                while len(first) < PREBUFFER_BYTES:
                    piece = source.read(STREAM_CHUNK_BYTES)
                    if not piece:
                        break
                    first += piece
                    if self.clock() - opened_at > len(first) / BYTES_PER_SECOND + STREAM_SLACK_SECONDS:
                        raise OSError("the audio arrived too slowly to play")
            except (urllib.error.URLError, OSError, ValueError, http.client.HTTPException) as error:
                log(f"Couldn't fetch a line's audio: {error}")
                return report(claimed, "not_sent", "failed", "Couldn't fetch the audio.")
            if not first:
                return report(claimed, "not_sent", "failed", "Couldn't fetch the audio.")

            def on_start() -> None:
                self.gate.hold("speaking")
                began["held"] = True
                if self.lights is not None:
                    self.lights.show("speaking")
                # A Mate knows its Body: the moment the player is handed the line, to the millisecond, reported with
                # the result.
                began["started"] = iso_millis(time.time())
            try:
                played, said, sent = self.speaker.play_stream(first, source, expected, on_start)
            finally:
                if began.get("held"):
                    self.gate.release("speaking")
                    if self.lights is not None:
                        self.lights.show("listening" if self.recorder is not None and self.recorder.open else None)
        finally:
            if source is not None:
                try:
                    source.close()  # a line cut short stops downloading: the board's link may be metered
                except Exception:  # noqa: BLE001
                    pass
        started = began.get("started")
        if played:
            # The board saw the whole line arrive and the player finish it without an error: that is its own reading of
            # its speaker, before (not played) and after (played), and the classifier counts it as the outcome's evidence.
            return report(claimed, "sent", "successful", said, evidence={
                "capability": claimed.get("capability") or SPEAK, "before": "not played", "value": "played", "wanted": "played",
                "at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime())}, started=started)
        return report(claimed, "sent" if sent else "not_sent", "failed", said, started=started)

    # ── the lights, for the owner's Try it ──
    def show_light(self, claimed: dict, colour: str, report) -> None:
        if self.lights is None:
            return report(claimed, "not_sent", "failed", "This board has no lights.")
        if colour not in COLOURS:
            return report(claimed, "not_sent", "failed", f"The lights have no colour called {colour}.")
        try:
            self.lights.write(colour)
            self.sleep(LIGHT_TRY_SECONDS)
            self.lights.write("listening" if self.recorder is not None and self.recorder.open else None)
        except OSError as error:
            return report(claimed, "not_sent", "failed", f"The lights couldn't be set: {error.strerror or error}.")
        # Requirement 9.4: it was sent to the lights; nobody here saw a colour.
        return report(claimed, "sent", "successful", f"Sent the {colour} colour to the lights for {LIGHT_TRY_SECONDS} seconds.")

    # ── listening ──
    def may_record(self) -> bool:
        return self.listen_enabled() and self.speaker is not None and not self.speaker.busy()

    def open_microphones(self) -> None:
        self.recorder.start()
        if self.lights is not None:
            self.lights.show("listening")  # Requirement 7.2: whenever the microphones are open

    def close_microphones(self) -> None:
        self.recorder.stop()
        if self.lights is not None:
            self.lights.show(None)

    def listen_forever(self) -> None:
        state = {"was_down": False, "finder": PhraseFinder()}
        while True:
            self.listen_step(state)

    def listen_step(self, state: dict) -> None:
        """One turn of the listening loop: a press is a reading; a press while allowed records; `always` reads a frame."""
        down = False
        if self.button is not None:
            try:
                down = self.button.pressed()
            except OSError:
                down = False
            if down and not state["was_down"]:
                # A press is a reading that wakes no one, with or without listening (Requirement 1.2).
                self.send(BUTTON, {"capability": BUTTON, "summary": "The board's button was pressed."})
        if self.listening_mode() == "button":
            if self.recorder is not None and self.recorder.open:
                self.close_microphones()  # changed from always to button: the microphones close
            if down and not state["was_down"] and self.may_record():
                self.hold_to_talk()
                down = True  # a recording that ran to its limit needs a new press
            self.sleep(0.05)
        else:
            self.listen_always(state["finder"])
        state["was_down"] = down

    def hold_to_talk(self) -> None:
        """Records while the button is held, up to 15 seconds, then sends it (Requirement 4.2 and 4.4)."""
        chunks, limit = [], MAX_RECORDING_SECONDS * BYTES_PER_SECOND
        chunk = BYTES_PER_SECOND // 10
        self.open_microphones()
        try:
            size = 0
            while size < limit:
                data = self.recorder.read(min(chunk, limit - size))
                if not data:
                    break
                chunks.append(data)
                size += len(data)
                try:
                    if not self.button.pressed():
                        break
                except OSError:
                    break
                if not self.listen_enabled():
                    return  # turned off while recording: discarded (Requirement 4.7)
                if self.speaker is not None and self.speaker.busy():
                    break  # a line started playing: what came before it is sent, nothing during it (Requirement 4.5)
        finally:
            self.close_microphones()
        self.deliver(b"".join(chunks))

    def listen_always(self, finder: PhraseFinder) -> None:
        """Listening all the time: the microphones stay open while allowed, and each phrase found is sent."""
        if not self.may_record():
            if self.recorder.open:
                self.close_microphones()
                finder.reset()
            self.sleep(0.2)
            return
        if not self.recorder.open:
            self.open_microphones()
        frame = self.recorder.read(finder.frame_bytes)
        if not frame:
            self.close_microphones()
            finder.reset()
            self.sleep(1)
            return
        phrase = finder.feed(frame)
        if phrase is not None:
            self.deliver(phrase)

    def deliver(self, audio: bytes) -> None:
        """Sends one recording, unless listening was turned off meanwhile; a refused or failed send is dropped."""
        if len(audio) < BYTES_PER_SECOND // 4 or not self.listen_enabled():
            return
        try:
            self.upload(audio)
        except Exception as error:  # noqa: BLE001 - a recording is never kept on the board or sent again
            log(f"A recording wasn't taken: {error}")

    def _upload(self, audio: bytes) -> None:
        request = urllib.request.Request(f"{self.config['server'].rstrip('/')}/api/controller/audio", data=audio, method="POST")
        request.add_header("content-type", RECORDING_TYPE)
        request.add_header("authorization", f"Bearer {self.config['token']}")
        try:
            with urllib.request.urlopen(request, timeout=30) as response:
                response.read()
        except urllib.error.HTTPError as error:
            try:
                message = json.loads(error.read().decode("utf-8")).get("message")
            except Exception:  # noqa: BLE001 - any unreadable error body
                message = None
            raise RuntimeError(message or f"Animates answered {error.code}.") from None

    # ── motion ──
    def motion_forever(self, samples=None) -> None:
        """
        Reads the accelerometer at MOTION_HERTZ and sends what the gate lets through (Requirement 6). While the Roomba
        moves or a line plays nothing would be sent, so nothing is classified either: the board spends no time on it,
        and the classifier starts afresh (learning its rest again) once the board is quiet.
        """
        classifier = MotionClassifier()
        if samples is None:
            bus, address = self.motion
            device = self.i2c(bus, address)
            with I2C_LOCK:
                adxl345_start(device)

            def readings():
                while True:
                    if self.motion_busy():
                        yield self.clock(), None
                        self.sleep(0.25)
                        continue
                    yield self.clock(), adxl345_read(device)
                    self.sleep(1.0 / MOTION_HERTZ)
            samples = readings()
        paused = False
        for now, sample in samples:
            if sample is None or self.motion_busy():
                paused = True
                continue
            if paused:
                # Back from moving or speaking: the quiet seconds after it start now, whatever ended it (the Roomba's own
                # schedule or app as much as an action), so the bump of docking is never reported (Requirement 6.5).
                classifier, paused = MotionClassifier(), False
                self.gate.settle()
            for kind, peak, ms in classifier.feed(now, sample):
                if self.gate.allows(kind):
                    self.send(MOTION[kind], {"capability": MOTION[kind], "summary": MOTION_SUMMARY[kind], "peakG": peak, "ms": ms})

    def motion_busy(self) -> bool:
        """Whether the board is moving or speaking now, so it is not at rest for the accelerometer's check."""
        return bool(self.gate.reasons) or self.roomba_moving() or (self.speaker is not None and self.speaker.busy(0))

    def moving(self, on: bool) -> None:
        """The Roomba's code says when a run starts and ends; nothing is sent meanwhile or for three seconds after."""
        (self.gate.hold if on else self.gate.release)("roomba")


# ════════════════════════════════════════════════════════ checks and the finder ═══

CHECK_CACHE: dict = {}  # checks that make a sound or a light run once per agent start, then report their last result


def audio_checks(audio: dict, listen_allowed: bool, popen=subprocess.Popen, run=subprocess.run, button_opener=open_button,
                 lights_factory=Lights, running=None, speak_allowed: bool = True, mode: str = "button") -> list:
    """
    The Voice_Part's checks (Requirement 9). The test tone and the lights run once per agent start and then report their
    last result, so the board does not beep every few minutes. Once the parts are running (`running`, the agent's
    VoiceAndMotion), the button is read through its open line and the microphones are not opened while it records.
    """
    device = (audio.get("wiring") or {}).get("device") or f"plughw:{audio['card']['card']},0"
    wiring = audio.get("wiring") or {}
    checks = []
    key = (audio["card"]["id"], device)
    cached = CHECK_CACHE.get(key)
    if cached is None:
        cached = {}
        try:
            lights = lights_factory(wiring.get("ledSpi", "/dev/spidev0.0"), int(wiring.get("ledCount", 3)))
            lights.write("listening")
            time.sleep(0.3)
            lights.write(None)
            cached[LIGHTS] = {"capability": LIGHTS, "ok": True, "result": "Sent a colour to the lights."}
        except (OSError, ValueError) as error:
            cached[LIGHTS] = {"capability": LIGHTS, "ok": False, "result": f"The lights couldn't be set: {getattr(error, 'strerror', None) or error}."}
        CHECK_CACHE[key] = cached
    # The test tone honours the owner's switch and quiet hours: while either keeps the board silent there is no check,
    # and nothing changes; it plays at the first report when the board may make a sound.
    # Once the parts run, the tone goes through their speaker, so a line and the tone take turns (its lock) instead of
    # one finding the sound card busy; and while a line plays or has just played, the tone waits for a later report.
    speaker = running.speaker if running is not None and running.speaker is not None else Speaker(device, popen)
    if SPEAK not in cached and speak_allowed and not speaker.busy():
        played, said = speaker.play(tone())
        cached[SPEAK] = {"capability": SPEAK, "ok": played, "result": "Played a one-second test tone." if played else said}
    checks.extend(cached[name] for name in (SPEAK, LIGHTS) if name in cached)
    # The microphones are checked only while the owner allows listening; otherwise there is no check, and nothing changes.
    # Not while the microphones are already recording, nor while a line plays or just after (Requirement 4.5).
    microphones_busy = running is not None and ((running.recorder is not None and running.recorder.open)
                                                or (running.speaker is not None and running.speaker.busy()))
    if listen_allowed and not microphones_busy:
        heard = CHECK_CACHE.get(key + ("listen", mode))
        if heard is None:
            heard = microphone_check(device, audio["card"]["id"], run, mode=mode,
                                     lights=(running.lights if running is not None else None))
            CHECK_CACHE[key + ("listen", mode)] = heard
        checks.append(heard)
    if running is not None and running.button is not None:
        try:
            running.button.pressed()
            checks.append({"capability": BUTTON, "ok": True, "result": f"Read the button ({running.button.method})."})
        except OSError as error:
            checks.append({"capability": BUTTON, "ok": False, "result": f"The button can't be read: {error}"[:200]})
        return checks
    button, problem = button_opener(wiring)
    if button is not None:
        checks.append({"capability": BUTTON, "ok": True, "result": f"Read the button ({button.method})."})
        button.close()
    else:
        checks.append({"capability": BUTTON, "ok": False, "result": f"The button can't be read: {problem}"[:200]})
    return checks


def microphone_check(device: str, card_id: str, run=subprocess.run, mode: str = "button", lights=None) -> dict:
    """
    The microphones' check. Listening while the button is held, the board never opens them without a press (Requirement
    4.2), so it checks only that the capture device is there (`arecord -l`). Listening all the time, it opens them for
    one second with the listening colour on (Requirement 7.2) and passes when audio frames arrived (Requirement 9.2).
    """
    if mode != "always":
        try:
            listing = run(["arecord", "-l"], capture_output=True, text=True, timeout=10)
            found = any(card["id"] == card_id for card in parse_cards((listing.stdout or "") + (listing.stderr or "")))
        except (OSError, subprocess.SubprocessError):
            found = False
        return {"capability": HEARD, "ok": found,
                "result": "The microphones are there; they open only while the button is held." if found
                else "No capture device for this card."}
    if lights is not None:
        lights.show("listening")
    try:
        return _record_check(device, run)
    finally:
        if lights is not None:
            lights.show(None)


def _record_check(device: str, run=subprocess.run) -> dict:
    expected = CHECK_RECORD_SECONDS * BYTES_PER_SECOND
    try:
        answer = run(["arecord", "-q", "-D", device] + RAW_FORMAT + ["-d", str(CHECK_RECORD_SECONDS)],
                     capture_output=True, timeout=10)
        size = len(answer.stdout or b"")
    except (OSError, subprocess.SubprocessError):
        size = 0
    if size >= expected * CHECK_RECORD_SHARE:
        return {"capability": HEARD, "ok": True, "result": "Read a second of audio from the microphones."}
    return {"capability": HEARD, "ok": False, "result": "The microphones gave no audio."}


def find_audio(rules: list, part, config: dict | None = None, listen_allowed: bool = False, cards=None, checks=audio_checks,
               running=None, speak_allowed: bool = True, mode: str = "button") -> list:
    """
    The board's sound cards that a registry rule names, as parts with their checks (Requirement 9). Each part carries,
    for the agent only, which card it is and how it is wired (`_audio`, removed before the inventory is sent).
    """
    found = []
    for matched in match_audio(rules, list_cards() if cards is None else cards, config):
        card = matched["card"]
        item = part("audio", f"Sound card {card['id']} (card {card['card']})", matched["model"],
                    checks=checks(matched, listen_allowed, running=running, speak_allowed=speak_allowed, mode=mode))
        item["_audio"] = {"card": card["card"], "id": card["id"], "wiring": matched["wiring"]}
        found.append(item)
    return found
