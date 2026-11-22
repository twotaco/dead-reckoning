# Voice and motion parts on a Pi Zero W: what is known

Facts for the story "A board's voice and sense of motion" in the Devices and Bodies epic. The board is Moulder's Raspberry Pi Zero W, which drives the Roomba 960 over its one USB data port (see `roomba-960-usb-open-interface.md`). The parts below sit on the Pi's pin header, so the Roomba's connection is untouched. Nothing here is installed yet: the parts arrive on 21 November 2026. Each line says whether it was **read** on the Pi, **from Seeed's documentation**, or **to check** when the parts arrive.

## The parts

| Part | Seeed or maker number | Connects to | What it gives the board |
|---|---|---|---|
| ReSpeaker 2-Mics Pi HAT V2.0 | SEEED-107100001 | The Pi's 40-pin header (soldered on this Pi) | Two microphones, an audio codec with a speaker output and a 3.5 mm jack, coloured LEDs and a button |
| Grove three-axis accelerometer, ADXL345 | SEEED-101020054 | The HAT's Grove I2C socket, with a Grove cable | Acceleration on three axes: knocks, tips, lifts, being carried |
| uxcell 3 W, 8 Ω mini speaker | JST PH2.0 plug | The HAT's speaker socket | Sound from the board |

To check: that the speaker's PH2.0 plug fits the HAT's speaker socket (Seeed's V2.0 page does not name the socket; the 3.5 mm jack is the fallback), and which of the HAT's Grove sockets is I2C. The owner has the Grove cables and says both parts connect to the HAT.

## The board as read on 19 November 2026

Read only, over SSH, with the Roomba connected and Moulder's agent running.

| Item | Value |
|---|---|
| Model | Raspberry Pi Zero W Rev 1.1, armv6, 426 MB memory plus 425 MB swap |
| OS | Raspberry Pi OS 13 (trixie), 32-bit |
| Kernel | `6.18.50+rpt-rpi-v6`, not held, so an `apt upgrade` can move it |
| Kernel headers | Installed for the running kernel (`linux-headers-6.18.50+rpt-rpi-v6`) |
| Codec driver | `tlv320aic3x` is **not** in this kernel's modules, so it must be built |
| ReSpeaker overlay | Not present in `/boot/firmware/overlays` |
| I2C and SPI | Both off: no `/dev/i2c*` or `/dev/spidev*` |
| Sound cards | Only HDMI audio (`vc4hdmi`) |
| Tools | No `i2cdetect`, no `modinfo` on the path |
| Space | 52 GB free on the root file system, 413 MB free on the boot partition |
| User | `rwillson`, already in `audio`, `i2c`, `spi`, `gpio`, `dialout`. Privileged steps need the owner's sudo password. |
| Roomba | `/dev/ttyACM0` present, `animates-agent` active |

## Driver and setup, from Seeed's documentation

From Seeed's wiki page "ReSpeaker 2-Mics Pi HAT V2.0" (`wiki.seeedstudio.com/respeaker_2_mics_pi_hat_raspberry_v2/`, updated 29 January 2026):

- The codec is in TI's `tlv320aic3x` family, driven over I2C by the module `snd-soc-tlv320aic3x-i2c`. The sound card appears as `seeed2micvoicec`.
- **Pi Zero W:** the codec module is built by hand from the Raspberry Pi kernel source (`tlv320aic3x.c`, `tlv320aic3x.h`, `tlv320aic3x-i2c.c` from `sound/soc/codecs/`), then installed and loaded. Seeed's steps name kernel 6.6 (`linux-headers-6.6.51+rpt-rpi-v6`, branch `rpi-6.6.y`). **This board runs 6.18**, so the source must come from the `rpi-6.18.y` branch to match the installed headers. That this builds and loads on 6.18 is to check.
- **Overlay:** built from `github.com/Seeed-Studio/seeed-linux-dtoverlays` (`make overlays/rpi/respeaker-2mic-v2_0-overlay.dtbo`), copied to `/boot/firmware/overlays/respeaker-2mic-v2_0.dtbo`, and enabled with `dtoverlay=respeaker-2mic-v2_0` in `/boot/firmware/config.txt`.
- The V1 install method no longer works on current Raspberry Pi OS.
- **Check:** `aplay -l` and `arecord -l` list `seeed2micvoicec`; play and record with `plughw:<card>,0`.
- **LEDs:** APA102 LEDs on SPI, which must be enabled. Each holds its colour until told otherwise.
- **Button:** on GPIO 17, read with `gpiozero` (`DigitalInputDevice(pin=17, pull_up=True)`).

Not on Seeed's page: the codec's I2C address, the speaker amplifier's power, and the Grove sockets. The ADXL345's usual I2C address is `0x53` (or `0x1D` with its address pin high), which is to check with `i2cdetect`.

## Setup order

The order agreed with the owner, so that every step can be undone and the Roomba keeps working:

1. Back up `/boot/firmware/config.txt`; take an SD card image if a card reader is at hand (about 2 GB used).
2. Hold the kernel and headers (`apt-mark hold` on the `linux-image` and `linux-headers` packages for the running kernel), so the built driver keeps matching.
3. Enable I2C and SPI; install `i2c-tools`.
4. Build and install the codec module and the overlay, without adding the overlay line yet.
5. Power off. Fit the HAT, the speaker and the accelerometer. Never fit a HAT to a running Pi.
6. Add `dtoverlay=respeaker-2mic-v2_0`, reboot.
7. Check each part on its own: a short test sound, a few seconds recorded and played back, the accelerometer at its address with values changing as the board tilts, one LED, one button press.
8. After every reboot, confirm `/dev/ttyACM0` and `animates-agent` before going on.

## Power

The Pi takes its own power through its "PWR IN" port; the Roomba does not power it over USB. With the HAT and a 3 W speaker, use a 5 V supply of at least 2.5 A. A weak supply shows as crackling sound or reboots under load.

## What the board does with them

Speech for the speaker and transcripts from the microphones are made by the World's speech service, not on the board: an armv6 Pi Zero cannot run either at a useful speed. The board plays audio it is sent, records audio while listening is on, and reads the accelerometer and button locally.

## The agent's voice and motion setup

Built on 22 November 2026 in the story's groups 1 to 6, and not yet run on the board. The agent's module `voice_and_motion.py` uses only Python's standard library and the tools `aplay` and `arecord` (package `alsa-utils`), and starts each part only when the board finds it, so the Roomba's control and Safe Return Home run as before with or without the parts.

How the agent finds each part, and where each fact it depends on lives:

| Part | How the agent finds it | Where the fact is kept | Status |
|---|---|---|---|
| Sound card | `aplay -l`, matched by name | Registry `match.soundCard` = `seeed2micvoicec`; the board's `voiceWiring.soundCard` overrides it | **To check** |
| Speaker and microphones | Played and recorded as `plughw:<card>,0`, raw 16-bit mono at 16 kHz | `voiceWiring.device` overrides the device | **To check** (speaker socket; the 3.5 mm jack is the fallback) |
| Button | GPIO line 17 on the SoC's GPIO chip (found by its label), read through the kernel's GPIO character device, or else `gpioget` and `gpiomon` (libgpiod, version 1 or 2), with the pull-up on, pressed when low | Registry `wiring.buttonGpio` = 17; `voiceWiring.buttonChip`, `buttonMethod` (`ioctl` or `gpiomon`), `buttonActiveLow` | **To check**: which way of reading works on kernel 6.18 |
| Lights | APA102 frames written to the SPI device | Registry `wiring.ledSpi` = `/dev/spidev0.0`, `wiring.ledCount` = 3 | **To check** (SPI must be on) |
| Accelerometer | Each I2C address its rule names (0x53, 0x1D) that identifies as an ADXL345 (register 0x00 reads 0xE5) | Registry `match.i2cAddresses` | **To check**: its address, and which Grove socket is I2C |
| Codec driver | Not the agent's: the owner builds it (setup order, step 4) | | **To check** on kernel 6.18 |

A board's own settings go in `~/.animates/config.json` under `voiceWiring`, for example `{"server": "...", "token": "...", "voiceWiring": {"buttonMethod": "gpiomon"}}`. Change them only if the live check shows the registry's values are wrong for this board; a value that is wrong for every board of this kind is corrected in the registry instead.

The checks, and when they run:

- **Speaker**: a one-second tone through `aplay`, on the first report after the agent starts while speaking is on and it is not quiet hours (not every five minutes); "Played", never "heard". Restarting the agent is how to check it again, until boards have a Check now.
- **Microphones**: only once the owner has turned listening on. Listening by button, only that the capture device is listed (`arecord -l`); listening all the time, one second from `arecord` with the listening colour on, passing at 90% of the expected bytes.
- **Button**: read on every report.
- **Lights**: a colour sent once per agent start; "sent", never "seen".
- **Accelerometer**: read at 50 Hz while the board is still; one reading on every report, passing at 0.8 to 1.2 g in total; skipped while the Roomba moves or a line plays.

The motion thresholds (`MotionClassifier` in `voice_and_motion.py`) and the loudness test for listening all the time (`PhraseFinder`) are first values, each with its reason beside it, for tuning on the board with the Roomba running and still (task 7.4).
