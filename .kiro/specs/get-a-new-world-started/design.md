# Design Document

## Overview

Get a new World started is a change to the World page in `apps/mission-control` only. Everything the checklist needs is already in the member's view of the World or behind an existing route:

| Step | Read from | Done when |
|---|---|---|
| 1. Your name | `view.me.displayName` | not null |
| 2. Connect a Gateway (optional) | `GET /api/worlds/:id/gateways`, through the existing `useGateways` hook | some Gateway has a `lastSeenAt` |
| 3. Add a device | `view.smallWorld.devices` | at least one |
| 4. Bring a device to life | `view.smallWorld.mates[].bodyDeviceId` | some Mate has one |
| 5. Describe your World (optional) | `view.smallWorld.description` | not blank |
| 6. Go live | `view.world.mode` | `"live"` |

There is no API change, no migration and no new stored value, so no database test applies. Requirement 1.5 says the steps aren't stored; they are worked out on every render.

A World is made with a description in the create form, so Step 5 is usually done from the start. It is optional, so it never keeps the tab open.

## Architecture

```
WorldPage (MakerPages.tsx)
 ├─ useWorldTab()          → the tab the address names, or null when it names none
 ├─ startShown(member)     → whether Get started is in the tabs (Req 1.1, 1.2, 3.4)
 ├─ openingTab(...)        → the tab shown (Req 3.1–3.3)
 ├─ <GetStarted>  (new GetStarted.tsx)
 │    ├─ startSteps(member, gateways)  pure: the six Steps
 │    ├─ useGateways(...)              existing hook, for Step 2 only
 │    └─ <NameFirst> + <MemberPortraitDialog>, through useOwnProfile
 └─ <ChannelTab>
      ├─ the empty-World note (Req 4.1), in the Channel's header slot, linking to Get started for Editors
      └─ expectsReplies(latest view) gates checkBack() (Req 4.3–4.5)
```

### Pure functions (exported, so they are tested without a browser)

In `GetStarted.tsx`:

- `startSteps(view: MemberWorldView, gateways: readonly GatewaySummary[] | undefined): readonly Step[]`. A `Step` is `{ id, title, why, optional, done, goTo }`, where `goTo` is `"crew"`, `"settings"`, or `"name"` for Step 1. Before the Gateways have loaded, Step 2 shows as not done.
- `startShown(view: MemberWorldView | undefined): boolean`. True when the view is a member's, the member is an Editor, and some Step that isn't optional is not done. It doesn't need the Gateways, because Step 2 is optional. So the tab list is known as soon as the World loads, and it doesn't jump when the Gateways arrive.

In `MakerPages.tsx`:

- `openingTab(named: WorldTab | null, tabs: readonly WorldTab[], emptyEditorStart: boolean): WorldTab`:
  - With a named tab that is in `tabs`, that tab.
  - With no tab named, `"start"` when `emptyEditorStart` (Get started is shown and the World has no Mate), and otherwise `"channel"`.
  - Whatever was chosen, if it is not in `tabs`, `"channel"` when that is in `tabs`, and otherwise the first tab. This covers an address naming Get started after it has gone (Req 3.3), and visitors to a private Channel (as today).

In `ChannelTab.tsx`:

- `expectsReplies(view: MemberWorldView | undefined): boolean`, true when the World has at least one Mate.

### The tab

- `WORLD_TABS` gets `{ id: "start", label: "Get started" }` first. `WorldTab` gains `"start"`.
- The tab filter keeps `"start"` only when `startShown(member)`.
- Today `useWorldTab` turns "no hash" into `"channel"` before the World loads. It now returns `null` for no hash, or for a hash that isn't a tab. `openingTab` makes the choice once the World is loaded. Other code that compares against the tab uses the shown tab, as it does today.
- Choosing a tab still writes it to the address, so a reload keeps it.

### The Get started tab

`<GetStarted view goTab setView />`:

1. A welcome: a heading ("Welcome to Animates") and a sentence on what the World becomes once its Mates are set up.
2. An ordered list of the Steps. Each shows a tick or its number, its title, "Optional" where it applies, and its one sentence. A Step that isn't done has a button that calls `goTab(step.goTo)`. Step 1, while not done, shows `NameFirst` in place of the button.
3. A closing line: a coding agent can do these steps for you, with a link to Agent access (`goTab("access")`).

Requirement 1.8 is met without a reload. Every setup change already replaces the loaded view through `change`, and the name and portrait replace it through `setView`. `GetStarted` mounts each time the tab opens, so `useGateways` reads the Gateways again and keeps polling as it does on Mates & devices.

### Sharing the name and portrait (Req 2)

`rename`, `uploadPortrait` and `savePortrait` move from `ChannelTab` into a hook, `useOwnProfile(environmentId, setView)`, in a new `own-profile.ts`. `ChannelTab` and `GetStarted` both use it, and both render `MemberPortraitDialog` with it, so the name and portrait are saved the same way from both places (Req 2.2). `NameFirst` is reused unchanged; a wrapper class sets its width outside the Channel layout.

### A Channel with no Mates (Req 4)

- **Note:** when a member's view has no Mates, `ChannelTab` passes a short note, "No Mates here yet, so nobody will reply.", to the Channel's `header` slot, above its lines. It goes in the header and not with the composer, so members who can't speak see it too, and the Channel's empty state doesn't offer them "Say hello". For an Editor, it also links to "Set up your crew", which opens Get started (or the Mates & devices tab once Get started has gone). `ChannelTab` gets an optional `onGetStarted` prop for this. The composer stays, so members can still write (Req 4.2).
- **No waiting:** `deliver` (used by both send and retry) calls `checkBack()` only when `expectsReplies(latest.current)`. It reads `latest.current`, the view as it is after the POST, not the view captured when the line was sent (Req 4.5). The constants that A quick Channel's tests assert are left as they are.

### Look

The new markup uses the world-template tokens (`--surface`, `--border`, `--muted`, spacing `--s*`, radius `--r-*`) under `.world-skin`, so it holds in any skin and in Kiroween dark. The styles go at the end of `world-template.css`, in a "Get started" section.

## Error handling

- When the Gateways can't be read, Step 2 shows as not done, and the hook's error line shows under it as on Mates & devices. It's optional, so the tab doesn't depend on it.
- A failed name save shows in `NameFirst`, as it does in the Channel.

## Testing

Vitest with `renderToStaticMarkup`, as the existing World page tests do, in a new `get-a-new-world-started.test.tsx`:

- `startSteps`: each Step's `done` for an empty World, and for each Step done in turn; Step 2 before the Gateways have loaded, with a Gateway never seen, and with one seen.
- `startShown`: a visitor (undefined), a non-Editor member, an Editor with an unfinished World, and an Editor with every required Step done but Steps 2 and 5 not done (hidden).
- `openingTab`: no tab named with an empty World, no tab named with a Mate, a named tab, Get started named after it has gone, and a visitor to a private Channel.
- `expectsReplies`: no Mates, one Mate with no device, undefined.
- Markup: the Get started tab renders the welcome, the six Steps in order with "Optional" on Steps 2 and 5, the name form while there's no name, and the Agent access line. The Channel renders the empty note, with the link for an Editor, without it for a non-Editor, and with no composer or "Say hello" for a member who can't speak.

The existing tests for tabs, the Channel and A quick Channel keep passing unchanged, apart from those that list the World's tabs, which now see Get started for an unfinished World.
