# Keeping Worlds Private

Status: proposed

## The epic

Keeping Worlds Private is for makers who expect household data, media, credentials, and device details to stay inside the World they authorized. Tenant boundaries hold across every implemented record and projection, evidence media remains private, and a restart restores durable work without repeating an uncertain physical command.

The foundation already has forced PostgreSQL RLS, scoped runtime principals, contextual transactions, private S3 storage, and focused isolation tests. This epic closes the remaining references and projections, extends tests to the newer tables, verifies the deployed service, and adds broader hardening only after the core checks pass.

## Not in this epic

- Invitations, enterprise identity administration, or organization-wide agent access.
- Public media policy for the cottage, which belongs to World launch management.
- New product features disguised as security work.
- Treating optional broad test coverage as a substitute for the focused isolation and restart checks.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 1.1–1.4, 10.1–10.8, 16.1–18.24, and 19.1–19.8.

## Stories

- Close database and media privacy constraints — planned. Link media to observations, guard immutable facts, finish same-scope references, and complete pending-to-final private S3 transfer with explicit unavailable states. [10.1, 10.3]
- Complete tenancy and redaction coverage — planned. Extend the RLS matrix to every implemented tenant table and centralize safe projections for actions, cases, logs, model requests, and exports. [10.2, 10.4]
- Verify deployed recovery and private media — planned. Add the remaining deployment checks and budget alert, replace the web service during a browserless run, and prove state restores without repeating uncertain commands. [11.3, 11.4]
- Add optional broad release hardening — planned. Expand continuity, persistence, accessibility, adapter, clean-checkout, secret-scan, and submission-validator coverage after the focused gates pass. [13.1, 13.2, 13.3]
