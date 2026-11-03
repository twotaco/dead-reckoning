# PostgreSQL migrations

Checked-in `node-pg-migrate` SQL migrations belong here. Use a migration-owner connection through `SUPABASE_MIGRATION_DATABASE_URL`; application runtime credentials must remain separate and non-owner.

- `1762100000000_initial_schema.sql` creates the compact global catalog and tenant record structure.
- `1762100000001_hackathon_seed.sql` inserts deterministic hackathon identities and character continuity.
- `1762100000002_runtime_roles_rls.sql` creates the passwordless-to-provision `dead_reckoning_runtime` login role, grants only runtime access, installs fail-closed principal-scope helpers and policies, and enables forced RLS on every application table. Run this migration with a setup identity that is `BYPASSRLS` or superuser; that identity must never be used by the application runtime.
- `1762100000004_investigation_checkpoint_state.sql` makes Investigation creation idempotent per initiating Observation and enforces one version-bound pending checkpoint step for active work, with no pending work in terminal states.
