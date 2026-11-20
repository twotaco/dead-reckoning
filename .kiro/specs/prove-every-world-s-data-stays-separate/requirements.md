# Requirements Document

## Introduction

Anyone can sign in and create a World on the hosted service, and judges will use it. This story proves that one World's data cannot be read, changed, moved, deleted or pointed at from another World, for every table that holds a World's or an Organization's data. The proof is a database test. It also closes the cross-World references the first probes found (Requirement 9), so the story ends with the proof passing. It weakens no policy.

Today `packages/postgres/src/tenant-isolation.integration.test.ts` checks about 20 tables, and a few later tests check one feature each (`agent-connection-rls.integration.test.ts`, `gateway-scope.integration.test.ts`, `mate-thought.integration.test.ts`). Nothing fails when a new table ships without a check. This story adds one test that covers every table in the `app` schema, for every kind of runtime principal, and fails when a table is added without coverage.

Replaces nothing. It proves frozen Requirements 17.10, 17.14, 17.15, 17.20 and 17.21 and changes none of them.

Probes run while planning the build (as `dead_reckoning_runtime` with a validated context, rolled back) found that several foreign keys check only that the target row exists, not that it belongs to the same Organization or World. The database accepted all of these:

| Principal | Row written | Points at |
|---|---|---|
| Organization A administrator | `app.agent_credential` | Organization B's agent connection |
| Organization A administrator | `app.agent_connection_permission` | Organization B's agent connection |
| Organization A administrator | `app.agent_security_event` | Organization B's agent connection and World |
| Background agent in World A1 | `app.action_record.continues_action_id`, `result_observation_id`, `look_again_observation_id` | Rows in World B1 |
| Background agent in World A1 | `app.action_record.mate_id` | A Mate in World A2 |
| Administrator in World A1 | `app.permission.mate_id` | A Mate in World A2 |

The first three reach agent authority: `app.lock_agent_authority_snapshot` follows a credential's `connection_id`, and reads permissions and the latest state event by `connection_id`, without comparing Organizations.

## Glossary

- **World**: what the code stores as an Environment (`app.environment`). Users only see "World".
- **Organization**: the maker's account. It owns Worlds.
- **World_Table**: an `app` table with both `organization_id` and `environment_id`.
- **Organization_Table**: an `app` table with `organization_id` and no `environment_id`.
- **Account_Table**: an `app` table with neither: `app.organization`, `app.app_user`.
- **Principal_Kind**: one of `interactive_user` (as administrator, operator or observer), `background_agent`, `environment_gateway` (a World's Gateway, and a home Gateway speaking for one device), `agent_client`.
- **Board**: a paired controller. It has no database login of its own. It reaches the database through a Gateway request carrying a device id, and through the token functions `app.resolve_controller`, `app.pair_controller` and `app.controller_state`.
- **Isolation_Suite**: the new test file `packages/postgres/src/world-isolation.integration.test.ts`.
- **Table_Manifest**: the list inside the Isolation_Suite naming every `app` table, its class (World, Organization or Account), one seed row, and the one Principal_Kind and operation that can legitimately read and write it.
- **Foreign_World**: any World other than the caller's: a second World in the caller's Organization, or a World in another Organization.
- **Scoped_Reference**: a foreign key whose columns include `organization_id` and, from a World_Table to a World_Table, `environment_id`, so the target must be in the same Organization and World.

## Requirements

### Requirement 1: Every table is covered, and a new table fails until it is

**User Story:** As the owner, I want the test to fail when a table is added without isolation coverage, so the proof cannot go stale.

#### Acceptance Criteria

1. THE Isolation_Suite SHALL read the list of base tables in the `app` schema from the database catalog and compare it with the Table_Manifest.
2. IF a table exists in the `app` schema and is not in the Table_Manifest, THEN THE Isolation_Suite SHALL fail and name the table.
3. IF the Table_Manifest names a table that does not exist, THEN THE Isolation_Suite SHALL fail and name it.
4. THE Isolation_Suite SHALL check that the manifest's class for each table matches its columns: a World_Table has `organization_id` and `environment_id`, an Organization_Table has `organization_id` only, and an Account_Table has neither.
5. THE Isolation_Suite SHALL check that every table has row-level security enabled and forced.
6. THE Table_Manifest SHALL cover every table that exists on `main` when this story is built, including `app.media_object`, `app.episode`, `app.channel_message`, `app.mate_thought`, `app.gateway`, `app.action_record`, `app.movement_loop`, `app.movement_validation`, `app.movement_capability_configuration`, `app.return_policy_state`, `app.agent_connection`, `app.agent_credential`, `app.agent_connection_permission`, `app.agent_security_event`, `app.review_request`, `app.model_usage_record`, `app.turn_input_record` and `app.world_fact`.

### Requirement 2: Each check is a real check

**User Story:** As the owner, I want proof that a denied read is denied by the rules and not because the table was empty or the caller had no access at all.

#### Acceptance Criteria

1. THE Isolation_Suite SHALL seed, with the database owner, one row in each Table_Manifest table in each of three Worlds: World A1 and World A2 in Organization A, and World B1 in Organization B. An Account_Table or Organization_Table SHALL get one row per Organization.
2. FOR each table, THE Isolation_Suite SHALL first show that the manifest's named reader sees the caller's own World's seeded row, and that its named writer can change that row where the table accepts writes from a runtime principal. A table whose own-World read cannot be shown SHALL fail the suite, except a table the runtime role has no privilege on at all (today `app.gateway_pairing` and `app.world_event_sequence`, reached only through definer functions): the manifest SHALL say so with the reason, and the suite SHALL show that every runtime principal's select, insert, update and delete on it is refused with a permission error.
3. THE Isolation_Suite SHALL run every check as the `dead_reckoning_runtime` role through the same context settings and `app.validate_runtime_context()` that `PgTenantTransactionRunner` uses.
4. THE Isolation_Suite SHALL leave no rows behind and SHALL use ids that do not collide with other test files.

### Requirement 3: Reads across Worlds return nothing

**User Story:** As a maker, I want no other World to be able to see my World's rows.

#### Acceptance Criteria

1. FOR each Principal_Kind and each operation that any row-level-security policy names for it, and for each table, WHEN the caller selects without a filter, THE Isolation_Suite SHALL show that no returned row belongs to a Foreign_World.
2. WHEN the caller selects a Foreign_World's row by its id, THE Isolation_Suite SHALL show zero rows.
3. FOR an Agent_Client the Foreign_World SHALL include another World in its own Organization, because an Agent_Client is scoped to exactly one World.
4. THE Isolation_Suite SHALL cover an interactive user in each of the roles administrator, operator and observer, and a membership in Organization A SHALL NOT reveal any row of Organization B.
5. WHERE a table's policies scope people to the Organization rather than the World, THE Table_Manifest SHALL list the table and statements with the reason, and for those statements only another Organization's World SHALL be foreign to an interactive user. Agent Clients, background agents and Gateways stay scoped to their World on every table. Today these are the agent connection tables (all statements), `app.service_principal_environment` (select) and `app.environment` (insert, which creates a World). A membership covers the whole Organization, so this gives a person nothing they could not reach by acting in that World; it must change before a World can be shared with someone outside the Organization.

### Requirement 4: Writes into another World fail and change nothing

**User Story:** As a maker, I want no one to write into my World from another.

#### Acceptance Criteria

1. FOR each World_Table, Principal_Kind and operation, WHEN the caller inserts a row naming a Foreign_World, THE Isolation_Suite SHALL show the statement is refused and that the table's row count for that World is unchanged. A refusal is a permission error (`42501`), or a reference error (`23503`) from a same-World check that runs before the policy and as the caller, so it cannot see the foreign row. Any other error SHALL fail the suite.
2. WHEN the caller updates or deletes a Foreign_World's row, THE Isolation_Suite SHALL show zero rows affected and that the row is unchanged afterwards.
3. WHEN a refused statement ran inside a transaction that also made a valid change, THE Isolation_Suite SHALL show that rolling back leaves no part of either change, as frozen Requirement 17.21 requires.
4. THE Isolation_Suite SHALL check an Organization_Table and an Account_Table the same way against the other Organization.

### Requirement 5: Ownership cannot be moved

**User Story:** As a maker, I want no row to be handed to another World, and none to be taken from mine.

#### Acceptance Criteria

1. FOR each World_Table, WHEN a caller who can update a row of its own World sets `environment_id` to a Foreign_World, THE Isolation_Suite SHALL show the statement is refused or changes nothing.
2. THE Isolation_Suite SHALL do the same for `organization_id`, setting it to another Organization.
3. IF a table accepts neither change because it has no update grant for a runtime principal, THEN THE Isolation_Suite SHALL record that as the reason in the manifest and SHALL show the statement fails.

### Requirement 6: References across Worlds fail

**User Story:** As a maker, I want no row in my World to point at a row in another.

#### Acceptance Criteria

1. THE Isolation_Suite SHALL list every foreign key from an `app` World_Table or Organization_Table to another `app` table from the database catalog.
2. FOR each such foreign key, THE Isolation_Suite SHALL require either that the key includes `organization_id` and, for World_Tables, `environment_id`, or that the Table_Manifest lists it with the reason it is safe and the check that covers it (for example `app.mate_thought_line_is_own` in migration 052).
3. IF a foreign key is neither scoped nor listed, THEN THE Isolation_Suite SHALL fail and name it.
4. FOR each foreign key, THE Isolation_Suite SHALL try to insert, as the runtime role, a row whose reference points at a Foreign_World's row, and SHALL show it is refused with nothing written. The database owner would not be refused, so the owner is used only to seed.

### Requirement 7: Gateways, boards and agent connections

**User Story:** As a maker, I want the machines that act for my World to be unable to reach another.

#### Acceptance Criteria

1. THE Isolation_Suite SHALL run a World's Gateway against another World in its own Organization and against another Organization, for every Gateway operation that a policy names, and for a home Gateway with and without `app.device_id`.
2. WHEN a home Gateway names a device that belongs to another Gateway or World, THE Isolation_Suite SHALL show `app.validate_runtime_context()` refuses the context.
3. THE Isolation_Suite SHALL call `app.resolve_controller`, `app.controller_state` and `app.pair_controller` with a token or code that belongs to another World, and show each returns nothing or is refused, and reveals no other World's row.
4. THE Isolation_Suite SHALL show an Agent_Client credential and connection for World A1 cannot read `app.agent_connection`, `app.agent_credential`, `app.agent_connection_permission`, `app.agent_security_event` or `app.review_request` rows of World A2 or Organization B.
5. THE Isolation_Suite SHALL show a revoked or non-active connection is refused by `app.validate_runtime_context()`.

### Requirement 8: Existing behavior stays as it is

**User Story:** As the owner, I want proof without risk to what already works.

#### Acceptance Criteria

1. THE story SHALL add exactly one migration, and it SHALL only add or replace constraints, unique keys and same-World check triggers for Requirement 9. It SHALL add no table, column, policy or grant, and SHALL NOT weaken or remove a policy.
2. EVERY existing test, including `tenant-isolation.integration.test.ts`, `transaction-runner.test.ts` and `agent-connection-rls.integration.test.ts`, SHALL pass unchanged.
3. IF the Isolation_Suite finds a real leak other than those listed in the Introduction, THEN THE builder SHALL stop, report the table, principal and statement, and SHALL NOT weaken or replace a policy. The owner decides whether it is fixed in this story or another.
4. THE Isolation_Suite SHALL be skipped, like other database tests, when `POSTGRES_TEST_DATABASE_URL` is not set. The build report SHALL say whether the database tests ran.

### Requirement 9: References stay inside their World

**User Story:** As a maker, I want no row in another World or Organization to point at my World's rows, or to give itself authority over my agent connections.

#### Acceptance Criteria

1. THE migration SHALL make each reference listed in the Introduction a Scoped_Reference: `app.agent_credential.connection_id` and `app.agent_connection_permission.connection_id` with `organization_id`; `app.agent_security_event.connection_id` and its `environment_id` with `organization_id` and `environment_id`; `app.action_record` `continues_action_id`, `result_observation_id`, `look_again_observation_id` and `mate_id`, and `app.permission.mate_id`, with `organization_id` and `environment_id`.
2. THE migration SHALL do the same for the other unscoped references between World or Organization rows found in the catalog: `app.review_request.connection_id` and `supersedes_id`, `app.movement_loop.mate_id`, and `app.world_event_sequence` to its World.
3. WHERE a reference must keep `ON DELETE SET NULL` (`app.action_record.movement_loop_id`, `app.movement_loop.investigation_id`), which PostgreSQL 14 cannot express on a key that includes `organization_id`, THE migration SHALL keep the existing key and add a trigger that refuses an insert or update whose target is in another Organization or World, like `app.mate_thought_line_is_own` in migration 052.
4. EVERY new or replaced key SHALL keep the existing key's delete behavior.
5. THE migration SHALL add any unique key a Scoped_Reference needs on its target, for example `(organization_id, id)` and `(organization_id, environment_id, id)` on `app.agent_connection`.
6. A reference to `app.app_user` SHALL stay unscoped, because a person's account belongs to no one Organization. The Table_Manifest SHALL list each one with the policy or function that keeps it safe.
7. THE migration SHALL fail and name the constraint if an existing row breaks a new key. The build SHALL include a read-only query that counts such rows, for the owner to run against production before the migration is deployed.
8. AFTER the migration, THE Isolation_Suite's reference probes (Requirement 6.4) SHALL show each reference in the Introduction refused with nothing written.
