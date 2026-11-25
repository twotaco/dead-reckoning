# Requirements Document

## Introduction

This story creates the Animates documentation site: an Astro Starlight site in the repository at `apps/docs`, in the Animates look with a Kiroween dark mode, with a first set of beginner pages for makers who want to bring their devices to Animates or who want to understand what a World is before signing in. Every screenshot in the docs comes from the real app: one command opens the cottage World with a saved sign-in and captures all the pictures. The site is published at its own address by the owner when it is ready; deployment is not part of this story.

This story is in the epic [Animates Docs](../../../docs/epics/animates-docs.md).

## Scope

This story includes:

- `apps/docs`: the Astro Starlight site, as its own npm package with its own `package-lock.json`, not added to the root `workspaces` list;
- the Animates look applied to Starlight: Fraunces headings, Figtree body, and the platform colours in both light and dark;
- a `npm run dev` script that serves the site at `0.0.0.0:4321` with the Tailscale hostname in Vite's `server.allowedHosts`;
- six beginner pages written from what is built: what Animates is, creating a World, adding a device, giving it a Mate, the Channel and episodes, and setting up from Kiro with the Animates power;
- a `npm run screenshots` script in `apps/docs` that opens the cottage World with a saved Playwright sign-in and captures every listed page as a PNG; and
- an addition to `eslint.config.js` at the repo root so ESLint's ignores include `apps/docs/.astro/**`, keeping the root `npm run lint` clean.

This story excludes:

- deploying or hosting the site: the last task is the owner's;
- the hook that refreshes docs when a story finishes (the second story in the Animates Docs epic);
- any change to the Animates web app, its API, or any package other than the ESLint config; and
- screenshots of any World other than `/worlds/cottage`.

## Glossary

- **Docs_Site**: The Astro Starlight site at `apps/docs`.
- **Animates_Look**: The platform colours and fonts defined in `apps/mission-control/src/platform-look.css`: background `#FFFFFF`, card `#F7F4EF`, text `#17152B`, soft `#55526E`, rules `#E6E1D8`, accent `#F2A541`; Fraunces for headings; Figtree for body text.
- **Kiroween_Look**: The dark-mode variant of the Animates_Look from the same file: background `#0E1022`, text `#F3F0FF`, accent `#FF9A3C`.
- **Screenshot_World**: The World at `https://animates.world/worlds/cottage`, named "My Cottage", used for all screenshots.
- **Saved_Session**: The Playwright storage-state file at `/home/ec2-user/animates-session.json` on the Kiro Crew machine, outside the repository.
- **Screenshot_Script**: The `npm run screenshots` command in `apps/docs`.
- **Screenshot_Pages**: The fixed list of pages captured in every run: `/` (homepage), `/sign-in`, `/my-worlds`, `/registry`, and the World tabs `#channel`, `#crew`, `#episodes`, `#access`, `#settings`; and each device page found on the `#crew` tab with its tabs `#test`, `#can-do`, `#activity`, `#setup`.

## Requirements

### Requirement 1: The docs site scaffold

**User Story:** As a maker reading the Animates docs, I want a clean, well-designed site that feels like Animates, so that I know I am reading official material.

#### Acceptance Criteria

1. `apps/docs` SHALL be a valid Astro Starlight package with its own `package.json` (name `animates-docs`) and `package-lock.json`.
2. `apps/docs` SHALL NOT appear in the root `package.json` `workspaces` array.
3. The Docs_Site SHALL use Fraunces for all heading text and Figtree for all body text, loaded from Google Fonts.
4. The Docs_Site's light theme SHALL use the Animates_Look colours and the dark theme SHALL use the Kiroween_Look colours, applied through Starlight's CSS custom property overrides.
5. `npm run dev` in `apps/docs` SHALL start the dev server on `0.0.0.0:4321` and SHALL allow the host `kiro-crew.tailcf095e.ts.net` in Vite's `server.allowedHosts` in the Astro config.
6. `eslint.config.js` at the repo root SHALL list `apps/docs/.astro/**` in the `ignores` array.
7. After this story, `npm run build`, `npm run lint` and `npm test` at the repo root SHALL all pass.

### Requirement 2: Beginner pages

**User Story:** As a maker who has never used Animates, I want step-by-step pages with real screenshots that walk me through each task, so that I can go from nothing to a working World without guessing.

#### Acceptance Criteria

1. The Docs_Site SHALL contain these six pages, each with screenshots where the app shows the step:
   - **What is Animates**: what a World is, what a Mate is, what the Channel is, and what a maker does; written from `.kiro/steering/product-vision.md` and the epics.
   - **Create a World**: how to sign in and create a World; written from the sign-in and My worlds flows built in the done stories.
   - **Add a device**: how to open the registry, find a device model, and add it to a World; written from the done Find a device model and Device cards at a glance stories.
   - **Give it a Mate**: how to add a Mate to a device on a device page; written from the done A Mate knows its Body and world-template stories.
   - **The Channel and episodes**: how the Channel works, what an episode is, and how to watch them; written from the done Channel stories.
   - **Set up with Kiro** (the Animates power): how to install the Animates power in Kiro, create an Agent Connection, and use Kiro to add a device and its Mate; written from `powers/animates-onboarding/`.
2. EACH page SHALL describe only what is built and shown in the app, not planned or unbuilt features.
3. EACH screenshot used in a page SHALL be one of the PNG files produced by the Screenshot_Script.
4. EACH screenshot SHALL have a descriptive alt text.

### Requirement 3: The screenshot command

**User Story:** As the person maintaining the docs, I want one command that re-captures all screenshots from the real app, so that the pictures are always current.

#### Acceptance Criteria

1. `npm run screenshots` in `apps/docs` SHALL open the Screenshot_Pages list using Playwright with headless Chromium at version `1.65.1`, at a `1440 × 900` viewport.
2. THE script SHALL load the Saved_Session from `/home/ec2-user/animates-session.json` with `browser.newContext({ storageState: '/home/ec2-user/animates-session.json' })`. It SHALL NOT hard-code any credential in the repository.
3. After every run the script SHALL save the browser context's storage state back to `/home/ec2-user/animates-session.json`.
4. IF a page shows the sign-in page instead of the expected content, THE script SHALL stop, print a message telling the owner the saved sign-in has expired, and exit with a non-zero code. It SHALL NOT attempt to sign in.
5. THE script SHALL capture light screenshots with `animates.kiroween` set to `off` in `localStorage`, and dark screenshots with it set to `on`, before capturing each page.
6. THE script SHALL NEVER press a button, type in a field, send a message, approve an action, or change any setting, with the sole exception of setting the `animates.kiroween` local-storage value.
7. Each captured screenshot SHALL be saved as a PNG in `apps/docs/src/assets/screenshots/`, named after the page and tab: for example `world-channel.png`, `world-crew.png`, `homepage.png`, `registry.png`, `device-can-do.png`.
8. A tab that shows no content SHALL be captured as it is; the script SHALL note it in its console output for the owner but SHALL NOT fail.
9. THE script SHALL open only `https://animates.world/worlds/cottage` and its device pages; it SHALL NOT open any other World.

### Requirement 4: Root checks are not broken

**User Story:** As a developer working in the main repository, I want the docs site to be isolated, so that my build, lint and tests are not affected.

#### Acceptance Criteria

1. Adding `apps/docs` SHALL NOT cause `npm run build`, `npm run lint` or `npm test` at the repo root to fail.
2. `apps/docs/.astro/**` and any other generated files the docs build produces SHALL be listed in `.gitignore` or the root `eslint.config.js` ignores so they are not accidentally committed or linted.
