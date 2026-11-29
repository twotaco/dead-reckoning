# Implementation Plan: Character continuity views

## Overview

Three groups of code followed by an owner review. Group 1 adds the migration and API endpoint; Group 2 adds the web panel that calls it. Both groups must pass `npm run build`, `npm run lint`, and `npm test` (with `POSTGRES_TEST_DATABASE_URL` set) before the PR is opened. No model calls.

One spec branch; one PR per task group, stacked: Group 1's PR targets the spec branch, Group 2's PR targets Group 1's branch.

## Decisions

1. The panel opens on click in the Channel tab's crew list; it does not add a new tab to the World page.
2. The endpoint runs under the member's `tenant_read` context — the same context the World view uses. No new context or operation.
3. The endpoint returns at most 10 thoughts, 20 memory titles, and 5 recent actions; these caps are constants in the handler.
4. The right column of the Channel tab either shows the crew list (default) or the Mind panel (a Mate selected); they do not appear side by side.
5. `MateMindPanel` does not auto-refresh; it loads once on open and re-fetches when the user presses Refresh.
6. The `Knows` section in the panel shows Relationship entries (other Mates) followed by Person entries (World members) under one heading; they are separated by a visual divider if both are present.
7. Crew list rows turn into Mind panel buttons for all signed-in members. The device-page link (A quiet Channel Requirement 5) moves into the panel's Body section.
8. `recentThoughtsFor(environmentId, mateId, limit)` is added to `PgChannelRepository`; `thoughtsFor` is not changed.
9. Migration `1762100000090` adds the SELECT policy for members on `app.mate_thought`.

## Tasks

- [x] 1. API: migration, `MateContinuityView`, and the endpoint
  - [x] 1.1 Add migration `1762100000090_character_continuity_views.sql` as written in the design's Checks section. Add an entry to `packages/postgres/MIGRATIONS.md`. Confirm the number is free on `origin/main` and in every open PR before creating the file.
    - _Requirement: 2.2_
  - [x] 1.2 Add `recentThoughtsFor(environmentId: string, mateId: string, limit: number): Promise<readonly MateThoughtRecord[]>` to the `ChannelRepository` interface and to `PgChannelRepository`. Use `ORDER BY created_at DESC, id DESC LIMIT $4`.
    - _Requirements: 2.4 (thoughts)_
  - [x] 1.3 Add the `MateContinuityView` type to `apps/api/src/animates-world.ts`, beside `DeviceActionView` and `MemberWorldView`.
    - _Requirement: 2.4_
  - [x] 1.4 Add `getMateInnerLife(accessToken, environmentId, mateId)` to `apps/api/src/user-worlds.ts`.
    - Load the crew via `repositories.channel.crew(environmentId)`. Return 404 when `mateId` is not found.
    - Load thoughts via `repositories.channel.recentThoughtsFor(environmentId, mateId, 10)`.
    - Load recent actions: query `app.action_record` where `organization_id = $org AND environment_id = $env AND mate_id = $mateId ORDER BY created_at DESC, id DESC LIMIT 5`, map through `deviceActionView()`.
    - Project `MateContinuityView` as the design describes. Use `isRetired` from `packages/application/src/memory.ts` to filter beliefs and memories. Memories are sorted newest first, limited to 20.
    - _Requirements: 2.1, 2.3, 2.4, 2.5, 2.6_
  - [x] 1.5 Register `GET /api/worlds/:environmentId/mates/:mateId/continuity` in `apps/api/src/app.ts` using the `send(reply, () => ...)` helper, matching the pattern of the other World routes.
    - _Requirements: 2.1, 2.2_
  - [x] 1.6 Write a unit test for `getMateInnerLife`:
    - A Mate with continuity returns `MateContinuityView` with the right fields.
    - A Mate not in the World returns 404.
    - A Mate with no Body returns `embodiment.status === "unavailable"`.
    - Retired beliefs and memories are excluded; non-retired ones are included.
    - Relationships resolve `otherMateId` to a name; unknown ids fall back to `"A Mate"`.
    - `recentThoughtsFor` is called with limit 10, not `thoughtsFor(..., 0)`.
    - Action rows with `mate_id = $mateId` are included; rows with `requested_by = 'owner'` and no `mate_id` are not (the `mate_id` filter naturally excludes them).
    - A request with no session or a session for a different World returns 403.
    - A signed-out visitor gets 403; a member of another World gets 403.
    - _Requirements: 2.1, 2.2, 2.3, 2.4, 2.5, 2.6_
  - Run `npm run build`, `npm run lint`, `npm test` (with `POSTGRES_TEST_DATABASE_URL` set). Confirm all pass and report the exact number of tests that ran. Confirm database tests ran (not skipped).

- [x] 2. Web app: `MateMindPanel` and crew list integration
  - [x] 2.1 Add `MateContinuityView` as a TypeScript type to `apps/mission-control/src/Platform.tsx` (or import it from a shared types file if the builder prefers), so the panel can be typed.
    - _Requirements: 1.1, 1.2_
  - [x] 2.2 Update `CrewList` props in `apps/mission-control/src/Platform.tsx`: add `onSelect?: (mateId: string) => void`. When given, wrap each Mate's row in a `<button>` that calls `onSelect(mate.id)`. The existing `deviceLink` prop is not removed from `CrewList`; `ChannelTab.tsx` simply stops passing it.
    - _Requirements: 1.1, 1.3_
  - [x] 2.3 Create `apps/mission-control/src/MateMindPanel.tsx`:
    - Fetches `GET /api/worlds/${worldId}/mates/${mateId}/continuity` on mount.
    - Shows a loading state while fetching and an error state on failure.
    - Shows sections: Thinking (thoughts), Believes (beliefs), Knows (relationships then people), Remembers (memory titles newest first), Body (embodiment + "Open device" link when `deviceHref` is set), Actions (recent actions).
    - Each empty section shows a one-line "nothing yet" note.
    - Has a header with the Mate's name, a Refresh button (re-fetches), and a close button (calls `onClose`).
    - Accepts `deviceHref?: string | undefined`; when present, renders an "Open device" link in the Body section.
    - _Requirements: 1.2, 1.4, 1.5_
  - [x] 2.4 Update `apps/mission-control/src/ChannelTab.tsx`:
    - Add `selectedMateId: string | null` state.
    - Remove the `deviceLink` prop passed to `CrewList`; pass `onSelect={(id) => setSelectedMateId(id)}` instead.
    - When `selectedMateId !== null`, compute `deviceHref` from the World's device list for that Mate (same logic as the removed `deviceLink`), then render `<MateMindPanel worldId={environmentId} mateId={selectedMateId} mateName={...} deviceHref={deviceHref} onClose={() => setSelectedMateId(null)} />`.
    - _Requirements: 1.1, 1.3, 1.5_
  - [x] 2.5 Add CSS for `.mate-mind-panel` using only the skin's CSS custom properties — no hardcoded hex values or font names. Include: panel header, section headings, thought cards, disposition chips, status badges, Refresh and close buttons, loading and error states, full-width layout at phone-width breakpoints (no fixed widths; no horizontal overflow).
    - _Requirements: 1.2, 1.4, 1.7, 1.8_
  - [x] 2.6 Write tests covering:
    - `MateMindPanel` renders sections from loaded data.
    - `MateMindPanel` shows "nothing yet" for empty thoughts, beliefs, relationships, memories, and actions.
    - `MateMindPanel` shows an error state when the fetch fails.
    - `MateMindPanel` renders the "Open device" link when `deviceHref` is provided, and omits it when absent.
    - `CrewList` with `onSelect` calls `onSelect` with the Mate's id when the row is clicked.
    - `ChannelTab` shows `MateMindPanel` after a Mate is selected and the crew list after close.
    - `ChannelTab` no longer passes `deviceLink` to `CrewList`.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5_
  - Run `npm run build`, `npm run lint`, `npm test` (with `POSTGRES_TEST_DATABASE_URL` set). Confirm all pass and report the exact number of tests that ran. Confirm database tests ran (not skipped).

- [x] 3. Owner review — needs a live World (Tailscale)
  - Reviewed by the owner on 29 November 2026. Body and Actions moved above Thinking, because ten long Thoughts pushed them out of sight.
  - Open the Channel on the live Dead Reckoning World.
  - Click each Mate in the crew list; confirm the panel opens with their name in the header.
  - For at least one Mate: confirm thoughts are shown, including kept thoughts (not spoken), with the Spoke / Kept label.
  - Confirm the embodiment status is accurate for at least two Mates (one with a device, one without).
  - For a Mate with a device, confirm the "Open device" link in the Body section reaches the device page.
  - Confirm the close button returns the crew list.
  - Open the World on a phone-width screen (or narrow the browser window to 320 px) and confirm the panel is readable, all text fits without horizontal scrolling, and the close button is reachable.
  - Confirm the panel is legible under Dead Reckoning's skin (no hardcoded colors or fonts visible).
  - Report any issues.
  - **Needs the owner.**
