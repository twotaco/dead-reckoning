# Requirements Document

## Introduction

Anyone can sign in and create a World on the hosted service, and judges will use it. This story proves that one World's data cannot be read, changed, moved, deleted or pointed at from another World, for every table that holds a World's or an Organization's data. The proof is a database test. It changes no table, policy or function.

Today `packages/postgres/src/tenant-isolation.integration.test.ts` checks about 20 tables, and a few later tests check one feature each (`agent-connection-rls.integration.test.ts`, `gateway-scope.integration.test.ts`, `mate-thought.integration.test.ts`). Nothing fails when a new table ships without a check. This story adds one test that covers every table in the `app` schema, for every kind of runtime principal, and fails when a table is added without coverage.

Replaces nothing. It proves frozen Requirements 17.10, 17.14, 17.15, 17.20 and 17.21 and changes none of them.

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
2. FOR each table, THE Isolation_Suite SHALL first show that the manifest's named reader sees the caller's own World's seeded row, and that its named writer can change that row where the table accepts writes from a runtime principal. A table whose own-World read cannot be shown SHALL fail the suite.
3. THE Isolation_Suite SHALL run every check as the `dead_reckoning_runtime` role through the same context settings and `app.validate_runtime_context()` that `PgTenantTransactionRunner` uses.
4. THE Isolation_Suite SHALL leave no rows behind and SHALL use ids that do not collide with other test files.

### Requirement 3: Reads across Worlds return nothing

**User Story:** As a maker, I want no other World to be able to see my World's rows.

#### Acceptance Criteria

1. FOR each Principal_Kind and each operation that any row-level-security policy names for it, and for each table, WHEN the caller selects without a filter, THE Isolation_Suite SHALL show that no returned row belongs to a Foreign_World.
2. WHEN the caller selects a Foreign_World's row by its id, THE Isolation_Suite SHALL show zero rows.
3. FOR an Agent_Client the Foreign_World SHALL include another World in its own Organization, because an Agent_Client is scoped to exactly one World.
4. THE Isolation_Suite SHALL cover an interactive user in each of the roles administrator, operator and observer, and a membership in Organization A SHALL NOT reveal any row of Organization B.

### Requirement 4: Writes into another World fail and change nothing

**User Story:** As a maker, I want no one to write into my World from another.

#### Acceptance Criteria

1. FOR each World_Table, Principal_Kind and operation, WHEN the caller inserts a row naming a Foreign_World, THE Isolation_Suite SHALL show the statement is refused and that the table's row count for that World is unchanged.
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

1. THE story SHALL add no migration, table, column, function, policy or grant.
2. EVERY existing test, including `tenant-isolation.integration.test.ts`, `transaction-runner.test.ts` and `agent-connection-rls.integration.test.ts`, SHALL pass unchanged.
3. IF the Isolation_Suite finds a real leak, THEN THE builder SHALL stop, report the table, principal and statement, and SHALL NOT weaken or replace a policy. Fixing it is a separate story.
4. THE Isolation_Suite SHALL be skipped, like other database tests, when `POSTGRES_TEST_DATABASE_URL` is not set. The build report SHALL say whether the database tests ran.
