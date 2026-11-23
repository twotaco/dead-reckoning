# Design Document: A World template for any skin

## Overview

The World_Page keeps its components and data. Its markup is reorganised into the layouts of the approved boards (`Channel.dc.html`, `WorldSetup.dc.html`, `Controls.dc.html` in `docs/design/animates-look/boards/`). Its styles move into one new stylesheet that reads only the Skin's custom properties and a few values derived from them in CSS. A small set of shared components (button, field, switch, status, dialog, message, avatar) replaces ad-hoc markup.

Mate portraits reuse the skin picture pipeline for storage and access: the same image store, draft-then-keep flow, picture addresses and hourly limit. They are painted by Nano Banana Pro on Vertex AI, in the Google Cloud project `animates-world-1119`, so they match the homepage art. The API on AWS reaches Google through Workload Identity Federation with its own task role, so no Google key is stored. The changes are one column on `app.mate`, a portrait painter, two routes, a `portraitUrl` on each Mate in the World views, and the deployment settings.

## Architecture

```
skin.ts  skinStyle(theme)  ──► --bg --surface --field --text --text-soft --muted --border --rule
                               --accent --accent-text --positive --caution --radius
                               --font-body --font-heading --heading-case --backdrop
world-template.css  (scoped to .world-skin; every colour is one of the above or derived:)
   --glass       color-mix(in srgb, var(--surface) 90%, transparent)
   --glass-soft  color-mix(in srgb, var(--surface) 70%, transparent)
   --tint        color-mix(in srgb, var(--accent) 14%, var(--surface))
   --scrim       color-mix(in srgb, var(--bg) 70%, transparent)
   --r-inner     max(4px, calc(var(--radius) - 6px))
   --caution-text  set by skinStyle: #141414 or #FFFFFF, whichever contrasts more with caution
   spacing scale --s1..--s8: 4 8 12 16 24 32 48 64 px
src/ui/       Button, Field, Switch, Status, Dialog (native <dialog>), Message, Avatar, SaveBar
Platform.tsx  Channel, MateCards, DeviceCards, WorldEpisodes: new markup
MakerPages.tsx WorldPage, WorldSetup (DeviceCard), DirectorSettings, WorldSettings, SkinDesigner, MateForm: new markup
```

Portraits:

```
POST /api/worlds/:env/mates/:mate/portrait/design  {note?}  ─► UserWorlds.designMatePortrait
     ├─ #owner check, shared hourly design limit
     ├─ matePortraitPrompt(mate, body model, note, skin)  (packages/application)
     ├─ portraits.paint(prompt, styleRefs)  → 1:1 JPEG from Vertex AI gemini-3-pro-image
     └─ skins.images.putDraft({org, env, imageId})  → { imageId, url }
PUT  /api/worlds/:env/mates/:mate/portrait  {imageId|null}   ─► UserWorlds.saveMatePortrait
     ├─ images.keep(...) for a new id (refuses another World's)
     ├─ setup.setMatePortrait(mateId, imageId|null)   (UPDATE app.mate.portrait_image_id)
     └─ images.remove(previous) when replaced or cleared
served by the existing GET /api/world/skin/:file and GET /api/worlds/:env/skin/:file
```

## Components and Interfaces

### What exists already

- `skinStyle` (`skin.ts:84`) sets the Skin's custom properties inline on `.world-skin`; `useSkinFonts` loads its Google Fonts; `backdropOf`/`useBackdrop` accept only the public and member skin picture addresses. `.world-skin.has-backdrop` (`styles.css:497`) tints the picture.
- `Channel` (`Platform.tsx:515`) renders `li.channel-<kind>` entries with `ChannelPicture` and `ProposalBox`. `SpeakBox` (`MakerPages.tsx:657`) is the box to speak.
- `WorldSetup` (`MakerPages.tsx:1471`) and its `DeviceCard` (`:1221`), `DirectorSettings` (`:710`), `WorldSettings` (`:438`), `SkinDesigner` (`:524`), `MateForm` (`:911`), `DeviceForm` (`:934`).
- Skin pictures: `designWorldTheme` and `saveWorldTheme` (`apps/api/src/user-worlds.ts`), `S3SkinImageStore` (`apps/api/src/skin-images.ts`) with `putDraft`, `keep`, `remove` and `read` by `{organizationId, environmentId, imageId}`, kept under `org/<org>/env/<env>/skins/`, drafts under `skin-drafts/` (expired by a bucket rule). `THEME_DESIGNS_PER_HOUR` limits designs per user.
- The backdrop painter: `generateBackdropImage` (`packages/application/src/world-theme.ts:373`) calls `SKIN_IMAGE_MODEL_ID` (Stable Diffusion 3.5 Large on Bedrock) for a 16:9 JPEG.
- Mates: `app.mate` with `profile` holding `identitySummary`, `personalityTraits` and talkativeness; `PATCH /api/worlds/:env/mates/:mateId` edits one.

### Styles

- New `src/world-template.css`, imported after `styles.css`, scoped under `.world-skin`, built from the boards. The old `/* A world's skin */`, World tabs, timeline and episodes blocks in `styles.css` are deleted once nothing uses them.
- `skinStyle` adds `--caution-text`, chosen by `readableOn(color)`: `#000000` or `#FFFFFF`, whichever has the higher WCAG contrast with `color` (black, not a near-black: Property 2 found mid-tone colours where #141414 and white both fall short of 4.5:1). The Default_Skin goes through the same function.
- With a Backdrop, `.world-skin` paints `background: linear-gradient(var(--scrim), var(--scrim)), var(--backdrop) center top / cover fixed, var(--bg)`. The World header gets a lighter scrim at the top so the picture shows, with white heading text and a text shadow. Surfaces use `--glass` with `backdrop-filter: blur(12px)`. Without a Backdrop, Surfaces use `--surface`.
- No colour, font or picture literal appears in `world-template.css` except `#FFFFFF` for text over a Backdrop, the white hero text over a Backdrop, and `rgba(0,0,0,…)` shadows.

### Shared components (`src/ui/`)

- `Button` (`variant: "filled" | "outlined" | "quiet" | "caution"`, `busy`, `disabled`), min-height 40 px, `--radius`.
- `Field` (label, hint, error with `aria-invalid` and `aria-describedby`), `Switch` (`role="switch"`, `aria-checked`), `Status` (word and dot; tone `ok | warn | off`).
- `Dialog`: native `<dialog>` opened with `showModal()`, Escape closes, focus returns to the opener. `ConfirmDialog` for Caution_Actions: title "Remove <name>?", one sentence on what stays, buttons "Keep it" and "<Action> <name>".
- `Message` (success or error Surface with a coloured edge and, for an error, a retry button), `SaveBar` ("No changes" or "Unsaved changes", and the save button).
- `Avatar`: the Portrait from `portraitUrl` when `portraitOf` accepts it, else the initial (first grapheme, upper-cased) in a ring of `color-mix(in oklch, var(--accent) 45%, hsl(<hash of name> 75% 58%))`.

### Pages

Each layout follows its board.

- **Channel:** the speak box first, then a "Today" divider, then entries newest first. Mate entries are an avatar beside a Surface: a meta line (name, "to …", why, time), text at `max-width: 68ch`, then a picture, proposal or outcome. Member entries are right-aligned accent bubbles; Director entries are indented quiet lines; cards are dashed compact rows. A crew aside lists Mates with avatar, status and a dot, and moves below the Channel under 900 px. The empty state follows Requirement 3.6.
- **Mates and devices:** a section header with "Add a device"; a grid `repeat(auto-fill, minmax(min(100%, 500px), 1fr))` of device cards plus the add card; then a two-column row with "Waiting for a device" and "Gateways".
- **Settings:** `DirectorSettings` as grouped rows (Story, Mode, Rhythm, Limits) with Mode as two choice cards and a `SaveBar`; `WorldSettings` and `SkinDesigner` in the same pattern. The skin designer's preview bar stays.
- **Episodes:** episode Surfaces with a meta line, the `<video>` in a rounded frame, and review buttons.
- **Mate form:** opens in a `Dialog`, with the portrait block (Requirement 8.2) at the top.

### API (portraits)

- `POST /api/worlds/:environmentId/mates/:mateId/portrait/design` with `{ note?: string }` (0 to 200 characters) returns `{ imageId, url }` or `{ notice }` on a model failure. It requires `#owner` and checks and records the same per-user hourly list as `designWorldTheme`.
- `PUT /api/worlds/:environmentId/mates/:mateId/portrait` with `{ imageId: string | null }` returns the `MemberWorldView`.
- Member and public World views add `portraitUrl: string | null` to each Mate, from `memberImagePath` or `publicImagePath`.

### Application (`packages/application`)

- `matePortraitPrompt({ name, identitySummary, traits, deviceModel, note, accent, background })` returns a prompt under 1,500 characters. It starts with a fixed style line ("High-end 3D animated feature-film character portrait, polished stylised realism … no text, no letters, no logos"), describes the device as the body (or "a small friendly robot" when the Mate has no Body), and names the skin's colours as the background mood. With an Editor's note, the note leads instead: it comes straight after the style line, the prompt says to follow it fully, including form, costume, setting and pose, and the device, traits and skin colours are only a fallback for what the note leaves open; the Mate's long description is left out so it doesn't water the note down (owner's change, 23 November 2026, because the note was being outweighed by the device). The Mate's free text is quoted and length-limited.
- A `PortraitPainter` port: `paint(prompt: string, styleReferences: readonly Uint8Array[]): Promise<Uint8Array>` returning a JPEG.

### Portrait painter (`apps/api/src/vertex-portraits.ts`)

- `VertexPortraitPainter` calls `POST https://aiplatform.googleapis.com/v1/projects/${PORTRAIT_GCP_PROJECT}/locations/global/publishers/google/models/${PORTRAIT_IMAGE_MODEL}:generateContent` with `responseModalities: ["IMAGE"]` and `imageConfig: { aspectRatio: "1:1", imageSize: "1K" }`, then converts the PNG it returns to a JPEG of at most 300 KB.
- Two style references are sent as inline images: `focus.jpg` and `sprout.jpg` from the homepage art, packaged with the API as `apps/api/assets/portrait-style/`. The prompt says to match their rendering, lighting and finish only, never their subject.
- Authentication: `google-auth-library` with an `external_account` credential configuration (Workload Identity Federation for AWS). The configuration file holds no secret; the API's ECS task role is the identity Google trusts. The token is fetched per call through the library's cache.
- Settings, read in `server.ts`: `PORTRAIT_GCP_PROJECT` (`animates-world-1119`), `PORTRAIT_IMAGE_MODEL` (default `gemini-3-pro-image`; the `-preview` names return 404), `GOOGLE_APPLICATION_CREDENTIALS` (path to the configuration). With no project set, the portrait routes answer "Portraits aren't set up on this server." and the page hides the button.
- Vertex answers with no image (a safety refusal) or an error: `{ notice }` as Error Handling describes.

### Not changed

Routes and tabs, who can see or do what, the Skin's schema and its designer's model calls, Channel content, and the homepage.

## Data Models

### Migration `1762100000058_mate_portrait.sql`

- `ALTER TABLE app.mate ADD COLUMN portrait_image_id uuid NULL;`
- No policy change: the existing `app.mate` policies cover the column. The setup repository's Mate update writes it.
- A `-- Down Migration` drops the column.
- Recorded in `packages/postgres/MIGRATIONS.md`.

Portrait pictures live in the existing image store under the World's `skins/` prefix and drafts under `skin-drafts/`, so they inherit the draft expiry, the member and public read paths, and the rule that a kept picture must belong to the World.

## Correctness Properties

### Property 1: Every style the template uses is defined for every Skin

For any valid Skin (and for no Skin), every custom property referenced by `world-template.css` is either set by `skinStyle` or defined in `world-template.css` from properties that are.

**Validates: Requirements 1.1, 1.2.**

A property-based test with `fast-check`: generate valid Skins (12 hex colours, fonts from the allowed pattern, both cases, radius 0 to 20, with and without a Backdrop), collect `var(--…)` names from the stylesheet, and check each is defined. `src/world-template.test.ts`.

### Property 2: Caution buttons are always readable

For any caution colour, `readableOn(caution)` has a WCAG contrast ratio of at least 4.5 with it.

**Validates: Requirement 6.2.**

A property-based test over all generated hex colours. `src/skin.test.ts`.

### Property 3: An avatar never shows a foreign picture

For any Mate name and any `portraitUrl` string, `Avatar` renders an `<img>` only when the URL matches the public or member skin picture address, and otherwise renders the Mate's initial with a non-empty accessible name.

**Validates: Requirements 9.1, 9.3, 9.4.**

A property-based test with `renderToStaticMarkup`. `src/ui/Avatar.test.tsx`.

### Property 4: A portrait is only ever one of the World's own pictures

For any `imageId` given to `saveMatePortrait`, the Mate's `portrait_image_id` changes only when `images.keep` succeeds for this World. A cancelled draft never becomes a Portrait, and a replaced or removed Portrait's picture is removed.

**Validates: Requirements 8.3, 8.4.**

Unit tests with an in-memory image store in `apps/api/src/user-worlds.test.ts`, and a database test that the column round-trips and stays under RLS in `packages/postgres/src/mate-portrait.integration.test.ts`.

### Property 5: The portrait prompt is bounded and safe

For any Mate fields and note, `matePortraitPrompt` returns at most 1,500 characters, always includes the fixed style line with "no text", and includes the Mate's free text only inside quotes and cut to its limit.

**Validates: Requirement 8.1.**

A property-based test in `packages/application/src/mate-portrait.test.ts`.

## Error Handling

- The image model fails or refuses: `{ notice }`, shown under the portrait block; the current Portrait stays (Requirement 8.7).
- Hourly limit reached: 400 with "That's a lot of designs for one hour. Try again a little later.", the same text as skins.
- Saving an id that is not this World's draft: 400 "That picture isn't one of this world's."
- A Backdrop that fails to load: the page shows the Skin's background colour, and Surfaces stay readable because they always carry `--surface` at 90%.

## Testing Strategy

- Properties 1 to 5 as above.
- `Platform.test.tsx` and the `MakerPages` tests: existing behaviour tests keep passing. Assertions on old class names or old markup that this story replaces are updated, and the pull request lists each edited test and why.
- New rendering tests: a device card shows Try it filled, More, and Remove apart; Remove opens a `ConfirmDialog` and does nothing until confirmed; Director settings render the four groups and a disabled save when unchanged; the Channel renders each entry kind and the empty state; a Visitor sees no controls (Property 3 of "One page for every World" still holds).
- By hand, with screenshots in the pull request: the Dead Reckoning Skin with its Backdrop, a World with no Skin, and two Skins made with the skin designer during review, at 1280 and 390 pixels, on the Channel, Mates and devices, and Settings tabs; keyboard through a dialog; making, saving and removing a Portrait.

## Decided Points

- Portraits use Nano Banana Pro on Vertex AI (the owner's choice, 2026-11-19), for the homepage art's consistent cartoon style, billed to the Google Cloud project `animates-world-1119`. Skin backdrops stay on Stable Diffusion on Bedrock.
- Portraits share the skin picture store and addresses instead of a new store, so they inherit its access rules and draft expiry.
- The design tool's skin switcher on the boards is not built.

## Security

- Only an Editor (`#owner`) can make, save or remove a Portrait. Drafts are readable only by the World's administrators, as skin drafts are.
- `keep` refuses a picture that is not this World's, so one World cannot claim another's picture.
- The Mate's text reaches the image model only inside the fixed prompt, quoted and length-limited.
- No Google key exists: Google trusts the API's AWS task role through Workload Identity Federation, limited to the Vertex AI user role in `animates-world-1119`.
- The web app shows a Portrait only from the skin picture address patterns (Property 3).

## Open Questions for the Owner

None. Decided with the owner on 2026-11-19: portraits use Nano Banana; agents proposing portraits through the Animates MCP is a separate unplanned story in this epic; clips in the Channel are a planned story in the Mates and the Channel epic.
