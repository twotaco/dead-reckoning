# Design Document: A quiet Channel

## Overview

Every line in this story is already stored. Cards and Director notes are `app.channel_message` rows with `sender_kind` `card` or `director`. A Mate's Action is an `app.action_record` linked to the line it was proposed on, and members' snapshots carry it as `proposal`. The change is almost all in the page, plus two reads:

1. **The page hides Cards and Director notes** unless the Owner turns on Device activity. Rows, grouping, day dividers, "New lines" and announcements are worked out from the shown lines only.
2. **The action box becomes a chip** that opens a dialog. Public visitors need to know a line had an Action, so the public snapshot gains a small `action` on each entry: what it did, and how it went.
3. **Each device's page gets a feed** of its Cards, from a new member read.
4. **The crew list links each Mate to its device** for the Owner.

No migration. The Mates' perceptions, posting and instructions are untouched.

```text
 channel_message (mate line) ──▶ action_record (proposed on it)
        │                                 │
        │                     member snapshot: proposal (full, as today)
        │                     public snapshot: action { what, state, outcome }  ◀── new, no evidence
        ▼
 Channel (page): shown = lines filtered by Device_Activity ──▶ rows, grouping, days, New lines, announcements
        Mate line + action ──▶ Action_Chip ──▶ Dialog: plain sentence (+ proposal details for members)
        waiting_for_approval ──▶ ProposalBox in full, as today

 GET /api/worlds/:env/devices/:deviceId/activity ──▶ card lines citing the device's observations or its actions ──▶ Device_Feed
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| Cards | `channel-work.ts`: a shared device's reading (`observation_ids` holds the reading); an action outcome (`request.outcomeOf` holds the action id) | Unchanged. Hidden on the page; read for the Device_Feed. |
| Director notes | `channel_message` with `sender_kind` `director` | Unchanged. Hidden on the page. |
| Proposals | `proposalView` in `apps/api/src/animates-world.ts`; `proposalsByMessage` in `user-worlds.ts`; members only | Members unchanged. The public snapshot gets `action`. |
| ProposalBox | `Platform.tsx` | Kept for waiting_for_approval in the line, and inside the Action_Card dialog for members. |
| Channel rows | `channelRows` in `channel-lines.ts`, `Channel` in `Platform.tsx` | Fed the shown lines only. |
| Earlier pages | `Channel`'s `loadEarlier`, `useLoadAtTop`, `FILL_PAGES` | Keeps loading while a page brings no shown line. |
| Crew list | `CrewList` in `Platform.tsx`, used by `ChannelTab.tsx` | Mate names become links for the Owner. |
| Device page | `DevicePage` in `MakerPages.tsx`, `ActivityAndChecks` in `DevicePage.tsx` | Gains the Device_Feed. |
| Dialog | `ui/Dialog` (used by Earlier turns) | Holds the Action_Card. |

## The API

### The public action

`ChannelEntry` in `animates-world.ts` gains an optional `action`:

```ts
action?: Readonly<{
  what: string;                                     // proposalView's `what`
  state: "approved" | "running" | "done" | "declined" | "lapsed";
  outcome: "successful" | "failed" | "inconclusive" | null;
}> | null;
```

- The public snapshot (`PgWorldService.getWorld`) and the public earlier-lines read (`channelBefore`) attach `action` to each Mate line that has a linked Action not waiting for approval. They use the same `deviceActions.proposals(env, messageIds)` read the member view uses, mapped through `proposalView`, and keep only these three fields. No evidence, no summary, no command and no pictures go public.
- A line whose Action is waiting for approval gets no public `action`. Visitors don't see requests today, and still won't.
- **Check first:** the public viewer reads under row-level security. If its context can't read `app.action_record`, stop and ask the owner before adding any policy or migration.
- The member view needs no change: `proposal` already carries everything, and the page derives the chip from it.

### The device's activity

`GET /api/worlds/:environmentId/devices/:deviceId/activity` returns `{ entries: { id, at, text }[] }`: the device's Cards, newest first, at most 20. Any Member who can read the World may call it, under the member context used for the World view. An unknown device gets 404.

The repository adds `channel.deviceCards(environmentId, providerId, limit)`. It selects `channel_message` rows with `sender_kind = 'card'` where either:

- `observation_ids` overlaps that provider's `app.observation` ids; or
- `request->>'outcomeOf'` is the id of one of that provider's `app.action_record` rows.

Results are ordered by `sequence` descending. It reads under the caller's context, so row-level security applies. A device's id in the view is its provider id; check this in `user-worlds.ts` before relying on it.

## The page

### Which lines are shown

`isShown(entry, deviceActivity)`, a pure function in `channel-lines.ts`, returns:

- false for `card` and `director` lines when `deviceActivity` is off;
- true for everything else.

`Channel` takes a `deviceActivity` boolean and filters `all` before `channelRows`. These also use the shown lines:

- the "New lines" count and the screen-reader announcement;
- the At_Newest scroll rules;
- the empty Channel check.

Paging keys stay on the oldest *loaded* line, shown or not, so `before=` reads continue past hidden lines. After a page loads, if it added no shown line and `more` is true, the Channel loads the next one. It reads at most `FILL_PAGES` (five) pages in a row. If the reader is still at the top, another round follows, until a line shows or none are left (Requirement 2.3).
- When every loaded line is hidden, there's nothing to scroll, so the Channel reads earlier pages by itself, once each time Device activity is switched.
- If talk is further back still, the Channel says "Only device activity in the latest lines." above Show earlier. The empty Channel's invitation is only for a Channel with nothing to show at all.
- Switching Device activity on or off shows or hides lines that were already there. The pane stays where the reader was, and nothing counts as new or is read out. (Added in review.)

### The Action_Chip

On a Mate's line:

- **Waiting for approval:** `ProposalBox` stays in full, as today.
- **Otherwise:** the line gets a chip. For a member it comes from `proposal`; for a visitor, from `action`.

```text
 [⚡ setting the light's colour to hue 320, saturation 100 · worked]
```

- The chip is a `button`, class `wt-action-chip`, under the text in the bubble. It shows:
  - a small inline SVG bolt, with `aria-hidden`;
  - `what`, cut to one line with an ellipsis, the whole of it in the accessible name;
  - the state word:

    | State | Word |
    |---|---|
    | done, successful | worked |
    | done, failed | didn't work |
    | done, inconclusive | not sure |
    | approved or running | doing it |
    | declined | declined |
    | lapsed | didn't do |

- A failed outcome adds a caution dot beside the word, never colour alone.
- Pressing it opens a `Dialog` titled "What <Mate> did":
  - First line, for everyone: "<Mate> <what>: <state sentence>.", for example "Pebble: setting the light's colour to hue 320, saturation 100. It worked." (a made-up Mate)
  - For a member, the rest is the existing `ProposalBox` body: summary, `OutcomeEvidence` and the picture.
  - Closing the dialog returns focus to the chip, which `Dialog` already does.

### Device activity

- `ChannelTab` reads and writes `localStorage["animates.deviceActivity.<environmentId>"]` (`"1"` or absent), inside try/catch. It starts as off.
- Only when `member?.world.canEdit` is true, it renders a switch under the crew panel, beside Earlier turns: a `<label>` with `input type="checkbox" role="switch"` and the text "Show device activity".
- The value goes to `Channel` as `deviceActivity`. Visitors and non-Owners always pass false.

### The crew list

`CrewList` takes an optional `deviceLink(mate) => string | undefined`.

- When it is given, each Mate's name is an `<a>` to `/worlds/<slug>/devices/<deviceId>` for a Mate with a device, and to `#crew` otherwise.
- The link is followed with the page's own navigation (`pushState` and a popstate event), as `openDevice` does.
- `ChannelTab` passes it only when `member?.world.canEdit` is true.

### The Device_Feed

- `ActivityAndChecks` gets a `feed` slot.
- `DevicePage` fetches the activity route when the page opens, and shows "In the Channel" as a short list: each entry's text and time, newest first.
- The empty state reads "Nothing from this device in the Channel yet."
- If the read fails, the slot shows "Couldn't load this device's Channel lines." and a Try again button. The rest of the page is unaffected.

## Testing

Pure functions:
- `isShown` for each kind with the switch on and off.
- `channelRows` over a mix in which hidden Cards sit between two lines from one Mate: the run groups, and a day that holds only hidden lines gets no divider.
- `announceLines` and the unseen count skip hidden lines.
- The state word for every state and outcome.

Components (`renderToStaticMarkup`, as `people-in-the-channel.test.tsx` does):
- **Switch off:** no Card or Director text is rendered.
- **Switch on:** both are rendered, as today.
- **Chips:**
  - a done Action renders a chip with `worked` and no `tapo.` text in the line;
  - waiting_for_approval renders `ProposalBox` with Approve;
  - a public entry with `action` renders the chip;
  - a public entry without one renders none.
- **The Device_Activity switch:** rendered for an administrator, and not for an operator, an observer or a visitor.
- **Crew list:** links for an administrator only.
- **The Device_Feed:** entries, empty, and failed with Try again.

API:
- The public snapshot carries `action` on a line with a done Action, with no `evidence` or `summary` keys, and none for waiting_for_approval.
- The activity route returns the device's Cards (a reading Card and an outcome Card), not another device's, newest first, capped at 20, and 404 for an unknown device.

Database (with `POSTGRES_TEST_DATABASE_URL`):
- `deviceCards` under a member context of the World returns them.
- A member of another World gets none.

Browser (the screenshot harness):
- 1440 and 390 wide, light and dark, the switch off and on, with a chip and its dialog open.
- A long run of hidden Cards between two pages still loads earlier lines.

## Correctness properties

### Property 1: Hidden lines leave the Channel as if they were never there

With Device activity off, wherever Cards and Director notes fall among the talk, the Channel's rows, runs, day dividers, New lines count and announcement are those of the talk alone. With it on, every line shows.

Validates: Requirements 2.1, 2.2

### Property 2: An Action is told in words, and its card says who did what and how it went

For every Action past approval, the chip's state word is the one Requirement 1.2 lists, and the Action_Card's plain line names the speaker and what it did, then one sentence on how it went that depends only on the state and outcome.

Validates: Requirements 1.2, 1.3
