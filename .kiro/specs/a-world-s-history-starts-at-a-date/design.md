# Design Document: A World's history starts at a date

## Overview

One nullable `date` on `app.environment`, `history_starts_on`, is the setting. Null means the beginning. The date is in the World's time zone and starts at local midnight, so the whole first day is included.

Every read of a record with a time of its own gains the same rule: the record is visible when its time is at or after local midnight of `history_starts_on`. The rule is applied in the repositories and in the few pure functions that build what a Mate or an episode is given. Nothing is deleted, so moving the date back makes the records readable again.

The records that are one rewritten aggregate rather than rows with a time — each Mate's beliefs, goals and relationships, and the World's running summary — are handled by one definer function, `app.set_history_start`. Moving the date later takes a Snapshot and resets them in the same transaction. Moving it back restores the Snapshot. Memories and Person_Record entries are not reset: they have times, are filtered like any other record, and are preserved when a filtered continuity is saved.

The setting is separate from `channel_public_from`. A visitor gets the later of the two; a private Channel stays private.

## Architecture

### What exists already

| Piece | Where | What this story does with it |
|---|---|---|
| `app.environment`, with `time_zone`, `channel_public_from`, `created_at` | `packages/postgres/migrations/1762100000000_initial_schema.sql`, `1762100000009_media_and_episodes.sql`, `1762100000095_channel_public_from.sql` | Adds `history_starts_on date`. |
| `app.mate.continuity` (memories, beliefs, goals, relationships, people) | `1762100000000_initial_schema.sql`; grounded shapes in `packages/application/src/memory.ts` | Memories and `people[].learned` are filtered by their times; beliefs, goals and relationships are reset and restored. |
| `app.world_summary` and `app.world_summary_version` | `1762100000023_world_summary.sql`, `1762100000054_summary_thoughts_cursor.sql`, `1762100000096_episodes_tell_the_world_s_story.sql` | The summary is reset and restored. Versions stay, and episode reads filter them by `saved_at`. |
| `app.world_fact`, `app.world_decision` and their chains | `1762100000040_world_fact.sql`, `1762100000069_world_fact_history.sql`, `1762100000087_world_decisions.sql` | Filtered by `established_at`; the visible chain is what `history`, `changes` and `firstAt` report. |
| `app.channel_message`, `app.observation`, `app.action_record`, `app.media_object`, `app.mate_thought`, `app.character_turn`, `app.body_fact`, `app.body_search`, `app.episode` | their migrations | Filtered by their own time columns. |
| `PgWorldRepository.loadWorkspace` | `packages/postgres/src/world-repository.ts` | Reads the setting and filters the workspace: Channel, timeline, device readings, reports, Body_Facts, Body_Searches, last spoken, own moves and recent stills. |
| `PgChannelRepository` | `packages/postgres/src/channel-repository.ts` | Gains an optional `from` on the reads the World, the Mates and the member pages use. |
| `PgDeviceActionRepository` | `packages/postgres/src/device-action-repository.ts` | `latest`, `proposals` and `recentActionsForMate` gain an optional `from`. |
| `PgEpisodeRepository.loadDay`, `dayContinuity`, `list` | `packages/postgres/src/episode-repository.ts` | A day before the date is not read; a visible day excludes earlier records and summary versions; the list takes a first local date. |
| `PgCharacterTurnRepository` | `packages/postgres/src/character-turn-repository.ts` | The legacy path reads filtered continuity and merges hidden entries back on save. |
| `PgWorldService` (visitors) | `apps/api/src/animates-world.ts` | Uses Effective_Public_From for lines, earlier turns, actions, stills, clips and episodes. |
| `UserWorldsService` (members) | `apps/api/src/user-worlds.ts` | Passes the history start to every read, filters the Mate inner life, and lists episodes from the date. |
| `channel-work.ts` (the Mates) | `apps/api/src/channel-work.ts` | Every read takes the history start; recall, consolidation and reflection use the filtered continuity; saves preserve hidden entries. |
| `WorldSettings` | `apps/mission-control/src/MakerPages.tsx` | Gains the "History starts" date. |
| `PATCH /api/worlds/:environmentId` | `apps/api/src/app.ts` | Accepts `historyStartsOn`. |
| `runDailyEpisode` | `packages/episodes/src/daily-job.ts` | Skips a day before the date. |
| World isolation manifest | `packages/postgres/src/world-isolation-manifest.ts` | Gains the Snapshot table. |

### The migration: `1762100000NNN_a_world_s_history_starts_at_a_date.sql`

Confirm the number at build time: the next free number on `origin/main` and in every open story branch. It is 098 on `origin/main` at the time of writing. Add one migration, never edit an existing one, update `packages/postgres/MIGRATIONS.md` in the same commit, and give it a `-- Down Migration` section.

```sql
-- Up Migration
ALTER TABLE app.environment ADD COLUMN history_starts_on date;
COMMENT ON COLUMN app.environment.history_starts_on IS
  'The first day of the World''s history, in its time zone; none means the beginning (A World''s history starts at a date).';

CREATE TABLE app.world_history_reset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  history_starts_on date NOT NULL,
  summary text NOT NULL DEFAULT '',
  through_sequence bigint NOT NULL DEFAULT 0,
  thoughts_through timestamptz,
  continuities jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(continuities) = 'object'),
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id)
);
CREATE INDEX world_history_reset_scope_idx
  ON app.world_history_reset (organization_id, environment_id, history_starts_on);

GRANT SELECT ON app.world_history_reset TO dead_reckoning_runtime;
ALTER TABLE app.world_history_reset ENABLE ROW LEVEL SECURITY;
ALTER TABLE app.world_history_reset FORCE ROW LEVEL SECURITY;
CREATE POLICY world_history_reset_select ON app.world_history_reset
  FOR SELECT TO dead_reckoning_runtime
  USING (app.principal_has_environment_scope(organization_id, environment_id));
```

The function is the only writer. It is `SECURITY DEFINER`, checks the caller, and does the whole change in the caller's transaction:

```sql
CREATE FUNCTION app.set_history_start(target_environment_id uuid, starts_on date)
RETURNS void
LANGUAGE plpgsql
VOLATILE
SECURITY DEFINER
SET search_path = pg_catalog, app
AS $$
DECLARE
  world app.environment%ROWTYPE;
  snap app.world_history_reset%ROWTYPE;
BEGIN
  SELECT * INTO world FROM app.environment WHERE id = target_environment_id;
  IF NOT FOUND OR NOT (app.interactive_role_allows(world.organization_id, ARRAY['administrator'])
                       AND app.principal_has_environment_scope(world.organization_id, world.id)
                       AND app.operation_is('tenant_admin')) THEN
    RAISE EXCEPTION USING ERRCODE = '42501', MESSAGE = 'only the owner sets when the World''s history starts';
  END IF;
  IF starts_on IS NOT DISTINCT FROM world.history_starts_on THEN
    RETURN;
  END IF;

  IF starts_on IS NOT NULL AND (world.history_starts_on IS NULL OR starts_on > world.history_starts_on) THEN
    -- Moving later: one Snapshot, then one Reset.
    INSERT INTO app.world_history_reset (
      organization_id, environment_id, history_starts_on, summary, through_sequence, thoughts_through, continuities)
    SELECT world.organization_id, world.id, starts_on,
           coalesce(s.summary, ''), coalesce(s.through_sequence, 0), s.thoughts_through,
           coalesce((
             SELECT jsonb_object_agg(m.id::text, jsonb_build_object(
               'beliefs', coalesce(m.continuity->'beliefs', '[]'::jsonb),
               'goals', coalesce(m.continuity->'goals', '[]'::jsonb),
               'relationships', coalesce(m.continuity->'relationships', '[]'::jsonb)))
             FROM app.mate AS m
             WHERE m.organization_id = world.organization_id AND m.environment_id = world.id
           ), '{}'::jsonb)
    FROM (SELECT 1) AS one
    LEFT JOIN app.world_summary AS s
      ON s.organization_id = world.organization_id AND s.environment_id = world.id;

    UPDATE app.mate
    SET continuity = jsonb_set(jsonb_set(jsonb_set(continuity,
          '{beliefs}', '[]'::jsonb), '{goals}', '[]'::jsonb), '{relationships}', '[]'::jsonb),
        version = version + 1, updated_at = now()
    WHERE organization_id = world.organization_id AND environment_id = world.id;

    UPDATE app.world_summary
    SET summary = '', through_sequence = 0, thoughts_through = NULL, updated_at = now()
    WHERE organization_id = world.organization_id AND environment_id = world.id;
  ELSE
    -- Moving earlier, or clearing: restore the first Snapshot after the new date, and consume every later one.
    SELECT * INTO snap FROM app.world_history_reset
    WHERE organization_id = world.organization_id AND environment_id = world.id
      AND (starts_on IS NULL OR history_starts_on > starts_on)
    ORDER BY history_starts_on ASC
    LIMIT 1;
    IF FOUND THEN
      UPDATE app.mate AS m
      SET continuity = jsonb_set(jsonb_set(jsonb_set(m.continuity,
            '{beliefs}', coalesce(snap.continuities->(m.id::text)->'beliefs', '[]'::jsonb)),
            '{goals}', coalesce(snap.continuities->(m.id::text)->'goals', '[]'::jsonb)),
            '{relationships}', coalesce(snap.continuities->(m.id::text)->'relationships', '[]'::jsonb)),
          version = m.version + 1, updated_at = now()
      WHERE m.organization_id = world.organization_id AND m.environment_id = world.id
        AND snap.continuities ? (m.id::text);

      INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence, thoughts_through)
      VALUES (world.organization_id, world.id, snap.summary, snap.through_sequence, snap.thoughts_through)
      ON CONFLICT (organization_id, environment_id) DO UPDATE
        SET summary = EXCLUDED.summary, through_sequence = EXCLUDED.through_sequence,
            thoughts_through = EXCLUDED.thoughts_through, updated_at = now();
    END IF;

    DELETE FROM app.world_history_reset
    WHERE organization_id = world.organization_id AND environment_id = world.id
      AND (starts_on IS NULL OR history_starts_on > starts_on);
  END IF;

  UPDATE app.environment SET history_starts_on = starts_on, updated_at = now() WHERE id = world.id;
END;
$$;
REVOKE ALL ON FUNCTION app.set_history_start(uuid, date) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.set_history_start(uuid, date) TO dead_reckoning_runtime;

-- Down Migration
DROP FUNCTION app.set_history_start(uuid, date);
DROP TABLE app.world_history_reset;
ALTER TABLE app.environment DROP COLUMN history_starts_on;
```

Notes:

- `history_starts_on` is a `date`, so the start is local midnight in the World's time zone. Reads compute the instant as `(history_starts_on::timestamp AT TIME ZONE time_zone)` in SQL. No JavaScript time-zone arithmetic is needed.
- The Snapshot stores only Derived_Continuity, not memories or people. It is small, and it is the only part that cannot be filtered.
- Restoring replaces beliefs, goals and relationships with the Snapshot's. Anything the Mates formed after the Reset is replaced; the story's "rebuilt from the memories that remain" then continues from the restored state. This is a Decided Point.
- The summary version trigger (`1762100000096`) appends the Reset and the restore as versions. Episode reads filter versions by `saved_at`, so a version from before the date is never used.
- The function is also the authorization check; `WorldSetupRepository.setHistoryStart` calls it under `tenant_admin`.

### The pure continuity helpers: `packages/domain/src/history.ts`

Exported from `packages/domain/src/index.ts`. They are pure and take an ISO instant or null.

```ts
export type ContinuityRecord = Readonly<Record<string, unknown>>;

/**
 * A copy of continuity with only what is at or after `from`: memories by `createdAt`, and each person's `learned`
 * entries by `at`. Beliefs, goals, relationships and every other key are unchanged. A missing or unreadable time is
 * before `from`. Null returns the continuity as it is.
 */
export function continuitySince(continuity: ContinuityRecord, from: string | null): ContinuityRecord;

/**
 * The continuity to save after a writer worked on `next`, which may have been filtered. Memories and Person_Record
 * entries from before `from` come from `stored` and are never lost; `next` wins for everything it holds. Beliefs,
 * goals, relationships and every other key come from `next`. Null returns `next`.
 */
export function mergeContinuitySince(
  stored: ContinuityRecord,
  next: ContinuityRecord,
  from: string | null,
): ContinuityRecord;
```

`continuitySince` keeps a person's record and name even when every `learned` entry is filtered. `mergeContinuitySince` merges `learned` entries per `memberUserId`, de-duplicated by their JSON, and keeps a stored person that `next` dropped only when that person still has a hidden entry.

### The repositories

#### `world-repository.ts`

`WorkspaceSnapshot.environment` gains optional `historyStartsOn: string | null` and `historyStartsAt: string | null` (optional so existing fixtures and older servers read as none). `loadWorkspace` selects:

```sql
SELECT id, slug, name, description, experience, time_zone, theme, theme_prompt, director, created_at,
       channel_public_from, history_starts_on,
       (history_starts_on::timestamp AT TIME ZONE time_zone) AS history_starts_at
FROM app.environment WHERE organization_id = $1 AND id = $2
```

A `dateOnly(value)` helper turns a `date` into `YYYY-MM-DD`; `isoTime` turns the instant into ISO. Let `from` be that instant.

Every query in `loadWorkspace` that reads a time-stamped record gains `AND ($n::timestamptz IS NULL OR <time> >= $n::timestamptz)` with `from`:

| Query | Time |
|---|---|
| `reports` | `observation.received_at` |
| `turns` (timeline) | `character_turn.created_at` |
| `unanswered` (timeline) | `observation.received_at` |
| `channel` (`recent`) | `channel_message.created_at` |
| device `last_spoken` | `action_record.finished_at` |
| device `body_facts` | `body_fact.created_at` |
| device `body_searches` | `body_search.started_at` |
| device `last_own_move_at`, `recent_stills` | `observation.received_at` |
| capability `latest` lateral | `observation.received_at` |

`readChannelSetting` returns `historyStartsOn` and `historyStartsAt` beside `channelPublicFrom` and `timeZone`, using the same SQL expression. `ChannelSetting`'s new fields are optional.

#### `channel-repository.ts`

`WorldDirection` gains optional `historyStartsAt`. `direction` selects `history_starts_on` and `(history_starts_on::timestamp AT TIME ZONE time_zone) AS history_starts_at` and returns the instant.

The following methods gain a last optional `from?: string | null` and add `AND ($n::timestamptz IS NULL OR <time> >= $n::timestamptz)`. Undefined and null both mean no filter, so existing callers and in-memory stand-ins keep working.

| Method | Time filtered |
|---|---|
| `recent(environmentId, limit?, from?)` | `channel_message.created_at` |
| `channelBefore(environmentId, before, limit?, from?)` | `channel_message.created_at` (already has `from` for the public rule) |
| `channelAfter(environmentId, after, limit?, from?)` | `channel_message.created_at` |
| `since(environmentId, sequence, limit?, from?)` | `channel_message.created_at` |
| `observation(environmentId, id, from?)` | `observation.received_at` |
| `stillKey(environmentId, mediaIds, from?)` | `coalesce(media_object.captured_at, media_object.created_at)` |
| `clip(environmentId, clipId, from?)` | `coalesce(media_object.captured_at, media_object.created_at)` |
| `publicStillKey(environmentId, mediaId, from)` | also `coalesce(s.captured_at, s.created_at)` on the still itself |
| `publicClipKey(environmentId, clipId, from)` | also `coalesce(c.captured_at, c.created_at)` on the clip itself |
| `clipIds(environmentId, mediaIds, from?)` | `coalesce(media_object.captured_at, media_object.created_at)` |
| `detectionClips(environmentId, observationIds, from?)` | `coalesce(media_object.captured_at, media_object.created_at)` on the clip |
| `deviceClips(environmentId, providerId, limit?, from?)` | `observation.received_at` |
| `deviceCards(environmentId, providerId, limit?, from?)` | `channel_message.created_at` |
| `recentThoughtsFor(environmentId, mateId, limit, from?)` | `mate_thought.created_at` |
| `unreflectedThoughts(environmentId, from?)` | `mate_thought.created_at` |
| `lastSaidBy(environmentId, mateId, from?)` | `channel_message.created_at` |
| `memberMessageContext(environmentId, messageId, from?)` | the previous member line's `channel_message.created_at` |
| `readingsBetween(environmentId, providerId, after, upTo, limit?, from?)` | `observation.received_at` |
| `sharedReadings(environmentId, from?)` | `observation.received_at` |
| `crew(environmentId, from?)` | passes `from` to `#latest`, `#senseReadings`, `#knowledge` and `#withFactCounts` |
| `worldFacts(environmentId, from?)` | `world_fact.established_at`, in the active query and in both parts of the chain query |
| `worldDecisions(environmentId, from?)` | `world_decision.established_at`, in the active query and in both parts of the chain query |

For `worldFacts` and `worldDecisions`, the stored `changes` and `firstAt` count the whole chain. When `from` is set, they are computed from the visible chain instead: `changes` is the visible history's length, and `firstAt` is the oldest visible earlier state's `establishedAt`, or the record's own `establishedAt` when no earlier state is visible. This keeps a pre-start chain from being described.

`clipsOf` in `apps/api/src/animates-world.ts` gains `from?: string | null` and passes it to `clipIds` and `detectionClips`; its callers pass the effective public time (visitors) or the history start (members). `deviceClips`' still subquery also filters `coalesce(s.captured_at, s.created_at)`.

`crew` returns the full continuity, as it does today. Filtering continuity is the caller's job, so a save never starts from a filtered aggregate by accident. Its Body reads are filtered: `#latest`, `#senseReadings`, `#knowledge` (Body_Facts) and `#withFactCounts`.

#### `device-action-repository.ts`

`latest(environmentId, from?)`, `proposals(environmentId, messageIds?, from?)` and `recentActionsForMate(environmentId, mateId, limit, from?)` add `AND ($n::timestamptz IS NULL OR a.created_at >= $n::timestamptz)`.

#### `world-setup-repository.ts`

```ts
/** A History_Starts_On date as YYYY-MM-DD. Refuses anything else, including a rolled-over day. */
export function validHistoryStartsOn(value: unknown): string;

setHistoryStart(environmentId: string, startsOn: string | null): Promise<void>;
```

`setHistoryStart` calls `#assertScope`, validates, and runs `SELECT app.set_history_start($1, $2::date)`. The function's `42501` is the owner check's second line of defence. `validHistoryStartsOn` is exported from `packages/postgres/src/index.ts` for `app.ts`.

#### `character-turn-repository.ts` (the legacy path)

`loadMates` joins `app.environment` and selects `(history_starts_on::timestamp AT TIME ZONE time_zone) AS history_starts_at`, then returns `continuitySince(continuity, from)`. `persistTurn` reads the stored continuity `FOR UPDATE` with the same expression, computes `mergeContinuitySince(stored, mate.continuity, from)`, and saves the merged value. This is the only place the legacy path changes.

### The public service: `PgWorldService`

`publicFrom(setting)` becomes:

```ts
// channelPublicFrom absent or invalid -> private. Otherwise the later of it and historyStartsAt.
export function publicFrom(setting: Readonly<{
  channelPublicFrom?: string | null; historyStartsAt?: string | null;
}>): Date | null;
```

`publicFromDate(setting)` returns the `YYYY-MM-DD` of that effective instant in the World's time zone, or null. Every existing use follows it: `getWorld`'s lines, earlier turns, actions and episodes; `channelBefore`; `still`; `clip`; and `episodeVideo`. `readChannelSetting` supplies the history fields. `channelPublic` stays `channelPublicFrom !== null`.

`episodes.list` is called with `{ approvedOnly: true, fromLocalDate: fromDate }`.

### The member service: `UserWorldsService`

- `getWorld` passes `snapshot.environment.historyStartsAt` to `deviceActions.latest(environmentId, from)` and `deviceActions.proposals(environmentId, undefined, from)`, and adds `historyStartsOn` to `world`.
- `channelBefore` and `channelAfter` read `readChannelSetting` in their transaction and pass `historyStartsAt` to the Channel read and to `proposals`.
- `getMateInnerLife` reads `readChannelSetting`, passes `historyStartsAt` to `recentThoughtsFor`, `recentActionsForMate` and `crew`, and builds beliefs, relationships, people and memories from `continuitySince(mate.continuity, from)`. `mateById` still returns the full continuity.
- `still` and `clipVideo` read `readChannelSetting` and pass `historyStartsAt` to `stillKey` and `clip`.
- `deviceActivity` and `deviceClips` read `readChannelSetting` and pass `historyStartsAt`.
- `listEpisodes` reads `readChannelSetting` and calls `episodes.list(environmentId, { fromLocalDate: historyStartsOn })`.
- `episodeVideo` reads `readChannelSetting` and answers Not found when `historyStartsOn` is set and the episode's `localDate` is before it.
- `makeEpisode` reads `readChannelSetting` and refuses a `localDate` before `historyStartsOn` with `UserWorldsError("invalid_input", "That day is before this World's history starts.")`.
- `MemberWorldView.world` gains optional `historyStartsOn`.

### The Mates: `channel-work.ts`

`loadScene` reads `direction` first, takes `from = direction?.historyStartsAt ?? null`, and returns `historyStartsAt` on the scene. It passes `from` to `crew`, `recent`, `worldFacts`, `worldDecisions`, `observation` and `stillKey`. `summary` needs no filter because it was reset.

`RecallTurn` gains optional `historyStartsAt`. `recall` starts with `continuitySince(upgradeContinuity(continuity), turn.historyStartsAt ?? null)`. `sceneRecallTurn` sets it from `scene.historyStartsAt`; `recallTurnFor` takes it as an argument, and the wrap-up passes `gathered.direction?.historyStartsAt ?? null`.

Every other job uses the same `from`, read from `direction` where the job does not already have a scene:

| Job | Reads that take `from` |
|---|---|
| `perceive` | `lastSaidBy`, `memberMessageContext`, `readingsBetween`, `since`, `deviceClips` (through `ownClips`), and the scene reads |
| `director_turn` | `recent` |
| `action_outcome` | `readingsBetween`, `observation` |
| `observation` | `observation`, `crew` |
| `mate_turn` | the scene reads |
| `wrap_up` | `since`, `unreflectedThoughts`, `worldFacts`, `worldDecisions`, `observation`, `crew` |
| `body_change` | `crew` |
| `search_step` | `crew`, `observation` |
| `heartbeat` | the scene reads, `sharedReadings`, `deviceActions.latest` |
| `consolidate` | `consolidationView`, `applyConsolidation`, `activeMemoryCount`, `consolidationDue` |

Consolidation is the one place a filtered continuity is saved. `consolidateMate` uses:

```ts
const from = first.direction?.historyStartsAt ?? null;
const view = consolidationView(continuitySince(first.mate.continuity, from));
// ...
const applied = applyConsolidation(continuitySince(mate.continuity, from), consolidation, { /* ... */ });
const merged = mergeContinuitySince(mate.continuity, applied.continuity, from);
// continuityForSave drops retired entries older than 30 days; merge once more so that cleanup never drops a hidden one.
const toSave = mergeContinuitySince(mate.continuity,
  continuityForSave(stampBeliefs(mate.continuity, merged, at.toISOString()), at), from);
```

Reflection uses the full `mate.continuity` for `grownContinuity` and `stampBeliefs`, so its save keeps every hidden memory; its model input is filtered through `recall` and `innerLife`. `activeMemoryCount` and `consolidationDue` are called on `continuitySince(continuity, from)`. The heartbeat's overdue check does the same.

`innerLife` and `turnInnerLife` take goals and relationships from the stored continuity, which the Reset emptied, and beliefs, memories and people from the filtered `RecallSet`.

### The Daily Episodes

`EpisodeRepository.list(environmentId, options)` gains `fromLocalDate?: string | null`:

```sql
AND ($3::date IS NULL OR local_date >= $3::date)
```

`loadDay` reads `history_starts_on` and `(history_starts_on::timestamp AT TIME ZONE time_zone) AS history_starts_at`. It returns null when `historyStartsOn` is set and `localDate` is before it. For a visible day:

- `historyFrom` is `historyStartsAt` (null when there is no setting), not the day's start, so facts and bearing memories from earlier visible days are still included.
- the facts query gains `AND ($n::timestamptz IS NULL OR f.established_at >= $n)` and its `earlier` join gains the same on `earlier.established_at`;
- `dayContinuity` gains `historyFrom` and starts each Mate's continuity from `continuitySince(continuity, historyFrom)`, so memories and cited memories from before the date are excluded while earlier visible days' memories can still bear on the day;
- the `world_summary_version` query gains `AND ($n::timestamptz IS NULL OR saved_at >= $n)`. When `historyStartsOn` is set and no version qualifies, `summaryAtStart` is empty rather than the current summary, so a summary from after the day is never read back as its start; without a history start the existing fallback to the current summary stays;
- the previous-episodes query gains `AND ($n::date IS NULL OR local_date >= $n)` with `historyStartsOn`, and its cover join gains the same media-time predicate as the media query;
- the media query gains `AND ($n::timestamptz IS NULL OR coalesce(captured_at, created_at) >= $n)` with `historyFrom`, so a picture captured before the date is not shown on a later observation;
- the earlier-lines query gains `AND m.created_at >= $n` with `historyFrom`, and both branches of the excluded-observations query gain `AND o.received_at >= $n`;
- observations, lines, thoughts and actions need no extra predicate, because a visible day starts at or after History_Start_Instant.

`dayContinuity`'s new `historyFrom` is optional and null in `apps/api/scripts/episode-days.ts` and in tests that build a day directly.

`runDailyEpisode` reads `workspace.environment.historyStartsOn`. When the day is before it, it returns `{ episodeId: null, localDate, status: "skipped", reason: "This day is before the World's history starts." }` without calling `beginEpisode`. `DailyJobResult.episodeId` becomes `string | null`. `makeEpisode` refuses the same date in the API.

### The web app

`MemberWorldView.world` gains optional `historyStartsOn`. `WorldSettings` adds optional `historyStartsOn` to `DetailsForm` as a string (`""` for none), saves it in the same Details form, and renders:

```tsx
<label htmlFor="setup-history-starts">History starts</label>
<input id="setup-history-starts" type="date" value={details.historyStartsOn}
  onChange={(event) => setDetails({ ...details, historyStartsOn: event.target.value })} />
<p className="muted">
  Nothing before this day is read, and nothing is deleted. Move it back to bring the old history back.
  Moving it later resets the Mates' beliefs, goals and relationships and the running summary.
</p>
```

`detailsBody` treats an absent `historyStartsOn` as `""` and sends it only when it changed: the date string, or null when cleared. The Public Channel fields keep their current behaviour.

### The API

`PATCH /api/worlds/:environmentId` accepts `historyStartsOn`:

- absent: unchanged;
- null: cleared;
- a string: `validHistoryStartsOn`, or 400 with "That isn't a date." and nothing saved.

It runs inside the existing `users.setup` callback, so it is owner-only and atomic with the rest of the Details form.

## Data Models

- `app.environment.history_starts_on date NULL` — null means the beginning.
- `app.world_history_reset` — one row per forward move: `history_starts_on`, the summary and its cursors, and `continuities` (a JSON object from mate id to `{beliefs, goals, relationships}`). RLS forced; members may select; no runtime writes; the definer function writes.
- No other table, column, policy or grant changes.

## Correctness Properties

### Property 1: No reader crosses the date

For any World, any History_Starts_On and any records before and after it, every read named in Requirement 3 returns only records at or after History_Start_Instant, and returns none of them when the date is none. Tested at the repository level for the Channel, observations, actions, media, thoughts, facts, decisions, Body_Facts and Body_Searches; at the service level for visitors, members, Mate inputs and episodes; and in the isolation suite for the Snapshot table.

**Validates: Requirements 3.1 to 3.7, 7.1, 7.4, 8.1 to 8.5.**

### Property 2: Filtering never deletes

For any continuity with memories and Person_Record entries on both sides of the date, `mergeContinuitySince(stored, continuitySince(stored, from), from)` returns every memory and every `learned` entry, and `continuitySince` of that result equals `continuitySince(stored, from)`. Tested in `packages/domain/src/history.test.ts` with generated continuities.

**Validates: Requirements 3.8, 4.1 to 4.5.**

### Property 3: A reset is undone by moving back

For any sequence of forward moves, a move back to a date restores the Snapshot tagged with the earliest reset after that date, deletes every later Snapshot, and leaves memories and Person_Records untouched. A following forward move takes a fresh Snapshot of the restored state. Tested against the database in `packages/postgres/src/world-history-start.integration.test.ts`.

**Validates: Requirements 5.1 to 5.7, 6.1 to 6.7.**

### Property 4: Episodes start at the date

For any World and date, the episode list holds only days on or after it, a day before it is not read or made, and a visible day contains no record from before History_Start_Instant. Tested in `packages/postgres/src/episode-history-start.integration.test.ts` and `packages/episodes/src/daily-history.test.ts`.

**Validates: Requirements 7.1 to 7.7.**

## Error Handling

- An invalid `historyStartsOn` is 400 and nothing is saved (Requirement 2.4).
- A non-owner is refused by `users.setup` before the function, and by the function itself (Requirements 2.3, 9.3).
- A direct request for a pre-start still, clip or episode video is Not found, indistinguishable from an unknown one (Requirement 3.6).
- A day before the date is skipped by the daily job and refused by the manual episode route (Requirement 7.3).
- A Snapshot that cannot be written fails the whole setting change, so a date never moves without its Reset (Requirement 5.1).

## Testing Strategy

- **Domain** (`packages/domain/src/history.test.ts`): Property 2; missing times are hidden; people keep their names; beliefs, goals and relationships pass through unchanged.
- **Database** (`packages/postgres/src/world-history-start.integration.test.ts`): the migration leaves every World at null; a forward move snapshots and resets, the same date does nothing, a second forward move snapshots the rebuilt state, a move back restores and consumes snapshots, a move to null restores the first, and a forward move after that snapshots the restored state; a non-owner and a background agent are refused; the Snapshot table's RLS and grants. `world-isolation.integration.test.ts` covers the new table.
- **Repositories** (`packages/postgres/src/history-reads.integration.test.ts`): each filtered read returns only post-start records and, after moving the date back, the earlier ones again; `worldFacts` and `worldDecisions` report only the visible chain; `loadWorkspace` filters the timeline, device readings, reports, Body_Facts and Body_Searches.
- **API** (`apps/api/src/world-history-start.test.ts`): the PATCH accepts a date and null, refuses a bad date and a non-owner; the member view carries the date; the public service uses the later of the two dates; a private Channel stays private; member Channel pages, timeline, device activity, clips, stills, Mate inner life and episodes follow the date; direct media and episode video are Not found.
- **Mates** (`apps/api/src/channel-work-history.test.ts`): a Mate is given only post-start lines, observations, facts, decisions, memories, people entries, Body_Facts and Body_Searches; the summary is empty after a reset; consolidation saves hidden memories back; the legacy character-turn path reads filtered memories and preserves them on save.
- **Episodes** (`packages/postgres/src/episode-history-start.integration.test.ts`, `packages/episodes/src/daily-history.test.ts`): a day before the date is null and skipped; the list excludes it; a visible day excludes earlier facts, memories, summary versions and previous episodes; the start day is included whole.
- **Web** (`apps/mission-control/src/Platform.test.tsx`): the Settings tab shows the date, sends it only when changed, sends null when cleared, and shows the explanatory line.
- Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` forwarded from `~/dead-reckoning-test.env`, and report the counts and that the database tests ran.

## Decided Points

1. **A date, not a time.** The story says "starts at a date", and a whole first day is what an owner means by it. Local midnight also makes the episode rule simple: a visible day is wholly visible. Decided for this spec; the owner can ask for a time later.
2. **Separate from Channel_Public_From.** One is for everyone and is a whole day; the other is for visitors and is a time. Merging them would make a public-Channel change hide history from the Mates, and a history change publish a private Channel. The effective visitor cutoff is the later of the two.
3. **Stored as `date`, converted in SQL.** `(history_starts_on::timestamp AT TIME ZONE time_zone)` is the one conversion, so a World that changes time zone keeps the same local start day.
4. **Filtered at read, never deleted.** This is what makes moving the date back exact. The cost is that every read must pass the date, which the design lists.
5. **Memories and people are filtered; beliefs, goals, relationships and the summary are reset.** Memories and `learned` entries have times. The others do not. People keep their names and only their `learned` entries are filtered.
6. **A save merges hidden entries back.** Filtering the aggregate in the repository would make the next save delete what the reader was not given. Filtering at the point of use, plus `mergeContinuitySince` in the two save paths that use a filtered continuity, keeps the stored record whole.
7. **Restore replaces Derived_Continuity.** Beliefs, goals and relationships formed after a Reset are replaced when the date moves back. They were formed from a truncated history; the restored state and the memories that return are the honest starting point. Memories and people are never replaced.
8. **Summary versions are filtered, not deleted.** The Reset and the restore each append a version through the existing trigger. Episode reads only use versions at or after the date.
9. **The legacy character-turn path is included.** `POST /api/observations` still feeds it, and it writes the same `app.mate.continuity`. It reads filtered memories and merges them back on save. The frozen investigation-checkpoint path is excluded because no current work queue fills it.
10. **Episodes are by local date.** The start day is included whole; earlier days are not listed, read, made or given as previous episodes. An episode already made is never remade by a date change.

## Security

- The Snapshot table is World-scoped, RLS forced, readable by members and writable only by the definer function. It is in the isolation manifest.
- The function checks `app.interactive_role_allows(..., ARRAY['administrator'])`, `app.principal_has_environment_scope` and `app.operation_is('tenant_admin')`, and is revoked from PUBLIC.
- No existing policy or grant is changed. `history_starts_on` is read and written through the existing environment policies and the function.
- Direct media and episode reads answer Not found for a hidden record, so they do not reveal that it exists.

## Inventory for the Pull Request

Every table, column, function, file, setting, endpoint and command the change adds or relies on. "Existing" names where it was found; "new" names the task that creates it.

| Item | Existing or new |
|---|---|
| `app.environment` | existing — `1762100000000_initial_schema.sql` |
| `app.environment.history_starts_on` | new — task 1.1 |
| `app.world_history_reset` | new — task 1.1 |
| `app.set_history_start(uuid, date)` | new — task 1.1 |
| `app.world_summary`, `app.world_summary_version` | existing — `1762100000023`, `1762100000096` |
| `app.mate.continuity` | existing — `1762100000000` |
| `app.world_fact`, `app.world_decision` | existing — `1762100000040`, `1762100000069`, `1762100000087` |
| `app.channel_message`, `app.observation`, `app.action_record`, `app.media_object`, `app.mate_thought`, `app.character_turn`, `app.body_fact`, `app.body_search`, `app.episode` | existing — their migrations |
| `continuitySince`, `mergeContinuitySince` | new — task 1.2, `packages/domain/src/history.ts` |
| `validHistoryStartsOn`, `WorldSetupRepository.setHistoryStart` | new — task 2.1 |
| `WorkspaceSnapshot.environment.historyStartsOn/historyStartsAt` | new — task 2.2 |
| `ChannelSetting.historyStartsOn/historyStartsAt`, `WorldDirection.historyStartsAt` | new — task 2.2 |
| `historyStartsAt`/`from` parameters on Channel, device-action and episode repository reads | new — tasks 2.2, 2.3 |
| `EpisodeRepository.list` `fromLocalDate` | new — task 4.1 |
| `PATCH /api/worlds/:environmentId` `historyStartsOn` | new — task 2.4 |
| `MemberWorldView.world.historyStartsOn` | new — task 2.4 |
| `RecallTurn.historyStartsAt` | new — task 3.1 |
| `runDailyEpisode` skip, `DailyJobResult.episodeId` nullable | new — task 4.2 |
| Settings "History starts" input | new — task 5.1 |
| `npm run build`, `npm run lint`, `npm test` | existing — `package.json`, `AGENTS.md` |
| `npm run scene:eval -- --scene demo --runs 3` | existing — `.kiro/skills/crew-evals/SKILL.md` |

## Open Questions for the Owner

None block the build. The two choices the epic left open are decided here: the setting is a date, and it is separate from Channel_Public_From (Decided Points 1 and 2). If the owner would rather have one setting, say so before the build starts.
