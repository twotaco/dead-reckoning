#!/usr/bin/env python3
"""Read-only check: does the Roomba's USB port accept Open Interface commands?

Run on the Raspberry Pi wired to the Roomba. Sends no drive, clean, or dock
command. It only asks for sensor values, then returns the interface to off.
Requires pyserial: sudo apt install python3-serial
"""
import glob
import sys
import time

try:
    import serial
except ImportError:
    sys.exit("pyserial is missing. Run: sudo apt install python3-serial")

OI_START, OI_SENSORS, OI_STOP = 128, 142, 173
# packet id, reply length, meaning
PACKETS = [(35, 1, "OI mode"), (21, 1, "charging state"), (25, 2, "battery charge mAh"), (7, 1, "bumps and wheel drops")]
BAUD_RATES = [115200, 57600, 19200]


def check(port: str, baud: int) -> bool:
    print(f"\n{port} at {baud} baud")
    with serial.Serial(port, baud, timeout=1) as link:
        time.sleep(0.5)
        chatter = link.read(link.in_waiting or 1)
        time.sleep(2)
        chatter += link.read(link.in_waiting or 1)
        print(f"  Sent nothing, device said: {chatter[:200]!r}")
        link.write(bytes([OI_START]))
        time.sleep(0.2)
        link.reset_input_buffer()
        answered = 0
        for packet, length, meaning in PACKETS:
            link.write(bytes([OI_SENSORS, packet]))
            reply = link.read(length)
            answered += len(reply) == length
            print(f"  {meaning}: {reply.hex() if reply else 'no reply'}")
        link.write(bytes([OI_STOP]))
    return answered == len(PACKETS)


def main() -> int:
    ports = sorted(glob.glob("/dev/ttyACM*") + glob.glob("/dev/ttyUSB*"))
    if not ports:
        print("RESULT: no USB serial device appeared. Run `lsusb` and `dmesg | tail -20` and share the output.")
        return 1
    print("Found:", ", ".join(ports))
    for port in ports:
        for baud in BAUD_RATES:
            try:
                if check(port, baud):
                    print(f"\nRESULT: sensors answered on {port} at {baud}. Direct driving may be possible, so test it next, supervised.")
                    return 0
            except OSError as error:
                print(f"  Could not use the port: {error}")
    print("\nRESULT: a USB device appeared, but sensors did not answer. Share this output and `lsusb`.")
    return 1


if __name__ == "__main__":
    sys.exit(main())
