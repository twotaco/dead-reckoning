"""
Tests for a board's voice and sense of motion (task 4.3). Nothing here touches a sound card, a GPIO line, the SPI bus,
an accelerometer, the network or a real service: every part is a stand-in.
"""
from __future__ import annotations

import http.client
import io
import math
import struct
import subprocess
import time
import unittest
from unittest import mock

import animates_agent
import voice_and_motion as vm
from animates_agent import ActionRunner

APLAY_LISTING = """**** List of PLAYBACK Hardware Devices ****
card 0: vc4hdmi [vc4-hdmi], device 0: MAI PCM i2s-hifi-0 [MAI PCM i2s-hifi-0]
  Subdevices: 1/1
  Subdevice #0: subdevice #0
card 1: seeed2micvoicec [seeed2micvoicec], device 0: bcm2835-i2s-tlv320aic3x-hifi tlv320aic3x-hifi-0 [bcm2835-i2s-tlv320aic3x-hifi tlv320aic3x-hifi-0]
  Subdevices: 1/1
  Subdevice #0: subdevice #0
"""
RULES = [
    {"model": "respeaker-2mics-hat-v2", "via": "audio", "protocol": None, "match": {"soundCard": "seeed2micvoicec"},
     "wiring": {"buttonGpio": 17, "ledSpi": "/dev/spidev0.0", "ledCount": 3}},
    {"model": "adxl345", "via": "i2c", "protocol": None, "match": {"i2cAddresses": [83, 29]}},
]


class Clock:
    def __init__(self, now: float = 1000.0):
        self.now = now

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.now += seconds


class Process:
    """A stand-in for aplay or arecord."""

    def __init__(self, returncode: int = 0, stdout: bytes = b"", error: bytes = b""):
        self.returncode = returncode
        self.stdout = io.BytesIO(stdout)
        self.error = error
        self.given = None
        self.terminated = False
        self.killed = False
        self.stdin = Pipe(self)

    def communicate(self, data=None, timeout=None):
        self.given = data if data is not None else bytes(self.stdin.written)
        return b"", self.error

    def terminate(self):
        self.terminated = True

    def wait(self, timeout=None):
        return self.returncode

    def kill(self):
        self.terminated = True
        self.killed = True


class Pipe:
    """The player's stdin: records what it is handed, and refuses it once the player is gone."""

    def __init__(self, process, broken=False):
        self.process = process
        self.written = bytearray()
        self.writes: list = []
        self.broken = broken

    def write(self, data):
        if self.broken or self.process.terminated:
            raise BrokenPipeError(32, "Broken pipe")
        self.written += data
        self.writes.append(bytes(data))
        return len(data)

    def flush(self):
        pass

    def close(self):
        pass


class Stream:
    """A line's audio arriving in pieces. Each read hands out the next item: bytes, an error to raise, or a callable run
    first (to look at what the player holds by then, or move a clock on)."""

    def __init__(self, *items, length=None):
        self.items = list(items)
        self.headers = {"content-length": str(length)} if length is not None else {}
        self.closed = False
        self.reads = 0

    def read(self, _count=-1):
        self.reads += 1
        while self.items and callable(self.items[0]) and not isinstance(self.items[0], BaseException):
            self.items.pop(0)()
        if not self.items:
            return b""
        item = self.items.pop(0)
        if isinstance(item, BaseException):
            raise item
        return item

    def close(self):
        self.closed = True


class Popen:
    """Hands out prepared processes and records each command."""

    def __init__(self, *processes: Process):
        self.processes = list(processes)
        self.commands: list = []

    def __call__(self, command, **_kwargs):
        self.commands.append(command)
        return self.processes.pop(0) if self.processes else Process()


class Lights:
    def __init__(self, device="/dev/spidev0.0", count=3, fail=False):
        self.shown: list = []
        self.fail = fail
        self.colour = "unset"

    def write(self, name):
        if self.fail:
            raise OSError(2, "No such file or directory")
        self.shown.append(name)
        self.colour = name

    def show(self, name):
        if name != self.colour:
            self.write(name)


class Button:
    method = "test"

    def __init__(self, presses):
        self.presses = list(presses)

    def pressed(self):
        return self.presses.pop(0) if self.presses else False

    def close(self):
        pass


def settings(speak=True, listen=True, mode="button", keep=False):
    return {"speak": {"present": True, "enabled": speak, "working": True},
            "listen": {"present": True, "enabled": listen, "capability": vm.HEARD},
            "listening": mode, "keepAudio": keep, "quietFrom": None, "quietTo": None}


def voice(answer=None, popen=None, clock=None, **kwargs):
    """A VoiceAndMotion with stand-ins, its parts started, and nothing running in the background."""
    clock = clock or Clock()
    sent, uploads, reports, threads = [], [], [], []
    calls = {"settings": 0}

    def call(server, method, route, body=None, token=None):
        calls["settings"] += 1
        if isinstance(answer, Exception):
            raise answer
        return {"voiceSettings": answer if answer is not None else settings()}

    part = vm.VoiceAndMotion(
        {"server": "https://example.invalid", "token": "t"}, lambda kind, fact: sent.append((kind, fact)), call,
        popen=popen or Popen(), clock=clock, sleep=clock.sleep, start_thread=threads.append,
        uploader=uploads.append, button_opener=kwargs.pop("button_opener", lambda wiring: (Button([]), None)),
        lights_factory=kwargs.pop("lights_factory", Lights), **kwargs)
    part.update({"parts": [{"model": "respeaker-2mics-hat-v2", "_audio": {"card": 1, "id": "seeed2micvoicec", "wiring": RULES[0]["wiring"]}}]})
    part.read_settings()
    def report(claimed, sent_, outcome, summary, evidence=None, started=None):
        reports.append((sent_, outcome, summary))
        report.evidence.append(evidence)
        report.started.append(started)
    report.evidence = []
    report.started = []
    return part, sent, uploads, reports, report, threads, clock, calls


def pcm(seconds: float, level: int = 0) -> bytes:
    count = int(seconds * vm.SAMPLE_RATE)
    return struct.pack(f"<{count}h", *([level] * count))


class FindAudioTest(unittest.TestCase):
    def test_finds_the_card_a_rule_names_in_an_aplay_listing(self):
        cards = vm.parse_cards(APLAY_LISTING)
        self.assertEqual([card["id"] for card in cards], ["vc4hdmi", "seeed2micvoicec"])
        found = vm.find_audio(RULES, animates_agent.part, cards=cards, checks=lambda matched, listen, **_kwargs: [])
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["model"], "respeaker-2mics-hat-v2")
        self.assertEqual(found[0]["via"], "audio")
        self.assertEqual(found[0]["_audio"], {"card": 1, "id": "seeed2micvoicec", "wiring": RULES[0]["wiring"]})

    def test_finds_nothing_without_the_card_or_without_a_rule(self):
        only_hdmi = vm.parse_cards(APLAY_LISTING.split("card 1:")[0])
        self.assertEqual(vm.find_audio(RULES, animates_agent.part, cards=only_hdmi, checks=lambda *a, **k: []), [])
        self.assertEqual(vm.find_audio([RULES[1]], animates_agent.part, cards=vm.parse_cards(APLAY_LISTING), checks=lambda *a, **k: []), [])

    def test_the_boards_own_settings_override_the_registrys_wiring_and_card(self):
        config = {"voiceWiring": {"soundCard": "vc4hdmi", "buttonGpio": 27}}
        found = vm.match_audio(RULES, vm.parse_cards(APLAY_LISTING), config)
        self.assertEqual(found[0]["card"]["id"], "vc4hdmi")
        self.assertEqual(found[0]["wiring"]["buttonGpio"], 27)
        self.assertEqual(found[0]["wiring"]["ledCount"], 3)

    def test_the_inventory_sent_to_animates_carries_no_private_keys(self):
        found = {"board": "Pi", "agentVersion": "x", "parts": [{"via": "audio", "model": "m", "_audio": {"card": 1}}]}
        self.assertEqual(animates_agent.sendable(found)["parts"], [{"via": "audio", "model": "m"}])
        self.assertIn("_audio", found["parts"][0])


class ChecksTest(unittest.TestCase):
    def setUp(self):
        vm.CHECK_CACHE.clear()

    def matched(self):
        return {"model": "respeaker-2mics-hat-v2", "card": {"card": 1, "id": "seeed2micvoicec", "name": "x"}, "wiring": RULES[0]["wiring"]}

    def test_each_part_has_its_own_check_and_says_what_was_done_not_what_was_heard_or_seen(self):
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 0, stdout=pcm(1)))
        checks = vm.audio_checks(self.matched(), True, popen=Popen(Process(0)), run=run, button_opener=lambda wiring: (Button([False]), None),
                                 lights_factory=Lights, mode="always")
        by_name = {item["capability"]: item for item in checks}
        self.assertEqual(set(by_name), {vm.SPEAK, vm.LIGHTS, vm.HEARD, vm.BUTTON})
        self.assertTrue(all(item["ok"] for item in checks))
        self.assertIn("Played", by_name[vm.SPEAK]["result"])
        self.assertIn("Sent a colour", by_name[vm.LIGHTS]["result"])
        self.assertNotRegex(" ".join(item["result"] for item in checks), "(?i)heard|seen")

    def test_the_microphones_are_not_opened_while_listening_is_off(self):
        run = mock.Mock()
        checks = vm.audio_checks(self.matched(), False, popen=Popen(Process(0)), run=run, button_opener=lambda wiring: (Button([]), None),
                                 lights_factory=Lights)
        self.assertNotIn(vm.HEARD, [item["capability"] for item in checks])
        run.assert_not_called()

    def test_a_failing_player_short_audio_lights_or_button_fail_their_own_check_only(self):
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 0, stdout=pcm(0.5)))
        checks = vm.audio_checks(self.matched(), True, popen=Popen(Process(1, error=b"no such device")), run=run,
                                 button_opener=lambda wiring: (None, "ioctl: busy"), lights_factory=lambda *a: Lights(fail=True), mode="always")
        self.assertEqual({item["capability"]: item["ok"] for item in checks},
                         {vm.SPEAK: False, vm.LIGHTS: False, vm.HEARD: False, vm.BUTTON: False})

    def test_listening_by_button_the_check_never_opens_the_microphones(self):
        commands = []

        def run(command, **_kwargs):
            commands.append(command)
            return subprocess.CompletedProcess(command, 0, stdout=APLAY_LISTING.replace("PLAYBACK", "CAPTURE"))
        checks = vm.audio_checks(self.matched(), True, popen=Popen(Process(0)), run=run, button_opener=lambda wiring: (Button([]), None),
                                 lights_factory=Lights, mode="button")
        self.assertEqual(commands, [["arecord", "-l"]])
        heard = next(item for item in checks if item["capability"] == vm.HEARD)
        self.assertTrue(heard["ok"])
        self.assertIn("only while the button is held", heard["result"])

    def test_listening_all_the_time_the_check_records_with_the_listening_colour_on(self):
        lights = Lights()
        running = mock.Mock(recorder=None, button=None, lights=lights, speaker=None)
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 0, stdout=pcm(1)))
        vm.audio_checks(self.matched(), True, popen=Popen(Process(0)), run=run, lights_factory=Lights, running=running, mode="always")
        self.assertEqual(lights.shown, ["listening", None])
        self.assertEqual(run.call_args[0][0][:2], ["arecord", "-q"])

    def test_the_microphones_check_never_runs_while_a_line_plays(self):
        speaker = vm.Speaker("plughw:1,0")
        speaker.playing = True
        running = mock.Mock(recorder=None, button=None, lights=Lights(), speaker=speaker)
        run = mock.Mock(return_value=subprocess.CompletedProcess([], 0, stdout=pcm(1)))
        checks = vm.audio_checks(self.matched(), True, popen=Popen(Process(0)), run=run, lights_factory=Lights, running=running, mode="always")
        self.assertNotIn(vm.HEARD, [item["capability"] for item in checks])
        run.assert_not_called()

    def test_the_tone_waits_while_speaking_is_off_or_quiet_and_plays_once_it_may(self):
        popen = Popen(Process(0))
        quiet = vm.audio_checks(self.matched(), False, popen=popen, button_opener=lambda wiring: (Button([]), None),
                                lights_factory=Lights, speak_allowed=False)
        self.assertNotIn(vm.SPEAK, [item["capability"] for item in quiet])
        self.assertEqual(popen.commands, [])
        later = vm.audio_checks(self.matched(), False, popen=popen, button_opener=lambda wiring: (Button([]), None),
                                lights_factory=Lights, speak_allowed=True)
        self.assertIn(vm.SPEAK, [item["capability"] for item in later])
        self.assertEqual(len(popen.commands), 1)

    def test_the_tone_shares_the_running_speaker_and_waits_while_a_line_plays_or_just_played(self):
        popen = Popen(Process(0))
        speaker = vm.Speaker("plughw:1,0", popen)
        running = mock.Mock(recorder=None, button=None, lights=Lights(), speaker=speaker)
        speaker.playing = True
        checks = vm.audio_checks(self.matched(), False, popen=Popen(), running=running)
        self.assertNotIn(vm.SPEAK, [item["capability"] for item in checks])
        speaker.playing, speaker.last_end = False, speaker.clock()
        vm.audio_checks(self.matched(), False, popen=Popen(), running=running)
        self.assertEqual(popen.commands, [])
        speaker.last_end = -1e9
        checks = vm.audio_checks(self.matched(), False, popen=Popen(), running=running)
        self.assertIn(vm.SPEAK, [item["capability"] for item in checks])
        self.assertEqual(len(popen.commands), 1)

    def test_the_tone_and_the_lights_run_once_per_agent_start(self):
        popen = Popen(Process(0), Process(0))
        for _ in range(3):
            vm.audio_checks(self.matched(), False, popen=popen, button_opener=lambda wiring: (Button([]), None), lights_factory=Lights)
        self.assertEqual(len(popen.commands), 1)

    def test_the_accelerometer_passes_near_one_g_at_rest_and_is_not_checked_while_moving(self):
        class Chip:
            def __init__(self, x, y, z):
                self.values = struct.pack("<hhh", x, y, z)
                self.written = []

            def __call__(self, bus, address):
                return self

            def read(self, register, count):
                return bytes([vm.ADXL345_ID]) if register == 0 else self.values

            def write(self, register, value):
                self.written.append((register, value))

            def close(self):
                pass

        rest = vm.adxl345_checks("/dev/i2c-1", 0x53, Chip(0, 0, 128), wait=lambda s: None)
        self.assertEqual([item["capability"] for item in rest], list(vm.MOTION.values()))
        self.assertTrue(all(item["ok"] for item in rest))
        shaken = vm.adxl345_checks("/dev/i2c-1", 0x53, Chip(0, 0, 300), wait=lambda s: None)
        self.assertFalse(any(item["ok"] for item in shaken))
        self.assertEqual(vm.adxl345_checks("/dev/i2c-1", 0x53, Chip(0, 0, 128), busy=lambda: True), [])
        driver = vm.adxl345_driver(Chip(0, 0, 128))
        self.assertTrue(driver["identify"]("/dev/i2c-1", 0x53))
        self.assertTrue(driver["motion"])


class SpeakingTest(unittest.TestCase):
    def test_reports_successful_only_when_the_player_exits_without_error_and_never_says_heard(self):
        popen = Popen(Process(0))
        part, _sent, _uploads, reports, report, *_ = voice(popen=popen)
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: pcm(0.5))
        self.assertEqual(reports, [("sent", "successful", "Played the line through the speaker.")])
        self.assertEqual(popen.commands[-1][:4], ["aplay", "-q", "-D", "plughw:1,0"])
        self.assertIn("S16_LE", popen.commands[-1])
        self.assertNotIn("heard", reports[0][2].lower())
        # The board's own reading of its speaker goes with it, in the shape the server's classifier counts.
        evidence = report.evidence[0]
        self.assertEqual({k: evidence[k] for k in ("capability", "before", "value", "wanted")},
                         {"capability": "respeaker.speaker.speak", "before": "not played", "value": "played", "wanted": "played"})
        self.assertRegex(evidence["at"], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$")
        # A Mate knows its Body: when the player was handed the line, to the millisecond.
        self.assertRegex(report.started[0], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")

    def test_a_failed_line_carries_no_evidence(self):
        part, _s, _u, reports, report, *_ = voice(popen=Popen(Process(1, error=b"aplay: audio open error")))
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: pcm(0.2))
        self.assertEqual(reports[0][1], "failed")
        self.assertEqual(report.evidence, [None])

    def test_not_sent_when_the_audio_cannot_be_fetched_or_the_player_fails(self):
        def refused(_claimed):
            raise OSError("no route")
        part, _s, _u, reports, report, *_ = voice(popen=Popen(Process(1, error=b"aplay: main:850: audio open error: No such device")))
        part.play_line({"actionId": "a1"}, report, fetch=refused)
        part.play_line({"actionId": "a2"}, report, fetch=lambda claimed: pcm(0.2))
        self.assertEqual(reports[0], ("not_sent", "failed", "Couldn't fetch the audio."))
        self.assertEqual(reports[1][:2], ("not_sent", "failed"))
        self.assertIn("status 1", reports[1][2])

    def test_a_line_is_not_played_in_quiet_hours(self):
        quiet = dict(settings(), quietNow=True)
        popen = Popen(Process(0))
        part, _s, _u, reports, report, *_ = voice(answer=quiet, popen=popen)
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: pcm(0.2))
        self.assertEqual(reports, [("not_sent", "failed", "It is quiet hours, so the line wasn't played.")])
        self.assertEqual(popen.commands, [])

    def test_a_line_is_not_played_while_speaking_is_off_and_stops_when_it_is_turned_off(self):
        part, _s, _u, reports, report, *_ = voice(answer=settings(speak=False), popen=Popen(Process(0)))
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: pcm(0.2))
        self.assertEqual(reports[0][:2], ("not_sent", "failed"))
        playing = Process(0)
        part.speaker.process = playing
        part.read_settings()
        self.assertTrue(playing.terminated)

    def test_the_lights_show_speaking_while_a_line_plays_then_go_off(self):
        part, _s, _u, _r, report, *_ = voice(popen=Popen(Process(0)))
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: pcm(0.2))
        self.assertEqual(part.lights.shown, ["speaking", None])

    def test_a_board_without_a_speaker_says_so(self):
        reports = []
        part = vm.VoiceAndMotion({"server": "x", "token": "t"}, lambda *a: None, lambda *a, **k: {}, start_thread=lambda t: None)
        part.speak({"actionId": "a1"}, lambda claimed, sent, outcome, summary: reports.append((sent, outcome, summary)))
        self.assertEqual(reports, [("not_sent", "failed", "This board has no speaker.")])


class StreamingTest(unittest.TestCase):
    """Board 0.6.1: a line plays while it downloads, and is successful only when all of it arrived and the player
    finished it."""

    def test_a_line_starts_playing_before_the_rest_of_it_has_arrived(self):
        process = Process(0)
        part, _s, _u, reports, report, *_ = voice(popen=Popen(process))
        head, middle, tail = pcm(0.25, 5), pcm(0.5, 6), pcm(0.5, 7)
        seen = {}

        def look():
            # Read after the first quarter second: the player already holds it, the gate is held and the lights show it.
            seen["handed"] = bytes(process.stdin.written)
            seen["held"] = "speaking" in part.gate.reasons
            seen["lights"] = part.lights.colour
            seen["locked"] = part.speaker.lock.locked()
            seen["started"] = report.started[:]
        stream = Stream(head, look, middle, tail, length=len(head + middle + tail))
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: stream)
        self.assertEqual(seen["handed"], head)
        self.assertTrue(seen["held"])
        self.assertEqual(seen["lights"], "speaking")
        self.assertTrue(seen["locked"])
        self.assertEqual(reports, [("sent", "successful", "Played the line through the speaker.")])
        self.assertEqual(process.given, head + middle + tail)
        self.assertGreater(len(process.stdin.writes), 1)
        self.assertFalse(process.killed)
        self.assertEqual(report.evidence[0]["value"], "played")
        self.assertRegex(report.started[0], r"^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$")
        self.assertEqual(part.gate.reasons, set())
        self.assertEqual(part.lights.shown, ["speaking", None])
        self.assertTrue(stream.closed)
        self.assertFalse(part.speaker.playing)

    def test_a_download_that_fails_part_way_is_cut_short_failed_and_the_player_is_stopped(self):
        for broken in (OSError(104, "Connection reset by peer"), http.client.IncompleteRead(b"", 100)):
            process = Process(0)
            part, _s, _u, reports, report, *_ = voice(popen=Popen(process))
            stream = Stream(pcm(0.25), broken, pcm(0.5), length=vm.BYTES_PER_SECOND)
            part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: stream)
            self.assertEqual(reports, [("sent", "failed", "The audio stopped arriving before the end of the line.")])
            self.assertTrue(process.killed)
            self.assertEqual(report.evidence, [None])
            self.assertIsNotNone(report.started[0])
            self.assertTrue(stream.closed)
            self.assertEqual(part.gate.reasons, set())

    def test_a_download_that_ends_short_of_its_length_is_not_a_played_line(self):
        process = Process(0)
        part, _s, _u, reports, report, *_ = voice(popen=Popen(process))
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: Stream(pcm(0.25), pcm(0.25), length=vm.BYTES_PER_SECOND))
        self.assertEqual(reports, [("sent", "failed", "The audio stopped arriving before the end of the line.")])
        self.assertTrue(process.killed)
        self.assertEqual(report.evidence, [None])

    def test_a_download_that_trickles_far_slower_than_the_line_ends_at_its_deadline(self):
        process = Process(0)
        clock = Clock()
        part, _s, _u, reports, report, *_ = voice(popen=Popen(process), clock=clock)
        stream = Stream(pcm(0.25), lambda: clock.sleep(vm.STREAM_SLACK_SECONDS + 5), pcm(0.1), pcm(0.5), length=vm.BYTES_PER_SECOND)
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: stream)
        self.assertEqual(reports, [("sent", "failed", "The audio stopped arriving before the end of the line.")])
        self.assertTrue(process.killed)
        self.assertEqual(report.evidence, [None])

    def test_a_download_that_stalls_is_ended_by_the_watch_which_stops_the_player(self):
        process = Process(0)
        clock = Clock()
        part, _s, _u, reports, report, *_ = voice(popen=Popen(process), clock=clock)
        stream = Stream(pcm(0.25), length=vm.BYTES_PER_SECOND)

        def stall(_count=-1):
            # Nothing arrives: the clock passes the deadline, and the read stays blocked until the watch closes it.
            clock.sleep(vm.STREAM_SLACK_SECONDS + 5)
            for _ in range(200):
                if stream.closed:
                    raise OSError(9, "Bad file descriptor")
                time.sleep(0.025)
            raise AssertionError("the watch never ended the stalled download")
        first = stream.read
        stream.read = lambda count=-1: first(count) if stream.reads == 0 else stall(count)
        with mock.patch.object(vm, "STREAM_WATCH_SECONDS", 0.01):
            part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: stream)
        self.assertEqual(reports, [("sent", "failed", "The audio stopped arriving before the end of the line.")])
        self.assertTrue(process.killed)
        self.assertEqual(report.evidence, [None])
        self.assertFalse(part.speaker.playing)

    def test_turning_speaking_off_stops_a_line_while_it_downloads(self):
        process = Process(0)
        part, _s, _u, reports, report, *_ = voice(popen=Popen(process))
        stream = Stream(pcm(0.25), lambda: part.speaker.stop(), pcm(0.5), pcm(0.5), length=vm.BYTES_PER_SECOND + vm.BYTES_PER_SECOND // 4)
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: stream)
        self.assertEqual(reports, [("sent", "failed", "It was stopped: the owner turned speaking off.")])
        self.assertTrue(process.terminated)
        self.assertEqual(bytes(process.stdin.written), pcm(0.25))
        self.assertEqual(report.evidence, [None])
        self.assertTrue(stream.closed)

    def test_a_download_that_fails_before_any_audio_plays_nothing(self):
        for stream in (Stream(OSError("no route")), Stream(), Stream(pcm(0.1), OSError(104, "reset"))):
            popen = Popen(Process(0))
            part, _s, _u, reports, report, *_ = voice(popen=popen)
            part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: stream)
            self.assertEqual(reports, [("not_sent", "failed", "Couldn't fetch the audio.")])
            self.assertEqual(popen.commands, [])
            self.assertEqual(part.lights.shown, [])
            self.assertEqual(part.gate.reasons, set())
            self.assertEqual(report.started, [None])
            self.assertTrue(stream.closed)

    def test_a_player_that_dies_while_it_is_handed_the_line_says_why_and_was_not_sent(self):
        process = Process(1, error=b"aplay: main:850: audio open error: No such device")
        process.stdin.broken = True
        part, _s, _u, reports, report, *_ = voice(popen=Popen(process))
        part.play_line({"actionId": "a1"}, report, fetch=lambda claimed: Stream(pcm(0.25), pcm(0.5), length=vm.BYTES_PER_SECOND * 3 // 4))
        self.assertEqual(reports[0][:2], ("not_sent", "failed"))
        self.assertIn("status 1: aplay: main:850: audio open error: No such device", reports[0][2])
        self.assertEqual(report.evidence, [None])

    def test_the_test_tone_still_plays_whole(self):
        process = Process(0)
        speaker = vm.Speaker("plughw:1,0", Popen(process))
        self.assertEqual(speaker.play(vm.tone(0.1)), (True, "Played the line through the speaker."))
        self.assertEqual(process.given, vm.tone(0.1))

    def test_the_audio_is_fetched_with_the_boards_token(self):
        part, *_ = voice()
        response = mock.MagicMock()
        with mock.patch("urllib.request.urlopen", return_value=response) as urlopen:
            self.assertIs(part.open_audio({"actionId": "a1"}), response)
        request = urlopen.call_args[0][0]
        self.assertEqual(request.full_url, "https://example.invalid/api/controller/speech/a1")
        self.assertEqual(request.get_header("Authorization"), "Bearer t")
        self.assertEqual(vm.content_length(Stream(length=12)), 12)
        self.assertIsNone(vm.content_length(Stream()))


class LightsTest(unittest.TestCase):
    def test_apa102_frames_for_each_colour_and_for_off(self):
        listening = vm.apa102_frame(3, vm.COLOURS["listening"])
        self.assertEqual(listening[:4], b"\x00\x00\x00\x00")
        red, green, blue = vm.COLOURS["listening"]
        self.assertEqual(listening[4:8], bytes([0xE0 | vm.LIGHT_BRIGHTNESS, blue, green, red]))
        self.assertEqual(listening[4:16], listening[4:8] * 3)
        self.assertEqual(listening[16:], b"\xff\xff\xff\xff")
        speaking = vm.apa102_frame(3, vm.COLOURS["speaking"])
        self.assertNotEqual(speaking[4:8], listening[4:8])
        self.assertEqual(vm.apa102_frame(3, None)[4:16], b"\xe0\x00\x00\x00" * 3)

    def test_writes_only_when_the_colour_changes(self):
        writes = []

        class Handle(io.BytesIO):
            def close(self):
                writes.append(self.getvalue())
                super().close()
        lights = vm.Lights("/dev/spidev0.0", 3, opener=lambda path: Handle())
        lights.show("listening")
        lights.show("listening")
        lights.show(None)
        self.assertEqual(len(writes), 2)

    def test_sets_the_lights_clock_before_each_frame(self):
        events = []

        class Handle(io.BytesIO):
            def write(self, data):
                events.append("frame")
                return super().write(data)
        lights = vm.Lights("/dev/spidev0.0", 3, opener=lambda path: Handle(), speed=lambda handle: events.append("speed"))
        lights.show("listening")
        lights.show("speaking")
        self.assertEqual(events, ["speed", "frame", "speed", "frame"])
        self.assertEqual(vm.LIGHT_SPI_HZ, 1_000_000)
        with mock.patch.object(vm.fcntl, "ioctl") as ioctl:
            vm.spi_speed("handle")
        ioctl.assert_called_once_with("handle", vm.SPI_IOC_WR_MAX_SPEED_HZ, struct.pack("I", 1_000_000))

    def test_the_try_it_shows_a_colour_for_a_few_seconds_and_says_it_was_sent(self):
        part, _s, _u, reports, report, _t, clock, _c = voice()
        before = clock.now
        part.show_light({"actionId": "a1"}, "speaking", report)
        self.assertEqual(part.lights.shown, ["speaking", None])
        self.assertEqual(clock.now - before, vm.LIGHT_TRY_SECONDS)
        self.assertEqual(reports[0][:2], ("sent", "successful"))
        self.assertIn("Sent", reports[0][2])
        part.show_light({"actionId": "a2"}, "purple", report)
        self.assertEqual(reports[1][:2], ("not_sent", "failed"))


class ListeningTest(unittest.TestCase):
    def test_no_recorder_starts_while_listening_is_off_but_a_press_is_still_a_reading(self):
        popen = Popen()
        part, sent, uploads, *_ = voice(answer=settings(listen=False), popen=popen)
        part.button = Button([True, True, False])
        state = {"was_down": False, "finder": vm.PhraseFinder()}
        for _ in range(3):
            part.listen_step(state)
        self.assertEqual(popen.commands, [])
        self.assertEqual(uploads, [])
        self.assertEqual([kind for kind, _ in sent], [vm.BUTTON])

    def test_a_device_that_is_no_mates_body_never_records(self):
        popen = Popen()
        part, _sent, uploads, *_ = voice(answer=dict(settings(), embodied=False), popen=popen)
        self.assertFalse(part.listen_enabled())
        self.assertFalse(part.may_record())
        part.button = Button([True, True, False])
        state = {"was_down": False, "finder": vm.PhraseFinder()}
        for _ in range(3):
            part.listen_step(state)
        self.assertEqual(popen.commands, [])
        self.assertEqual(uploads, [])

    def test_offline_means_listening_is_off(self):
        part, *_ = voice(answer=OSError("offline"))
        self.assertFalse(part.listen_enabled())

    def test_holding_the_button_records_until_it_is_released_and_sends_it(self):
        popen = Popen(Process(stdout=pcm(5, 1000)))
        part, sent, uploads, *_ = voice(popen=popen)
        part.button = Button([True] + [True] * 9 + [False] * 5)
        state = {"was_down": False, "finder": vm.PhraseFinder()}
        part.listen_step(state)
        self.assertEqual(popen.commands[0][:4], ["arecord", "-q", "-D", "plughw:1,0"])
        self.assertEqual(len(uploads), 1)
        self.assertEqual(len(uploads[0]), 10 * vm.BYTES_PER_SECOND // 10)  # ten reads of a tenth of a second, then released
        self.assertFalse(part.recorder.open)
        self.assertEqual(part.lights.shown, ["listening", None])

    def test_a_recording_stops_at_fifteen_seconds_and_a_new_press_is_needed(self):
        popen = Popen(Process(stdout=pcm(20, 1000)), Process(stdout=pcm(20, 1000)))
        part, _sent, uploads, *_ = voice(popen=popen)
        part.button = Button([True] * 500)
        state = {"was_down": False, "finder": vm.PhraseFinder()}
        part.listen_step(state)
        part.listen_step(state)
        self.assertEqual(len(uploads), 1)
        self.assertEqual(len(uploads[0]), vm.MAX_RECORDING_SECONDS * vm.BYTES_PER_SECOND)
        self.assertEqual(len(popen.commands), 1)

    def test_none_starts_while_a_line_plays_or_within_a_second_after(self):
        popen = Popen()
        part, _sent, uploads, _r, _rep, _t, clock, _c = voice(popen=popen)
        part.speaker.playing = True
        self.assertFalse(part.may_record())
        part.speaker.playing = False
        part.speaker.last_end = clock.now - 0.5
        self.assertFalse(part.may_record())
        clock.now += 1
        self.assertTrue(part.may_record())

    def test_a_recording_stops_when_a_line_starts_to_play(self):
        popen = Popen(Process(stdout=pcm(5, 1000)))
        part, _sent, uploads, *_ = voice(popen=popen)
        part.button = Button([True] * 50)
        reads = {"n": 0}
        original = part.recorder.read

        def read(count):
            reads["n"] += 1
            if reads["n"] == 4:
                part.speaker.playing = True  # a line starts while the button is still held
            return original(count)
        part.recorder.read = read
        part.hold_to_talk()
        self.assertEqual(len(uploads), 1)
        self.assertEqual(len(uploads[0]), 4 * vm.BYTES_PER_SECOND // 10)  # what came before the line, nothing after
        self.assertFalse(part.recorder.open)

    def test_turning_listening_off_mid_recording_discards_it(self):
        popen = Popen(Process(stdout=pcm(5, 1000)))
        part, _sent, uploads, *_ = voice(popen=popen)
        part.button = Button([True] * 20)
        original = part.listen_enabled
        reads = {"n": 0}

        def flips():
            reads["n"] += 1
            return reads["n"] < 3 and original()
        part.listen_enabled = flips
        part.hold_to_talk()
        self.assertEqual(uploads, [])
        self.assertFalse(part.recorder.open)

    def test_listening_all_the_time_sends_each_phrase_the_loudness_test_finds(self):
        quiet, loud = pcm(3, 20), pcm(1, 4000)
        popen = Popen(Process(stdout=quiet + loud + quiet))
        part, _sent, uploads, *_ = voice(answer=settings(mode="always"), popen=popen)
        state = {"was_down": False, "finder": vm.PhraseFinder()}
        for _ in range(300):
            part.listen_step(state)
            if uploads:
                break
        self.assertEqual(len(uploads), 1)
        self.assertGreaterEqual(len(uploads[0]), len(loud))
        self.assertEqual(part.lights.shown[0], "listening")


class PhraseFinderTest(unittest.TestCase):
    def frames(self, audio: bytes, finder: vm.PhraseFinder) -> list:
        phrases = []
        for start in range(0, len(audio), finder.frame_bytes):
            phrase = finder.feed(audio[start:start + finder.frame_bytes])
            if phrase is not None:
                phrases.append(phrase)
        return phrases

    def test_a_phrase_with_its_half_second_before_it(self):
        finder = vm.PhraseFinder()
        phrases = self.frames(pcm(2, 30) + pcm(1, 3000) + pcm(2, 30), finder)
        self.assertEqual(len(phrases), 1)
        seconds = len(phrases[0]) / vm.BYTES_PER_SECOND
        self.assertGreater(seconds, 1 + 1.4)  # the phrase, most of a second and a half of quiet after it…
        self.assertLess(seconds, 0.6 + 1 + 1.6)  # …and at most half a second before it

    def test_a_short_pause_inside_a_phrase_keeps_it_one_phrase(self):
        finder = vm.PhraseFinder()
        phrases = self.frames(pcm(2, 30) + pcm(1, 3000) + pcm(0.8, 30) + pcm(1, 3000) + pcm(2, 30), finder)
        self.assertEqual(len(phrases), 1)

    def test_a_phrase_ends_at_fifteen_seconds(self):
        finder = vm.PhraseFinder()
        phrases = self.frames(pcm(2, 30) + pcm(20, 3000), finder)
        self.assertEqual(len(phrases[0]), vm.MAX_RECORDING_SECONDS * vm.BYTES_PER_SECOND)

    def test_a_quiet_room_gives_nothing(self):
        self.assertEqual(self.frames(pcm(10, 50), vm.PhraseFinder()), [])


def run_samples(sequence) -> list:
    classifier = vm.MotionClassifier()
    events = []
    for now, sample in sequence:
        events.extend(classifier.feed(now, sample))
    return events


def still(start: float, seconds: float, gravity=(0.0, 0.0, 1.0), wobble: float = 0.005):
    steps = int(seconds * 100)
    return [(start + i / 100, (gravity[0], gravity[1], gravity[2] + wobble * math.sin(i))) for i in range(steps)]


class MotionTest(unittest.TestCase):
    def test_a_still_table_gives_nothing(self):
        self.assertEqual(run_samples(still(0, 10)), [])

    def test_a_knock(self):
        samples = still(0, 2) + [(2.0, (0.0, 0.0, 3.0))] + still(2.01, 2)
        kinds = [kind for kind, _peak, _ms in run_samples(samples)]
        self.assertEqual(kinds, ["knocked"])
        self.assertEqual(run_samples(samples)[0][1], 3.0)

    def test_a_tip(self):
        tilt = [(2 + i / 100, (math.sin(math.radians(90 * i / 30)), 0.0, math.cos(math.radians(90 * i / 30)))) for i in range(30)]
        samples = still(0, 2) + tilt + still(2.3, 3, gravity=(1.0, 0.0, 0.0))
        self.assertEqual([kind for kind, *_ in run_samples(samples)], ["tipped"])

    def test_a_lift(self):
        samples = still(0, 2) + still(2, 0.8, gravity=(0.0, 0.0, 1.3)) + still(2.8, 2)
        self.assertEqual([kind for kind, *_ in run_samples(samples)], ["lifted"])

    def test_carrying(self):
        walk = [(2 + i / 100, (0.0, 0.0, 1 + 0.25 * math.sin(2 * math.pi * 2 * i / 100))) for i in range(400)]
        kinds = [kind for kind, *_ in run_samples(still(0, 2) + walk)]
        self.assertIn("carried", kinds)
        self.assertNotIn("tipped", kinds)
        self.assertNotIn("knocked", kinds)

    def test_a_roomba_run_shakes_the_board_but_the_gate_sends_nothing_while_it_moves_and_for_three_seconds_after(self):
        clock = Clock()
        gate = vm.MotionGate(clock)
        gate.hold("roomba")
        self.assertFalse(gate.allows("carried"))
        gate.release("roomba")
        clock.now += 2.9
        self.assertFalse(gate.allows("carried"))
        clock.now += 0.2
        self.assertTrue(gate.allows("carried"))

    def test_at_most_one_of_each_kind_every_ten_seconds_and_a_held_back_event_is_never_sent_later(self):
        clock = Clock()
        gate = vm.MotionGate(clock)
        self.assertTrue(gate.allows("knocked"))
        self.assertFalse(gate.allows("knocked"))
        self.assertTrue(gate.allows("tipped"))
        clock.now += 10
        self.assertTrue(gate.allows("knocked"))
        self.assertFalse(gate.allows("lifted", extra_busy=True))  # while a line plays
        clock.now += 3.1
        self.assertTrue(gate.allows("lifted"))

    def test_events_are_sent_as_measurements_with_no_cause(self):
        part, sent, *_ = voice()
        samples = still(0, 2) + [(2.0, (0.0, 0.0, 3.0))] + still(2.01, 1)
        part.motion_forever(samples=iter(samples))
        self.assertEqual(len(sent), 1)
        kind, fact = sent[0]
        self.assertEqual(kind, vm.MOTION["knocked"])
        self.assertEqual(set(fact), {"capability", "summary", "peakG", "ms"})
        self.assertEqual(fact["summary"], "The board measured a knock.")

    def test_nothing_is_sent_while_its_roomba_moves(self):
        part, sent, *_ = voice(roomba_moving=lambda: True)
        part.motion_forever(samples=iter(still(0, 2) + [(2.0, (0.0, 0.0, 3.0))] + still(2.01, 1)))
        self.assertEqual(sent, [])

    def test_the_bump_of_docking_after_the_roomba_moved_on_its_own_is_not_reported(self):
        moving = {"now": False}
        part, sent, _u, _r, _rep, _t, clock, _c = voice(roomba_moving=lambda: moving["now"])

        def samples():
            # Still, then the Roomba runs (its own schedule: no action marks it), then it docks with a bump.
            for now, sample in still(0, 2):
                clock.now = 1000 + now
                yield now, sample
            moving["now"] = True
            for now, sample in still(2, 5):
                clock.now = 1000 + now
                yield now, sample
            moving["now"] = False
            for now, sample in still(7, 1.5) + [(8.5, (0.0, 0.0, 3.0))] + still(8.51, 2):
                clock.now = 1000 + now
                yield now, sample
        part.motion_forever(samples=samples())
        self.assertEqual(sent, [])  # the knock 1.5 seconds after it stopped is inside the quiet seconds

    def test_nothing_is_classified_while_the_board_moves(self):
        part, sent, *_ = voice()
        part.gate.hold("roomba")
        with mock.patch.object(vm.MotionClassifier, "feed", side_effect=AssertionError("classified while moving")):
            part.motion_forever(samples=iter(still(0, 2) + [(2.0, (0.0, 0.0, 3.0))]))
        self.assertEqual(sent, [])

    def test_each_sample_costs_little_however_long_the_board_runs(self):
        classifier = vm.MotionClassifier()
        samples = [(i / vm.MOTION_HERTZ, (0.01 * math.sin(i), 0.02 * math.cos(i), 1 + 0.2 * math.sin(i / 7))) for i in range(5000)]
        for now, sample in samples[:500]:
            classifier.feed(now, sample)
        started = time.perf_counter()
        for now, sample in samples[500:]:
            classifier.feed(now, sample)
        per_sample = (time.perf_counter() - started) / 4500
        # A desktop does one in well under 40 µs; a Pi Zero W is roughly twenty times slower, so at 50 samples a second
        # the accelerometer costs it a few percent of its one core at most.
        self.assertLess(per_sample, 40e-6)
        # The windows hold only their own seconds of samples, however long it runs.
        self.assertLess(len(classifier.axes[0].items), vm.MOTION_HERTZ * 1.5)


class StartingTest(unittest.TestCase):
    def test_a_board_with_neither_part_starts_none_of_it(self):
        threads = []
        part = vm.VoiceAndMotion({"server": "x", "token": "t"}, lambda *a: None, lambda *a, **k: {}, start_thread=threads.append)
        part.update({"parts": [{"model": "raspberry-pi-zero-w"}, {"model": "irobot-roomba-960"}, {"model": None, "_audio": {"card": 1}}]})
        self.assertEqual(threads, [])
        self.assertIsNone(part.speaker)

    def test_each_part_starts_once(self):
        part, _s, _u, _r, _rep, threads, *_ = voice()
        before = len(threads)
        part.update({"parts": [{"model": "respeaker-2mics-hat-v2", "_audio": {"card": 1, "id": "x", "wiring": {}}},
                               {"model": "adxl345", "_motion": {"bus": "/dev/i2c-1", "address": 0x53}}]})
        self.assertEqual(len(threads) - before, 1)  # the motion loop; the voice was already running
        self.assertEqual(part.motion, ("/dev/i2c-1", 0x53))

    def test_a_failing_part_is_logged_and_started_again_and_never_raises_into_the_agent(self):
        part, *_ = voice()
        stopped = []

        def broken():
            raise RuntimeError("the codec went away")

        def sleep(seconds):
            stopped.append(seconds)
            raise KeyboardInterrupt  # end the test's loop after one retry wait
        part.sleep = sleep
        with self.assertRaises(KeyboardInterrupt):
            part.guarded(broken)()
        self.assertEqual(stopped, [60])
        part.update({"parts": [{"model": "adxl345", "_motion": "not a dict"}]})  # ignored, not raised


class ButtonTest(unittest.TestCase):
    def test_reads_libgpiod_output_of_either_version(self):
        self.assertEqual(vm.gpio_level("1"), 1)
        self.assertEqual(vm.gpio_level('"17"=inactive'), 0)
        self.assertEqual(vm.gpio_level('"17"=active'), 1)
        self.assertIsNone(vm.gpio_level("error"))
        self.assertEqual(vm.gpio_edge("1700000000.123\tfalling\t\"17\""), 0)
        self.assertEqual(vm.gpio_edge("event:  RISING EDGE offset: 17 timestamp: [1.2]"), 1)
        self.assertIsNone(vm.gpio_edge("noise"))

    def test_gpiomon_follows_presses_and_releases(self):
        runs = []

        def run(command, **_kwargs):
            runs.append(command)
            return subprocess.CompletedProcess(command, 0, stdout='"17"=active\n')
        watcher = Process()
        watcher.stdout = io.StringIO("1.0\tfalling\t\"17\"\n2.0\trising\t\"17\"\n")
        followers = []
        button = vm.GpiomonButton("/dev/gpiochip0", 17, run=run, popen=lambda command, **k: watcher, start_thread=followers.append)
        self.assertEqual(runs[0][:3], ["gpioget", "-c", "gpiochip0"])
        self.assertFalse(button.pressed())
        followers[0]()  # the edges: pressed, then released, then gpiomon ends
        with self.assertRaises(OSError):
            button.pressed()

    def test_falls_back_from_version_2_to_version_1_syntax(self):
        def run(command, **_kwargs):
            if "-c" in command:
                return subprocess.CompletedProcess(command, 1, stdout="")
            return subprocess.CompletedProcess(command, 0, stdout="0\n")
        button = vm.GpiomonButton("/dev/gpiochip0", 17, run=run, popen=lambda command, **k: Process(), start_thread=lambda t: None)
        self.assertTrue(button.pressed())  # pulled low: pressed

    def test_ioctl_requests_the_line_as_an_input_with_a_pull_up(self):
        requests = []

        def ioctl(fd, number, buffer):
            if number == vm.GPIO_HANDLE_REQUEST:
                requests.append(bytes(buffer))
                struct.pack_into("i", buffer, 360, 99)
            elif number == vm.GPIO_HANDLE_GET_VALUES:
                buffer[0] = 0
        with mock.patch("os.close"):
            button = vm.IoctlButton("/dev/gpiochip0", 17, opener=lambda path, flags: 5, ioctl=ioctl)
            self.assertTrue(button.pressed())
        request = requests[0]
        self.assertEqual(struct.unpack_from("I", request, 0)[0], 17)
        self.assertEqual(struct.unpack_from("I", request, 256)[0], vm.GPIO_REQUEST_INPUT | vm.GPIO_REQUEST_BIAS_PULL_UP)
        self.assertEqual(struct.unpack_from("I", request, 356)[0], 1)
        self.assertEqual(button.fd, 99)

    def test_open_button_tries_each_way_and_says_why_none_worked(self):
        def broken(*_args, **_kwargs):
            raise OSError(16, "Device or resource busy")
        button, problem = vm.open_button({"buttonGpio": 17}, ioctl_button=broken, gpiomon_button=broken, chip_finder=lambda root: "/dev/gpiochip0")
        self.assertIsNone(button)
        self.assertIn("ioctl", problem)
        self.assertIn("gpiomon", problem)


class AgentWiringTest(unittest.TestCase):
    class Runner(ActionRunner):
        def __init__(self):
            super().__init__({"server": "https://example.invalid", "token": "t"}, None)
            self.finished: list = []

        def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
            self.finished.append((sent, outcome, summary, keep_ledger))

    def test_a_board_without_the_parts_says_so_for_speak_and_lights(self):
        with mock.patch.object(animates_agent, "VOICE", None):
            runner = self.Runner()
            runner.run({"actionId": "a", "claimId": "c", "command": {"action": "speak", "audio": "x"}})
            runner.run({"actionId": "b", "claimId": "c", "command": {"action": "show-light", "colour": "listening"}})
        self.assertEqual([item[:2] for item in runner.finished], [("not_sent", "failed")] * 2)

    def test_speak_is_handed_to_the_speaker_and_reported_without_touching_another_actions_ledger(self):
        fake = mock.Mock()
        with mock.patch.object(animates_agent, "VOICE", fake):
            runner = self.Runner()
            claimed = {"actionId": "a", "claimId": "c", "command": {"action": "speak", "audio": "x"}}
            runner.run(claimed)
            fake.speak.assert_called_once()
            report = fake.speak.call_args[0][1]
            report(claimed, "sent", "successful", "Played the line through the speaker.")
        self.assertEqual(runner.finished, [("sent", "successful", "Played the line through the speaker.", True)])

    def test_a_movement_holds_the_motion_reports_and_releases_them_after_even_when_it_fails(self):
        fake = mock.Mock()
        with mock.patch.object(animates_agent, "VOICE", fake):
            runner = self.Runner()
            with mock.patch.object(self.Runner, "bounded_movement_run", side_effect=RuntimeError("stuck")):
                with self.assertRaises(RuntimeError):
                    runner.run({"actionId": "a", "claimId": "c", "command": {"action": "bounded-movement-sequence"}})
        self.assertEqual(fake.moving.call_args_list, [mock.call(True), mock.call(False)])

    def test_a_line_that_arrives_during_a_wifi_run_plays_instead_of_being_refused_as_busy(self):
        fake = mock.Mock()
        runner = self.Runner()
        line = {"actionId": "l", "claimId": "c", "command": {"action": "speak", "audio": "x"}}
        claims = [line, None]
        with mock.patch.object(animates_agent, "VOICE", fake), \
                mock.patch.object(self.Runner, "claim", side_effect=lambda: claims.pop(0) if claims else None), \
                mock.patch.object(animates_agent, "ACTION_POLL_SECONDS", 0), mock.patch("time.sleep"), \
                mock.patch.object(animates_agent, "run_shots", return_value=[]):
            runner.watcher = mock.Mock()
            times = iter([0, 0, 0.5, 1.0, 1.5, 2.0, 99, 99, 99])
            with mock.patch("time.time", side_effect=lambda: next(times, 99)):
                runner.run_for(1)
        fake.speak.assert_called_once()
        self.assertEqual(runner.finished, [])

    def test_after_handing_a_line_to_the_speaker_it_claims_again_at_once(self):
        fake = mock.Mock()
        runner = self.Runner()
        line = {"actionId": "l", "claimId": "c", "command": {"action": "speak", "audio": "x"}}
        dock = {"actionId": "d", "claimId": "c", "command": {"action": "dock"}}
        claims = [line, dock]
        slept = []

        class Stop(Exception):
            pass

        def sleep(seconds):
            slept.append(seconds)
            raise Stop

        with mock.patch.object(animates_agent, "VOICE", fake), mock.patch.object(self.Runner, "recover"), \
                mock.patch.object(self.Runner, "claim", side_effect=lambda *_: claims.pop(0)), \
                mock.patch("time.sleep", side_effect=sleep):
            with self.assertRaises(Stop):
                runner.forever()
        fake.speak.assert_called_once()
        # The dock behind the line was run with no wait between them (here it finds no Roomba connected, and says so).
        self.assertEqual(runner.finished, [("not_sent", "failed", "The Roomba wasn't connected, so nothing was sent.", False)])
        self.assertEqual(slept, [animates_agent.ACTION_POLL_SECONDS])  # only after the dock

    def test_during_a_run_a_line_and_the_dock_behind_it_are_both_taken_at_once(self):
        fake = mock.Mock()
        runner = self.Runner()
        line = {"actionId": "l", "claimId": "c", "command": {"action": "speak", "audio": "x"}}
        dock = {"actionId": "d", "claimId": "c", "command": {"action": "dock"}}
        claims = [line, dock]
        with mock.patch.object(animates_agent, "VOICE", fake), \
                mock.patch.object(self.Runner, "claim", side_effect=lambda: claims.pop(0) if claims else None), \
                mock.patch.object(animates_agent, "ACTION_POLL_SECONDS", 0), mock.patch("time.sleep"), \
                mock.patch.object(animates_agent, "run_shots", return_value=[]):
            runner.watcher = mock.Mock()
            times = iter([0, 0, 0.5, 1.0, 99, 99, 99])
            with mock.patch("time.time", side_effect=lambda: next(times, 99)):
                recall = runner.run_for(5)
        fake.speak.assert_called_once()
        self.assertEqual(recall, dock)


class HeldI2cAddress(unittest.TestCase):
    """An address a kernel driver holds refuses I2C_SLAVE; the bus is closed again, so a scan leaks no files."""

    def test_a_refused_address_closes_the_bus(self):
        import errno
        import fcntl
        import os
        import tempfile
        with tempfile.NamedTemporaryFile() as bus:
            opened = []
            real_open = os.open

            def track(path, flags):
                fd = real_open(path, flags)
                opened.append(fd)
                return fd

            with mock.patch.object(os, "open", side_effect=track), \
                    mock.patch.object(fcntl, "ioctl", side_effect=OSError(errno.EBUSY, "Device or resource busy")):
                with self.assertRaises(OSError):
                    animates_agent.I2C(bus.name, 0x1A)
            self.assertEqual(len(opened), 1)
            with self.assertRaises(OSError):
                os.fstat(opened[0])  # closed


if __name__ == "__main__":
    unittest.main()


class KnowsItsBodyTest(unittest.TestCase):
    """A Mate knows its Body, board 0.6.0 and later: the idle claim is a long poll, and a played line says when it started."""

    class Runner(ActionRunner):
        def __init__(self):
            super().__init__({"server": "https://example.invalid", "token": "t"}, None)
            self.finished: list = []

        def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
            self.finished.append((sent, outcome, summary, keep_ledger, response))

    class Stop(Exception):
        pass

    def test_the_agent_is_version_0_7_0(self):
        self.assertEqual(animates_agent.VERSION, "0.7.0")

    def test_an_idle_claim_asks_the_server_to_wait_and_a_claim_during_a_run_does_not(self):
        bodies = []
        with mock.patch.object(animates_agent, "call", side_effect=lambda server, method, route, body, token=None, timeout=30: bodies.append((route, body)) or {"action": None}):
            runner = self.Runner()
            runner.claim(animates_agent.CLAIM_WAIT_SECONDS)
            runner.claim()
        self.assertEqual(bodies, [("/api/controller/actions/claim", {"wait": 50}), ("/api/controller/actions/claim", {})])

    def test_after_a_long_poll_that_found_nothing_it_asks_again_at_once(self):
        runner = self.Runner()
        clock = iter([0, 20, 20, 40, 40, 60])
        asked = []

        def claim(wait=0):
            asked.append(wait)
            if len(asked) > 2:
                raise self.Stop
            return None

        with mock.patch.object(self.Runner, "recover"), mock.patch.object(self.Runner, "claim", side_effect=claim), \
                mock.patch("time.monotonic", side_effect=lambda: next(clock)), \
                mock.patch("time.sleep", side_effect=AssertionError("it slept after a long poll")):
            with self.assertRaises(self.Stop):
                runner.forever()
        self.assertEqual(asked, [50, 50, 50])

    def test_a_server_that_ignores_wait_is_asked_again_only_after_the_usual_pause(self):
        runner = self.Runner()
        slept = []

        def sleep(seconds):
            slept.append(seconds)
            raise self.Stop

        with mock.patch.object(self.Runner, "recover"), mock.patch.object(self.Runner, "claim", return_value=None), \
                mock.patch("time.monotonic", side_effect=[0, 0.1]), mock.patch("time.sleep", side_effect=sleep):
            with self.assertRaises(self.Stop):
                runner.forever()
        self.assertEqual(slept, [animates_agent.ACTION_POLL_SECONDS])

    def test_a_played_line_reports_when_it_started_in_its_response(self):
        runner = self.Runner()
        claimed = {"actionId": "a", "claimId": "c", "command": {"action": "speak"}}
        runner.voice_report(claimed, "sent", "successful", "Played the line through the speaker.", started="2026-11-23T10:00:00.250Z")
        runner.voice_report(claimed, "not_sent", "failed", "Couldn't fetch the audio.")
        self.assertEqual(runner.finished[0][4], {"summary": "Played the line through the speaker.", "startedAt": "2026-11-23T10:00:00.250Z"})
        self.assertEqual(runner.finished[1][4], {"summary": "Couldn't fetch the audio."})

    def test_a_time_to_the_millisecond(self):
        self.assertEqual(vm.iso_millis(1795428000.25), "2026-11-23T10:00:00.250Z")


class SpeechLoopTest(unittest.TestCase):
    """A Mate knows its Body, the owner's decision: lines said aloud are claimed by their own loop, so they play while a
    long action runs; the main loop then leaves them; and a server that cannot claim them on their own gets no such loop."""

    class Runner(ActionRunner):
        def __init__(self):
            super().__init__({"server": "https://example.invalid", "token": "t"}, None)
            self.finished: list = []

        def finish(self, claimed, sent, outcome, summary, keep_ledger=False, response=None):
            self.finished.append((claimed["actionId"], sent, outcome, keep_ledger))

    class Stop(Exception):
        pass

    def loop(self, runner, claims, settings):
        asked = []

        def claim(wait=0, only=None):
            asked.append((wait, only))
            if not claims:
                raise self.Stop
            return claims.pop(0)

        voice = mock.Mock()
        voice.settings = settings
        with mock.patch.object(animates_agent, "VOICE", voice), mock.patch.object(self.Runner, "claim", side_effect=claim), \
                mock.patch.object(self.Runner, "write_ledger", side_effect=AssertionError("the speech loop wrote the ledger")), \
                mock.patch("time.sleep", side_effect=self.Stop), mock.patch("time.monotonic", side_effect=[0, 20, 20, 40, 40, 60]):
            with self.assertRaises(self.Stop):
                runner.speech_forever()
        return voice, asked

    def test_it_claims_only_lines_and_hands_them_to_the_speaker_without_the_ledger(self):
        runner = self.Runner()
        line = {"actionId": "l1", "claimId": "c", "command": {"action": "speak", "audio": "x"}}
        voice, asked = self.loop(runner, [line, None], {"speechClaim": True})
        self.assertEqual(asked[:2], [(50, "speak"), (50, "speak")])
        voice.speak.assert_called_once()
        self.assertTrue(runner.speech_loop)
        self.assertEqual(runner.finished, [])

    def test_anything_else_it_is_given_is_refused_never_run(self):
        runner = self.Runner()
        run = {"actionId": "r1", "claimId": "c", "command": {"action": "bounded-run", "seconds": 30}}
        voice, _asked = self.loop(runner, [run], {"speechClaim": True})
        voice.speak.assert_not_called()
        self.assertEqual(runner.finished, [("r1", "not_sent", "failed", True)])

    def test_against_an_older_server_it_claims_nothing_and_the_main_loop_takes_everything(self):
        runner = self.Runner()
        voice, asked = self.loop(runner, [], {"speak": {"present": True}})
        self.assertEqual(asked, [])
        self.assertFalse(runner.speech_loop)
        bodies = []
        with mock.patch.object(animates_agent, "call", side_effect=lambda server, method, route, body, token=None, timeout=30: bodies.append(body) or {"action": None}):
            runner.claim_main(20)
        self.assertEqual(bodies, [{"wait": 20}])

    def test_while_the_speech_loop_runs_the_main_loop_claims_everything_but_lines(self):
        runner = self.Runner()
        runner.speech_loop = True
        bodies = []
        with mock.patch.object(animates_agent, "call", side_effect=lambda server, method, route, body, token=None, timeout=30: bodies.append(body) or {"action": None}):
            runner.claim_main(20)
            runner.claim_main()
        self.assertEqual(bodies, [{"wait": 20, "only": "other"}, {"only": "other"}])
