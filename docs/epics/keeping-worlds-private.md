# Keeping Worlds Private

Status: proposed

## The epic

Keeping Worlds Private is for makers who expect household data, media, credentials, and device details to stay inside the World they authorized. Tenant boundaries hold across every implemented record and projection, evidence media remains private, and a restart restores durable work without repeating an uncertain physical command.

The foundation already has forced PostgreSQL RLS, scoped runtime principals, contextual transactions, private S3 storage, and focused isolation tests. Later stories added their own guards: agent connections and the MCP have isolation and denial tests, the MCP hands out pictures only as short-lived signed links, and Safe return home, closing an unreported action as inconclusive, and Tuya's claim rules keep a restart from repeating an uncertain physical command. During judging no new accounts are made (World Management's early-access list), so only the owner's accounts and the judges' account are on the hosted service. Proving that every World's data stays separate is built if there is time before judging, and must be done before sign-up opens to everyone. The AWS budget alert comes first, so the hosted bill can't run away unnoticed while the code can't change. Closing the remaining references and projections, one place for redaction, a deployed restart check, and broader hardening come after.

## Not in this epic

- Invitations, enterprise identity administration, or organization-wide agent access.
- Public media policy for the cottage, which belongs to World launch management.
- New product features disguised as security work.
- Treating optional broad test coverage as a substitute for the focused isolation and restart checks.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–1.4, 10.1–10.8, 16.1–18.24, and 19.1–19.8.

## Stories

- [Prove every World's data stays separate](../../.kiro/specs/prove-every-world-s-data-stays-separate/) — planned. Not needed for the submission: with the early-access list, only the owner's accounts and the judges' account are on the service. Built if there is time before judging. Extend the existing cross-World isolation test from the 20 or so tables it covers today to every table that holds a World's or an Organization's data, including media, episodes, the Channel, Mate thoughts, Gateways, device actions, movement, agent connections and diagnostics. For each one, prove that reads, writes, ownership changes, deletes and references across Worlds fail for every kind of runtime principal: a signed-in person, a board or Gateway, and an agent connection. A new table without this coverage fails the test. [10.2]
- AWS budget alert — planned, for the hackathon. An AWS budget on resources tagged `Project=animates` emails the owner when the month's cost passes a threshold the owner sets, so the hosted service can stay open for judging without a runaway bill going unnoticed. It is set up by the existing AWS setup scripts. The model spend alarm already covers model use inside a World; this covers the whole AWS bill. [11.3]
- One place for redaction — unplanned. Build one set of safe projections for Device Models, Mates, Providers, Observations, Action Records, Case Histories, logs, model requests, the web app, MCP tools and exports, so credentials, private addresses, installation details, secret references, object keys and signed links are removed in one place instead of in each file. Canary checks prove none of them leaks. [10.4]
- Close database and media privacy constraints — unplanned. Link each media object to its Observation, guard facts so they can't be changed after they're written, finish same-World references, and upload media as pending and then confirmed, so a failed upload shows as unavailable. Camera detections with clips in Devices and Bodies needs the same link from a clip to its Observation, so the two are built together. [10.1, 10.3]
- Check the deployed service survives a restart — unplanned. On the hosted service, replace the web service in the middle of a run with no browser open, and prove that checkpoints, Mates, continuity, Memory Decisions and Case History come back from the database, and that the media flow still works. Not repeating an uncertain physical command is already covered by Safe return home, closing unreported actions as inconclusive, and Tuya's claim rules, so this story only confirms it on the deployed service. [11.3, 11.4]
- Add optional broad release hardening — unplanned. Expand continuity, persistence, accessibility, adapter, clean-checkout, secret-scan, and submission-validator coverage. Today the cloud build builds the image without running tests, and there is no secret scan. The Hackathon Submission epic's Release Gate already reviews all the tests before submission. [13.1, 13.2, 13.3]
