# Implementation Plan: Setup-focused Animates MCP tools

## Overview

This plan turns on four of the six setup operations from Agent World Permissions, adds the Review Request store and the web page where a maker decides each proposal, and extends the Access Manifest with a reason for every unavailable tool. Work goes from the registry and manifest, to the database, to the two inspect tools, to the two draft tools, to the review page.

The accepted transport and authorization decisions stay as they are: stateless `POST /mcp`, JSON only, a fresh dispatch per request, and Effective Authorization at the Authorization_Linearization_Point for every request. No existing test is changed except where this story replaces the behaviour it checks, and each such test is listed in the PR with its requirement. No existing migration is edited.

## Tasks

- [x] 1. Registry, roles and manifest reason
  - [x] 1.1 Turn on four operations and fix the roles
    - In `packages/domain/src/agent-connection/index.ts`, set `inspect_world_setup`, `inspect_registry`, `draft_device_setup` and `draft_mate_onboarding` to `implemented`. Keep the other two `unavailable`.
    - Set Minimum_Role to Observer for the two inspect operations and Administrator for the two draft operations.
    - Change `assertOperationRegistryInvariant` to demand exactly those four implemented, those two unavailable, and those roles.
    - _Requirements: 1.2, 1.3_
    - Done: the four operations are `implemented` with the roles above, and `assertOperationRegistryInvariant` demands exactly that. Their `projectSafeResponse` still throws until group 3 gives each a projector.

  - [x] 1.2 Add the reason to the Access Manifest
    - Add `unavailableReason` to `PermissionGrant`. In `manifest.ts`, derive it from the registry and the owner's role from the same snapshot, with `not_built` first.
    - Make the maker view and Connection Introspection read the role the same way.
    - Show the reason in `apps/mission-control/src/AgentAccess.tsx`.
    - Update the manifest tests that assert six unavailable setup items, and list each changed test and its requirement.
    - _Requirements: 1.1, 1.4, 1.5, 1.6_
    - Done: `ManifestSource.ownerRole` is read in the same transaction. The maker view reads it from `app.membership` in `readManifestSource`; introspection uses the role the request was authorized with (`authorization.ownerRole`), because `app.agent_manifest_source()` returns no role and this group adds no migration. Only setup permissions are role-gated; read permissions keep their existing rule. Changed tests are listed in the PR.

  - [x] 1.3 Test the role rule
    - With fake runners: an Observer owner is allowed the inspect operations and denied the draft operations; an Operator owner is denied the draft operations; a demotion between two requests changes the second; the manifest shows `owner_role` after the demotion; a connection without the permission that names the tool is rejected.
    - _Requirements: 2.1, 2.2, 2.3, 2.4_
    - Done: `packages/postgres/src/agent-setup-role.test.ts` (pure decision function, no database) and one database test in `agent-access.integration.test.ts`.

- [x] 2. Database
  - [x] 2.1 Write the migration
    - Add the next free migration number (check `packages/postgres/migrations`; 042 on main now), with a `-- Down Migration` section.
    - Create `app.review_request` with the columns in design.md, a trigger that blocks changes to every column except `status`, `decided_by_user_id` and `decided_at`, and enabled and forced RLS with Administrator select and update policies only.
    - Create `app.submit_review_request(...)` as described in design.md. Grant EXECUTE to `dead_reckoning_runtime`. Grant an Agent Client no table access.
    - Create `app.agent_inspect_world()` and `app.agent_inspect_registry(search, max_rows)` with the field lists in design.md. Before writing them, compare each field with what `getWorld` shows an Observer, and raise the role in task 1.1 if the list shows more.
    - Extend the Security Event kind constraint with `review_request_decided`, and restore the old list in the Down section. Add the value to `LIFECYCLE_EVENT_KINDS`.
    - Update `packages/postgres/MIGRATIONS.md` in the same commit.
    - _Requirements: 3.1–3.6, 4.1–4.4, 7.1, 7.5–7.8, 8.10_
    - Done: `1762100000043_agent_setup_tools.sql` (042 was taken by Movement_Loops). The field lists show an Observer nothing more than `getWorld` does, so the Minimum_Role stays Observer. `agent_inspect_world` returns each Gateway's `lastSeenAt`; the API turns it into `online`. The Pending_Limit of 10 is enforced in `app.submit_review_request`. The Down section deletes `review_request_decided` events before it restores the old kind list.

  - [x] 2.2 Test the database
    - Immutability trigger, Pending_Limit, supersede in one transaction, another connection's request refused, no direct Agent Client access to the table, forced RLS across two Organizations and two Worlds.
    - Apply the migration to the test database only. Verify it on a freshly recreated test database if the owner can recreate it, and say so if not.
    - _Requirements: 7.1, 7.3–7.7, 3.6_
    - Done: `packages/postgres/src/agent-review-request.integration.test.ts`. The only existing test changed is `migrations.test.ts` (one table added to the list, the RLS table count 42 to 43), because this story adds `app.review_request`.

- [x] 3. Inspect tools
  - [x] 3.1 Add the setup tools module
    - Create `apps/api/src/mcp/setup-tools.ts` with the four tool definitions, argument checks that name the wrong argument, and a `SETUP_TOOL_OPERATION` map.
    - Add an optional `setup` object to `mcp-dispatch.ts` beside `reads`, list the tools in `tools/list` only when it is present, and route `tools/call` through the same runner. Wire it where `reads` is wired.
    - Put the untrusted-text sentence in every description that returns World or registry text.
    - Cap each text value a tool accepts or returns at the web app's length for that field, and read no World or registry text to choose a tool, a Review Request or the values applied.
    - _Requirements: 2.5, 2.6, 8.8, 9.1–9.4_
    - Done: `apps/api/src/mcp/setup-tools.ts` defines all four tools and checks all four tools' arguments, but `tools/list` and `tools/call` offer only the two inspect tools (`OFFERED_SETUP_TOOLS`); group 4 adds the draft tools to that list when it gives them a handler. `mcp-dispatch.ts` and `mcp-route.ts` take an optional `setup` object, wired in `server.ts`. The four stub projectors on the setup operations are replaced by real ones built from explicit field lists (`packages/domain/src/agent-connection/setup-projectors.ts`); `safe-projection.ts` gains a `{ text: max }` field so each text value has the web app's length limit.

  - [x] 3.2 Implement `inspect_world_setup`
    - Call `app.agent_inspect_world()` under the `inspect_world_setup` operation and return the shape in design.md.
    - _Requirements: 3.1–3.7, 10.1, 10.2_
    - Done: `AgentReadRepository.inspectWorld()` calls `app.agent_inspect_world()`. The tool turns each Gateway's `lastSeenAt` into `online` before projecting, so the time never leaves. No migration change.

  - [x] 3.3 Implement `inspect_registry`
    - Accept `search` and `limit`, call `app.agent_inspect_registry`, and return `more` when others matched.
    - _Requirements: 4.1–4.5, 10.1_
    - Done: `AgentReadRepository.inspectRegistry(search, max)` calls `app.agent_inspect_registry`. The limit is checked at 1 to 50 (default 20) before any authorization.

  - [x] 3.4 Test the inspect tools
    - Canary values in pairing codes, addresses, keys and memories never appear in either response. No data from another World or Organization. An empty World returns empty lists. Search ignores case and the limit is capped at 50. An unknown argument is refused by name.
    - _Requirements: 3.5, 3.6, 4.2–4.4, 10.2_
    - Done: `setup-tools.test.ts` (no database), `setup-tools.integration.test.ts` (database) and `setup-projectors.test.ts`, which also fails if an Implemented setup operation in the real registry keeps a stub projector.

- [x] 4. Draft tools
  - [x] 4.1 Share the validation with the web app
    - Extract `validateNewDevice` and `validateNewMate` from `PgWorldSetupRepository.addDevice` and `createMate` without changing their rules, and call them from both. The existing setup tests must pass unchanged.
    - Replace the body of `validateMateOnboardingDraft` in the domain package with the real Mate fields, and replace its tests.
    - _Requirements: 5.1, 6.1_
    - Done: `validateNewDevice` and `validateNewMate` are exported from `packages/postgres/src/world-setup-repository.ts` and called by `addDevice`, `createMate` and the draft tools; the rules are unchanged. `validateMateOnboardingDraft` was first rewritten to check the web form's fields, then deleted in group 5 so the limits live only in `validateNewMate`.

  - [x] 4.2 Implement `draft_device_setup`
    - Validate, resolve model, parts and Gateway in the authorizing transaction, build the values, call `app.submit_review_request`, and return the identifier, revision, status and message.
    - Reject unknown models, unknown fields, and a Gateway outside the World with the generic message.
    - _Requirements: 5.1–5.6, 7.1–7.5, 7.8_
    - Done: `draft_device_setup` in `apps/api/src/mcp/setup-tools.ts`. An Agent Client has no table access, so the model, parts and Gateway are resolved by a new function, `app.agent_draft_lookup`, in migration 044. Input text over a limit is rejected; only output text is truncated.

  - [x] 4.3 Implement `draft_mate_onboarding`
    - Validate, check the device is in the World and free, build the values, and call the same function.
    - Accept no field that names an existing Mate.
    - Make the response say that the new Mate can be renamed or detached later, and offer no removal.
    - _Requirements: 6.1–6.7, 7.1–7.5, 7.8_
    - Done: `draft_mate_onboarding` in the same file; a device that is in the World and free becomes the proposal's one affected target. The response says the new Mate can be renamed or detached later and mentions no removal. Both draft tools are now in `OFFERED_SETUP_TOOLS`.

  - [x] 4.4 Test the draft tools
    - Exactly one Review Request per call and no change to the World. Supersede marks the earlier one and bumps the revision. A request that names another connection's, another operation's or a decided request is refused. The eleventh open request is refused. A secret-looking extra field is refused. No Mate memory or Body changes. The `draft_mate_onboarding` response says a new Mate can be renamed or detached later and offers no removal. A draft from a revoked or expired connection is rejected, and stores no Review Request.
    - _Requirements: 5.1–5.6, 6.1–6.7, 7.3–7.5, 11.6_
    - Done: `apps/api/src/mcp/draft-tools.integration.test.ts` (database), the draft tests in `setup-tools.test.ts`, and `packages/postgres/src/world-setup-validation.test.ts`.

- [x] 5. Review and apply
  - [x] 5.1 Add the review service and routes
    - Create `apps/api/src/agent-review.ts` and register `GET /api/worlds/:environmentId/review-requests` and `POST .../review-requests/:id/decision` in `app.ts`.
    - Approve with `evaluateApproval`, apply through `addDevice` or `createMate` under `tenant_admin`, and set `approved`, the deciding user and time, plus the Security Event, in one transaction. Roll back and return the setup message on failure. Decline sets `declined`. Repeat decisions return 409.
    - Read the connection state in the approval transaction. If it is revoked or expired, apply nothing and return 409 with `connection revoked` or `connection expired`. Return `connectionState` with each listed request.
    - Allow only an authenticated Administrator. Never accept an Agent Client credential on these routes.
    - Notes from the group 2 review (no code in group 2):
      - Add an insert policy on `app.agent_security_event` for the `review_request_decided` event, written while the Administrator is under `tenant_admin`. The existing policy allows only `agent_connection_manage`.
      - The review list needs the connection state (Requirement 11). Check that an Administrator can read `app.agent_connection` under the operation the review routes use. If not, add a small read function.
      - At approval, recompute the digest from the stored values and compare it with the stored digest. The database only checks that a digest has 64 hex characters.
    - _Requirements: 8.2–8.7, 8.9, 8.10, 11.1–11.3, 11.5–11.7_
    - Done: `apps/api/src/agent-review.ts` (`AgentReviewManagement`) and the two routes in `app.ts`, wired in `server.ts`. Migration 045 adds the `review_request_decided` insert policy (only for `tenant_admin`) and `app.review_request_connection_lock`, which locks the connection `FOR UPDATE` (before the request, as `submit_review_request` does) so a revocation waits for the decision and two decisions cannot share an event sequence. An Administrator already reads `app.agent_connection` under any operation, so the list needs no read function. Approval recomputes the digest with `reviewRequestDigest` and compares it with the stored one and the one the page sent. `validateMateOnboardingDraft` is deleted, so the limits live only in `validateNewMate`.

  - [x] 5.2 Add the review panel
    - Create `apps/mission-control/src/AgentProposals.tsx` and show it to Administrators in `OwnedWorld` beside `AgentAccess`, with the open count. Read the host component props from source first.
    - Show agent name, a plain sentence, current and proposed values, Approve and Decline, and the failure or "request changed" message. Render every agent-written value (agent name, names, summaries, traits, placements, messages) as plain text: React text nodes only, no `dangerouslySetInnerHTML`, markdown, link or image. Show "Connection revoked" or "Connection expired" and hide Approve for such requests, keeping Decline. Say that a Mate can be renamed or detached later but not removed.
    - _Requirements: 8.1, 8.2, 8.5, 8.6, 9.1, 9.5, 11.4, 11.5_
    - Done: `AgentProposals.tsx`, shown above `AgentAccess` on the Agent access tab, with the open count in its heading.

  - [x] 5.3 Test review and apply
    - A matching binding applies and records. A changed digest or revision applies nothing. A failing apply leaves the request awaiting and the World unchanged. A repeat decision is refused. An Observer and an Operator cannot list or decide. An Agent Client credential on the routes is rejected. After approving a device, a Mate draft naming it passes. A revoked or expired connection's request cannot be approved and nothing is written; it can be declined; the list shows its state. A page test renders an agent name and summary containing markup and a link, and finds them as literal text.
    - _Requirements: 8.3–8.9, 9.5, 10.3, 11.1–11.7_
    - Done: `apps/api/src/agent-review.integration.test.ts` (database) and `apps/mission-control/src/AgentProposals.test.tsx`.

- [x] 6. Check and close out
  - [x] 6.1 Run the project checks
    - Load `~/dead-reckoning-test.env` and forward `POSTGRES_TEST_DATABASE_URL` in the test command. Run `npm run build`, `npm run lint` and `npm test`. Report the full test count and confirm the database tests ran, not skipped.
    - _Requirements: all_
    - Done: on a freshly recreated test database, migrations 1 to 45 applied from scratch, the Down sections of 045, 044 and 043 ran in that order, and the Up sections ran again. `npm run build` and `npm run lint` were clean; `npm test` ran 119 files, 1108 tests passed, none skipped, with the database tests running.

  - [x] 6.2 Update the records
    - Set this story's line in `docs/epics/animates-mcp.md` to done, and list every changed existing test with its requirement in the PR.
    - _Requirements: Replaced requirements_
    - Done: the epic line is done, the agent-world-permissions row for 4.8 is correct, `design.md` names all three migrations, and the PR lists the changed tests.

- [x] 7. Manage a connection (added 24 November 2026)
  - [x] 7.1 Database
    - Migration `1762100000082_manage_agent_keys.sql` with a Down section, and its line in `packages/postgres/MIGRATIONS.md`.
    - _Requirements: 12.2, 13.4, 13.6, 14.3, 14.6_
  - [x] 7.2 Service and routes
    - `changePermissions`, `changeExpiry` and `remove` on `AgentConnectionService`; `listConnectionIds` leaves out removed connections; the three routes and `canDelete`.
    - _Requirements: 12.2–12.8, 13.2–13.7, 14.3–14.7_
  - [x] 7.3 Web page
    - Edit permissions, Change expiry and Delete on the connection card; names for the new history events.
    - _Requirements: 12.1, 13.1, 14.1, 14.2, 14.5_
  - [x] 7.4 Tests
    - `apps/api/src/agent-access.integration.test.ts` (database): a permission change with one event that the agent's next request sees, an empty or unknown set refused; an expiry move with the same credential still working, out-of-range and past-30-days times refused; Delete refused while active, then allowed after revoke, idempotent, gone from the list with its record and events kept; a lapsed connection finalized then deleted. `apps/mission-control/src/AgentAccess.test.tsx`: which controls show for active, inactive, manageable and not.
    - _Requirements: 12–14_
