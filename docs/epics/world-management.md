# World Management

Status: proposed

## The epic

World Management is for makers who want each collection of devices, sources, Mates, and stories to feel like one coherent place. An owner can use one consistent World page, add external information sources, create a contrasting second World, and reach the hosted platform at animates.world.

The foundation already supports sign-in, self-service World creation, owner setup, skins, the registry, and separate World data under RLS. This epic turns those pieces into a finished multi-World experience and prepares the Yamanakako cottage as the honest public Dead Reckoning World.

## Not in this epic

- Invitations, organization administration, billing, or a marketplace.
- Live emergency-alert services or external write actions.
- Code specific to Cottage Guardian or a separate Mission Control application.
- Publishing private cottage test data without an explicit launch decision.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–1.8, 8.5–9.12, 11.1–11.6, 16.1–16.14, 19.1–20.7, and 22.1–22.17.

## Stories

- [One page for every World](../../.kiro/specs/one-page-for-every-world/) — done. Merge the current showcase, public, and owner routes into `/worlds/:id` with the Channel, Mates, devices, episodes, approvals, and setup in one place. [17.6]
- [Remove the old Mission Control page](../../.kiro/specs/remove-the-old-mission-control-page/) — done. Delete `apps/mission-control/src/App.tsx` and `App.test.tsx`, and the `GET /api/mission-control` route in `apps/api/src/app.ts` with its tests in `apps/api/src/app.test.ts`; keep `POST /api/observations`. [17.6]
- External Sources in the registry and Worlds — planned. Prove one clearly labeled historical external event and let owners add HTTP or MCP source types without a generic plugin framework. [12.1, 17.8]
- Cottage Guardian as a second World — planned. Configure the practical World with its own source, plain-spoken Mate, and Scenario, fixing only platform gaps that prevent it from working. [12.6]
- Serve Animates at its domain — planned. Connect animates.world to the hosted service with DNS and a certificate. [16.4]
- Prepare the cottage World for launch — planned. Remove home-test evidence and continuity, restore the seeded starting point, and decide how real pictures and descriptions of people are exposed. [17.12]
- Know when a World stops working, and why — planned, for the hackathon. Next to the spend alarm, the World warns editors when its devices keep sending but no Mate has perceived anything for a while, when work fails for good, or when the server's database is behind the code it is running. A quiet World whose Mates are perceiving and choosing not to speak raises no warning. Each Gateway also sends a short summary of how each of its devices is doing: how often its event connection drops and comes back, when each kind of detection was last reported, pictures that didn't come, and Observations it couldn't send. Warnings and summaries show on the World, the Gateway and the device, say what was dropped and since when, last as long as the problem does, and stop nothing. A connected agent with a diagnostics permission can read them through the Animates MCP, along with a Gateway's last log lines with every secret removed, and can compare what a device reports now with what it described at setup. Anything the agent would change goes to the owner as a proposal through the setup tools that already exist. When a Gateway is out of date it tells the owner the update command, as the device card does. Together these let the owner, or an agent they connect, work out what went wrong without access to the computer at home. Builds on Devices describe themselves at setup. [new]
