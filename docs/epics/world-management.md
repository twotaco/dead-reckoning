# World Management

Status: proposed

## The epic

World Management is for makers who want each collection of devices, sources, Mates, and stories to feel like one coherent place. An owner can use one consistent World page at animates.world, add external information sources, create a contrasting second World, and see when a World stops working and why. Until judging ends, new Worlds are created by invitation, so the hosted service stays within what it can carry while its code can't change.

The foundation already supports sign-in, self-service World creation, owner setup, skins, the registry, and separate World data under RLS. One page for every World and animates.world are done. This epic turns the rest into a finished multi-World experience and prepares the Yamanakako cottage as the honest public Dead Reckoning World that judges will see.

## Not in this epic

- Inviting people into someone else's World, organization administration, billing, or a marketplace. Invitations to create a World are in this epic.
- Live emergency-alert services or external write actions.
- Code specific to Cottage Guardian or a separate Mission Control application.
- Publishing private cottage test data without an explicit launch decision.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–1.8, 8.5–9.12, 11.1–11.6, 16.1–16.14, 19.1–20.7, and 22.1–22.17.

## Stories

- [One page for every World](../../.kiro/specs/one-page-for-every-world/) — done. Merge the current showcase, public, and owner routes into `/worlds/:id` with the Channel, Mates, devices, episodes, approvals, and setup in one place. [17.6]
- [Remove the old Mission Control page](../../.kiro/specs/remove-the-old-mission-control-page/) — done. Delete `apps/mission-control/src/App.tsx` and `App.test.tsx`, and the `GET /api/mission-control` route in `apps/api/src/app.ts` with its tests in `apps/api/src/app.test.ts`; keep `POST /api/observations`. [17.6]
- External Sources in the registry and Worlds — unplanned. Prove one clearly labeled historical external event and let owners add HTTP or MCP source types without a generic plugin framework. Nothing is built yet. Cottage Guardian needs it, because its input is an external event. [12.1, 17.8]
- Cottage Guardian as a second World — unplanned. Configure the practical World with its own source, plain-spoken Mate, and Scenario, fixing only platform gaps that prevent it from working. Built after External Sources, which it needs. The hackathon shows reuse with a new device joining the crew instead: the Tapo bulb in Devices and Bodies. [12.6]
- Serve Animates at its domain — done. animates.world reaches the hosted service with DNS in Route 53, a certificate and the service's load balancer, set up on 18 November 2026 as operations work with no spec; `infra/aws/DOMAIN.md` records how. [16.4]
- Prepare the cottage World for launch — planned, for the hackathon. Pictures Mates show in the cottage's Channel are still served publicly, and the Channel and timeline still hold test runs, test photos of people at home and the Mates' guesses about them. Before judges see the World: delete the test pictures and their media records, clear the test Channel, timeline, Observations, Action Records and unapproved episodes, reset the Mates' continuity to their seeded profiles, and decide how real pictures and descriptions of people are shown. This comes before the Hackathon Submission epic's "Run the complete demonstration and build real history", so the real history starts from a clean World. [17.12]
- Know when a World stops working, and why — planned, for the hackathon. Next to the spend alarm, the World warns editors when its devices keep sending but no Mate has perceived anything for a while, when work fails for good, or when the server's database is behind the code it is running. A quiet World whose Mates are perceiving and choosing not to speak raises no warning. Each Gateway also sends a short summary of how each of its devices is doing: how often its event connection drops and comes back, when each kind of detection was last reported, pictures that didn't come, and Observations it couldn't send. Warnings and summaries show on the World, the Gateway and the device, say what was dropped and since when, last as long as the problem does, and stop nothing. A connected agent with a diagnostics permission can read them through the Animates MCP, along with a Gateway's last log lines with every secret removed,. Anything the agent would change goes to the owner as a proposal through the setup tools that already exist. When a Gateway is out of date it tells the owner the update command, as the device card does. Together these let the owner, or an agent they connect, work out what went wrong without access to the computer at home. Comparing what a device reports now with what it described at setup comes later, with Devices describe themselves at setup in Devices and Bodies. [new]
- Invite-only World creation until judging ends — planned, for the hackathon. Anyone can still sign in and watch public Worlds, but creating a World needs an invitation. Everyone else can join a waiting list with their email. The operator sees the waiting list with Approve and Decline, and can make an invitation link to send to someone directly, such as a judge, whose link goes in the private Devpost instructions beside the read-only Observer access. Opening World creation to everyone is a setting the operator changes in the web app, not a code change, so it can be opened after judging without a deploy. An invitation is used once, can expire, and can be withdrawn before it is used. Worlds that already exist keep working. [new]
