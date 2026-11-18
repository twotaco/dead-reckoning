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
- [Remove the old Mission Control page](../../.kiro/specs/remove-the-old-mission-control-page/) — in progress. Delete `apps/mission-control/src/App.tsx` and `App.test.tsx`, and the `GET /api/mission-control` route in `apps/api/src/app.ts` with its tests in `apps/api/src/app.test.ts`; keep `POST /api/observations`. [17.6]
- External Sources in the registry and Worlds — planned. Prove one clearly labeled historical external event and let owners add HTTP or MCP source types without a generic plugin framework. [12.1, 17.8]
- Cottage Guardian as a second World — planned. Configure the practical World with its own source, plain-spoken Mate, and Scenario, fixing only platform gaps that prevent it from working. [12.6]
- Serve Animates at its domain — planned. Connect animates.world to the hosted service with DNS and a certificate. [16.4]
- Prepare the cottage World for launch — planned. Remove home-test evidence and continuity, restore the seeded starting point, and decide how real pictures and descriptions of people are exposed. [17.12]
