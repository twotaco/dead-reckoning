# Requirements Document

## Introduction

"Character continuity views" makes each Mate's inner life visible to signed-in members beside the Channel. When a member clicks a Mate in the Channel's crew list, a panel opens showing what that Mate is thinking (including thoughts it did not speak aloud), what it believes, how it feels about the other Mates and the World's people, what it remembers, its recent device actions, and whether its Body is reachable.

The thoughts, memories, beliefs, relationships, and people records are already stored. The device actions and embodiment status are already in the World view. This story adds an API endpoint to project that data as a view and a UI panel to show it beside the Channel.

The story changes nothing a Mate is given, nothing about how it thinks or speaks, and nothing about its continuity. It only adds a read path.

It builds on:
- **Mates choose when to speak**: `app.mate_thought` table, `thoughtsFor`, beliefs, relationships, memories, and people records in `app.mate.continuity`.
- **Grounded memory and continuity**: the `GroundedBelief`, `GroundedMemory`, and `PersonRecord` shapes in `continuity`; `isRetired()`.
- **A quiet Channel**: the `CrewList` component in `Platform.tsx`, used by `ChannelTab.tsx`.
- **V2 Mates choose to move**: `DeviceActionView`, `deviceActionView()`, and `app.action_record`.

## Glossary

- **Inner life**: What a Mate thinks, believes, feels and remembers; nothing the Channel shows.
- **Mind panel**: The in-page panel that shows one Mate's inner life when a member clicks it in the crew list.
- **Thought**: One entry in `app.mate_thought`: what the Mate thought about one Perception, whether or not it spoke.
- **Belief**: One entry in `continuity.beliefs`, not retired.
- **Relationship**: One entry in `continuity.relationships`, naming another Mate.
- **Person record**: One entry in `continuity.people`, naming a World member by their display name.
- **Memory**: One entry in `continuity.memories`, not retired; shown by its title only.
- **Embodiment status**: Whether a Mate's Body (device) is available, unavailable, or unverified, from the device's connection state.

## Requirements

### Requirement 1: Show a Mate's inner life beside the Channel

**User story:** As a signed-in member of a World, I want to see what a Mate is thinking, believing, feeling, and remembering while I read the Channel, so that I understand the character's inner life at a glance.

#### Acceptance criteria

1. WHEN a signed-in member of a World views the Channel tab and clicks a Mate in the crew list, THE Dead_Reckoning_System SHALL open the Mind panel for that Mate. The crew list row opens the Mind panel for every signed-in member; the panel's Body section shows an "Open device" link in place of the row link that A quiet Channel Requirement 5 placed on each row (see Replaced requirements below).
2. The Mind panel SHALL show, for the selected Mate:
   a. Its most recent Thoughts, newest first, up to 10, each showing the thought text, the reason behind it, whether it spoke from that thought, and when it was formed.
   b. Its active Beliefs (not retired), each showing its summary, disposition, and reason.
   c. Its Relationships with other Mates, each showing the other Mate's name and the relationship summary and reason.
   d. Its Person records, each showing the person's name and the most recent three learned items.
   e. Its Memory titles (not retired), newest first, up to 20.
   f. Its embodiment status: whether its Body (device) is available, unavailable, or unverified, with its reason. WHEN the Mate has a device, the Body section SHALL include an "Open device" link to that device's page (the same destination as the row link described in A quiet Channel Requirement 5).
   g. Its most recent device Actions, newest first, up to 5, each showing the capability name, state, outcome, summary, and time.
3. THE Dead_Reckoning_System SHALL NOT show the Mind panel to public visitors who are not signed-in members of the World.
4. WHEN no Beliefs, Relationships, Person records, Memories, or Actions exist yet, the panel SHALL say so clearly rather than showing empty sections.
5. The panel SHALL have a close control that returns the right column to the crew list.
6. WHEN the panel is open, THE Dead_Reckoning_System SHALL load its data from a new API endpoint and SHALL NOT send continuity in the World's main World view.
7. The panel SHALL be legible under the World's own skin (custom CSS properties) and under the default look, with no hardcoded colors or fonts.
8. The panel SHALL be usable on a phone-width screen (320 px and up): when the Channel stacks vertically, the panel SHALL be accessible as a full-width overlay or by scrolling, and all text SHALL remain readable without horizontal scrolling.

### Requirement 2: API endpoint for a Mate's inner life

**User story:** As the web app, I want one endpoint that gives me a Mate's current inner life, so that the main World view stays small and the panel loads fresh data when opened.

#### Acceptance criteria

1. `GET /api/worlds/:environmentId/mates/:mateId/continuity` SHALL return a `MateContinuityView` for the named Mate.
2. The endpoint SHALL require a valid member session for the World named by `environmentId`. A request with no session or a session for a different World SHALL receive 403.
3. WHEN `mateId` is not a Mate in the named World, the endpoint SHALL return 404.
4. The `MateContinuityView` SHALL contain:
   - `thoughts`: the Mate's most recent Thoughts from `app.mate_thought`, newest first, up to 10, each with `text`, `reason`, `spoke`, and `at`.
   - `beliefs`: the Mate's active (non-retired) Beliefs, each with `summary`, `disposition`, and `reason`.
   - `relationships`: each with `otherName` (the other Mate's display name), `summary`, and `reason`.
   - `people`: each with `name` (the person's display name) and `learned` (the person's most recent three entries, oldest first).
   - `memories`: non-retired Memory titles, newest first, up to 20, each with `title` and `createdAt`.
   - `embodiment`: the Mate's Body's `label`, `status` (`"available" | "unavailable" | "unverified"`), and `reason`.
   - `actions`: the Mate's most recent device Actions from `app.action_record` where `mate_id` matches the requested Mate (Mate-initiated actions only; "Try it" owner actions, which carry `requested_by = 'owner'` and no `mate_id`, are excluded), newest first, up to 5, each using `DeviceActionView` fields: `capability`, `state`, `outcome`, `summary`, and `at`.
5. The `relationships` field SHALL resolve each `otherMateId` to that Mate's `display_name` from the same World; WHEN no matching Mate is found, the name SHALL fall back to `"A Mate"`.
6. WHEN a Mate has no Body (no row in `app.embodiment`), `embodiment.status` SHALL be `"unavailable"` and `embodiment.label` SHALL say the Mate has no device.

## Replaced requirements

| Story | Requirement | What it said | How this story replaces it |
|---|---|---|---|
| A quiet Channel | Requirement 5 | Each Mate's row in the crew list links to that Mate's device page (for the owner) or to the Mates & devices tab. | This story turns every crew-list row into a Mind panel button for all signed-in members. The device-page link moves into the panel's Body section (Requirement 1.2f above). The behavior for public (non-member) visitors is unchanged: they see no link and no panel. |
