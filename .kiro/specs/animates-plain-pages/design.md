# Design Document: The plain pages in the Animates look

## Overview

The plain pages get the homepage's look by reusing what the last two stories built. They need no new visual language.

- **Colours and fonts.** The Platform_Look tokens from `platform-look.css` supply them, including their Kiroween values.
- **Controls.** The World template's styles in `world-template.css` supply cards, fields, buttons, status labels and dialogs. Those styles read the skin variables on `.world-skin`, so the plain pages set those variables from the Platform_Look tokens. The controls then follow Kiroween_Mode like the rest of the platform.
- **Layout.** Each page keeps its behaviour and gets a new layout:
  - Sign-in is a card beside a cast picture.
  - My worlds is a grid of World_Cards with an add card that opens the create form in a dialog.
  - The registry is a grid of model cards, followed by the grouped propose form.

The only change outside the web app is one field on the list of a member's Worlds: the address of each World's backdrop picture.

## Architecture

```
Platform.tsx
  <nav class="platform-nav pl-nav">          (unchanged)
  <main class="platform plain-page world-skin">
     SignIn | MyWorlds | Registry | SignedOutPrompt
        uses ui/Dialog, ui/Avatar and the template's classes

plain-pages.css
  .plain-page { --background: var(--pl-bg); --surface: …; --accent: …; … }
  .plain-page .pp-* layout rules (sign-in split, world grid, registry grid)

API: GET /api/me/worlds → each World also carries backdropUrl
```

`main.platform` today wears the old dark body from `styles.css`. The new classes `plain-page world-skin` override it. The old rules that only these pages use are removed in the last task group.

## Components and Interfaces

### Skin variables from the Platform_Look

`plain-pages.css` sets every skin variable the template reads, from the Platform_Look tokens:

| Variable | Daytime source | Kiroween source |
|---|---|---|
| `--background` | `--pl-bg` | `--pl-bg` |
| `--surface` | `--pl-surface` | `--pl-surface` |
| `--field` | `--pl-surface` mixed 4% toward `--pl-text` | the same |
| `--text`, `--text-soft`, `--muted` | `--pl-text`, `--pl-text-soft`, `--pl-muted` | the same names |
| `--border`, `--rule` | `--pl-rule` | `--pl-rule` |
| `--accent`, `--accent-text` | `--pl-accent`, `--pl-accent-text` | the same names |
| `--positive`, `--caution` | `--pl-positive`, `--pl-caution` | the same names |
| `--heading-font`, `--body-font` | `--pl-display`, `--pl-body` | the same |
| `--radius` | 16px | 16px |

Each Kiroween value comes from the same `--pl-*` name, which already changes under `:root[data-kiroween="on"]`, so the plain pages need no Kiroween rules of their own.

When a needed token doesn't exist yet, such as `--pl-positive`, it is added to `platform-look.css` with a daytime and a Kiroween value. Every pair is checked for contrast in the property tests.

### SignIn

- **Layout.** A two-column `pp-signin` grid. The left column holds a card with the heading, the line about the link, and the form. The right column holds a cast picture: `/art/focus.jpg` by day and `/art/focus-ghost.jpg` in Kiroween. On a narrow screen the picture comes first, cropped to a short band.
- **The form.** A labelled email field and an Email me a link button on one row. They wrap below 30 rem.
- **States.** The sent and failure states keep today's wording. The signed-in and unavailable states use the same card without the form.

### MyWorlds

- **Layout.** A heading and a lede, then `pp-world-grid`: World_Cards, then an add card.
- **World_Card.**
  - An `<a>` to `/worlds/<slug>` holding:
    - the World_Picture, 4:3, loaded through the member picture loader in `skin.ts` (the one World pages use);
    - the name in the display font;
    - what's there, two lines at most;
    - the role as a status label: Owner, Operator or Observer, from today's role labels.
  - With no backdrop, the picture is chosen from `HOMEPAGE_IDEA_ART` (the homepage's idea pictures) by a stable hash of the World's id.
- **Add card.** Opens a `Dialog` titled "Create a world" holding today's form, unchanged in its fields, rules, suggested address and error handling. On success it goes to the new World as today.
- **No Worlds yet.** The grid holds only the add card, with the line "Create your first world" on it.

### Registry

- **Layout.** A heading and a lede, then `pp-model-grid` with `repeat(auto-fill, minmax(min(100%, 20rem), 1fr))`.
- **Model card.**
  - The head: origin and category as a quiet line, the model name in the display font, and the connection kind as a tag.
  - The connection detail and the ways to connect.
  - The capabilities in the template's capability list style, each with its Sense or Action tag and its summary. The capability's code name is shown small and muted.
  - The notes.
  - The proof as a status label: positive when any capability is proven, muted otherwise.
- **Propose a device model.** A section after the grid. Its form is grouped like the template's settings into What it is, How it connects and What it can do, with today's fields and rules. Signed out, the section shows one line and a Sign in button.

### SignedOutPrompt

A single centred card: "This page needs an account", one line, and a Sign in button.

### World pictures in the list of a member's Worlds

- **Type.** `MemberWorld` gains `backdropUrl: string | null`.
- **Where it comes from.** `UserWorldsService.listWorlds` reads each listed World's theme inside that member's own tenant context, as the World view does, and sets `backdropUrl` to the member backdrop path (`/api/worlds/<id>/skin/<imageId>.jpg`), or null.
- **Cost.** One small query per World. A member has a handful.
- **Rules.** Serving the picture uses the existing member skin route and rules, so nothing new decides who may see it.

## Data Models

There are no new tables or columns. `MemberWorld` gains `backdropUrl: string | null` in the API response and the web app's type.

## Correctness Properties

### Property 1: Every skin variable the template reads is set on the plain pages

For every custom property that `world-template.css` reads with `var()` and no fallback, `plain-pages.css` sets it on `.plain-page`, in both modes.

**Validates: Requirements 1.1, 1.2**

### Property 2: Plain-page text is readable in both modes

For each text and background pair the plain pages use, in daytime and in Kiroween_Mode, the contrast is at least 4.5:1 (3:1 for display text).

**Validates: Requirement 1.4**

### Property 3: A World without a picture always gets the same one

For any World id, the fallback picture chosen is one of the homepage pictures, and the same id always chooses the same picture.

**Validates: Requirement 6.3**

## Error Handling

- **A World's theme can't be read.** That World's `backdropUrl` is null and the list still loads.
- **A picture fails to load.** The card shows the fallback picture.
- **Creating a World or sending the sign-in link fails.** The error shows inside the dialog or card, and what the maker typed is kept, as today.

## Testing Strategy

**Property tests (fast-check).** Properties 1 to 3. Property 1 reads both stylesheets the way the template's Property 1 does.

**Rendering tests (Vitest, `renderToStaticMarkup`):**

- Sign-in: the form, the sent state, the signed-in state, and the cast picture by mode.
- My worlds: a World_Card with its picture, name, description and role; the fallback picture; the add card; the empty state; and the create form inside the dialog with its fields.
- The registry: a model card's parts and proof label; the propose form's three groups; and the signed-out line.
- The signed-out prompt.

**API test.** `listWorlds` returns `backdropUrl` for a World with a skin picture and null without one, and the list still loads when one World's theme can't be read.

**Existing tests.** Markup assertions in `Platform.test.tsx` and the MakerPages tests that check the replaced headings ("01", "02", eyebrows) are updated to the new markup and listed in the pull request. No behaviour assertion changes.

**Screenshots for the owner.** At 1440 and 390 pixels wide, in daytime and Kiroween: Sign-in, My worlds with a World and without, the create dialog, and the registry. They are taken against the live API through the local preview.
