# Design Document: People in the Channel

## Overview

Most of what this story needs is already stored. A Channel line already records which person sent it (`sender_user_id`) and can already carry pictures (`media_ids`). Mates already take in a picture another Mate showed. Memory already has a `told_by_member` source. What's missing is a name and face for each person, a way for a person to attach a picture, and a Channel that reads like a chat. This story makes four changes:

1. **A Member_Profile per Member per World.** One new table holds the name and portrait. The name is written onto each line as `sender_label` when it is sent, as "Owner" is today.
2. **Member pictures.** The browser shrinks the photo and uploads it as a JPEG. It is stored as a `media_object` like a device's still, and the line carries its id in `media_ids`.
3. **Mates perceive it as shown.** The rule that gives Mates a picture another Mate showed is widened to a Member's line, and the Mate is told who showed it.
4. **A chat-shaped Channel.** The lines run oldest to newest in a pane that scrolls by itself, with the Composer fixed under it, opened at the newest line, and earlier lines loaded upward.

```text
 Composer ── photo ──▶ shrink to ≤1600px JPEG (browser) ──▶ POST …/channel/pictures ──▶ media_object (still) ──▶ mediaId
     │                                                                                                    │
     └── words + mediaId ──▶ POST …/channel ──▶ channel_message (sender_kind member, sender_label = Display_Name, media_ids)
                                                         │
                     Perceive: shownKey for a Member's line with a picture ──▶ Mate thinks with the image,
                                                         "shown by <name>"; memory source told_by_member(messageId)

 Member_Profile (name, portrait_image_id) ──▶ snapshot people[] ──▶ Channel bubbles and the Crew list's People section
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| Membership | `app.membership` (`...000`), many people per organization, roles administrator, operator, observer | Read only. A Member_Profile references it. |
| Channel lines | `app.channel_message` (`...013`): `sender_kind`, `sender_user_id`, `sender_label`, `media_ids`, `body` with `CHECK (btrim(body) <> '')`; insert policy `channel_message_insert` lets a member post as themselves under `channel_speak` | `body` may be empty when the line has a picture. Policy unchanged. |
| Speaking | `UserWorldsService.speak` in `apps/api/src/user-worlds.ts`, label "Owner" or "Member"; `POST /api/worlds/:environmentId/channel` in `apps/api/src/app.ts` | Takes an optional `mediaId`, and labels the line with the Display_Name. |
| Stills | `app.media_object` (`...009`, policies there and in `...032`); `controllers.addStill` and `MAX_STILL_BYTES` (`apps/api/src/controllers.ts`); the stills store read by `dependencies.stills` | A member's picture is stored the same way, under a new insert policy for a member speaking. |
| Pictures in the Channel | `pictureUrl` and `showedPicture` in `apps/api/src/animates-world.ts` (line ~533), `memberStillPath`, the public `/api/world/stills/:file`; `ChannelPicture` in `Platform.tsx` | Reused for a member's picture. |
| A picture shown to Mates | `shownKey` in `apps/api/src/channel-work.ts` (~line 362): only a Mate's line with `request.picture` | Widened to a Member's line with a picture. |
| Memory sources | `Source` in `packages/application/src/memory.ts`: `sensed`, `told_by_mate`, `told_by_member`, `concluded` | No new kind. A Member_Picture is cited as `told_by_member` with its line's id. |
| Mate portraits | `app.mate.portrait_image_id` (`...058`), `S3SkinImageStore` (`apps/api/src/skin-images.ts`, `skins/<id>.jpg`), the portrait design and save routes (`app.ts` ~575), `PortraitDialog`, `Avatar` | The same store and dialog for a Member_Portrait, plus "Use a photo". |
| The Channel view | `Channel` in `apps/mission-control/src/Platform.tsx` (newest first, `speak` above), `SpeakBox` in `MakerPages.tsx`, `.channel` styles in `styles.css` and `world-template.css` | Rebuilt as the chat described below. |
| Lines in the snapshot | `CHANNEL_LIMIT = 60` in `packages/postgres/src/world-repository.ts` | The snapshot keeps the newest 60. A new read gives the 60 before a sequence. |
| Refresh | `WORLD_REFRESH_MS` timer in `MakerPages.tsx` | Unchanged. New lines arrive with each refresh. |

## The database

One migration, the next free number (1762100000071 at the time of writing).

```sql
CREATE TABLE app.member_profile (
  organization_id uuid NOT NULL,
  environment_id uuid NOT NULL,
  user_id uuid NOT NULL,
  display_name text NOT NULL CHECK (length(btrim(display_name)) BETWEEN 1 AND 40),
  portrait_image_id uuid NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (organization_id, environment_id, user_id),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id),
  FOREIGN KEY (organization_id, user_id) REFERENCES app.membership (organization_id, user_id)
);
```

- **Why per World and not per person:** someone in two Worlds may want to be "Sam" in one and "the Captain" in the other, and a portrait is painted in each World's look. The key also makes a second Member a new row, with nothing else to change.
- **Row-level security:** select with `app.principal_has_environment_scope(organization_id, environment_id)`, the same as the Channel, so a public World's reader sees names and portraits the way they see lines. Insert and update only where `user_id = app.context_uuid('app.principal_id')`, `app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator', 'observer'])` and `app.operation_is('member_profile')`. An observer may name themselves, though they can't speak, so their name is ready if their role changes. No delete: removing a portrait sets it to null. `GRANT SELECT, INSERT, UPDATE` to `dead_reckoning_runtime`, `FORCE ROW LEVEL SECURITY`.
- **`member_profile` operation:** added the way `share_episodes` (`...070`) added `social_account_manage`. Read how `app.operation_is` and the API's `contextFor` list their operations, and add it to both.
- **Picture lines:** replace the body check with `CHECK (btrim(body) <> '' OR cardinality(media_ids) > 0)` and keep the 2000-character limit. Find the constraint's real name before dropping it.
- **Member stills:** a policy `media_object_insert_member` lets an interactive principal insert a `still` of type `image/jpeg` with status `available` in a World where `app.interactive_role_allows(organization_id, ARRAY['administrator', 'operator'])` and `app.operation_is('channel_speak')`. The existing policies are unchanged.
- **Down:** drop the policy and the table, restore the body check as `...013` has it, and remove the operation. The down refuses, with a plain message, when a line with an empty body exists, rather than delete anyone's line.
- Add `member_profile` to the World isolation manifest (`packages/postgres/src/world-isolation-manifest.ts`) and `MIGRATIONS.md`.

## The API

| Route | Who | Does |
|---|---|---|
| `PUT /api/worlds/:environmentId/me` `{ displayName }` | any Member | Saves their Display_Name. |
| `POST /api/worlds/:environmentId/me/portrait/design` `{ description }` | any Member | Paints a draft portrait in the World's look, as a Mate's does. |
| `PUT /api/worlds/:environmentId/me/portrait` `{ imageId }` or raw JPEG body, or `{ imageId: null }` | any Member | Saves a painted draft, saves an uploaded photo (cropped to a square in the browser, at most 1024 pixels), or removes the portrait. |
| `POST /api/worlds/:environmentId/channel/pictures` raw `image/jpeg` | administrator, operator | Checks it starts with the JPEG marker and is within `MAX_STILL_BYTES`, stores it, returns `{ mediaId }`. |
| `POST /api/worlds/:environmentId/channel` `{ text, mediaId? }` | administrator, operator | As today, plus: needs a Member_Profile (else `invalid_input`, "Choose what the Mates call you first."), a line needs words or a picture, `mediaId` must be a still of this World uploaded by this Member in the last hour and not on another line, `sender_label` is the Display_Name. |
| `GET /api/worlds/:environmentId/channel?before=<sequence>` and the public World's equivalent | anyone who can read the World | Up to 60 lines before that sequence, in the same shape as the snapshot's. |

The world snapshot (member and public) gains `people: { userId, displayName, portraitUrl | null }[]`, and each Channel entry gains `senderUserId` (members' lines only), `sequence`, and a member's `pictureUrl`. The member view also gains `me: { userId, displayName | null }`, so the page knows which lines are Own_Lines and whether to ask for a name.

A member's still is stored like a device's still, so `pictureUrl`, `memberStillPath` and the public stills route serve it with no change.

## The Mates

In `channel-work.ts`, `shownKey` is set for the line being perceived when it has a picture and was sent by a Mate showing a picture (today) **or** by a Member. The perception for a Member's picture says who showed it, `shownBy: <Display_Name>`. The image goes to `think` and, if the Mate speaks about it, to `speak`, exactly as a shown picture does today.

- The instruction that covers a shown picture is reworded so it names the shower: "<name> showed the Channel this picture". It is not something the Mate sensed, and what it shows is the Mate's reading of it.
- A line with a picture and no words is given to the Mates as "<name> showed a picture" with the image.
- Memory: the Exchange that recorded the line already lets `told_by_member` cite it, so a memory of the picture cites the line. The source check in `memory.ts` already drops a `sensed` source with no Observation behind it; a member's picture has no Observation, so it can't become `sensed`. A test proves this.
- `request.picture` stays a Mate's own field. A member's line doesn't set it.

## The Channel as a chat

### What is liked, and what this does

Every chat people use daily (Messages, WhatsApp, Slack, Discord) does the same few things, and people notice when one is missing:

- **It opens at the bottom.** You never scroll to reach the newest line; you scroll up to read history.
- **It stays put while you read.** New lines only pull you down if you were already at the bottom. If you scrolled up, a "New lines" button appears instead.
- **History loads upward**, a page at a time, without the view jumping.
- **The box to type in never moves.** On a phone it sits above the keyboard. On desktop the conversation is a panel with its own scroll bar, and the box is pinned under it, so the page itself doesn't scroll.
- **Your own lines are on the right**, everyone else's on the left, with a face on theirs.
- **Runs from one speaker are grouped**, with the face and name once, and days are split by a divider.

This story does all of these. Nothing new for anyone to learn.

### Layout

```text
 desktop (Channel tab)                                   phone
 ┌ World head and tabs ─────────────────────────────┐    ┌ World head, tabs ──────┐
 ├ Channel_Pane (scrolls) ─────────┬ Crew list ─────┤    ├ Channel_Pane (scrolls) ┤
 │          ── Yesterday ──        │ People         │    │      ── Today ──       │
 │ (◕) A Mate                      │  (☺) You  ✎    │    │ (◕) A Mate             │
 │     Leaves on the deck again.   │ Mates          │    │     Leaves again.      │
 │  · Front door: opened 07:12 ·   │  …             │    │   · Door opened ·      │
 │            ── Today ──          │                │    │        That's me! (☺)  │
 │                   That's me! ◕) │                │    │       [photo of moth]  │
 │             [photo of a moth]   │                │    │       [ New lines 2 ↓ ]│
 │               [ New lines 2 ↓ ] │                │    ├────────────────────────┤
 ├─────────────────────────────────┤                │    │ [📎] Say something… [➤]│
 │ [📎] Say something…       [Send]│                │    └────────────────────────┘
 └─────────────────────────────────┴────────────────┘       ↑ sits above the keyboard
```

- **Height:** `.wt-channel-main` becomes a column whose height is `100dvh` minus the space above it, measured on load, on resize, when the web fonts arrive and when anything appears above it (a `ResizeObserver` and a `MutationObserver`), with a minimum of 18rem. On the Channel tab the World head is one short row: a smaller title, the status badge beside it and the description cut to one line (hidden on phones), so the newest line and the Composer show with no scrolling on a 13-inch laptop and a small phone. (Changed in review: with a 28rem minimum and the full head, the Composer fell below the fold at 1280x720 and on iPhones.) The Crew list beside it scrolls on its own on desktop, and on a phone it moves under the Channel tab's pane as today. The page doesn't scroll on desktop unless the screen is shorter than the minimum.
- **Composer:** pinned at the bottom of the column. On a phone, `padding-bottom: env(safe-area-inset-bottom)`, and `dvh` keeps it above the keyboard. Attach button on the left (an icon button labelled "Show a picture"), the text area, Send on the right. A chosen picture shows as a 64px thumbnail above the text with a remove button.
- **Earlier turns** moves from under the Channel to a link in the Channel's header line ("Earlier turns"), opening the same fold as a dialog, so nothing sits under the pinned Composer.
- **Name first:** with no Member_Profile, the Composer shows one field, "What should the Mates call you?", with Save and an optional "Add a portrait" link, in place of the text area. After saving it becomes the normal Composer.

### Lines

- A speaker's line: portrait (32px, or the initial avatar), then a bubble with the name and time on top. An Own_Line has the reader's portrait on its right and no name (owner's change, 23 November 2026), sits on the right, and uses the World's accent colour with the matching text colour from the skin.
- Grouping: a line from the same speaker as the line above it, within 5 minutes, and with no day divider between them, drops its portrait and name and sits closer (`.is-continued`).
- Director notes and Cards stay narrow, centred, quieter lines between bubbles, as now, and are never grouped.
- Day dividers use the World's time zone (Mates choose when to speak: "the World's own local day").
- A member's picture sits in the bubble, at most 20rem wide, with the caption "Shown by <name>". A Mate's keeps "What <name> saw".
- Proposals stay under their Mate's line, with Approve and Decline.

### Scrolling

- `useChannelScroll(paneRef, entries)` is one hook that holds the rules:
  - On first draw, scroll to the bottom.
  - Before entries change, note if the pane is At_Newest (within 48px of the bottom). After the change: if it was, scroll to the bottom. If not, count the new lines, and show the "New lines" button.
  - Prepending earlier lines: note `scrollHeight` before, and after drawing add the difference to `scrollTop`, so the view doesn't move.
  - An `IntersectionObserver` on a sentinel at the top loads earlier lines once per page, while more exist.
- Sending: the line is added at once with "Sending…", the pane scrolls to the bottom, and the refreshed view replaces it. On failure, the line stays marked "Not sent. Try again", with the words and picture kept.
- The pane is `role="region"`, labelled "Channel lines", with `tabindex="0"`, so it can be scrolled with keys.
- The list itself is not a live region. A separate polite status reads out new lines from others: the line itself, or "N new lines. The newest, <name>: …". A page of earlier lines, and your own line going from sending to sent, are not read out. (Changed in review: a live list would read out a whole page of earlier lines, and your own line twice.)

### Keys

On a fine pointer (`matchMedia("(pointer: fine)")`), Enter sends and Shift+Enter adds a line. On a coarse pointer, Enter adds a line and only Send sends. The placeholder says which: "Say something. Name a Mate to ask them directly."

### The picture in the browser

`shrinkPicture(file)`: decode with `createImageBitmap` (with `imageOrientation: "from-image"`, so the photo's rotation is applied), draw on a canvas whose longer side is at most 1600 pixels, and `toBlob("image/jpeg", 0.85)`. Drawing on a canvas leaves the location and camera details behind. If the browser can't decode the file (some HEIC on desktop), the Composer says "This picture can't be read here. Try a JPEG or a screenshot."

## The Crew list's People section

Above the Mates: each Member's portrait and Display_Name. The signed-in Member's entry has the pencil on the portrait (the device page's portrait button and `PortraitDialog`, with a second choice, "Use a photo") and a "Change name" link that turns the name into a field with Save. On a public World, the People section shows names and portraits with no controls.

## Testing

- Database integration tests, with `POSTGRES_TEST_DATABASE_URL` set:
  - A member saves and changes their own profile.
  - They can't write another member's, or one in another World.
  - An observer can save their own.
  - The name checks hold.
  - A line with a picture and no words is stored, and one with neither is refused.
  - A member's still is stored, an observer's is refused, and one in another World is refused.
  - The down section, in a rolled-back transaction, restores the body check.
  - The tenant-isolation tests pass with `member_profile` in the manifest.
- API tests:
  - Speaking needs a profile.
  - The line carries the Display_Name.
  - A `mediaId` from another member, another World, already used or older than an hour is refused.
  - A non-JPEG upload and one over the limit are refused.
  - `before` pages through the Channel.
  - The snapshot has `people`, `me`, `senderUserId` and `sequence`.
- Channel work tests:
  - A member's picture line gives the image to every thinking Mate, with "shown by" and the name.
  - A later line doesn't give it again.
  - A memory from it cites `told_by_member` and never `sensed`.
- Component tests:
  - Order oldest first.
  - Own_Lines on the right.
  - A member's portrait and bubble.
  - Grouping and day dividers.
  - The name-first Composer.
  - The thumbnail and remove.
  - The caption "Shown by".
  - A public visitor has no Composer and no Own_Lines.
- A pure test of the scroll rules (At_Newest, the new-lines count, the prepend offset) on a fake pane.
- One scene eval, `member-shows-a-picture`: a member shows a picture of something in the home with a short line. Check in code that every Mate that speaks of it says it was shown, not sensed. Have the judge score whether they react to what the picture shows.
