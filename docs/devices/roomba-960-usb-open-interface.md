# Roomba 960 over USB: what we verified

Moulder's Body is a Raspberry Pi Zero W wired by USB to a Roomba 960. Everything below was measured on that hardware on November 13, 2026, from the Pi and from a Mac. Where a meaning is a guess, it says so.

Related: [the rhino run in the Kiro diary](../kiroween-2026/kiro-diary.md), [Devices and Bodies](../epics/devices-and-bodies.md).

## The connection

- The micro-USB port on top of the Roomba is a USB serial device, iRobot Corporation `27a6:0002`, with the product name "iRobot Roomba".
- It needs no driver on Linux or macOS. On the Pi it appears as `/dev/ttyACM0`, which the `dialout` group can open; on the Mac it appears as `/dev/cu.usbmodem…`.
- It speaks iRobot's Open Interface at 115200 baud, 8N1. Plain `termios` works; no extra library is needed.
- When the port opens, the Roomba prints `USB state ATTACHED`, `ADDRESSED` and `CONFIGURED` as text before any command.
- The Roomba is the USB device and the Pi is the host. The Pi Zero W's one data port needs an OTG adapter or cable.
- Wi-Fi and USB work at the same time. The device agent held the Roomba's local Wi-Fi connection while we drove it over USB, and Wi-Fi reported its state throughout.

## Power

- USB does not charge the Roomba. It reported no charging source while plugged into the Mac.
- The Roomba does not power the Pi. It draws up to 100 mA from the host, so the Pi needs its own supply.
- With the Open Interface open and nothing moving, the battery drains at about 200–270 mA.
- Battery when tested: about 15.7 V, 3,280 of 3,414 mAh.

## Modes and sleep

- **Start (128)** puts it in Passive mode, where sensors can be read and nothing moves.
- **Safe (131)** allows driving. The Roomba drops back to Passive by itself on a cliff or a wheel drop.
- **Full (132)** allows driving and ignores cliffs and wheel drops. We used it only to read sensors while tilting the Roomba by hand, with no drive commands.
- **Stop (173)** closes the interface.
- **Every Start wakes the Roomba with one beep.** The device agent used to probe the port every 5 minutes and caused a beep every 10–15 minutes. Agent 0.1.1 detects the Roomba from its USB ID instead and opens the port only to use it.
- **Left idle off the dock, it falls asleep and stops answering on USB.** Start, and toggling DTR and RTS, did not wake it. Docking it brought it back.
- **On the dock and idle,** its floor sensors switch off and read 0.
- **It only goes home by itself during its own cleaning run.** Under direct drive it stays where it stops.

## Moving

- **Drive Direct (145)** sets each wheel's speed separately, in mm/s. This gives full differential steering, which Wi-Fi control cannot.
- **Wheel encoders** (packets 43 and 44) count 0.4446 mm of travel per tick: a 72 mm wheel at 508.8 ticks per turn. We used a 235 mm wheelbase for turning.
- **Accuracy:** straight legs at 100–150 mm/s landed within 1 cm of the commanded distance, with almost no heading drift. Spins overshot by 1–2°.
- **Seek Dock (143)** brought it home from about 30 cm with the dock in view, and confirmed home-base contact through packet 34.
- **The Wi-Fi dock command** also works and is what the device agent uses today.
- **Only the wheels moved.** The vacuum, main brush and side brush run only if the motors command (138) is sent, and we never sent it. Pressing Clean or Spot in software starts a cleaning run with the motors on.

## Sensors

Over the interface the Roomba gives touch, proximity, motion and battery readings. It gives no camera, image or microphone access. It has an upward-facing navigation camera and an optical floor sensor, but the interface does not expose either.

| Sensor | Packets | Where it is |
|---|---|---|
| Bumpers and wheel drops | 7 | Front bumper, left and right; each drive wheel |
| Cliff sensors | 9–12, signals 28–31 | Front: left, front-left, front-right, right |
| Rear floor sensors | 60 (rear-left), 61 (rear-right) | Rear. Undocumented; see below |
| Light bumpers | 45, signals 46–51 | Six across the front |
| Wall sensor | 8, signal 27 | Right side |
| Wheel encoders | 43, 44 | Each drive wheel |
| Battery | 21–26, 34 | Charging state, voltage, current, temperature, charge, capacity, sources |
| Motor currents | 54–57 | Each wheel, main brush, side brush |
| Infrared receivers | 17, 53 | Dock and virtual walls |
| Buttons and dirt | 18, 15 | |

It can also play short songs of up to 16 notes (140 and 141), light its LEDs (139), and press its Clean, Spot and Dock buttons.

## Where the 960 differs from iRobot's published specification

iRobot's Open Interface specification is written for the 500 and 600 series. On the 960:

- **Group 100 returns 94 bytes, not 80.** It runs on to packet 65, not 58.
- **Packet 52 is 2 bytes, not 1.**
- **Group 101 returns 29 bytes, not 28**, because of packet 52.
- **Group 106 returns 14 bytes, not 12.**
- **Packets 59–65 answer on their own:** 59 is 1 byte and 60–65 are 2 bytes each. Packets 66–79 also answer, and read 0.

What the undocumented packets do:

| Packet | What it read | Meaning |
|---|---|---|
| 60, 61 | About 2,100 over the floor, under 100 when that corner is lifted, 0 when idle on the dock | **Rear floor sensors, 60 rear-left and 61 rear-right.** Confirmed by tilting the Roomba by hand: lifting the back dropped both; lifting the front changed neither; lifting the left dropped 60 with the left cliff; lifting the right dropped 61 with the right cliff. |
| 52 | 0–1 idle, 2–8 awake | Guess: a seventh light-bump signal, since the light-bump group is also 2 bytes longer. |
| 59 | 3 idle on the dock, 0 awake on the floor, 1 with its wheels off a chair | A state value, perhaps flags. Not identified. |
| 62–65 | About 665, 208, 536 and 17; unchanged by driving, spinning or mode, drifting slightly over hours | Not identified. 65 tracks the battery temperature's range. |

## What this means for safety

- **The bumper and light bumpers are only at the front.** Reversing can rely only on the rear floor sensors (packets 60 and 61) and the front cliffs, so it can stop at a drop but cannot feel an obstacle.
- **Stranding is a real risk.** Under direct drive, nothing sends the Roomba home. Left idle it drains about 200–270 mA and then falls asleep, after which USB cannot wake it.
- **Seek Dock needs the dock in view.** From further away it has to be driven back toward the dock first, using the wheel encoders.

## The camera

The Pi camera (OV5647) faced the Roomba's rear during the rhino run, so "find and approach" meant reversing. It was also loose, and tilted during spins. It is being moved; check which way it now faces before relying on this.

## The rhino run

Claude found a rhino-shaped stool using only the Pi camera and the wheels: a survey spin in 47° steps with a photo at each, a turn to centre the stool, then short moves with a photo after each, stopping about 0.9 m from it. Claude was the navigator, choosing every move from the photos. The loop is the one a Mate would run: look, choose a move, move, look again. See the [Kiro diary](../kiroween-2026/kiro-diary.md).
