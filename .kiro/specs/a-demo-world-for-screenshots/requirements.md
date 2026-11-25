# Requirements Document

## Introduction

A demo World for screenshots gives the Animates docs site real, consistent pictures. It is a World filled with made-up but believable content — the Dead Reckoning crew, their devices, a fragment of Channel conversation and a finished episode — owned by its own demo account. A tool that needs to capture a screenshot signs in as that account with a password, with no email code sent. The whole World can be reset to the same starting state with one command, so every screenshot run starts from a clean, predictable World. It runs against a local or throwaway database, never against production.

Today there is no such World. Any screenshot of the app would have to come from the owner's real World, which holds real household data and changes with every live run. With a fixed demo World, every page can be captured at any time and the pictures stay consistent.

## Requirements

### Requirement 1: The demo account signs in without email

**User Story:** As the docs tool, I want to sign in to the demo account with a password, so that I can open every owner page without waiting for an email code.

#### Acceptance Criteria

1. THE seed script SHALL create or reset a Supabase user at the demo email address. It SHALL set the user's password and confirm the account, using the Supabase admin API, so that `signInWithPassword` works immediately after the script runs.
2. THE demo email and password SHALL be read from environment variables (`DEMO_EMAIL`, `DEMO_PASSWORD`). If the variables are unset, the script SHALL use fixed defaults (`demo@dead-reckoning.test` and a fixed passphrase documented in the script) that are safe for a local or throwaway database.
3. THE script SHALL NOT send a verification email to the demo account.
4. AFTER the script runs, the demo account SHALL be an administrator member of the demo World's organization.

### Requirement 2: The demo World holds believable content

**User Story:** As the docs author, I want the demo World to hold a full set of believable fake content across every page, so that screenshots show a real-looking, lively World.

#### Acceptance Criteria

1. THE demo World SHALL contain one organization and one World (environment) with fixed, predictable names: "Dead Reckoning Demo" and "Dead Reckoning".
2. THE demo World SHALL contain the following devices (providers): Moulder's Body (Roomba 960 as the main part, Raspberry Pi Zero W as the controller), Deep Focus's Body (Tapo C520WS outdoor camera), a plain Tuya climate sensor (alias "Hall Sensor") and a plain Tapo L530E colour bulb (alias "Sunroom Bulb"). Device models are taken from the registry (catalog.device_model) by slug; the script reads their ids rather than hard-coding them.
3. THE demo World SHALL contain three Mates: Moulder (embodied in Moulder's Body), Scullery (no body), and Deep Focus (embodied in Deep Focus's Body). Their profiles and continuity SHALL match the character canon in `dead-reckoning-world.md`.
4. THE demo Channel SHALL contain at least 10 and at most 20 messages spanning at most 24 hours before the seed runs. The messages SHALL show one believable investigation fragment: Moulder notices something outside, asks Deep Focus, Deep Focus gives a terse observation, Scullery asks for better evidence, Deep Focus shares what it has, Moulder builds a theory, Scullery disagrees, Moulder proposes a camera look, Deep Focus complies, Scullery identifies the subject as a deer. The messages SHALL use each Mate's established voice from the character canon.
5. THE demo World SHALL contain one episode with status `approved`, a title ("Day 1 — The Awakening"), a short summary (at most three sentences), post text (one or two sentences suitable for social media), a fake video key, and a minimal plan object. The episode's local date SHALL be fixed (seven days before the script's reference date, 2026-11-18).
6. THE demo World SHALL have a scenario set to a brief paragraph describing Dead Reckoning's premise for the Director.
7. THE demo World SHALL contain at least two World_Facts, as plain-text entries, stating believable things about the cottage that the Mates have noted.

### Requirement 3: One command resets to the starting state

**User Story:** As the docs tool, I want one command to reset the demo World to its starting state, so that every screenshot run begins from the same, predictable World.

#### Acceptance Criteria

1. RUNNING the seed script SHALL be idempotent: running it a second time SHALL produce exactly the same World state as the first run.
2. THE script SHALL delete all rows belonging to the demo organization before inserting the fixed content, so leftover state from a previous run does not accumulate.
3. THE script SHALL delete and recreate the demo Supabase user each time, so the password is always the configured value.
4. THE script SHALL delete and recreate all data in this order: service principals and their environment links, memberships, embodiments, channel messages, provider capabilities, installed device parts, installed devices, providers, mates, episode, world facts, the environment, the app user, the organization, then the Supabase user — all in one transaction for the database rows. Failure SHALL leave the database unchanged (the transaction rolls back), and SHALL leave the Supabase user in its pre-run state if the database part failed.
5. THE script SHALL complete in under 30 seconds on a local database.

### Requirement 4: The script runs only against local or throwaway infrastructure

**User Story:** As a developer, I want the seed script to refuse to run against production, so that an accidental run cannot overwrite or delete live World data.

#### Acceptance Criteria

1. THE script SHALL refuse to run if `NODE_ENV` is `"production"`.
2. THE script SHALL accept database connection details only through the environment variables `SUPABASE_URL`, `SUPABASE_SECRET_KEY`, and `POSTGRES_DATABASE_URL`. It SHALL NOT read from any production secret store or Animates configuration file.
3. THE script SHALL log which database URL it is connecting to (excluding any embedded password) so the operator can verify they are targeting the right instance.
4. THE script SHALL log a summary of what it created when it finishes: the demo email, the World name, the number of devices, Mates, channel messages, and episodes seeded.

## Not in this story

- Browser automation or screenshot capture. That is the next story, "The Animates docs site", which builds on this one.
- Actual device connections, gateway setup, or capability tests against real hardware.
- Changes to any existing application code, migrations, API endpoints, or database tables.
- A production deployment of the demo World. The script runs locally.
- More than one demo World or more than one demo account. One is enough to cover every docs page.
- A demo account for Cottage Guardian or any other World.
