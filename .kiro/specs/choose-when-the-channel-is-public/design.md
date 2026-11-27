# Design Document: Choose when the Channel is public

## Overview

One nullable column on `app.environment`, `channel_public_from`, holds the setting. The public World service (`PgWorldService` in `apps/api/src/animates-world.ts`) reads it and gives visitors only the Channel lines, earlier turns, actions and stills at or after that time. Daily episodes follow it by their day, on top of the owner's approval they already need. The owner sets it from the Settings tab through the existing `PATCH /api/worlds/:environmentId`. Members' reads (`apps/api/src/user-worlds.ts`) do not change.

The rule is applied in the public service, not in a row-level security policy. In production every visitor reads through one service principal for the showcase World, so the database cannot tell one visitor from another. The service is already where the public view hides members' notes, device setup and unapproved episodes.

## Architecture

### What exists already

- `PgWorldService.getWorld` loads the workspace snapshot and blanks `smallWorld.channel` (quick change, commit 00c54d0). Before that it kept every line and added each Mate line's public action with `publicActionsOf` and `withPublicAction`. `publicActionsOf` is still exported; `withPublicAction` was removed.
- `PgWorldService.channelBefore` returns no lines since the quick change. Before, it called `repositories.channel.channelBefore(environmentId, before, CHANNEL_PAGE)`.
- `PgWorldService.still(mediaId)` serves any available JPEG still of the World by id through `repositories.channel.stillKey`. Visitors could ask for a still that no line they can see shows.
- Outside the Channel, `projectWorld` gives stills to a device's steering views and recent stills and to a Mate's Body facts. The public `getWorld` already sets `steering` and `bodyKnowledge` to null, so a visitor is given no still outside the Channel, and limiting the stills route to Public_Stills breaks no picture a visitor can see. Earlier turns carry no pictures.
- Signed-in members read their World through `/api/worlds/:environmentId`, not `/api/world`, so the public rule never hides lines from a member.
- `GET /api/world/stills/:file` sends stills with `public, max-age=31536000, immutable`.
- `getWorld` lists episodes with `repositories.episodes.list(environmentId, { approvedOnly: true })`, so a visitor sees only episodes the owner approved. `episodeVideo(episodeId)` answers Not found unless the episode is approved and has a video. Each episode has a `localDate` (`YYYY-MM-DD`) in the World's time zone.
- `WorkspaceSnapshot.timeline` feeds `smallWorld.timeline`, which the Channel tab shows in its "Earlier turns" dialog (`EarlierTurns` in `Platform.tsx`). Each entry has an `at`.
- `MakerPages.tsx` hides the Channel tab when `member` is undefined (quick change).
- `PATCH /api/worlds/:environmentId` calls `users.setup`, which allows only the `administrator` role, then `worldSetup.updateWorld(environmentId, { name, description, timeZone })`.
- `WorldSettings` in `MakerPages.tsx` is the owner's form for name, description and time zone.

## Components and Interfaces

### The migration: `1762100000087_channel_public_from.sql`

Confirm the number is still free on `origin/main` and in every open story branch before writing it.

```sql
-- Up Migration
-- When a World's Channel becomes public to visitors; none means private (Choose when the Channel is public).
ALTER TABLE app.environment ADD COLUMN channel_public_from timestamptz;
-- Added without a default, so every existing World starts private (Requirement 1.3); new Worlds are public
-- from the moment they are created (Requirement 1.2).
ALTER TABLE app.environment ALTER COLUMN channel_public_from SET DEFAULT now();

-- Down Migration
ALTER TABLE app.environment DROP COLUMN channel_public_from;
```

Adding the column and its default in two statements matters: `ADD COLUMN ... DEFAULT now()` would fill every existing row and make every existing World public. `now()` in one transaction equals the row's `created_at`, which also defaults to `now()`. Every function that creates a World (`app.create_owned_world` and the others in migrations 007 and 049) inserts without naming the column, so each gets the default. No policy or grant changes. `packages/postgres/MIGRATIONS.md` gets one entry in the same commit.

### The repositories

- `world-repository.ts`: `loadWorkspace` selects `created_at` and `channel_public_from`, and `WorkspaceSnapshot.environment` gains `createdAt: string` and `channelPublicFrom: string | null`.
- `world-setup-repository.ts`: a new `setChannelPublicFrom(environmentId, from: string | null)` runs `UPDATE app.environment SET channel_public_from = $3, updated_at = now()` scoped to the Organization and World. Its input is checked before it reaches the database (below).
- `channel-repository.ts`:
  - `channelBefore(environmentId, before, limit, from?)`: when `from` is given, adds `AND created_at >= $5`. `more` is worked out from the same filtered query, so it is false once the next earlier line is before `from` (Requirement 3.2).
  - A new `publicStillKey(environmentId, mediaId, from)` returns the still's object key only when it is an available JPEG still and either a line at or after `from` lists it in `media_ids`, or it is in the `media_ids` of the result observation of an action whose `channel_message_id` is such a line and whose approval is not pending. Otherwise it returns null.

### The public service: `PgWorldService`

A helper, `publicFrom(snapshot): Date | null`, reads `snapshot.environment.channelPublicFrom`.

- `getWorld`: when `publicFrom` is null, `channel` and `timeline` are empty and `channelPublic` is false. Otherwise `channel` keeps only lines with `createdAt >= from`, each Mate line gets its action with `withPublicAction` (put back as it was), `timeline` keeps only entries with `at >= from`, and `channelPublic` is true. `publicActionsOf` is called only with the kept lines, so no action of a hidden line is read.
- `channelBefore(before)`: when private, `{ entries: [], more: false }`. Otherwise the code from before the quick change, passing `from` to the repository.
- `still(mediaId)`: reads the snapshot's setting; when private, null; otherwise `publicStillKey`. The route answers null as 404, the same as an unknown still (Requirement 3.6).
- Episodes: a helper `publicFromDate(snapshot): string | null` gives the `YYYY-MM-DD` of the setting in the World's time zone (`snapshot.environment.timeZone`, with `Intl.DateTimeFormat`), or null when private. `getWorld` keeps only approved episodes with `localDate >= publicFromDate`, and none when private; `YYYY-MM-DD` strings compare correctly as text. `episodeVideo(episodeId)` loads the World's setting in the same transaction as the episode and throws `WorkspaceUnavailableError`, answered as Not found, when the episode is not a Public_Episode (Requirement 4.2). No episode is made again or changed (Requirement 4.4).

`WorldView.smallWorld` gains `channelPublic: boolean`. `projectWorld` sets it true, because members always see the Channel, and the public service overrides it.

### The API

`PATCH /api/worlds/:environmentId` accepts an optional `channelPublicFrom`:

- absent: unchanged;
- `null`: private;
- a string: it must parse as a date and time (`Date.parse` not NaN, and it must carry an offset or `Z`), or the request is refused with 400 and "That isn't a date and time." The stored value is the parsed time.

It goes through `users.setup`, so only the owner can change it (Requirement 2.4). The member view (`MemberWorldView.world`) gains `channelPublicFrom: string | null` and `createdAt: string`.

The public stills route's cache header changes to `public, max-age=300`, so a still stops being served from caches within five minutes of the owner making the Channel private or moving the time later.

### The web app

- `MakerPages.tsx`: the Channel tab shows when `member !== undefined || view.smallWorld.channelPublic`. A visitor's Channel tab is read-only, as before 26 November 2026: no box to speak, no Approve or Decline.
- `WorldSettings`: a "Public Channel" switch and, while it is on, a "Show lines from" `datetime-local` input in the World's time zone, prefilled with `createdAt` when the switch is turned on. A line under it reads "Visitors see the Channel from this time, and the episodes you approve from that day on. Members always see all of it." The input shows and takes the time in the World's time zone (`view.timeZone`), not the browser's: the form turns the stored time into that zone's wall-clock time with `Intl.DateTimeFormat`, and turns the wall-clock time the owner picks back into an instant by working out that zone's offset at that moment. Saving sends `channelPublicFrom` as an ISO time with its offset, or `null`. A unit test covers a World in a time zone different from the test machine's.

## Data Models

One column: `app.environment.channel_public_from timestamptz NULL DEFAULT now()`. No new table.

## Correctness Properties

### Property 1: A visitor never reads a line before the setting

For any World, any setting (none or a time) and any set of lines with times before and after it, every line, earlier turn and action in the visitor's World view and in every page of earlier lines is at or after the setting, and none appears when the setting is none.

**Validates: Requirements 3.1, 3.2, 3.3, 3.5.**

Tested in `apps/api/src/choose-when-the-channel-is-public.test.ts` with generated times and settings, against the stub repositories the existing public tests use.

### Property 2: Paging stops at the setting

Paging back from the newest line with `more` until it is false returns exactly the lines at or after the setting, in order, with no repeats.

**Validates: Requirement 3.2.**

Tested in the same file, and against the database in `packages/postgres/src/channel-public-from.integration.test.ts`.

## Error Handling

- An invalid time in the PATCH is refused with 400, and nothing is saved (Requirement 2.5).
- A still that is not public, unknown, or of a private Channel is 404, with nothing that tells them apart.

## Testing Strategy

- **Database** (`channel-public-from.integration.test.ts`): the migration leaves existing Worlds at null and gives a new World its creation time; `channelBefore` with `from` filters and sets `more`; `publicStillKey` returns a key for a line's still and an action's picture on a public line, and null for one before the time, for a pending action, and for a still on no line; the Down drops the column. Uses the test database, named `dr_ccp_…` if a throwaway one is made, left for the owner to drop.
- **API**: the PATCH accepts a time and `null`, refuses a bad time with 400, and refuses a non-owner as other setup changes are refused; the member view carries the two fields.
- **The six rewritten tests** (Requirement 6.1), each with the World public from its creation time:

| Test | Today | After |
|---|---|---|
| `a-quiet-channel.test.ts` "gives the public snapshot what a Mate's action did and how it went, and nothing more" | fails: no lines | passes with the setting at creation time |
| `a-quiet-channel.test.ts` "gives the public earlier lines the same action, and none for a request waiting for approval or for a Card" | fails | same |
| `a-quiet-channel.test.ts` "reads no actions for a page with no Mate line" | fails | same |
| `people-in-the-channel.test.ts` "pages through the public Channel, and shows people with their portraits" | fails | same |
| `Platform.test.tsx` "shows the crew, devices, honest capability status, and an empty episode state" | fails | the visitor view carries `channelPublic: true` |
| `Platform.test.tsx` "shows a visitor the public World read-only: no box to speak, no Approve or Decline, no setup tabs" | fails | same, and the Channel tab shows read-only |

These are the six tests that failed on main on 27 November 2026 (66 tests in the three files, 60 passing). Only tests that fail because of the quick change are changed. Test fixtures that build a `WorldView` or `MemberWorldView` by hand may need the new fields added to type-check; that is the only other change allowed, and the pull request lists those files.

- **New tests** (Requirement 6.2): the properties above; private shows no lines, turns, actions, stills or episodes; an approved episode is listed from the setting's date on, in a World whose time zone puts that date on a different day from UTC, and not before it; an unapproved one never is; the video of an episode that is not public answers Not found, the same as an unknown one; the Channel tab is absent for a visitor when private and present when public; `WorldSettings` shows the switch and the time and sends `null` or an ISO time.
- Run `npm run build`, `npm run lint` and `npm test` with `POSTGRES_TEST_DATABASE_URL` on the command line, and report the count and that the database tests ran. The `tapo-local.integration.test.ts` Down check fails on main today for its own reason; report it as failing before and after, unchanged.

## Decided Points

1. **One value, not a mode and a time.** None is private and a time is public from then; "all public" is the creation time. Decided by the owner on 27 November 2026.
2. **New Worlds public, existing Worlds private.** The owner asked for public by default. Existing Worlds start private so shipping this publishes nothing that is hidden today; the owner turns the cottage World public and picks a time.
3. **Members' messages stay public on public lines**, with name and portrait, as before the quick change. Decided by the owner on 27 November 2026.
4. **Applied in the public service.** Visitors share one service principal, so a policy cannot tell them apart; the public service already hides the rest of what visitors don't see.
5. **Earlier turns follow the same rule.** They are shown in the Channel tab, so they are part of what the setting covers.
6. **Episodes follow the setting by their day, and are never made again.** An episode tells one day, so the setting's date is what applies to it, and the owner's approval covers the cutoff day, which may tell of a few lines before the time. Remaking episodes to leave out earlier lines would spend model calls and a render each time the setting moved, and would change episodes already approved or posted. Decided by the owner on 27 November 2026.

## Security

- A visitor can no longer fetch a still by id unless a public line shows it. Before 26 November 2026 any still of the showcase World could be fetched by anyone who had its id.
- No policy, grant or function changes; the column is read and written through the existing scoped repositories.
- Paging cannot show that older lines exist: `more` comes from the filtered query.
- The owner-only rule for the setting is the existing `users.setup` check.

## Open Questions for the Owner

None block the build.

- Once merged and deployed, the cottage World stays private until you set a time in Settings.
