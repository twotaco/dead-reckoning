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
