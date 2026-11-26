# Design Document: Character continuity views

## Overview

The story reads from three existing data sources and shows the result in one new UI panel. No model calls, no migration, no changes to any Mate's inputs or outputs.

```
GET /api/worlds/:env/mates/:mateId/continuity
  │
  ├─ app.mate.continuity (beliefs, relationships, people, memories)  ← already written by channel-work.ts
  ├─ app.mate_thought (thoughts, spoke flag)                         ← already written by channel-work.ts
  ├─ app.embodiment + app.provider (device availability)             ← already in the World view
  └─ app.action_record (recent device actions)                       ← already in the World view
        │
        ▼
  MateContinuityView ──▶ MateMindPanel (ChannelTab.tsx right column)
```

No new tables. No new migrations.

## What already exists

| Piece | File | Used by this story |
|---|---|---|
| `app.mate.continuity` JSONB with `beliefs`, `relationships`, `people`, `memories` | `packages/postgres/src/channel-repository.ts`: `crew()` loads the full column | Read for beliefs, relationships, people records, memories |
| `app.mate_thought` table | `packages/postgres/src/channel-repository.ts`: `thoughtsFor(env, mateId, sinceSequence)` | Read for recent thoughts |
| `isRetired()` | `packages/application/src/memory.ts` | Filter retired beliefs and memories |
| `DeviceActionSummary`, `DeviceActionView`, `deviceActionView()` | `apps/api/src/animates-world.ts` | Project recent actions |
| `deviceActions.proposals(environmentId)` in `PgDeviceActionRepository` | `packages/postgres/src/device-action-repository.ts` | Basis for recent-actions-for-mate query |
| `app.embodiment` join `app.provider` for device status | `packages/postgres/src/channel-repository.ts`: loaded inside `crew()` | Embodiment status |
| `CrewList` component | `apps/mission-control/src/Platform.tsx` | Panel opens from crew list click |
| `ChannelTab` component | `apps/mission-control/src/ChannelTab.tsx` | Hosts the panel in the right column |
| `MissionControlMate` type with beliefs, relationships, memories | `apps/api/src/mission-control.ts` | Shows the already-working projection pattern |

## API

### New endpoint

`GET /api/worlds/:environmentId/mates/:mateId/continuity`

Requires a valid member session (`contextFor(membership, "tenant_read")`).

Registered in `apps/api/src/app.ts` as:

```ts
api.get<{ Params: WorldParams & { mateId: string } }>(
  "/api/worlds/:environmentId/mates/:mateId/continuity",
  (request, reply) =>
    reply.send(users.getMateInnerLife(bearerToken(request), request.params.environmentId, request.params.mateId))
);
```

Implemented in `apps/api/src/user-worlds.ts` as `getMateInnerLife`.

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
2. Load the Mate's recent thoughts: `repositories.channel.thoughtsFor(environmentId, mateId, 0)`, take the newest 10 (sort by `createdAt` descending).
3. Load the Mate's recent actions: query `app.action_record` where `environment_id = $env AND mate_id = $mateId`, ordered by `created_at DESC`, limit 5. Map each row through `deviceActionView()`.
4. Project the response:
   - `thoughts`: map `thoughtsFor` rows to `{ text: thought.text, reason: thought.reason, spoke: thought.spoke, at: thought.createdAt }`.
   - `beliefs`: `continuity.beliefs` filtered by `!isRetired`, mapped to `{ summary, disposition, reason }`.
   - `relationships`: `continuity.relationships`, each `otherMateId` resolved to the other Mate's `name` from the loaded crew (fallback `"A Mate"`), mapped to `{ otherName, summary, reason }`.
   - `people`: `continuity.people`, mapped to `{ name, learned: person.learned.slice(-3).map(e => e.text) }`.
   - `memories`: `continuity.memories` filtered by `!isRetired`, sorted newest first, limit 20, mapped to `{ title, createdAt }`.
   - `embodiment`: from the `ChannelMate.body` field — when `body` is null, `{ label: "No device", status: "unavailable", reason: "This Mate has no Body yet." }`; otherwise use the existing embodiment status from the device view, following the same logic as `MissionControlMate.embodiment` in `mission-control.ts`.
   - `actions`: map the loaded action rows through `deviceActionView()`, then to `{ capability, state, outcome, summary, at }`.

**Check first:** `crew()` already reads `app.mate` under the member's RLS context (`character_read`). Confirm it also reads `app.mate_thought` and `app.action_record` under a compatible grant before the endpoint goes in. If a grant is missing, stop and ask.

## The page

### Where the panel lives

`ChannelTab.tsx` renders a right column next to the Channel. Today it holds `CrewList`. After this story, it holds either `CrewList` or `MateMindPanel`, depending on `selectedMateId`:

```
[ Channel (left column) ] [ CrewList or MateMindPanel (right column) ]
```

`ChannelTab.tsx` gains:
- `selectedMateId: string | null` state (starts null)
- Passes `onSelect={(mateId) => setSelectedMateId(mateId)}` to `CrewList`
- When `selectedMateId !== null`, renders `<MateMindPanel worldId={environmentId} mateId={selectedMateId} mateName={...} onClose={() => setSelectedMateId(null)} />`
- When `selectedMateId === null`, renders `<CrewList ...>` as before

### `CrewList` changes

`CrewList` in `Platform.tsx` receives an optional `onSelect?: (mateId: string) => void`. When given, each Mate's row becomes a `<button>` (or wraps in one) rather than a plain `<li>`, and clicking calls `onSelect(mate.id)`. The crew list already renders Mates' names and portraits; the button role and focus ring come from the existing button styles. When `onSelect` is absent (public view, non-Channel contexts), the list is unchanged.

### `MateMindPanel` component

New file: `apps/mission-control/src/MateMindPanel.tsx`.

```tsx
export function MateMindPanel({ worldId, mateId, mateName, onClose }: Readonly<{
  worldId: string;
  mateId: string;
  mateName: string;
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
| Remembers | `memories` | Titles in a compact list, oldest-to-newest, with the date muted |
| Body | `embodiment` | Label and status badge (available → green, unavailable → red, unverified → amber), reason muted |
| Actions | `actions` | Each: capability name, state badge, outcome if settled, summary, time muted |

The panel has a close button (×) in its header that calls `onClose`. It does not auto-refresh; a manual "Refresh" button re-fetches.

### CSS

New rules in `apps/mission-control/src/styles.css` (or a co-located `MateMindPanel.css`) under a `.mate-mind-panel` selector:
- Panel header with Mate name and close button
- Section headings
- Thought cards
- Disposition chips (one color per value, using CSS custom properties from the skin)
- Status badges (available / unavailable / unverified)
- Loading and error states

## Checks

The check for the right RLS context must pass before the endpoint is committed:

```
SELECT grantee, privilege_type FROM information_schema.role_table_grants
WHERE table_schema = 'app' AND table_name IN ('mate_thought', 'action_record')
  AND grantee = 'animates_character_read';
```

If either grant is absent, add it in a new migration. If the `tenant_read` context does not cover these tables under the member's RLS, add the grant and policy before the endpoint. No existing RLS policy is weakened or replaced.
