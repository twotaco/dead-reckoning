# Design Document: Setup-focused Animates MCP tools

## Overview

This story adds four tools to the existing stateless `POST /mcp` endpoint and the web page where a maker decides what an agent proposes. It adds no principal, credential type or transport. Every tool call runs through the same `AgentTenantTransactionRunner`, so authority is decided at the Authorization_Linearization_Point exactly as for the read tools from Read and watch a running World.

| Tool | Permission and operation | Minimum role | Effect |
|---|---|---|---|
| `inspect_world_setup` | `inspect_world_setup` | Observer | Reads the World's setup. |
| `inspect_registry` | `inspect_registry` | Observer | Reads the shared registry. |
| `draft_device_setup` | `draft_device_setup` | Administrator | Stores one Review Request. |
| `draft_mate_onboarding` | `draft_mate_onboarding` | Administrator | Stores one Review Request. |

`draft_device_model` and `request_device_check` stay Unavailable, with the reason `not_built`.

The maker decides each Review Request on a new panel in the World page. Approving it calls the existing `PgWorldSetupRepository.addDevice` or `createMate` under the Administrator's own `tenant_admin` context, so approval can do nothing the web form could not.

### Preserved boundaries

- Supabase PostgreSQL stays authoritative. Forced RLS and transaction-local context stay the tenant boundary.
- One request, one operation, one World. Nothing is kept between requests.
- Agent Client policies use `app.context_uuid('app.organization_id')` and `app.context_has_environment(environment_id)`. They do not use `app.principal_has_environment_scope`, which is false for an agent connection.
- No existing RLS policy is weakened or replaced. No existing migration is edited.
- No MCP tool decides or applies a Review Request.

## Architecture

### What exists already

- `packages/domain/src/agent-connection/index.ts`: the permission catalog, `OPERATION_REGISTRY` (six setup operations, all `unavailable`, with `minimumOwnerRole`), `READ_OPERATION_REGISTRY`, and `assertOperationRegistryInvariant`.
- `packages/domain/src/agent-connection/review-request.ts`: `ReviewRequestRecord`, `ApprovalBinding`, `canonicalJson`, `evaluateApproval`, `planResubmission`, the `AgentReviewRequestPort` interface, and `validateMateOnboardingDraft`. Nothing called them when this was written; `validateMateOnboardingDraft` was later deleted, and `validateNewMate` holds the Mate limits.
- `packages/domain/src/agent-connection/manifest.ts`: builds the Access Manifest from a snapshot and an availability lookup.
- `packages/postgres/src/agent-tenant-transaction-runner.ts`: already compares the owner's role with `minimumOwnerRole` for every operation (lines near 243 to 267). The role rule needs no new check there.
- `apps/api/src/mcp/mcp-dispatch.ts` and `read-tools.ts`: the dispatcher, with an optional `reads` object and `READ_TOOLS`. The setup tools follow the same shape.
- `apps/api/src/user-worlds.ts`: `setup()` (Administrator only, `tenant_admin`), `getWorld`, `proposeModel`. `apps/api/src/app.ts` routes `POST /api/worlds/:id/devices` and `POST /api/worlds/:id/mates`.
- `packages/postgres/src/world-setup-repository.ts`: `addDevice`, `createMate`, with the web app's validation.
- `catalog.device_model` and its capability rows, `app.installed_device`, `app.provider`, `app.provider_capability`, `app.mate`, `app.gateway`, `app.gateway_status_event`.

## Components and Interfaces

### Access Manifest reason

`PermissionGrant` gains `unavailableReason?: "not_built" | "owner_role"`, present only when `availability` is `unavailable`. Two ways to be unavailable can be true at once. `not_built` wins, because the owner's role cannot help.

`manifest.ts` builds each permission's availability from the registry plus the owner's role. The snapshot the manifest already reads includes the owner's role through the runner's `owner_role` column. The maker web view reads the role from the same function that builds the manifest, so the two always agree. `AgentAccess.tsx` shows the reason next to an Unavailable item as "Not built yet" or "Your role can't do this".

The existing manifest tests that assert six unavailable setup items change only where this story replaces the behaviour (requirement 1). Every changed test is listed in the PR with the requirement that replaces it.

### MCP Tools

A new file `apps/api/src/mcp/setup-tools.ts` mirrors `read-tools.ts`: tool definitions with `inputSchema` and `additionalProperties: false`, argument checking that returns the offending argument name, a `SETUP_TOOL_OPERATION` map from tool to operation, and a `run` that calls the runner under that operation. `mcp-dispatch.ts` takes an optional `setup` object next to `reads`, lists the setup tools in `tools/list` when it is present, and routes `tools/call` for those names through the same runner. Authorization still happens in the runner before any handler runs.

Tools carry `annotations`. The inspect tools are `readOnlyHint: true`. The draft tools are `readOnlyHint: false`, `destructiveHint: false`, `idempotentHint: false`, `openWorldHint: false`.

Every description includes the untrusted-text sentence used by the read tools, adapted to the tool.

#### `inspect_world_setup`

No arguments. Returns:

```
{
  world: { id, name, description, timeZone },
  devices: [{ id, alias, model, parts: [slug], placement, paused, gatewayId, mateId,
              capabilities: [{ name, kind, status }] }],
  mates: [{ id, name, identitySummary, traits: [string], deviceId }],
  gateways: [{ id, name, online }]
}
```

The field list is the whole allowlist. Left out on purpose: pairing codes and digests, board identity and tokens, RTSP and other addresses, Tuya and other provider keys, secret references, signed links, Mate memories and beliefs, and every Security Event. `online` uses the Gateway_Online_Threshold the read tools already use.

#### `inspect_registry`

Arguments: `search` (string, up to 80 characters, optional) and `limit` (integer 1 to 50, default 20). Returns up to `limit` models and `more: true` when others matched.

```
{ models: [{ slug, manufacturer, model, category, connection, origin, proven,
             capabilities: [{ name, kind, summary }] }], more }
```

`proven` is true when a real installed device of the model has a passed capability check. It is computed in the function and exposes no other World's data.

#### `draft_device_setup`

Arguments: `model` (registry slug, required), `alias` (required), `parts` (array of slugs, optional), `placement` (optional), `gatewayId` (uuid, optional), `replacesReviewRequestId` (uuid, optional). The tool:

1. Checks the argument shape and length caps used by `deviceInput` and the repository.
2. Resolves the model, parts and Gateway inside the authorizing transaction, using the same lookups the repository uses. An unknown model gives the "add it to the registry first" message. A Gateway outside the World gives the same generic message as a missing one.
3. Builds `proposed_values` from the validated fields and `current_values` as `{}`. `affected_targets` is `[]`.
4. Calls `app.submit_review_request`.
5. Returns `{ reviewRequestId, revision, status: "awaiting_decision", message }`, where the message says nothing changes until the maker approves it in Animates and that the maker connects the device's board there.

It validates by calling a shared pure function, `validateNewDevice`, that this story extracts from `PgWorldSetupRepository.addDevice` so the web app and the tool run the same rules. The extraction moves checks without changing them.

#### `draft_mate_onboarding`

Arguments: `name`, `identitySummary`, `traits` (array), `deviceId` (optional), `replacesReviewRequestId` (optional). It runs `validateNewMate`, extracted the same way from `createMate`. If `deviceId` is given, the function checks inside the transaction that the device is in the World and that no Mate holds it. `validateMateOnboardingDraft` in the domain package expected fields that do not match the web app's Mate fields and nothing called it, so it is deleted rather than kept as a second copy of the limits.

### Reviewing and applying

New service `apps/api/src/agent-review.ts`, with routes in `app.ts` next to the other World routes:

- `GET /api/worlds/:environmentId/review-requests` returns the `awaiting_decision` rows with connection name. Administrator only.
- `POST /api/worlds/:environmentId/review-requests/:id/decision` with `{ decision: "approve" | "decline", revision, digest }`.

Approval in one transaction under `tenant_admin`:

1. Lock the row. Run `evaluateApproval` with the stored record and the binding the page sent. A mismatch returns 409 "This request changed. Look again." and applies nothing.
2. Check again that the targets still match (for a Mate draft, that the device is still free).
3. Call `addDevice` or `createMate` on the repository with the stored proposed values.
4. Set `status = 'approved'`, `decided_by_user_id`, `decided_at`, and append the Security Event.

If step 3 throws a `WorldSetupError`, the transaction rolls back and the route returns its message. The page shows it in the panel.

Decline sets `declined` and appends the Security Event. A repeat decision on a decided row returns 409 and changes nothing.

#### Revoked and expired connections

Approval joins `app.agent_connection` and locks that row with the Review Request in step 1. It reads the state the way the runner does, including `now >= expires_at` as Expired. If the connection is not Active, approval stops before step 3 and returns 409 with the reason `connection revoked` or `connection expired`. Nothing is written. Decline still works.

The list route returns each row with `connectionState` (`active`, `revoked`, `expired`), computed at read time from the connection row, so a revocation shows at once and no Review Request row is rewritten. The page shows the label "Connection revoked" or "Connection expired" and hides Approve for those rows. The database does not rely on the page: the approval check above is the rule.

#### Web page

`apps/mission-control/src/AgentProposals.tsx`, shown by `OwnedWorld` to Administrators next to `AgentAccess`. Each card shows the agent name, what it proposes in words ("Add device: Tapo C520WS, called Deck cam, on Gateway Garage"), the current values and proposed values side by side, and Approve and Decline. Every agent-written value, including the agent name, names, identity summaries, traits, placements and messages, is rendered as plain text through React text nodes, with no `dangerouslySetInnerHTML`, markdown renderer, link or image. The card for a Mate says it can be renamed, detached or removed later. A request whose connection is revoked or expired shows its label and no Approve button. Read the host component props from source before use. A badge on the World page shows the open count.

### Managing a connection (Requirements 12 to 14, added 24 November 2026)

Three methods on `AgentConnectionService`, each in one tenant transaction as an Administrator under `agent_connection_manage`, holding the connection's row lock from `lockConnection`, as revocation does:

- `changePermissions`: validates the set with `validatePermissions`, deletes the connection's permission rows and inserts the new ones, bumps `lifecycle_version`, and appends `permissions_changed`. The agent runner reads the permission rows in its own locked snapshot, so the next request sees the new set and nothing else changes.
- `changeExpiry`: checks the new time is from 1 minute from now to 30 days after the current credential's `issued_at` (the credential table's own `lifetime_check`), then sets `expires_at` on the connection and on the one credential row that is not invalidated, bumps `lifecycle_version`, and appends `credential_expiry_changed`. The secret and its digest don't change. To go past 30 days the maker rotates.
- `remove`: finalizes a lapsed connection as Expired, refuses an Active one (`still_active`, 409), sets `removed_at` once, and appends `connection_removed`. A second call changes nothing.

`changePermissions` and `changeExpiry` share `changeActive`, which refuses a Revoked or Expired connection (409) and finalizes a lapsed one, returning the outcome instead of throwing so the finalize commits. Saving the value a connection already has records nothing.

`listConnectionIds` leaves out rows with `removed_at`, so the maker list drops them; every other read is unchanged, so a Review Request from a removed connection still shows its agent name and `Connection revoked` or `Connection expired`.

Routes: `POST /api/worlds/:id/agent-connections/:connectionId/permissions` `{ permissions }`, `POST …/:connectionId/expiry` `{ credentialExpiresAt }`, and `DELETE …/:connectionId`. Each returns the connection as it now stands, or `{ removed: true }`. Each connection in the list carries `canDelete`: the viewer is an Administrator and the connection is not Active.

On the page, an Active connection someone can manage shows Edit permissions (the same checkbox list as setup, as `PermissionChoices`), Change expiry (a `datetime-local` holding the current expiry), Rotate credential and Revoke. An inactive one shows Delete, with a confirmation that its security history is kept. The security history names the new events: "Permissions changed", "Expiry changed", "Deleted from the list", and "Proposal decided" for `review_request_decided`.

## Data Models

The first migration takes the next free number at build time (`1762100000043_agent_setup_tools.sql`; 042 was taken by Movement_Loops), with a `-- Down Migration` section. Two later groups each added one more, for what their tools needed: `1762100000044_agent_draft_lookup.sql` and `1762100000045_agent_review_decisions.sql`. Managing a connection added `1762100000082_manage_agent_keys.sql`: `app.agent_connection.removed_at` (only on a connection that is not Active, by a CHECK), the three event kinds below, DELETE on `app.agent_connection_permission` for an Administrator under `agent_connection_manage`, and a credential guard that lets `expires_at` change on the current credential only. `packages/postgres/MIGRATIONS.md` is updated in the same commit as each.

### New table: `app.review_request`

| Column | Notes |
|---|---|
| `id` uuid primary key | |
| `organization_id`, `environment_id` | Same ownership columns as other World tables. |
| `connection_id` | References `app.agent_connection`. |
| `originating_operation` text | CHECK in `draft_device_setup`, `draft_mate_onboarding`. |
| `affected_targets` jsonb | Array of `{ kind, id }`; empty for a new item. |
| `current_values`, `proposed_values` jsonb | Built from field lists; objects only. |
| `revision` integer | 1 for a first proposal. |
| `supersedes_id` uuid null | The earlier revision. |
| `digest` text | SHA-256 of `canonicalJson` over operation, targets, current and proposed values. |
| `status` text | `awaiting_decision`, `superseded`, `approved`, `declined`. |
| `created_at` timestamptz | |
| `decided_by_user_id`, `decided_at` | Null until decided. |

Only `status`, `decided_by_user_id` and `decided_at` ever change. A trigger rejects an UPDATE that touches any other column.

RLS is enabled and forced.

- An Interactive User policy lets an Administrator of the Organization select rows for their World, and update the three mutable columns, under the `tenant_admin` and `tenant_read` operations.
- Agent Clients get no direct grant. They write only through the function below.

### New function: `app.submit_review_request(...)`

`SECURITY DEFINER`, `SET search_path = pg_catalog, app`. `dead_reckoning_runtime` gets EXECUTE on it and nothing else. The function:

1. Requires `app.current_principal_type() = 'agent_client'` and an operation of `draft_device_setup` or `draft_mate_onboarding`.
2. Derives Organization, World and connection from the transaction context, not from arguments, and checks the connection is active in that World.
3. Counts the connection's `awaiting_decision` rows and refuses at Pending_Limit, unless the call supersedes one of them.
4. When `supersedes_id` is given, locks that row, requires the same connection, operation and status `awaiting_decision`, marks it `superseded`, and inserts the new row with `revision + 1`, all in one transaction.
5. Inserts the row and returns `id`, `revision`, `status`.

It is the only way an Agent Client can write a Review Request. It never reads a row back to the caller beyond that return value.

### Security event kind

The connection Security Event table has a CHECK on `event_kind`. The migration adds `review_request_decided` (outcome `approved` or `declined`, no values), dropping and re-adding the constraint with the old values plus the new one, and restoring the old list in the Down section. `LIFECYCLE_EVENT_KINDS` in the domain package gains the same value. Migration 082 adds `permissions_changed`, `credential_expiry_changed` and `connection_removed` the same way. None of the three bears state, so restoring a connection's state from its history is unchanged.

### Read functions for the two inspect tools

- `app.agent_inspect_world()`: `SECURITY DEFINER`, `STABLE`. Requires an agent principal with operation `inspect_world_setup`, one World, an active connection. Returns the Setup Safe Projection described below, built from `app.environment`, `app.installed_device` with `app.provider` and its parts and capabilities, `app.mate`, and `app.gateway`. It selects only the listed columns.
- `app.agent_inspect_registry(search text, max_rows integer)`: same guards, operation `inspect_registry`. Reads `catalog.device_model` and its capabilities. Returns no column naming a proposer.

Both follow the shape of `app.agent_read_scope` in migration 039. The runtime role gets EXECUTE on them only.

### Operation registry

`OPERATION_REGISTRY` flips four entries to `implemented`. `draft_device_model` and `request_device_check` stay `unavailable`. `assertOperationRegistryInvariant` currently demands all six be unavailable. It changes to demand exactly the four implemented and the two unavailable, and to demand that each setup operation's `minimumOwnerRole` equals the table above.

## Correctness Properties

### Property 1: Nothing changes without a matching approval by an Administrator

For any Review Request, the World changes only when an Administrator approves it through the web app, every bound field matches the stored request, its status is `awaiting_decision`, and its connection is active at the time of the decision; otherwise nothing is applied.

**Validates: Requirements 8.3, 8.6, 8.9, 11.2.**

Not yet a property-based test; checked by `apps/api/src/agent-review.integration.test.ts` ("applies nothing when the digest or revision is not the one stored, or is repeated", "refuses an Observer, an Operator and an Agent Client credential on both routes", "cannot approve a revoked connection's request, but can decline it, and the list shows the state", "cannot approve an expired connection's request").

### Property 2: A Setup_Tool returns nothing from another World or Organization

For any Agent Connection and any Setup_Tool call, the response holds data only from the connection's own World and Organization, and a target named outside the World is refused without saying whether it exists.

**Validates: Requirements 3.6, 5.4, 6.3.**

Not yet a property-based test; checked by `apps/api/src/mcp/setup-tools.integration.test.ts` ("shows this World's setup from the field list, and nothing from another World or Organization") and `apps/api/src/mcp/draft-tools.integration.test.ts` ("refuses an unknown model, a Gateway outside the World, and secret-looking extra fields, storing nothing").

## Error Handling

- **Pending_Limit:** `app.submit_review_request` refuses a new proposal when the connection already has 10 `awaiting_decision` rows, unless the call supersedes one of them.
- **Unknown model or Gateway in a device draft:** an unknown model gives the "add it to the registry first" message; a Gateway outside the World gives the same generic message as a missing one.
- **Changed binding at approval:** a mismatch from `evaluateApproval` returns 409 "This request changed. Look again." and applies nothing.
- **A failed apply:** if `addDevice` or `createMate` throws a `WorldSetupError`, the transaction rolls back, the request stays `awaiting_decision`, the route returns its message and the page shows it in the panel.
- **Repeat decision:** a decision on an already decided row returns 409 and changes nothing.
- **Revoked or expired connection:** approval stops before applying and returns 409 with the reason `connection revoked` or `connection expired`; nothing is written, and Decline still works.
- **Unknown tool names and argument fields:** they are refused; argument checking returns the offending argument name.

## Testing Strategy

Fast tests use fake runners and repositories. Database tests need `POSTGRES_TEST_DATABASE_URL` and apply migrations first. Each of these gets a test:

- Role matrix: an Observer owner reaches the inspect tools and is denied the draft tools. An Operator owner is also denied the draft tools. A demotion between two requests takes effect on the second.
- Manifest: reason `not_built` for the two unbuilt operations, `owner_role` after a demotion.
- Field lists: canary values in pairing codes, addresses and memories never appear in either inspect response.
- Isolation: no data from another World or Organization, in the inspect tools and in the draft tools.
- Review Request: immutability trigger, Pending_Limit, supersede in one transaction, and rejection of another connection's request.
- Approval: matching binding applies and records; a changed binding applies nothing; a failing apply leaves the request awaiting; an Agent Client credential cannot reach the decision routes.
- Revoked and expired connections: approval is refused and writes nothing, the list shows the label, Decline still works.
- Agent text: a name containing markup and a link renders as literal text on the page.
- Unknown tool names and unknown argument fields are refused.

## Decided Points

Settled with the owner on 2026-11-17.

1. **Scope.** `draft_device_model` and `request_device_check` stay out, as the epic says. They stay Unavailable with the reason `not_built`.
2. **Placement.** A placement such as "deck" is fine to share with the agent. It is in the inspect field list and in the draft input.
3. **Mates are reviewable and detachable, not removable.** A Mate added through this flow can be renamed and detached from its device (`updateMate`, `setMateBody(null)`). This story adds no remove-Mate action. The review page says "You can rename or detach this Mate later; it can't be removed." The epic wording is "reviewable and detachable", not "reversible". (Changed 2026-12-02, owner: the owner can now remove a Mate on the page, by Remove a Mate in the World Management epic. The review page now says "You can rename, detach or remove this Mate later." The Setup_Tools still offer no removal.)
4. **Roles.** Observer for the two inspect tools. Task 2.1 checks the field list against what the web page shows an Observer, and the role is raised only if the list shows more.
5. **Pending_Limit.** 10 open proposals per connection, a constant in code.
6. **One proposal, one change.** A device and its Mate are two proposals. The Mate draft names a device that exists.
7. **A failed apply.** The request stays `awaiting_decision`, nothing changes, and the page shows the reason. The agent may submit a corrected revision.

No open questions remain.

## Key Design Decisions

| Decision | Choice | Rationale |
|---|---|---|
| Who writes a Review Request | A security-definer function, not table grants | An Agent Client then has no UPDATE or SELECT on the table, and supersede stays atomic. |
| How a change is applied | The existing `addDevice` and `createMate`, run for the Administrator | One set of rules. An approval cannot do more than the web form. |
| Role check | The runner's existing `minimumOwnerRole` comparison | Already evaluated at the linearization point for read tools. Only the registry values and the manifest reason are new. |
| Manifest reason | `not_built` or `owner_role`, `not_built` first | The maker learns whether to wait for a story or to change a role. |
| One proposal, one change | A device and its Mate are two proposals | Smaller to read, and the Mate can name a device that exists. |
| Revoked connection | Approval re-reads the connection state in its own transaction | A revoked agent's leftovers cannot be approved, whatever the page shows. |
| Agent text | Plain text only on the review page | Names and summaries are written by the agent, so they are treated as untrusted. |
| Secrets | None pass through an agent | The maker pairs the board in the web app. |
| Extracted validation | `validateNewDevice` and `validateNewMate` shared with the repository | Prevents the two paths from drifting. |
| Deleting a connection | Mark it removed and leave it out of the list; keep the row and its events | The owner chose this on 24 November 2026. The audit trail survives, as Agent World Permissions 5.7 requires. |
| Changing expiry | Move the current credential's expiry, capped at 30 days after it was issued | No new secret to copy, and no credential lives past the 30-day limit; past that the maker rotates. |
