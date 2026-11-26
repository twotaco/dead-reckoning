# Implementation Plan: The Animates docs site

## Overview

Three build groups, then an owner group. Groups 1 to 3 can be built without the owner's saved sign-in and without publishing. Group 4 needs the owner for the live check and the deploy.

Every group ends with `npm run build`, `npm run lint` and `npm test` at the repo root, plus `npm run build` inside `apps/docs`. Report all four counts. This story changes no code that is tested by the root suite, so the root test count does not change; say so. The database tests are not needed; say that too.

Do not add `apps/docs` to the root `workspaces` array. Do not edit any existing test.

**Prerequisite:** the "A demo World for screenshots" story (PR #151, closed but not yet merged as of 25 November 2026) seeds the cottage World. The screenshot command uses whatever World `https://animates.world/worlds/cottage` shows when the owner runs it; that World need not be the seed World. The screenshot command can be built and committed in group 3 without the seed World being in place; the owner runs it in group 4 when the cottage World has usable content.

## Tasks

- [x] 1. Scaffold and theme
  - [x] 1.1 Create `apps/docs` with the Starlight template
    - Run `npm create astro@latest -- --template starlight` in `apps/` to produce `apps/docs/`. Accept the defaults. Set the package name to `animates-docs` in `apps/docs/package.json`. Do not add `apps/docs` to the root `workspaces` array.
    - _Requirements: 1.1, 1.2, 4.1_
  - [x] 1.2 Apply the Animates look
    - Add `apps/docs/src/styles/custom.css` with the Starlight CSS variable overrides from Design, Theme. Add it to Starlight's `customCss` array in `astro.config.mjs`. Add the Google Fonts `preconnect` and `stylesheet` links in Starlight's `head` array.
    - _Requirements: 1.3, 1.4_
  - [x] 1.3 Configure the dev server and sidebar
    - In `astro.config.mjs`, set `server: { host: '0.0.0.0' }` and add `vite: { server: { allowedHosts: ['kiro-crew.tailcf095e.ts.net'] } }`. Add a sidebar with entries for the six pages.
    - _Requirements: 1.5_
  - [x] 1.4 Fix the ESLint config
    - In `eslint.config.js` at the repo root, add `apps/docs/.astro/**` to the `ignores` array.
    - _Requirements: 1.6, 4.1, 4.2_
  - [x] 1.5 Verify root and docs build
    - Run `npm run build`, `npm run lint` and `npm test` at the repo root. Run `npm run build` inside `apps/docs`. All must pass. Report the root test count (must be unchanged) and confirm the database tests were not needed and not run.
    - _Requirements: 1.7, 4.1_

- [x] 2. Beginner pages
  - [x] 2.1 What is Animates (`index.mdx`)
    - Write from `product-vision.md` sections 1–3 and 5, and the Animates Docs epic introduction. Describe only what is built. Use placeholder screenshot references (`world-channel-light.png`, `world-crew-light.png`) that the script will produce in group 3.
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.2 Create a World (`create-a-world.mdx`)
    - Write from the done "Plain pages in the Animates look" story. Steps: sign in, reach My Worlds, fill in name and summary, open the new World. Use placeholder screenshot references (`sign-in-light.png`, `my-worlds-light.png`).
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.3 Add a device (`add-a-device.mdx`)
    - Write from the done "Find a device model" and "Device cards at a glance" stories. Use placeholder screenshot references (`registry-light.png`, `world-crew-light.png`).
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.4 Give it a Mate (`give-it-a-mate.mdx`)
    - Write from the done "A Mate knows its Body" story and the World template story. Use placeholder screenshot references (`world-crew-light.png`, device tab screenshots).
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.5 The Channel and episodes (`channel-and-episodes.mdx`)
    - Write from the done Channel stories and `product-vision.md` section 3. Use placeholder screenshot references (`world-channel-light.png`, `world-episodes-light.png`).
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.6 Set up with Kiro (`set-up-with-kiro.mdx`)
    - Write from `powers/animates-onboarding/README.md` and `powers/animates-onboarding/skills/add-device-and-mate/SKILL.md`. Steps: install the power, create an Agent Connection, copy the credential, store it as `ANIMATES_AGENT_TOKEN`, ask Kiro to add a device. Use placeholder screenshot references (`world-access-light.png`).
    - _Requirements: 2.1, 2.2, 2.3_
  - [x] 2.7 Verify root and docs build
    - Run `npm run build`, `npm run lint` and `npm test` at the repo root. Run `npm run build` inside `apps/docs`. All must pass. Report the root test count (unchanged) and confirm database tests not run.
    - _Requirements: 2.2, 4.1_

- [x] 3. Screenshot script
  - [x] 3.1 Add the screenshot script
    - Add `apps/docs/scripts/screenshots.ts` and `tsx` as a devDependency in `apps/docs/package.json`. Install `playwright@1.65.1` as a devDependency in `apps/docs/package.json`. Add `"screenshots": "tsx scripts/screenshots.ts"` to `apps/docs/package.json` `scripts`. Implement the script to the Design, Screenshot script specification: load the Saved_Session, check for a sign-in prompt, capture every Screenshot_Page (light and dark variants), collect device links from the `#crew` tab and capture device pages, save the storage state back, exit cleanly. Screenshots are committed to the repository.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_
  - [x] 3.2 Capture and commit real screenshots
    - Owner ran `npm run screenshots` with a live session. All Screenshot_Pages captured (light and dark variants, 1440×900). PNGs committed to `src/assets/screenshots/`.
    - _Requirements: 4.2_
  - [x] 3.3 Verify root and docs build
    - Run `npm run build`, `npm run lint` and `npm test` at the repo root. Run `npm run build` inside `apps/docs`. All must pass. Report the root test count (unchanged) and confirm database tests not run.
    - _Requirements: 4.1_

- [ ] 4. Owner checks (needs the owner)
  - [ ] 4.1 Review the site over Tailscale
    - Run `npm run dev -- --host 0.0.0.0` in `apps/docs`. Open `http://kiro-crew.tailcf095e.ts.net:4321` in a browser. Check each of the six pages in both light and dark mode. Confirm fonts, colours, and content are correct.
    - _Requirements: 1.3, 1.4, 1.5, 2.1_
  - [ ] 4.2 Capture screenshots and confirm they are in the pages
    - Ensure `/home/ec2-user/animates-session.json` is current (make a new one if needed). Run `npm run screenshots` in `apps/docs`. Confirm PNGs appear in `apps/docs/src/assets/screenshots/` and that the pages load them correctly. Confirm the cottage World is the only World opened.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8, 3.9_
  - [ ] 4.3 Publish the site (needs the owner)
    - Publish the site at its own address. The deploy method is the owner's choice; it is not part of this story's build.
    - _Requirements: none (owner only)_
