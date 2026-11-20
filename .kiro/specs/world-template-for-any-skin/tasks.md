# Implementation Plan: A World template for any skin

## Overview

This plan restyles and reorganises the World_Page into a template that reads only the World's Skin, adds shared controls and confirmation dialogs, and gives Mates AI-made portraits through the skin picture pipeline. Work goes from styles and shared components, to the pages, to portraits from the database up. Every group ends with `npm run build`, `npm run lint` and `npm test` passing. Before each test run, load `~/dead-reckoning-test.env` and pass `POSTGRES_TEST_DATABASE_URL` explicitly on the `npm test` command line; report the full test count and say that the database tests ran. Never edit an existing migration or weaken a row-level security policy. Edit existing tests only as Design, Testing Strategy allows, and list them in the pull request.

## Tasks

- [x] 1. Skin styles and shared controls
  - [x] 1.1 Add `readableOn` and `--caution-text` to `skin.ts`, and apply the Default_Skin through `skinStyle` when a World has no Skin.
    - _Requirements: 1.1, 6.2_
  - [x] 1.2 Add `src/world-template.css`
    - Derived properties, spacing scale, Backdrop scrim and glass Surfaces, header, tabs, focus rings, all from Design, Styles and the boards. No World-specific selector or literal.
    - _Requirements: 1.1, 1.2, 1.3, 1.4, 1.5, 2.1, 2.2, 2.3, 2.4, 6.8_
  - [x] 1.3 Add `src/ui/`: `Button`, `Field`, `Switch`, `Status`, `Dialog`, `ConfirmDialog`, `Message`, `SaveBar`, `Avatar`.
    - _Requirements: 6.1, 6.3, 6.4, 6.5, 6.6, 6.7, 9.1, 9.3, 9.4_
  - [x] 1.4 Test: Properties 1, 2 and 3; `Dialog` focus and Escape behaviour.
    - _Requirements: 1.1, 1.2, 6.2, 6.6, 9.3, 9.4_

- [x] 2. The pages
  - [x] 2.1 Channel and the box to speak, to `Channel.dc.html`: entry kinds, pictures, proposals, outcomes, crew aside, empty state.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6_
  - [x] 2.2 Mates and devices, to `WorldSetup.dc.html`: device cards, More menu, add card, waiting Mates, Gateways, and `ConfirmDialog` on every Caution_Action. Visitor view without controls.
    - _Requirements: 4.1, 4.2, 4.3, 4.4, 4.5, 6.5_
  - [x] 2.3 Settings: `DirectorSettings` grouped rows and Mode cards, `WorldSettings` and `SkinDesigner` in the same pattern, each with a `SaveBar`.
    - _Requirements: 5.1, 5.2, 5.3, 5.4_
  - [x] 2.4 Episodes, and the Mate form in a `Dialog`.
    - _Requirements: 7.1, 7.2_
  - [x] 2.5 Remove the `styles.css` blocks nothing uses any more.
    - _Requirements: 1.2_
  - [x] 2.6 Test: the rendering tests in Design, Testing Strategy; update replaced markup assertions and list them.
    - _Requirements: 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 4.1, 4.2, 4.3, 4.4, 4.5, 5.1, 5.2, 5.3, 6.5_

- [x] 3. Mate portraits: data and API
  - [x] 3.1 Migration `1762100000058_mate_portrait.sql` with its Down section, and its entry in `packages/postgres/MIGRATIONS.md`. Apply it to the test database only. The setup repository reads and writes `portrait_image_id`.
    - _Requirements: 8.3, 8.4_
  - [x] 3.2 `matePortraitPrompt` and the `PortraitPainter` port in `packages/application`, and `VertexPortraitPainter` in `apps/api` with its style references and settings, as Design, Portrait painter describes. Add `google-auth-library`.
    - _Requirements: 8.1, 8.7_
  - [x] 3.3 `designMatePortrait` and `saveMatePortrait` in `UserWorlds`, the two routes in `app.ts`, and `portraitUrl` on each Mate in the member and public World views.
    - _Requirements: 8.1, 8.2, 8.3, 8.4, 8.5, 8.6, 8.7, 9.2_
  - [x] 3.4 Test: Properties 4 and 5; route tests for the owner-only rule, the hourly limit and a model failure; the database round-trip under RLS.
    - _Requirements: 8.1, 8.3, 8.4, 8.5, 8.6, 8.7, 9.2_

- [x] 4. Mate portraits: the page
  - [x] 4.1 The portrait block in the Mate form (current, draft, Save, Make another, Cancel, Remove, optional note, notice), and `Avatar` in the Channel, crew aside and device cards.
    - _Requirements: 8.2, 8.4, 8.7, 9.1, 9.3_
  - [x] 4.2 Test: the portrait block's states, and avatars with and without a Portrait.
    - _Requirements: 8.2, 9.1, 9.3_

- [x] 5. Owner checks (needs the owner)
  - [x] 5.1 Set up Workload Identity Federation: in `animates-world-1119`, create the workload identity pool `animates-aws` with the AWS provider `aws-ecs`, and let the API task role impersonate the `mate-portraits` service account, which holds `roles/aiplatform.user`. No key or credential file: `infra/aws/deploy.sh` gives the API task `PORTRAIT_GCP_PROJECT`, `PORTRAIT_GCP_AUDIENCE` and `PORTRAIT_GCP_SERVICE_ACCOUNT` (PR #87).
  - [x] 5.2 Review the screenshots listed in Design, Testing Strategy.
  - [x] 5.3 Deploy with `infra/aws/cloud-deploy.sh`, apply the migration to production, make a Portrait for one Dead Reckoning Mate, and check the public World shows it.
