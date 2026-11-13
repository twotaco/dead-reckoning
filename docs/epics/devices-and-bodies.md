# Devices and Bodies

Status: proposed

## The epic

Devices and Bodies is for makers who need to know what an exact device can sense or do before trusting a Mate to inhabit it. They can verify real hardware, see honest capability status, run bounded checks, review or approve an action, and distinguish a command from evidence of its outcome.

The foundation already separates devices, Bodies, capabilities, permissions, actions, and observations, and it has a working Roomba path with one-time claims and basic Try it support. This epic closes the remaining real-device, safety, setup, and evidence gaps so Moulder’s physical loop is demonstrably genuine and reusable for another device.

## Not in this epic

- A comprehensive device catalog, connector marketplace, or unattended discovery of arbitrary hardware.
- Steering the Roomba over Wi-Fi or claiming unsupported serial control.
- Giving one Mate direct access to another Mate’s Body.
- Unlocking doors or treating connectivity and acknowledgments as proof of physical success.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–2.8, 5.1–7.7, 9.5–9.11, 18.1–18.24, 19.1–19.14, and 22.3, 22.6, 22.9, 22.13–22.17.

## Stories

- Prove Moulder’s Body on the real path — planned. Run the exact-device probes, make fixture use explicit, finish the persisted HTTP path, guide Roomba Wi-Fi setup, and settle whether the 960’s USB serial path is usable. [1.8, 6.7, 17.11]
- Complete the gateway command ledger and safety proof — planned. Cover every selected action, durable result delivery, confirmed Safe Stop handling, concurrent claims, lost responses, restarts, and unavailable capabilities. [7.4, 7.5]
- Complete approvals and mobile alerting — planned. Show all action bounds and stages clearly, then notify an authorized operator with a phone-usable approval link. [7.6, 7.8]
- Classify outcomes from post-action evidence — planned. Link fresh observations to actions and report success, failure, or inconclusive without promoting transmission or acknowledgment into an outcome. [8.1, 8.2]
- Complete Check now and Try it across selected devices — planned. Add durable device checks and finish fresh-reading and bounded-action checks for the Roomba, deck camera, and selected smart light. [17.9]
- Finish character creation from the device list — planned. Draft a Mate’s proposed name and personality from its device and placement while leaving the owner in control. [17.7]
