# Design Document: Character continuity views

## Overview

The story reads from three existing data sources and shows the result in one new UI panel. No model calls, no changes to any Mate's inputs or outputs. One migration adds a SELECT policy so members can read thoughts (see Checks).

```
GET /api/worlds/:env/mates/:mateId/continuity
  │
  ├─ app.mate.continuity (beliefs, relationships, people, memories)  ← already written by channel-work.ts
  ├─ app.mate_thought (thoughts, spoke flag)                         ← already written by channel-work.ts
  ├─ app.embodiment + app.provider (device availability)             ← already in the World view
  └─ app.action_record (recent Mate-initiated device actions)        ← already in the World view
        │
        ▼
  MateContinuityView ──▶ MateMindPanel (ChannelTab.tsx right column)
```

## What already exists

| Piece | File | Used by this story |
|---|---|---|
| `app.mate.continuity` JSONB with `beliefs`, `relationships`, `people`, `memories` | `packages/postgres/src/channel-repository.ts`: `crew()` loads the full column | Read for beliefs, relationships, people records, memories |
| `app.mate_thought` table | `packages/postgres/src/channel-repository.ts`: `thoughtsFor(env, mateId, sinceSequence)` reads all thoughts since a sequence | Read for recent thoughts; this story adds a N-limited variant (see New repository method below) |
| `isRetired()` | `packages/application/src/memory.ts` | Filter retired beliefs and memories |
| `DeviceActionSummary`, `DeviceActionView`, `deviceActionView()` | `apps/api/src/animates-world.ts` | Project recent actions |
| `deviceActions.proposals(environmentId)` in `PgDeviceActionRepository` | `packages/postgres/src/device-action-repository.ts` | Pattern for querying `app.action_record`; the new query adds `mate_id` filter and limit |
| `app.embodiment` join `app.provider` for device status | `packages/postgres/src/channel-repository.ts`: loaded inside `crew()` | Embodiment status |
| `CrewList` component with `deviceLink` prop | `apps/mission-control/src/Platform.tsx` | Panel opens from crew list click; `deviceLink` behavior changes — see CrewList changes |
| `ChannelTab` component | `apps/mission-control/src/ChannelTab.tsx` | Hosts the panel in the right column |
| `MissionControlMate` type with beliefs, relationships, memories | `apps/api/src/mission-control.ts` | Shows the already-working projection pattern |

## Crew list row: replacing the device link

`CrewList` currently accepts a `deviceLink` prop (A quiet Channel, Requirement 5): when given, each row is an `<a>` that links to the Mate's device page (or to `#crew` when the Mate has no device).

This story replaces that behavior. The `deviceLink` prop is removed from the call site in `ChannelTab.tsx`. Instead:

- In the Channel tab, every signed-in member sees each row as a `<button>` that calls `onSelect(mate.id)`.
- The Mind panel's Body section carries an "Open device" link (`/worlds/:id/devices/:deviceId`) for any Mate that has a device. Any call site that still passes `deviceLink` (such as other tabs) is unaffected; `ChannelTab.tsx` simply no longer passes it.

## API

### Access context

The endpoint runs inside one `runner.run(contextFor(membership, "tenant_read"), ...)` — the same context used by `getWorld`, which already calls `repositories.channel.crew()` under `tenant_read`. All reads in `getMateInnerLife` use that single context; there is no `character_read` context in this handler.

### Checks (run before writing the endpoint; result captured in migration)

`app.action_record` already has a broad SELECT policy (`action_record_select` in migration `1762100000002`) that allows any principal with environment scope, including interactive users. No new grant is needed for action records.

`app.mate_thought` only has a SELECT policy for `background_agent` with `character_write` (migration `1762100000050`). Members cannot select thoughts without a new policy.

**Migration `1762100000090_character_continuity_views.sql`** adds the missing policy:

```sql
-- Up Migration

-- Character continuity views: members read a Mate's thoughts in the new
-- continuity endpoint. The existing mate_thought_select_background_agent policy
-- covers the character agent; this policy covers signed-in members.
CREATE POLICY mate_thought_select_member ON app.mate_thought
  FOR SELECT TO dead_reckoning_runtime
  USING (
    app.current_principal_type() = 'interactive_user'
    AND app.principal_has_environment_scope(organization_id, environment_id)
    AND app.operation_is('tenant_read', 'tenant_admin')
  );

-- Down Migration

DROP POLICY mate_thought_select_member ON app.mate_thought;
```

No existing RLS policy is weakened or replaced.

### New endpoint

`GET /api/worlds/:environmentId/mates/:mateId/continuity`

Registered in `apps/api/src/app.ts` following the existing `send(reply, () => ...)` pattern used by all World routes:

```ts
api.get<{ Params: WorldParams & { mateId: string } }>(
  "/api/worlds/:environmentId/mates/:mateId/continuity",
  (request, reply) =>
    send(reply, () => users.getMateInnerLife(bearerToken(request), request.params.environmentId, request.params.mateId))
);
```

Implemented in `apps/api/src/user-worlds.ts` as `getMateInnerLife`.

### New repository method

Add `recentThoughtsFor(environmentId, mateId, limit)` to `PgChannelRepository` and its interface. Query:

```sql
SELECT * FROM app.mate_thought
WHERE organization_id = $1 AND environment_id = $2 AND mate_id = $3
ORDER BY created_at DESC, id DESC
LIMIT $4
```

`getMateInnerLife` calls this with `limit = 10` instead of calling `thoughtsFor(..., 0)` and sorting in memory. The existing `thoughtsFor` is unchanged; it is still used by `channel-work.ts`.

### `MateContinuityView` type (added to `apps/api/src/animates-world.ts`)

```ts
export type MateContinuityView = Readonly<{
  thoughts: readonly Readonly<{ text: string; reason: string; spoke: boolean; at: string; }>[];
  beliefs: readonly Readonly<{ summary: string; disposition: string; reason: string; }>[];
  relationships: readonly Readonly<{ otherName: string; summary: string; reason: string; }>[];
  people: readonly Readonly<{ name: string; learned: readonly string[]; }>[];
  memories: readonly Readonly<{ title: string; createdAt: string; }>[];
  embodiment: Readonly<{ label: string; status: "available" | "unavailable" | "unverified"; reason: string; }>;
  actions: readonly Readonly<{
    capability: string; state: DeviceActionView["state"]; outcome: DeviceActionView["outcome"];
    summary: string; at: string;
  }>[];
}>;
```

### `getMateInnerLife` in `user-worlds.ts`

Runs inside one `runner.run(contextFor(membership, "tenant_read"), ...)`:

1. Load all Mates in the environment via `repositories.channel.crew(environmentId)`. Find the one whose `id` matches `mateId`; return 404 if absent.
2. Load the Mate's recent thoughts: `repositories.channel.recentThoughtsFor(environmentId, mateId, 10)`.
3. Load the Mate's recent actions: query `app.action_record` where `organization_id = $org AND environment_id = $env AND mate_id = $mateId`, ordered by `created_at DESC, id DESC`, limit 5. These are Mate-initiated rows; "Try it" owner actions carry `requested_by = 'owner'` and have `mate_id` set to the owner's mate proxy or null — the `mate_id = $mateId` filter naturally excludes them. Map each row through `deviceActionView()`.
4. Project the response:
   - `thoughts`: map `recentThoughtsFor` rows to `{ text: thought.text, reason: thought.reason, spoke: thought.spoke, at: thought.createdAt }`.
   - `beliefs`: `continuity.beliefs` filtered by `!isRetired`, mapped to `{ summary, disposition, reason }`.
   - `relationships`: `continuity.relationships`, each `otherMateId` resolved to the other Mate's `name` from the loaded crew (fallback `"A Mate"`), mapped to `{ otherName, summary, reason }`.
   - `people`: `continuity.people`, mapped to `{ name, learned: person.learned.slice(-3).map(e => e.text) }`.
   - `memories`: `continuity.memories` filtered by `!isRetired`, sorted newest first, limit 20, mapped to `{ title, createdAt }`.
   - `embodiment`: from the `ChannelMate.body` field — when `body` is null, `{ label: "No device", status: "unavailable", reason: "This Mate has no Body yet." }`; otherwise use the existing embodiment status from the device view, following the same logic as `MissionControlMate.embodiment` in `mission-control.ts`.
   - `actions`: map the loaded action rows through `deviceActionView()`, then to `{ capability, state, outcome, summary, at }`.

## The page

### Where the panel lives

`ChannelTab.tsx` renders a right column next to the Channel. Today it holds `CrewList`. After this story, it holds either `CrewList` or `MateMindPanel`, depending on `selectedMateId`:

```
[ Channel (left column) ] [ CrewList or MateMindPanel (right column) ]
```

On a phone-width screen (below the layout's breakpoint), the two columns stack. The right column — either `CrewList` or `MateMindPanel` — appears below the Channel, full-width.

`ChannelTab.tsx` gains:
- `selectedMateId: string | null` state (starts null)
- Removes the `deviceLink` prop it currently passes to `CrewList` (the link moves into the panel)
- Passes `onSelect={(mateId) => setSelectedMateId(mateId)}` to `CrewList`
- When `selectedMateId !== null`, renders `<MateMindPanel worldId={environmentId} mateId={selectedMateId} mateName={...} deviceHref={...} onClose={() => setSelectedMateId(null)} />`
- When `selectedMateId === null`, renders `<CrewList ...>` as before

### `CrewList` changes

`CrewList` in `Platform.tsx` receives an optional `onSelect?: (mateId: string) => void`. When given, each Mate's row becomes a `<button>` (or wraps in one) rather than a plain `<li>` or `<a>`, and clicking calls `onSelect(mate.id)`. The `deviceLink` prop continues to exist on `CrewList` for other call sites; `ChannelTab.tsx` simply stops passing it.

### `MateMindPanel` component

New file: `apps/mission-control/src/MateMindPanel.tsx`.

```tsx
export function MateMindPanel({ worldId, mateId, mateName, deviceHref, onClose }: Readonly<{
  worldId: string;
  mateId: string;
  mateName: string;
  deviceHref?: string | undefined;
  onClose: () => void;
}>)
```

On mount it fetches `GET /api/worlds/${worldId}/mates/${mateId}/continuity` via `apiRequest`. It shows a loading state while the fetch is in flight and an error message if it fails.

Sections (each omitted when the array is empty, with a one-line "nothing yet" note instead):

| Section heading | Source field | What is shown |
|---|---|---|
| Thinking | `thoughts` | Each thought as a card: the text in its own voice, then a muted line: "Spoke from this" / "Kept this", and when |
| Believes | `beliefs` | Each belief: summary, disposition chip (suspected / supported / disputed / rejected / unresolved), reason muted |
| Knows | `relationships` | Each: other Mate's name in bold, summary, reason muted |
| Knows | `people` (merged into Knows section after relationships) | Each: person's name in bold, learned items as a short list |
| Remembers | `memories` | Titles in a compact list, newest first, with the date muted |
| Body | `embodiment` | Label and status badge (available → green, unavailable → red, unverified → amber), reason muted; when `deviceHref` is set, an "Open device" link |
| Actions | `actions` | Each: capability name, state badge, outcome if settled, summary, time muted |

The panel has a close button (×) in its header that calls `onClose`. It does not auto-refresh; a manual "Refresh" button re-fetches.

### CSS

All colors and fonts are expressed through the skin's CSS custom properties — no hardcoded hex values or font names. This makes the panel legible under the default look and under Dead Reckoning's skin without change.

New rules in `apps/mission-control/src/styles.css` (or a co-located `MateMindPanel.css`) under a `.mate-mind-panel` selector:
- Panel header with Mate name and close button
- Section headings
- Thought cards
- Disposition chips (one color per value, using CSS custom properties already defined in the skin)
- Status badges (available / unavailable / unverified)
- Loading and error states
- Full-width layout at phone-width breakpoints (no fixed widths; no horizontal overflow)
