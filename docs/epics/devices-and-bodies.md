# Devices and Bodies

Status: proposed

## The epic

Devices and Bodies is for makers who need to know what an exact device can sense or do before trusting a Mate to inhabit it. They can verify real hardware, see honest capability status, run bounded checks, review or approve an action, and distinguish a command from evidence of its outcome.

The foundation already separates devices, Bodies, capabilities, permissions, actions, and observations, and it has a working Roomba path with one-time claims and basic Try it support. Moulder’s Roomba 960 is now also verified to support driverless USB serial control through iRobot Open Interface, including accurate wheel-encoder movement and direct access to its front and rear safety sensors. This epic closes the remaining real-device, safe-return, bounded-movement, setup, and evidence gaps so Moulder’s physical loop is demonstrably genuine and reusable for another device.

## Not in this epic

- A comprehensive device catalog, connector marketplace, or unattended discovery of arbitrary hardware.
- Unbounded free driving, autonomous roaming, or movement that can strand the Roomba away from its dock.
- Giving one Mate direct access to another Mate’s Body.
- Unlocking doors or treating connectivity and acknowledgments as proof of physical success.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–2.8, 5.1–7.7, 9.5–9.11, 18.1–18.24, 19.1–19.14, and 22.3, 22.6, 22.9, 22.13–22.17.

## Stories

- Prove Moulder’s Body on the real path — planned. Treat the 960’s verified USB Open Interface control as settled, then finish the remaining exact-device checks, explicit fixture gating, persisted HTTP path, and guided Roomba Wi-Fi setup. [1.8, 6.7, 17.11]
- [Safe return home](../../.kiro/specs/safe-return-home/) — in progress. Enforce return locally in the device agent, beyond Mate override: dock after every movement session or a short idle timeout, refuse moves below a battery floor, retrace toward the dock with wheel encoders when needed, confirm contact, and alert the owner before the Roomba can fall asleep away from home. [new]
- [Bounded movement from Mates](../../.kiro/specs/bounded-movement-from-mates/) — in progress. Let the owner enable and limit capped USB turns and straight moves through the existing proposal, approval, and command-ledger path; stop for a front bumper, light bumper, or cliff, and for either rear floor sensor when reversing. [new]
- [Home gateway](../../.kiro/specs/home-gateway/) — in progress. Give a World a gateway: a computer at home that reaches devices that can't reach Animates themselves. It is never a device or a Mate; each device it reaches keeps its own card and can have its own Mate. First, a Wi-Fi camera: its login stays on that computer, its own motion events reach its Mate with a picture of the moment, and a routine still keeps its view current. Looking only; movement comes later. [new]
- Complete the gateway command ledger and safety proof — planned. Cover every selected action, durable result delivery, confirmed Safe Stop handling, concurrent claims, lost responses, restarts, and unavailable capabilities. [7.4, 7.5]
- Complete approvals and mobile alerting — planned. Show all action bounds and stages clearly, then notify an authorized operator with a phone-usable approval link. [7.6, 7.8]
- Classify outcomes from post-action evidence — planned. Link fresh observations to actions and report success, failure, or inconclusive without promoting transmission or acknowledgment into an outcome. [8.1, 8.2]
- Complete Check now and Try it across selected devices — planned. Add durable device checks and finish fresh-reading and bounded-action checks for the Roomba, deck camera, and selected smart light. [17.9]
- Finish character creation from the device list — planned. Draft a Mate’s proposed name and personality from its device and placement while leaving the owner in control. [17.7]
