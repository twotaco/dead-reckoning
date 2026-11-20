# Design Document: Animates homepage

## Overview

The homepage moves out of `Platform.tsx` into its own component and stylesheet. It is built to the approved board `docs/design/animates-look/boards/Home.dc.html`. Its art becomes static files in the web app. A small module owns Kiroween_Mode: the Kiroween_Default, the remembered Kiroween_Choice, and one attribute on the document root that every Platform_Look style follows. A short inline script in `index.html` sets that attribute and preloads the right hero before React starts, so the first paint is already in the right mode.

No API, database or permission changes.

## Architecture

```
index.html
  inline script ── reads localStorage "animates.kiroween", falls back to the default (on)
                └─ sets <html data-kiroween="on|off">, adds <link rel=preload> for that hero
  Google Fonts link (Fraunces, Figtree)

src/kiroween.ts        useKiroween(): [on, toggle]; writes the choice and the attribute
src/Home.tsx           the homepage (moved from Platform.tsx), reads WorldView and useKiroween
src/home.css           homepage layout
src/platform-look.css  Platform_Look tokens on :root, the Kiroween tokens on [data-kiroween="on"], the Platform_Nav
public/art/            homepage pictures (copied from docs/design/animates-look/images)
```

## Components and Interfaces

### What exists already

- `Home` in `apps/mission-control/src/Platform.tsx:371` renders the hero, "Worlds on Animates", "Inside Dead Reckoning" counts and "How it works", from the `WorldView` that `loadWorld` fetches from `/api/world`.
- `Platform` renders the Platform_Nav and routes. `/` renders `Home` once the public World has loaded.
- The `/api/world` response has `worlds` (from `EXPERIENCES` in `apps/api/src/animates-world.ts`) with `id`, `name`, `status`, `featured`, `route` and `summary`, and the Featured_World's `theme`, whose `backdropUrl` is the painted picture when there is one.
- `styles.css` sets the old tokens on `:root` (DM Mono, Newsreader, dark palette). `skin.ts` overrides tokens inside `.world-skin`.
- The API serves the built web app with `@fastify/static` from `apps/mission-control/dist/` (`apps/api/src/server.ts:244`). Vite copies `public/` into `dist/` as is.

### `src/kiroween.ts`

```ts
export const KIROWEEN_DEFAULT: "on" | "off" = "on";            // the owner changes this by hand
export const KIROWEEN_KEY = "animates.kiroween";
export function readChoice(): "on" | "off" | null;             // null on missing, invalid or a storage error
export function kiroweenOn(choice: "on" | "off" | null): boolean; // choice wins, else KIROWEEN_DEFAULT
export function useKiroween(): readonly [boolean, () => void]; // toggle writes the choice (ignoring storage errors) and sets document.documentElement.dataset.kiroween
```

`index.html` repeats the same rule inline, because it must run before the bundle. Vite replaces a `%KIROWEEN_DEFAULT%` placeholder in `index.html` at build time from `KIROWEEN_DEFAULT` (a small `transformIndexHtml` plugin in `vite.config.ts`), so the value lives in one place (Requirement 5.5).

### `src/Home.tsx`

Sections in order, as on the board: hero; "Every device has a personality waiting" (three Cast cards); "They notice things, and they talk about it" (a dark band with a fixed exchange and one picture); "Worlds to visit, and worlds to start" (one card per `world.worlds` item, then two Idea_Cards); "From gadget to character in an evening" (four steps, an ordered list); the closing panel; the footer.

- Cast content and the Channel exchange are static content in `Home.tsx`, in a `CAST` constant with day and Kiroween fields (`portrait`, `ghostPortrait`, `line`, `ghostLine`, `alt`, `ghostAlt`). The cast names come from the approved board. The Channel picture is a packaged copy of a still the Featured_World already shows publicly (`public/art/channel-still.jpg`).
- World cards: the Featured_World uses `world.theme?.backdropUrl` through `backdropOf` from `skin.ts` (public pattern only); others use `WORLD_ART[item.id]`, a map from `EXPERIENCES` ids to `public/art` files, falling back to `card-workshop.jpg`. A card with `route` is an `<a>` using `navigate`; without one it is an `<article>`.
- "Create your world" and the Idea_Cards go to `/my-worlds` when signed in (the create form is there) and to `/sign-in` otherwise, as the current "Create your world" link does.
- The hero renders both hero `<img>` elements stacked, with the inactive one `loading="lazy"` and no `src` until the first toggle (a `seen` state), then cross-fades `opacity` over 900 ms. `@media (prefers-reduced-motion: reduce)` removes the transition.

### `src/platform-look.css`

Platform_Look tokens on `:root`: `--pl-bg #FFFFFF`, `--pl-card #F7F4EF`, `--pl-text #17152B`, `--pl-soft #55526E`, `--pl-rule #E6E1D8`, `--pl-band #17152B`, `--pl-accent #F2A541`, `--pl-on-accent #231400`, display `"Fraunces"` with `font-variation-settings: "SOFT" 100`, body `"Figtree"`. `[data-kiroween="on"]` redefines them: `#0E1022`, `#171A33`, `#F3F0FF`, `#B9B5D6`, `#262A4A`, `#07081A`, `#FF9A3C`, `#231000`. Every value is from the board. The old `:root` tokens in `styles.css` stay for pages this story does not restyle; the plain-pages story retires them.

The Platform_Nav moves to these tokens on the homepage (laid over the hero) and on every other page without a skin. On a World's page the nav wears the Platform_Look too, without the Kiroween_Switch; the World's skin below it never reads these tokens (Requirement 4.4).

### `index.html`

- `<link rel="preconnect">` to `fonts.googleapis.com` and `fonts.gstatic.com`, and the stylesheet `family=Fraunces:opsz,wght,SOFT@9..144,500..700,100&family=Figtree:wght@400;500;600;700&display=swap`.
- The inline script: read the key in `try`, compute the mode, set `data-kiroween`, and when the path is `/` append `<link rel="preload" as="image" href="/art/hero-day.jpg|hero-night.jpg" fetchpriority="high">`.

### Not changed

`Platform` routing, `loadWorld`, the `/api/world` response, `skin.ts`, the World page, and the other pages' layouts.

## Data Models

No database change. Static files in `apps/mission-control/public/art/`: `hero-day.jpg`, `hero-night.jpg`, `moulder.jpg`, `moulder-ghost.jpg`, `focus.jpg`, `focus-ghost.jpg`, `sprout.jpg`, `sprout-ghost.jpg`, `card-cottage.jpg`, `card-workshop.jpg`, `card-garden.jpg`, `channel-still.jpg`. Copied from `docs/design/animates-look/images/`; every one is already under 450 KB.

The Kiroween_Choice is one `localStorage` entry, `animates.kiroween`, value `on` or `off`. Nothing about it reaches the server.

## Correctness Properties

### Property 1: A choice always wins over the default

For any Kiroween_Choice `c` in {on, off}, `kiroweenOn(c)` is `c === "on"`. For no choice, or any unreadable stored value, `kiroweenOn(null)` is `KIROWEEN_DEFAULT === "on"`.

**Validates: Requirements 5.1, 5.2.**

A property-based test with `fast-check` over arbitrary stored strings, in `src/kiroween.test.ts`.

### Property 2: A broken store never breaks the page

For any failure of `localStorage` (missing, `getItem` throwing, `setItem` throwing, an unknown stored value), `readChoice` returns a valid choice or `null`, and `toggle` still flips the mode for the rest of the visit.

**Validates: Requirement 5.3.**

A property-based test over generated stored values and throwing stubs, in `src/kiroween.test.ts`.

### Property 3: The inline script and the module agree

For any stored value, and for both values of `KIROWEEN_DEFAULT`, the mode the built `index.html` inline script sets equals `kiroweenOn(readChoice())`.

**Validates: Requirements 5.1, 5.4, 5.5.**

A test that evaluates the inline script's text in a stubbed `document` and `localStorage` across generated cases, in `src/kiroween.test.ts`.

## Error Handling

- `/api/world` failing: the homepage still renders the hero, Cast, Channel section, steps and closing panel. The Worlds section shows only the Idea_Cards, and the second hero action is hidden. Today the whole page shows only an error; that is replaced.
- A missing Featured_World skin picture: Homepage art is used.
- A picture failing to load: its card keeps its size, with the background colour, and the text stays.

## Testing Strategy

- `src/kiroween.test.ts`: Properties 1 to 3.
- `src/Home.test.tsx` with `renderToStaticMarkup`, in the style of `Platform.test.tsx`: the hero's two actions and their targets signed in and out; a card per World with Live now and Coming next; the Featured_World's card uses the skin picture when present and Homepage art when not; a World with no route is not a link; two Idea_Cards; four steps in an `<ol>`; every `<img>` has non-empty `alt` except the decorative hero layers, which have `alt=""`; Kiroween renders the night hero, ghost portraits and Kiroween lines and the switch has `aria-pressed="true"`.
- Existing `Platform.test.tsx` tests that assert on the old homepage text ("Worlds on Animates", "Inside Dead Reckoning") are updated to the new sections; the list of edited tests goes in the pull request.
- By hand, recorded in the pull request with screenshots at 1280 and 390 pixels, in both modes: hero contrast (Requirement 1.3), no horizontal scroll, keyboard focus through the nav and every card, reduced motion.

## Decided Points

- The art is static and generated once. Cast consistency rules and how to make more art are in `docs/design/animates-look/GENERATION.md`.
- The Channel exchange on the homepage is fixed content, not live Channel turns, so the first screen never shows a dull or private turn.
- The Kiroween switch lives in the Platform_Nav, so the plain pages share it without moving it.

## Security

No new data leaves the browser. The Featured_World picture is accepted only through `backdropOf`'s public URL pattern. The inline script reads one key and writes one attribute and one link; it builds no HTML from stored text.

## Open Questions for the Owner

None. Decided with the owner on 2026-11-19: Kiroween is the default with no end date (the owner changes `KIROWEEN_DEFAULT` by hand later), and the homemade robot is called Sprout.
