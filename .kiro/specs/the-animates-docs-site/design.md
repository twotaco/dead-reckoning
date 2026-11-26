# Design Document: The Animates docs site

## Overview

A new Astro Starlight site at `apps/docs` that documents Animates for makers. It is its own npm package, isolated from the root workspace so it does not affect the web app's build or deploy. Its look mirrors the Animates platform: the same colour tokens and fonts already defined in `apps/mission-control/src/platform-look.css`, applied through Starlight's CSS variable override system. Its dark theme is the Kiroween look. One Playwright script, `scripts/screenshots.ts`, opens the Animates app in headless Chromium, navigates the cottage World, and saves PNGs into `src/assets/screenshots/`.

No API, database, migration or permission change.

## What exists already

| Thing | Where it is |
|---|---|
| Animates_Look colours and CSS variables | `apps/mission-control/src/platform-look.css` |
| Kiroween dark-mode tokens | `apps/mission-control/src/platform-look.css` (`[data-kiroween="on"]`) |
| `--pl-display` (Fraunces) and `--pl-body` (Figtree) font variables | `apps/mission-control/src/platform-look.css:41–42` |
| Animates power README and skill | `powers/animates-onboarding/README.md`, `powers/animates-onboarding/skills/add-device-and-mate/SKILL.md` |
| Pages to screenshot in the Animates app | `apps/mission-control/src/Platform.tsx` (routes `/`, `/sign-in`, `/my-worlds`, `/registry`, `/worlds/:slug` with `#` tabs) |
| Playwright 1.65.1 and its Chromium already installed on the Kiro Crew machine | system (confirmed working on 25 November 2026) |

## What is new

| Thing | File | Task |
|---|---|---|
| `apps/docs` Astro Starlight package | `apps/docs/` | 1 |
| Starlight theme override (colours, fonts) | `apps/docs/src/styles/custom.css` | 1 |
| Astro config with Tailscale hostname and font import | `apps/docs/astro.config.mjs` | 1 |
| `eslint.config.js` ignore for `apps/docs/.astro/**` | `eslint.config.js` | 1 |
| Screenshot script | `apps/docs/scripts/screenshots.ts` | 3 |
| Six beginner pages | `apps/docs/src/content/docs/` | 2 |
| Screenshot PNGs | `apps/docs/src/assets/screenshots/` | 3 |

## Architecture

```
apps/docs/
  package.json              name: "animates-docs", NOT in root workspaces
  package-lock.json
  astro.config.mjs          Starlight config: title, sidebar, fonts, Tailscale allowedHost
  tsconfig.json
  src/
    styles/
      custom.css            Starlight :root overrides for Animates_Look and Kiroween_Look
    content/
      docs/
        index.mdx           What is Animates
        create-a-world.mdx
        add-a-device.mdx
        give-it-a-mate.mdx
        channel-and-episodes.mdx
        set-up-with-kiro.mdx
    assets/
      screenshots/          PNG files produced by npm run screenshots
  scripts/
    screenshots.ts          Playwright capture script (run with tsx)
```

The root `eslint.config.js` gains `apps/docs/.astro/**` in its top-level `ignores` array. `apps/docs` does not appear in the root `package.json` `workspaces` array; its `node_modules` is fully local.

## Theme

Starlight exposes its own CSS variables on `:root` and `[data-theme="dark"]`. The custom.css file maps them to the Animates_Look values:

```css
/* Light — Animates_Look */
:root {
  --sl-color-accent:        #F2A541;
  --sl-color-accent-high:   #B5650A;
  --sl-color-white:         #17152B;
  --sl-color-gray-1:        #17152B;
  --sl-color-gray-2:        #55526E;
  --sl-color-gray-3:        #E6E1D8;
  --sl-color-gray-4:        #F7F4EF;
  --sl-color-gray-5:        #F7F4EF;
  --sl-color-gray-6:        #FFFFFF;
  --sl-color-black:         #FFFFFF;
  --sl-font:                "Figtree", system-ui, sans-serif;
  --sl-font-system:         "Figtree", system-ui, sans-serif;
}

/* Fraunces for headings */
.sl-markdown-content :is(h1, h2, h3, h4),
.site-title,
h1#_top {
  font-family: "Fraunces", Georgia, serif;
}

/* Dark — Kiroween_Look */
[data-theme="dark"] {
  --sl-color-accent:        #FF9A3C;
  --sl-color-accent-high:   #FF9A3C;
  --sl-color-white:         #F3F0FF;
  --sl-color-gray-1:        #F3F0FF;
  --sl-color-gray-2:        #B9B5D6;
  --sl-color-gray-3:        #262A4A;
  --sl-color-gray-4:        #171A33;
  --sl-color-gray-5:        #171A33;
  --sl-color-gray-6:        #0E1022;
  --sl-color-black:         #0E1022;
}
```

Google Fonts are loaded in `astro.config.mjs` via Starlight's `head` customisation:

```ts
head: [
  {
    tag: 'link',
    attrs: {
      rel: 'preconnect',
      href: 'https://fonts.googleapis.com',
    },
  },
  {
    tag: 'link',
    attrs: {
      rel: 'stylesheet',
      href: 'https://fonts.googleapis.com/css2?family=Fraunces:opsz,wght,SOFT@9..144,500..700,100&family=Figtree:wght@400;500;600;700&display=swap',
    },
  },
],
```

## Screenshot script

`scripts/screenshots.ts` is a standalone TypeScript script run with `tsx` (a devDependency of `apps/docs`). It uses `playwright` at `1.65.1`.

Flow:

1. Open headless Chromium. Load the Saved_Session from `/home/ec2-user/animates-session.json`.
2. For public pages (`/`, `/sign-in`, `/registry`): navigate without loading the saved session (signed out).
3. For each Screenshot_Page, in this order:
   a. Set `animates.kiroween` to `off` in localStorage (via `page.evaluate`) **before** navigating to the page.
   b. Navigate to the page and wait for content (`networkidle` or the expected selector).
   c. Capture `<page>-light.png` at 1440 × 900.
   d. Set `animates.kiroween` to `on` in localStorage **before** the next navigation.
   e. Reload the page and wait.
   f. Capture `<page>-dark.png` at 1440 × 900.
4. For the `#crew` tab, collect all device links from the tab, then visit each device page and its four tabs (`#test`, `#can-do`, `#activity`, `#setup`), capturing each.
5. After all pages, save the browser context's storage state back to `/home/ec2-user/animates-session.json`.
6. Close the browser and exit 0.

Screenshots are committed to the repository in `src/assets/screenshots/`.

The script never presses a button, fills a field, or makes a request other than navigation.

### File naming

| Page | Light file | Dark file |
|---|---|---|
| Homepage | `homepage-light.png` | `homepage-dark.png` |
| Sign-in | `sign-in-light.png` | `sign-in-dark.png` |
| My Worlds | `my-worlds-light.png` | `my-worlds-dark.png` |
| Registry | `registry-light.png` | `registry-dark.png` |
| World channel tab | `world-channel-light.png` | `world-channel-dark.png` |
| World crew tab | `world-crew-light.png` | `world-crew-dark.png` |
| World episodes tab | `world-episodes-light.png` | `world-episodes-dark.png` |
| World access tab | `world-access-light.png` | `world-access-dark.png` |
| World settings tab | `world-settings-light.png` | `world-settings-dark.png` |
| Device can-do tab | `device-<id>-can-do-light.png` | `device-<id>-can-do-dark.png` |
| Device activity tab | `device-<id>-activity-light.png` | `device-<id>-activity-dark.png` |
| (and so on per device tab) | | |

Device `<id>` is the device's URL segment (not a UUID; taken from the href on the crew tab).

## Pages

Each page is an MDX file in `src/content/docs/`. Pages are written from what is built, not from plans.

### index.mdx — What is Animates

Answers: what a World is, what a Mate is, what the Channel is, and what a maker does on day one. Sources: `product-vision.md` sections 1–3 and 5, the Animates Docs epic introduction. Screenshots: `world-channel-light.png`, `world-crew-light.png`.

### create-a-world.mdx — Create a World

Steps: sign in, reach My Worlds, fill in the name and summary, and open the new World. Sources: the done "Plain pages in the Animates look" story. Screenshots: `sign-in-light.png`, `my-worlds-light.png`.

### add-a-device.mdx — Add a device

Steps: open the registry, search for a device model, see its capabilities, then add it to the World through the World's Mates & devices tab. Sources: the done "Find a device model" and "Device cards at a glance" stories. Screenshots: `registry-light.png`, `world-crew-light.png`.

### give-it-a-mate.mdx — Give it a Mate

Steps: open the device page, add a Mate, give it a name and a brief. Sources: the done "A Mate knows its Body" story and the World template story. Screenshots: `world-crew-light.png`, device tab screenshots.

### channel-and-episodes.mdx — The Channel and episodes

Explains what the Channel is, how Mates post to it, what an episode is, and how to watch them. Sources: the done Channel stories, `product-vision.md` section 3. Screenshots: `world-channel-light.png`, `world-episodes-light.png`.

### set-up-with-kiro.mdx — Set up with Kiro

Steps: install the Animates power in Kiro, open the Agent access tab, create an Agent Connection, copy the credential, store it as `ANIMATES_AGENT_TOKEN`, and ask Kiro to add a device. Sources: `powers/animates-onboarding/README.md` and `powers/animates-onboarding/skills/add-device-and-mate/SKILL.md`. Screenshots: `world-access-light.png`.

## Dev server

`astro.config.mjs` sets `server: { host: '0.0.0.0' }` and `vite.server.allowedHosts: ['kiro-crew.tailcf095e.ts.net']`. The owner opens `http://kiro-crew.tailcf095e.ts.net:4321` from their computer over Tailscale.

## Root workspace isolation

`apps/docs` has its own `package.json` and `package-lock.json`. It is NOT in the root `workspaces` array in `package.json`. The root Dockerfile copies each workspace's `package.json` before running `npm ci`, so a new workspace added to the list would break the web app deploy. Because `apps/docs` is not a workspace, the root `npm ci`, `npm run build`, `npm run lint` and `npm test` are unaffected.

The only root file this story touches is `eslint.config.js`, to add `apps/docs/.astro/**` to the `ignores` array. This prevents ESLint from reaching Astro's generated TypeScript declaration files.

## Correctness properties

### Property 1: The session is never stored in the repository

The script reads from and writes to `/home/ec2-user/animates-session.json`, which is outside the repository. The file path is never constructed from repository data.

### Property 2: The script never mutates the app

The script's only write operations are `page.evaluate(() => localStorage.setItem('animates.kiroween', ...))` to toggle the look, `screenshot()`, and writing back the storage state. It never calls `click()`, `fill()`, `type()`, `press()`, `selectOption()`, or any navigation that is not a `goto`.

### Property 3: A sign-in check comes first

Before visiting any page that requires authentication, the script checks the loaded page for a sign-in prompt. If it sees one, it exits without capturing anything.

## Error handling

- If `/home/ec2-user/animates-session.json` does not exist: `fs.readFileSync` throws; the script prints a message telling the owner to place the file and exits 1.
- If a page shows a sign-in prompt: the script prints an expiry message and exits 1 (Property 3).
- If a tab shows no meaningful content: the script captures it as it is, logs the tab name for the owner, and continues.
- If Chromium cannot be launched: the script prints the error and exits 1 without attempting a re-install.

## Testing strategy

This story changes only Markdown, MDX, the ESLint config, and the new `apps/docs` package. The root `npm test` suite runs no tests that touch `apps/docs`. The correct verification is:

1. `npm run build` at the repo root: passes, `apps/docs` unchanged.
2. `npm run lint` at the repo root: passes, `apps/docs/.astro/**` ignored.
3. `npm test` at the repo root: passes, test count unchanged.
4. `npm run build` inside `apps/docs`: Astro compiles without error.
5. `npm run dev` inside `apps/docs`: site opens at `http://kiro-crew.tailcf095e.ts.net:4321` and owner confirms the look and pages.
6. `npm run screenshots` inside `apps/docs` (needs the owner's Saved_Session): all PNGs written to `src/assets/screenshots/`; owner confirms they are current.

Groups 1 to 3 each end with steps 1 to 4. The owner check in group 4 covers steps 5 and 6.
