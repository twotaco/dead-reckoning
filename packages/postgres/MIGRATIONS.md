# PostgreSQL migrations

Checked-in `node-pg-migrate` SQL migrations belong here. Use a migration-owner connection through `SUPABASE_MIGRATION_DATABASE_URL`; application runtime credentials must remain separate and non-owner.

- `1762100000000_initial_schema.sql` creates the compact global catalog and tenant record structure.
- `1762100000001_hackathon_seed.sql` inserts deterministic hackathon identities and character continuity.
- `1762100000002_runtime_roles_rls.sql` creates the passwordless-to-provision `dead_reckoning_runtime` login role, grants only runtime access, installs fail-closed principal-scope helpers and policies, and enables forced RLS on every application table. Run this migration with a setup identity that is `BYPASSRLS` or superuser; that identity must never be used by the application runtime.
- `1762100000004_investigation_checkpoint_state.sql` makes Investigation creation idempotent per initiating Observation and enforces one version-bound pending checkpoint step for active work, with no pending work in terminal states.
- `1762100000006_character_turns.sql` stores each character turn (`app.character_turn`) so Mission Control state lives in PostgreSQL. Only a background agent with the `character_write` operation can insert, within its Environment.
- `1762100000007_owned_worlds.sql` adds personal Organizations, `provider.removed_at`, and the definer functions that resolve a signed-in subject's worlds and create an owned world with its character agent.
- `1762100000008_registry_proposals.sql` lets signed-in makers propose Device Models and adds `catalog.device_model_proof()`, which counts tested capabilities per model without exposing tenant detail.
- `1762100000009_media_and_episodes.sql` adds `environment.time_zone`, `app.media_object` (evidence media metadata, written by the gateway), and `app.episode` (one Daily Episode per world per local date, written by the character agent and reviewed by owners and operators).
- `1762100000010_world_themes.sql` adds `environment.theme` and `theme_prompt` for a world's skin, validated by the application.
