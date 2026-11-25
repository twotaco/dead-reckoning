# Design Document

## Overview

Everything in this story is a new standalone script. No existing application code, migrations, routes, or database tables change. The script reads the existing registry and writes to the same tables the application uses, following the patterns in `apps/api/scripts/live-session-check.ts`.

**What already exists:**
- Supabase auth with magic-link OTP. `signInWithPassword` also works when the account was created by the admin API with `email_confirm: true`; this is exactly what `live-session-check.ts` does.
- `apps/api/scripts/live-session-check.ts` — the pattern for creating a Supabase confirmed user with a known password, writing app-side rows, and cleaning up. The demo seed follows the same structure.
- `catalog.device_model` — all four required device models already exist: `irobot-roomba-960`, `raspberry-pi-zero-w`, `tplink-tapo-c520ws`, `tuya-temperature-humidity`, `tapo-l530e`. The script reads their ids by slug.
- `app.channel_message`, `app.mate`, `app.installed_device`, `app.embodiment`, `app.episode`, `app.provider`, `app.service_principal` — all the tables the script writes to exist and are covered by the main migration chain.

**What is new:**
- `apps/api/scripts/demo-seed.ts` — the seed/reset script.
- A `demo:seed` entry in the root `package.json` scripts block, running `tsx apps/api/scripts/demo-seed.ts`.

## The demo account

The script uses the Supabase admin client (`createClient(SUPABASE_URL, SUPABASE_SECRET_KEY)`). It first tries `admin.auth.admin.getUserByEmail(demoEmail)`. If the user exists, it deletes it with `admin.auth.admin.deleteUser(userId)`. Then it creates a fresh user with:

```ts
admin.auth.admin.createUser({ email: demoEmail, password: demoPassword, email_confirm: true })
```

This is the same call `live-session-check.ts` makes for its throwaway account. `email_confirm: true` makes `signInWithPassword` work immediately.

The screenshotter (next story) signs in as:
```ts
const browser = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
await browser.auth.signInWithPassword({ email: demoEmail, password: demoPassword });
```

## The demo org and World

All rows in the database use **fixed UUIDs**, so the seed is predictable and idempotent. The tables and IDs are:

| Row | Table | Fixed ID |
|---|---|---|
| Organization | `app.organization` | `d9a1b2c3-0001-4000-8000-000000000001` |
| World | `app.environment` | `d9a1b2c3-0002-4000-8000-000000000002` |
| App user | `app.app_user` | `d9a1b2c3-0003-4000-8000-000000000003` |
| Background agent | `app.service_principal` | `d9a1b2c3-0004-4000-8000-000000000004` |
| Gateway | `app.service_principal` | `d9a1b2c3-0005-4000-8000-000000000005` |
| Moulder (Mate) | `app.mate` | `d9a1b2c3-0010-4000-8000-000000000010` |
| Scullery (Mate) | `app.mate` | `d9a1b2c3-0011-4000-8000-000000000011` |
| Deep Focus (Mate) | `app.mate` | `d9a1b2c3-0012-4000-8000-000000000012` |
| Moulder's Body (provider) | `app.provider` | `d9a1b2c3-0020-4000-8000-000000000020` |
| Deep Focus's Body (provider) | `app.provider` | `d9a1b2c3-0021-4000-8000-000000000021` |
| Hall Sensor (provider) | `app.provider` | `d9a1b2c3-0022-4000-8000-000000000022` |
| Sunroom Bulb (provider) | `app.provider` | `d9a1b2c3-0023-4000-8000-000000000023` |
| Episode | `app.episode` | `d9a1b2c3-0030-4000-8000-000000000030` |

Channel message ids are generated with `gen_random_uuid()` on each run (they are recreated anyway).

## Devices

**Moulder's Body** (`app.provider` alias `"Moulder's Body"`, then `app.installed_device` with `device_model_id` for `irobot-roomba-960`). The Raspberry Pi Zero W is added as a part in `app.installed_device_part`. The script looks up `irobot-roomba-960` and `raspberry-pi-zero-w` model ids with:
```sql
SELECT id FROM catalog.device_model WHERE slug = $1
```

**Deep Focus's Body** — provider alias `"Deck Camera"`, model `tplink-tapo-c520ws`.

**Hall Sensor** — provider alias `"Hall Sensor"`, model `tuya-temperature-humidity`. No Mate.

**Sunroom Bulb** — provider alias `"Sunroom Bulb"`, model `tapo-l530e`. No Mate.

Providers are inserted with `status = 'active'`. No `private_config_reference` is set (the demo World has no live gateway). No `provider_capability` rows are seeded; the app reads capabilities from the registry at runtime.

## Mates

Each Mate is inserted with its fixed id into `app.mate` with `organization_id`, `environment_id`, `display_name`, `profile` and `continuity`. The profile and continuity JSON for each Mate follow the structure in migration `1762100000001_hackathon_seed.sql`, using the character canon from `dead-reckoning-world.md` as the source for personality traits, recurring concerns and established facts.

**Moulder** — `display_name: "Moulder"`. Profile traits: `["imaginative", "suspicious", "exploratory"]`. Embodied in Moulder's Body.

**Scullery** — `display_name: "Scullery"`. Profile traits: `["skeptical", "forensic", "evidence-driven"]`. No embodiment row.

**Deep Focus** — `display_name: "Deep Focus"`. Profile traits: `["terse", "guarded", "procedural"]`. Embodied in Deep Focus's Body.

Embodiments are inserted into `app.embodiment` after both the Mate and device provider rows exist.

## Channel messages

Twelve messages are inserted with `sender_kind` values of `'mate'` or `'member'`, timestamps spread over the 90 minutes before the script runs, and `wake_reason = 'none'` for all (this is seeded history, not a live run). The sequence of voices:

1. Moulder (mate) — notices movement at the window, breathless.
2. Deep Focus (mate) — terse timestamped report of motion on the east rail.
3. Moulder (mate) — escalates the theory (large autonomous cleaning unit).
4. Scullery (mate) — asks for better evidence; requests another frame.
5. Deep Focus (mate) — provides a second report with minimal detail.
6. Moulder (mate) — builds on the report (no dock, no supervisor).
7. Scullery (mate) — identifies it as a deer, calmly.
8. Moulder (mate) — does not accept this. Offers a counter-theory.
9. Scullery (mate) — requests Moulder stop speculating and check the frame.
10. Deep Focus (mate) — final note: subject has left the frame.
11. Scullery (mate) — closes the case with dry precision.
12. Moulder (mate) — still not satisfied. Last line.

Each `body` is at most 200 characters, true to the voice guide in `dead-reckoning-world.md`.

The `addressee_mate_ids` column defaults to `'{}'` for all rows; the seed does not need to replicate routing logic.

## Episode

One row in `app.episode`:

| Column | Value |
|---|---|
| `id` | `d9a1b2c3-0030-4000-8000-000000000030` |
| `local_date` | `2026-11-18` (fixed) |
| `day_number` | `1` |
| `status` | `'approved'` |
| `title` | `'Day 1 — The Awakening'` |
| `summary` | A two-sentence summary in the characters' voice. |
| `post_text` | One Instagram-ready sentence. |
| `video_key` | `'demo/day-01-the-awakening.mp4'` (fake S3 key; no file exists) |
| `plan` | `{"script": [], "note": "Demo World — no real footage."}` |
| `seconds` | `null` |

The app's Episodes page shows the title, summary and post text; it only plays the video when the owner clicks. A missing S3 file causes a silent 404 for the video player, which is acceptable for a demo World.

## World facts and scenario

The demo World's `app.environment` row gets a `scenario` column value (added in migration `1762100000003_world_setup.sql` or similar; look it up before writing the INSERT). If the `environment` table holds scenario as a separate column, set it; if it is in a world_config or similar table, insert there. Either way use a paragraph such as:

> "In a sometimes-empty forest cottage near Yamanakako, forgotten machines have awakened. Moulder leads investigations into everything unusual. Scullery keeps the evidence honest. Deep Focus guards the perimeter."

World facts (`app.world_fact`, if the table exists after migrations) are inserted as two rows: one about the sunroom windows ("The sunroom has large south-facing windows that look out onto the deck and tree line.") and one about wildlife ("Deer are regular visitors outside the windows, usually in the morning."). If the world_fact table does not yet exist in the migration the builder applies, the builder skips this step and notes it.

## Reset order

The script runs all database writes in a single `pg` client transaction:

1. `DELETE FROM app.channel_message WHERE organization_id = DEMO_ORG_ID`
2. `DELETE FROM app.episode WHERE organization_id = DEMO_ORG_ID`
3. `DELETE FROM app.world_fact WHERE organization_id = DEMO_ORG_ID` (if the table exists)
4. `DELETE FROM app.embodiment WHERE organization_id = DEMO_ORG_ID`
5. `DELETE FROM app.provider_capability WHERE organization_id = DEMO_ORG_ID`
6. `DELETE FROM app.installed_device_part WHERE organization_id = DEMO_ORG_ID`
7. `DELETE FROM app.installed_device WHERE organization_id = DEMO_ORG_ID`
8. `DELETE FROM app.provider WHERE organization_id = DEMO_ORG_ID`
9. `DELETE FROM app.mate WHERE organization_id = DEMO_ORG_ID`
10. `DELETE FROM app.service_principal_environment WHERE organization_id = DEMO_ORG_ID`
11. `DELETE FROM app.service_principal WHERE organization_id = DEMO_ORG_ID`
12. `DELETE FROM app.membership WHERE organization_id = DEMO_ORG_ID`
13. `DELETE FROM app.app_user WHERE id = DEMO_USER_ID`
14. `DELETE FROM app.environment WHERE id = DEMO_ENV_ID`
15. `DELETE FROM app.organization WHERE id = DEMO_ORG_ID`

Then insert everything in reverse order. Any table omitted from this list that the builder encounters should be added in the right position.

The Supabase user is deleted and recreated outside the database transaction (it cannot be transacted). If the database transaction fails, the script logs the error and exits non-zero; the Supabase user is in an inconsistent state and the operator must re-run.

## Environment variables

| Variable | Required | Default | Purpose |
|---|---|---|---|
| `SUPABASE_URL` | Yes | — | Supabase project URL |
| `SUPABASE_SECRET_KEY` | Yes | — | Supabase service-role key (admin access) |
| `POSTGRES_DATABASE_URL` | Yes | — | Direct PostgreSQL connection (same DB Supabase uses) |
| `DEMO_EMAIL` | No | `demo@dead-reckoning.test` | Demo account email |
| `DEMO_PASSWORD` | No | `demo-dead-reckoning-2026` | Demo account password |

The script refuses to run if `NODE_ENV` is `"production"`. It logs the host part of `POSTGRES_DATABASE_URL` (without password) on startup.

## Script location and invocation

**File:** `apps/api/scripts/demo-seed.ts`

**Root package.json entry:**
```json
"demo:seed": "tsx apps/api/scripts/demo-seed.ts"
```

The script uses `npx tsx` via the existing `tsx` dev-dependency already present in the workspace for `live-session-check.ts`.

The script imports only: `node:crypto`, `@supabase/supabase-js`, and `pg`. All three are already workspace dependencies.

## What is not built

No new API endpoints, no new migrations, no changes to any existing TypeScript module, no new database tables, and no browser automation code.
