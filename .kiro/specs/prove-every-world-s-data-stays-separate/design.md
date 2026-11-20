# Design Document: Prove every World's data stays separate

## Overview

One new integration test file, `packages/postgres/src/world-isolation.integration.test.ts`, with one small helper module beside it. No migration, no policy change, no production code. The test proves the rules already in the database.

## What already exists

| Piece | Where | Use |
|---|---|---|
| Forced RLS on every `app` table, `dead_reckoning_runtime` role (non-owner, no RLS bypass) | `migrations/1762100000002_runtime_roles_rls.sql` and later | The thing under test |
| Context settings and `app.validate_runtime_context()` (latest form in migration 057) | `migrations/1762100000057_tuya_cloud_gateway.sql` | The test sets context the same way as the runner |
| `app.operation_is(...)`, `app.current_operation()`, `app.context_uuid(...)`, `app.context_has_environment(...)` | migration 002 and `1762100000026_agent_authority.sql` | Policies name operations through these |
| Context setup, `runRuntimeTransaction`, fixture insert and removal, three-principal pattern | `tenant-isolation.integration.test.ts` | Copied pattern, not imported: that file must stay unchanged |
| Agent Client context with one World | `agent-connection-rls.integration.test.ts` | Same context settings |
| Table count check (44 tables, RLS forced) | `migrations.test.ts` | Stays. The new suite does not replace it |
| `PrincipalType`, `VerifiedPrincipalContext` | `transaction-runner.ts` | Principal shapes |
| `pg_class`, `pg_policies`, `pg_constraint` catalogs | PostgreSQL | Table list, operations, foreign keys |
| Test database env | `~/dead-reckoning-test.env` | `POSTGRES_TEST_DATABASE_URL` |

Observed on `main`: 44 base tables in `app`. The shared test database on the build box has older migrations (it lacks `app.mate_thought`), so the builder must check it is at the latest migration before relying on it.

## What is new

Everything is test code.

1. **Table_Manifest** (`world-isolation-manifest.ts`): one entry per table: `class` (`world`, `organization`, `account`), `seed(owner, ids)` using plain `INSERT`s run as the database owner, `reader` and `writer` as `{ kind, operation, role? }`, and `ownershipNote` where no runtime principal can update the row.
2. **Coverage guard**: reads `pg_class` for `relkind = 'r'` in `app`, diffs with the manifest, checks the class against `information_schema.columns`, and checks `relrowsecurity` and `relforcerowsecurity`.
3. **Principal matrix**: for each Principal_Kind, the list of operations is read from `pg_policies` (every quoted name inside `app.operation_is(...)` or an `app.current_operation() = '...'` comparison in `qual` and `with_check`). A new operation in a new policy is therefore probed with no edit. Kinds: administrator, operator, observer, `background_agent`, World Gateway, home Gateway with a device id, and `agent_client`. Each has a context in each of A1 (own World), A2 (same Organization) and B1.
4. **Generic probes**, run for every table and every matrix cell:
   - select all, select by id of a Foreign_World row (expect none);
   - insert a row naming a Foreign_World, using a copy of the seeded row with changed ids (expect error and an unchanged owner-side count);
   - update and delete of a Foreign_World row (expect zero rows, row unchanged on owner-side re-read);
   - update `environment_id` and `organization_id` on an own-World row to foreign ids (expect error or zero rows, row unchanged).
5. **Positive control**: before the probes, the table's `reader` must see its own seeded row, and its `writer` must update it. Without this a table that nobody can read would pass every probe.
6. **Foreign-key check**: from `pg_constraint` (`contype = 'f'`), list each foreign key from an `app` table. Pass if the key columns include `organization_id` (and `environment_id` for World tables). Otherwise the manifest's `unscopedReferences` must list it with a reason and the name of the covering check, and a probe inserts a cross-World reference as the runtime role and expects refusal. A foreign key in neither state fails.
7. **Gateway, board and agent probes**: a short hand-written section (the matrix cannot guess token functions): the three Board functions with tokens from another World; a home Gateway naming another Gateway's device; a revoked connection.
8. **Rollback probe**: one transaction with a valid insert followed by a refused foreign insert, rolled back; both gone.

Each probe is one statement inside a savepoint, so one refusal does not abort the matrix transaction.

## Decisions

- **One generic test, one manifest.** The manifest is the only per-table cost: when a new table is added the guard fails and names it, and the developer adds one entry. This is what makes "a new table without coverage fails" true.
- **Seeds are plain SQL per table.** Tables have different required columns and a generic seeder would need a second copy of the schema. Inserts that depend on parent rows list their parents first in the manifest, and removal runs in reverse order.
- **Policy-derived operations.** Hard-coding operation names would go stale the same way the old test did.
- **Boards are covered through the Gateway and token functions**, because a Board has no database principal.
- **Leaks stop the build.** A failure that shows a real leak is reported with table, principal and statement. No policy is edited in this story.
- **Media bytes are out of scope.** `app.media_object` rows are covered here. The S3 bucket policy and signed links belong to the privacy-constraints story.

## Risks

- The suite may be slow: 44 tables times about 8 principal cells times 3 Worlds. Runs as one transaction per cell with savepoints; the builder reports the run time and trims cells only with the owner's agreement.
- Seed data for tables with triggers (for example `mate_thought`, `action_record`) may need the right parent state. The builder reads the migration for each before writing its seed.
- `fileParallelism` is off when the database variable is set, so the new file shares the existing queue. Its ids use a prefix not used elsewhere (`d0000000-`; the builder greps again before using it).
