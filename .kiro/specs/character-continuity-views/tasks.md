# Implementation Plan: Character continuity views

## Overview

Two groups of code followed by an owner review. Group 1 adds the API endpoint; Group 2 adds the web panel that calls it. Both groups must pass `npm run build`, `npm run lint`, and `npm test` before the PR is opened. No model calls. No migrations unless a grant check in Group 1 finds a missing one (see the design's Checks section).

One branch, `story/character-continuity-views`, one pull request.

## Decisions

1. The panel opens on click in the Channel tab's crew list; it does not add a new tab to the World page.
2. The endpoint runs under the member's `tenant_read` context — the same context the World view uses. No new context or operation.
3. The endpoint returns at most 10 thoughts, 20 memory titles, and 5 recent actions; these caps are constants in the handler.
4. The right column of the Channel tab either shows the crew list (default) or the Mind panel (a Mate selected); they do not appear side by side.
5. `MateMindPanel` does not auto-refresh; it loads once on open and re-fetches when the user presses Refresh.
6. The `Knows` section in the panel shows Relationship entries (other Mates) followed by Person entries (World members) under one heading; they are separated by a visual divider if both are present.

## Tasks

- [ ] 1. API: `MateContinuityView` and the endpoint
  - [ ] 1.1 Add the `MateContinuityView` type to `apps/api/src/animates-world.ts`, beside `DeviceActionView` and `MemberWorldView`.
    - _Requirement: 2.4_
  - [ ] 1.2 Check grants on `app.mate_thought` and `app.action_record` for the member context (the design's Checks section). If a grant is missing, add one migration with the next free number, following the project's migration rules (new file, `-- Down Migration` section, update `packages/postgres/MIGRATIONS.md`).
    - _Requirement: 1.6_
  - [ ] 1.3 Add `getMateInnerLife(accessToken, environmentId, mateId)` to `apps/api/src/user-worlds.ts`.
    - Load the crew via `repositories.channel.crew(environmentId)`. Return 404 when `mateId` is not found.
    - Load thoughts via `repositories.channel.thoughtsFor(environmentId, mateId, 0)`, newest 10.
    - Load recent actions: query `app.action_record` where `environment_id = $env AND mate_id = $mateId ORDER BY created_at DESC LIMIT 5`, map through `deviceActionView()`.
    - Project `MateContinuityView` as the design describes. Use `isRetired` from `packages/application/src/memory.ts` to filter beliefs and memories.
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.6_
  - [ ] 1.4 Register `GET /api/worlds/:environmentId/mates/:mateId/continuity` in `apps/api/src/app.ts`.
    - _Requirements: 2.1, 2.2_
  - [ ] 1.5 Write a unit test in `apps/api/src/` (or a co-located test file) for `getMateInnerLife`:
    - A Mate with continuity returns `MateContinuityView` with the right fields.
    - A Mate not in the World returns 404.
    - A Mate with no Body returns `embodiment.status === "unavailable"`.
    - Retired beliefs and memories are excluded; non-retired ones are included.
    - Relationships resolve `otherMateId` to a name; unknown ids fall back to `"A Mate"`.
    - _Requirements: 2.3, 2.4, 2.5, 2.6_
  - Run `npm run build`, `npm run lint`, `npm test` and confirm all pass. Report exact counts.

- [ ] 2. Web app: `MateMindPanel` and crew list integration
  - [ ] 2.1 Add `MateContinuityView` as a TypeScript type to `apps/mission-control/src/Platform.tsx` (or import it from a shared types file if the builder prefers), so the panel can be typed.
    - _Requirements: 1.1, 1.2_
  - [ ] 2.2 Add `onSelect?: (mateId: string) => void` to `CrewList` props in `apps/mission-control/src/Platform.tsx`. When given, wrap each Mate's row in a `<button>` that calls `onSelect(mate.id)`. When absent, the list is unchanged.
    - _Requirements: 1.1, 1.3_
  - [ ] 2.3 Create `apps/mission-control/src/MateMindPanel.tsx`:
    - Fetches `GET /api/worlds/${worldId}/mates/${mateId}/continuity` on mount.
    - Shows a loading state while fetching and an error state on failure.
    - Shows sections: Thinking (thoughts), Believes (beliefs), Knows (relationships then people), Remembers (memory titles), Body (embodiment), Actions (recent actions).
    - Each empty section shows a one-line "nothing yet" note.
    - Has a header with the Mate's name, a Refresh button (re-fetches), and a close button (calls `onClose`).
    - _Requirements: 1.2, 1.4, 1.5_
  - [ ] 2.4 Update `apps/mission-control/src/ChannelTab.tsx`:
    - Add `selectedMateId: string | null` state.
    - Pass `onSelect={(id) => setSelectedMateId(id)}` to `CrewList`.
    - When `selectedMateId !== null`, render `<MateMindPanel>` in the right column instead of `<CrewList>`.
    - _Requirements: 1.1, 1.3, 1.5_
  - [ ] 2.5 Add CSS for `.mate-mind-panel` in `apps/mission-control/src/styles.css`: panel header, section headings, thought cards, disposition chips, status badges, Refresh and close buttons, loading and error states.
    - _Requirements: 1.2, 1.4_
  - [ ] 2.6 Write a test in `apps/mission-control/src/` (or a co-located file) covering:
    - `MateMindPanel` renders sections from loaded data.
    - `MateMindPanel` shows "nothing yet" for empty thoughts, beliefs, relationships, memories, and actions.
    - `MateMindPanel` shows an error state when the fetch fails.
    - `CrewList` with `onSelect` calls `onSelect` with the Mate's id when the row is clicked.
    - `ChannelTab` shows `MateMindPanel` after a Mate is selected and the crew list after close.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - Run `npm run build`, `npm run lint`, `npm test` and confirm all pass. Report exact counts.

- [ ] 3. Owner review — needs a live World (Tailscale)
  - Open the Channel on the live Dead Reckoning World.
  - Click each Mate in the crew list; confirm the panel opens with their name in the header.
  - For at least one Mate: confirm thoughts are shown, including kept thoughts (not spoken), with the Spoke / Kept label.
  - Confirm the embodiment status is accurate for at least two Mates (one with a device, one without).
  - Confirm the close button returns the crew list.
  - Report any issues.
  - **Needs the owner.**
