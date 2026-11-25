# Implementation Plan: A demo World for screenshots

## Overview

This story adds one new script (`apps/api/scripts/demo-seed.ts`) and one `package.json` script entry. It changes no existing code, adds no migration and no test file. The whole story is one group of code work, then one owner check.

Rules that hold for the whole story:

- No change to any existing source file, migration, test, or database table.
- The script is TypeScript and must pass `npm run lint` without errors. `npm run build` does not compile scripts (they are run directly with `tsx`), but the linter does scan them.
- The script connects only to the database and Supabase instance identified by its environment variables. It never reads from `.env` files or any application config.
- The fixed UUIDs in the design are the ones to use. Do not generate new ones.
- Before writing any INSERT, read the current migrations in order and confirm each table and column exists. If a table exists but a column was added in a later migration, note which migration adds it.

## Tasks

- [ ] 1. The seed script

  - [ ] 1.1 Add `"demo:seed": "tsx apps/api/scripts/demo-seed.ts"` to the `scripts` block of the root `package.json`. Confirm the `tsx` package is a dev-dependency of the workspace (check that `live-session-check.ts` can be run; if `tsx` is missing, add it to the workspace dev-dependencies). No other package.json changes.

  - [ ] 1.2 Write `apps/api/scripts/demo-seed.ts`. The script must:
    - Read and validate env vars (`SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `POSTGRES_DATABASE_URL`; refuse if `NODE_ENV === 'production'`; log the DB host on startup).
    - Delete the existing Supabase demo user (if any) and create a fresh one with `email_confirm: true`, using the admin client pattern from `live-session-check.ts`.
    - Look up the five device model ids from `catalog.device_model` by slug: `irobot-roomba-960`, `raspberry-pi-zero-w`, `tplink-tapo-c520ws`, `tuya-temperature-humidity`, `tapo-l530e`. Abort if any slug is missing (the slug column was added in migration `1762100000005_workspace_config.sql`; confirm it exists).
    - Run a single `pg` transaction that:
      - Deletes all rows belonging to `DEMO_ORG_ID` in the order listed in the design's reset section, then
      - Inserts the organization, World (environment), app user, membership, service principals, their environment links, Mates, providers, installed devices, installed device parts, embodiments, channel messages (12 rows), the episode, and World facts (2 rows, if `app.world_fact` exists). Use fixed UUIDs from the design for every named row; use `gen_random_uuid()` only for channel message ids.
    - Log the summary (Requirement 4.4) on success.
    - Exit non-zero on any error, with a plain message.

    Implementation notes:
    - Look up the scenario column: check whether `app.environment` has a `scenario` column (added in migration `1762100000003_world_setup.sql`) or whether a separate config table holds it. Confirm before writing the INSERT; if it is a column on `app.environment`, include it in that INSERT; otherwise insert it in the right config table.
    - Look up `app.world_fact`: check whether the table exists after `1762100000050_mate_thoughts.sql` or similar. If it does not exist in the migration chain applied to the builder's local database, skip the two World_Fact rows and add a `console.warn` noting they were skipped.
    - Channel message timestamps: subtract multiples of 450 seconds (7.5 minutes) from `Date.now()` so the 12 messages span 90 minutes. Use `sender_kind = 'mate'` for all 12 (no member messages in the demo sequence). Assign sender_mate_id using the fixed Mate ids. Set `wake_reason = 'none'` for all rows.
    - Episode: status `'approved'` requires both `video_key` and `plan` to be non-null per the table constraint. Use `video_key = 'demo/day-01-the-awakening.mp4'` and `plan = '{"script":[],"note":"Demo World — no real footage."}'::jsonb`.
    - The `app.mate` table has an `environment_id` column (added in migration `1762100000011_bodies.sql`). Include it in all Mate INSERTs.

  - [ ] 1.3 Run `npm run build` and `npm run lint`. Both must pass with zero errors. The build compiles `apps/api/src/**/*.ts` (not the scripts folder), so a build failure here means a pre-existing issue or an accidental import of a non-existent module from the script. Lint scans the scripts folder; fix any unused-import or type errors the linter raises.

  - _Requirements: 1, 2, 3, 4_
  - Notes:
    - `npm run test` is not run for this story. The seed script requires a live Supabase + PostgreSQL environment and is verified by the owner check in Group 2. No unit-testable logic is extracted into application packages.
    - If `app.world_fact` does not exist on the builder's local database (the migration that creates it is not yet applied), the World_Fact insertion is skipped for Group 1. It becomes unblocked when that migration is applied; the builder notes the dependency in this file.

- [ ] 2. Owner check — run the script and verify the World
  - [ ] 2.1 Set `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, `POSTGRES_DATABASE_URL`, `DEMO_EMAIL`, `DEMO_PASSWORD` to point at a local or throwaway Supabase+PostgreSQL instance with the migrations applied. Run `npm run demo:seed`. Confirm it exits zero and logs the expected summary (3 Mates, 4 devices, 12 channel messages, 1 episode).
  - [ ] 2.2 Open the app against the same database. Sign in at the sign-in page using the demo email and password. Confirm you reach the Worlds list and see "Dead Reckoning" listed.
  - [ ] 2.3 Open the Dead Reckoning World page. Confirm the Channel tab shows all 12 messages in the right voices. Confirm the Mates tab shows Moulder, Scullery and Deep Focus. Confirm the Devices tab shows Moulder's Body, Deck Camera, Hall Sensor and Sunroom Bulb.
  - [ ] 2.4 Open the Episodes tab. Confirm "Day 1 — The Awakening" appears with its summary and post text.
  - [ ] 2.5 Run `npm run demo:seed` a second time. Confirm the World is reset: the same 12 messages (new ids, same text), the same Mates and devices, the same episode.
  - _Requirements: 1, 2, 3, 4_
  - _Needs the owner_ — this group requires a local database and a running app. The owner runs it.
