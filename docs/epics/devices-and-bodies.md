# Devices and Bodies

Status: proposed

## The epic

Devices and Bodies is for makers who need to know what an exact device can sense or do before trusting a Mate to inhabit it. They can verify real hardware, see honest capability status, run bounded checks, review or approve an action, and distinguish a command from evidence of its outcome.

The foundation already separates devices, Bodies, capabilities, permissions, actions, and observations, and it has a working Roomba path with one-time claims and basic Try it support. Moulder’s Roomba 960 is now also verified to support driverless USB serial control through iRobot Open Interface, including accurate wheel-encoder movement and direct access to its front and rear safety sensors. This epic closes the remaining real-device, safe-return, bounded-movement, setup, and evidence gaps so Moulder’s physical loop is demonstrably genuine and reusable for another device.

## Not in this epic

- A comprehensive device catalog, connector marketplace, or unattended discovery of arbitrary hardware.
- Unbounded free driving, autonomous roaming, or movement that can strand the Roomba away from its dock.
- Giving one Mate direct access to another Mate’s Body.
- Treating connectivity and acknowledgments as proof of physical success.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–2.8, 5.1–7.7, 9.5–9.11, 18.1–18.24, 19.1–19.14, and 22.3, 22.6, 22.9, 22.13–22.17.

## Stories

- [Tuya devices through the gateway](../../.kiro/specs/tuya-devices-through-the-gateway/) — in progress. Connect a maker's Tuya (Smart Life) devices and use whatever each device allows, readings and control in one story. The gateway speaks a new `tuya-cloud` Connection_Protocol: from the home computer it calls Tuya's cloud API with the owner's Tuya cloud project credentials, kept on the gateway computer like every other device login. Each device's registry entry maps Tuya status codes to read capabilities and Tuya commands to physical actions, so another Tuya model needs only a registry entry and no code; to help write one, the gateway reads each linked device's own list of status codes and commands. Readings arrive as Observations with checks, and because battery devices report only when they wake, each reading shows its age. Commands run through the existing approval path, with one On or Off switch per capability for the owner and no Ask or Auto of its own, which needs the gateway to claim and run approved actions for its own devices as boards already do. First devices: the temperature and humidity sensor (readings), a smoke or fire alarm (its state, and a test, mute or siren where the model offers one), and the door lock (its state; lock and unlock off until the owner turns them on, then through the existing approval path). Owner setup: a Tuya developer account and cloud project with the Smart Life account linked; Tuya's free trial is renewed every few months. The owner's project is set up and was read on 18 November 2026; what it returned is in `docs/devices/tuya-cloud.md`. Later: a Smart Life QR sign-in once Tuya grants Animates its own app registration, and the same protocol run from the Animates server so a cloud device needs no home computer.
- Prove Moulder’s Body on the real path — planned. Treat the 960’s verified USB Open Interface control as settled, then finish the remaining exact-device checks, explicit fixture gating, persisted HTTP path, and guided Roomba Wi-Fi setup. [1.8, 6.7, 17.11]
- [Safe return home](../../.kiro/specs/safe-return-home/) — in progress. Enforce return locally in the device agent, beyond Mate override: dock after every movement session or a short idle timeout, refuse moves below a battery floor, retrace toward the dock with wheel encoders when needed, confirm contact, and alert the owner before the Roomba can fall asleep away from home. [new]
- [Bounded movement from Mates](../../.kiro/specs/bounded-movement-from-mates/) — in progress. Let the owner enable and limit capped USB turns and straight moves through the existing proposal, approval, and command-ledger path; stop for a front bumper, light bumper, or cliff, and for either rear floor sensor when reversing. [new]
- [Home gateway](../../.kiro/specs/home-gateway/) — in progress. Give a World a gateway: a computer at home that reaches devices that can't reach Animates themselves. It is never a device or a Mate; each device it reaches keeps its own card and can have its own Mate. First, a Wi-Fi camera: its login stays on that computer, its own motion events reach its Mate with a picture of the moment, and a routine still keeps its view current. Looking only; movement comes later. [new]
- Camera detections with clips — planned. A network camera can report more than motion: people, line crossing, intrusion, tampering, and its maker's own smart events. Since 19 November 2026 the Gateway keeps every event a camera sends and reports each kind of detection with a picture. This story adds a short video clip. When a detection starts, the Gateway records from the camera's stream without re-encoding, ten seconds to start, and a detection that fires while a clip is recording joins that clip. Clips upload to the World's private storage with a size cap and belong to the detection's Observation. The maker can play a clip from the device and from the Channel message it belongs to, and an agent connection with read access can list them. Mates keep perceiving the picture, not the clip. The clip length is a device setting. Later: a rolling buffer so a clip includes the seconds before the detection, a few frames from the clip so a Mate can see movement, and the owner choosing which kinds of detection a device reports, once we have learned what each kind is worth. [new]
- Complete the gateway command ledger and safety proof — planned. Cover every selected action, durable result delivery, confirmed Safe Stop handling, concurrent claims, lost responses, restarts, and unavailable capabilities. [7.4, 7.5]
- Complete approvals and mobile alerting — planned. Show all action bounds and stages clearly, then notify an authorized operator with a phone-usable approval link. [7.6, 7.8]
- Classify outcomes from post-action evidence — planned. Link fresh observations to actions and report success, failure, or inconclusive without promoting transmission or acknowledgment into an outcome. [8.1, 8.2]
- Complete Check now and Try it across selected devices — planned. Add durable device checks and finish fresh-reading and bounded-action checks for the Roomba, deck camera, and selected smart light. [17.9]
- Finish character creation from the device list — planned. Draft a Mate’s proposed name and personality from its device and placement while leaving the owner in control. [17.7]
