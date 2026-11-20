# Implementation Plan: Share Daily Episodes to Social Accounts

## Overview

Tasks 1 to 6 build the whole story and need no deploy, no live account and no real platform app. The build runs in one go, with a review after each top-level group. Every group from 1 to 6 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Task 7 needs the owner and is the last group. Nothing in tasks 1 to 6 touches production, a real account or a real platform.

Rules that hold for every group:

- **Base first.** Before task 1, run `git fetch origin` and confirm the spec pull request for this story is merged into `origin/main`. If it is not, stop and ask. Do not build on a stale base.
- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000067 at the time of writing, which Device cards at a glance also plans. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy. Add only the policies and function grants the design lists.
- No existing test is changed unless this story replaces the behaviour it checks. The only candidate is a test that asserts the text "Nothing is posted for you." (task 6.5); list it in the pull request with Requirement 6.6. The tenant-isolation and transaction-runner tests, and every existing episode test, pass unchanged. If any other test fails, stop and ask.
- No real network call in any test. A real post is task 7.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- A database that holds migrations from another unmerged branch is not used. Create a throwaway database, run the migrations on a fresh one as well as on the existing one, and say which was done. Ask the owner to drop a database; never run a drop from a shell.

## Tasks

- [ ] 1. The database: accounts, posts, and what may read a login
  - [ ] 1.1 Read the code the design names: `finishEpisode`, `beginEpisode` and `review` in `packages/postgres/src/episode-repository.ts`; the pending-work kind check in `1762100000059_general_actions.sql` and `app.enqueue_pending_work`; the `episode_*` policies in `1762100000009`; how `app.operation_is` and `app.interactive_role_allows` are used by `app.set_capability_switch`. Note in the migration's header comment which migration each reused form came from.
  - [ ] 1.2 Add the migration `1762100000067_share_episodes.sql` (or the next free number):
    - `app.social_account` and `app.episode_post` as the design says, row-level security enabled and forced, select policies copied from `episode_select`, column-level select on `social_account` that leaves out `credential_ciphertext`, and no insert or update grant on either table.
    - The twelve functions in the design's table, each `SECURITY DEFINER`, each with `REVOKE ALL … FROM PUBLIC` and `GRANT EXECUTE … TO dead_reckoning_runtime`, each checking its role and operation.
    - The `app.pending_work` kind check re-created with `social_post` added, and nothing else changed.
    - Down: drop the functions, drop both tables, and restore the kind check exactly as `...059` has it.
    - _Requirements: 2.3, 2.7, 4.1, 4.3, 4.4, 4.6, 7.1, 7.7, 7.8, 7.10_
  - [ ] 1.3 In `episode-repository.ts`, call `app.create_episode_posts` from `finishEpisode` with the drafts passed in a new optional argument (`drafts`, none by default, so existing callers and tests are unchanged), `app.cancel_episode_posts` from `beginEpisode` and from `review` when the status is `discarded`. Add `PgSocialRepository` in `packages/postgres/src/social-repository.ts` (new) for the account, post and worker calls, and export it with its types from `packages/postgres/src/index.ts` and `repositories.ts` the way the episode repository is.
    - _Requirements: 4.1, 4.3, 4.4_
  - [ ] 1.4 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts a count or list this migration changes, listing each change.
  - [ ]* 1.5 Write the property test in `packages/postgres/src/social-posts.property.test.ts`
    - **Property 1: For any episode, any set of accounts and any number of repeated calls, `create_episode_posts` leaves exactly one post for each account and episode**
    - **Validates: Requirements 4.1, 4.6**
  - [ ] 1.6 Write database integration tests in `packages/postgres/src/social-posts.integration.test.ts`, with `POSTGRES_TEST_DATABASE_URL` set:
    - A signed-in user, an operator and the episode task cannot read a login, directly or through a function; the worker operation can.
    - Only the owner can save, set the mode of, or delete an account; an operator can edit and approve a post; a member who is neither cannot.
    - `create_episode_posts` makes `waiting` for `ask` and `queued` with one `social_post` job for `auto`; a second call creates nothing.
    - A re-render and a discard cancel `waiting` and `queued` posts and leave `posted` and `posting` ones.
    - `start_episode_post` succeeds once; a second call returns nothing.
    - Disconnect deletes the login, cancels waiting and queued posts, and keeps posted and failed ones with their link and name.
    - `fail_interrupted_posts` marks `posting` as `failed` with the restart sentence and sends nothing.
    - Another World's accounts and posts are invisible.
    - Running the Down section in a rolled-back transaction restores the kind check.
    - The existing row-level security and tenant-isolation tests pass.
    - _Requirements: 2.3, 2.6, 2.7, 3.5, 4.1, 4.3, 4.4, 4.6, 7.8, 7.10_
  - [ ] 1.7 Run the checks, on a fresh throwaway database and on the existing one, and say which was done.
  - Proved by: `packages/postgres/src/social-posts.property.test.ts`, `packages/postgres/src/social-posts.integration.test.ts`, `packages/postgres/src/migrations.test.ts`, the unchanged episode tests, and the unchanged tenant-isolation tests.

- [ ] 2. Sealing logins, drafting captions, and the Platform table
  - [ ] 2.1 Add `packages/application/src/social-credentials.ts` with `seal`, `open` (AES-256-GCM, a 12-byte nonce for each save, the account id as additional data, a key that is not 32 bytes refused) and `redact`. Export from the package index.
    - _Requirements: 2.1, 2.2_
  - [ ] 2.2 Add `packages/episodes/src/social/platforms.ts`: the Platform names, the caption limit for each, the Post_Format for each, and `needs` for each (account type, app approval, a link, `checkedOn`). Before writing the limits and needs, read each Platform's current official documentation and note the page used for each in a comment.
    - _Requirements: 5.2, 5.3, 9.1, 9.2, 9.3_
  - [ ] 2.3 Add `packages/episodes/src/social/caption.ts` with `draftPost(postText, platform)` and `fitsLimit(caption, hashtags, platform)` as the design says. Export from `packages/episodes/src/index.ts`.
    - _Requirements: 5.1, 5.2, 5.4, 5.6_
  - [ ]* 2.4 Write the property tests in `packages/episodes/src/social/social.property.test.ts` and `packages/application/src/social-credentials.property.test.ts`
    - **Property 3: `draftPost` stays within the limit, never splits a word or hashtag, and adds nothing the input lacked**
    - **Property 4: `open(seal(x)) = x`, and another account id or key is refused**
    - **Property 5: `redact` leaves no given secret in its output**
    - **Validates: Requirements 2.2, 5.2, 5.6**
  - [ ] 2.5 Write unit tests beside them: the real `post_text` shape from `produceEpisode`, each Platform's limit, an empty hashtag list, a caption that is only hashtags, a limit smaller than the first word, and no caption text that claims fiction or consciousness.
    - _Requirements: 5.1, 5.2, 5.6, 5.7_
  - [ ] 2.6 Run the checks.
  - Proved by: `packages/episodes/src/social/social.property.test.ts`, `packages/application/src/social-credentials.property.test.ts`, and the unit tests in `packages/episodes/src/social/`.

- [ ] 3. The five Platform adapters
  - [ ] 3.1 Add the `SocialPlatform` interface and `PostError` in `packages/episodes/src/social/platform.ts`, and one adapter in `packages/episodes/src/social/` for each of Instagram, X, YouTube, TikTok and Threads, using `fetch` with an injected `fetch` argument for tests and no new dependency. Each implements `authorizeUrl`, `exchange`, `refresh`, `revoke` where the Platform has it, and `post`, and turns a Platform refusal into a `PostError` whose reason is plain words, with the Platform's reason where it gives one and the "app is not approved" case named (Requirement 9.4).
    - _Requirements: 1.2, 1.3, 1.5, 2.4, 6.5, 7.2, 7.3, 7.5, 9.4_
  - [ ] 3.2 Make the adapters wait for a Platform's processing with a 10-minute ceiling and a check every few seconds, using an injected clock so tests do not wait. Past the ceiling the result is a `PostError` that says so.
    - _Requirements: 7.4_
  - [ ] 3.3 Write unit tests for each adapter against recorded responses kept in `packages/episodes/src/social/fixtures/`: a successful exchange and post; a refused consent; a refresh; a revoked login; a refusal because the app is not approved; processing past the ceiling; and a response with a visibility note where the Platform keeps the post private. Assert in each failure case that the reason holds no token.
    - _Requirements: 1.5, 2.2, 2.5, 6.5, 7.4, 7.5, 9.4, 10.2_
  - [ ] 3.4 Run the checks.
  - Proved by: the adapter unit tests in `packages/episodes/src/social/` (one file for each Platform).

- [ ] 4. The sender
  - [ ] 4.1 Add `social_post` to `PendingWorkKind` in `packages/postgres/src/pending-work.ts`.
  - [ ] 4.2 Add `S3EpisodeMedia.signedLink(key, seconds)` and an object reader in `apps/api/src/episodes.ts`, beside `videoUrl`, leaving `videoUrl` and `VIDEO_LINK_SECONDS` unchanged.
    - _Requirements: 7.2_
  - [ ] 4.3 Add `apps/api/src/social-post-work.ts` with the handler the design describes, and register it in the handler table in `apps/api/src/channel-work.ts`. Call `fail_interrupted_posts` once at worker start-up in `apps/api/src/server.ts`. A Platform with no adapter configured fails its post with "Not available on this server".
    - _Requirements: 7.1 to 7.11, 10.1, 10.2_
  - [ ]* 4.4 Write the property test in `apps/api/src/social-post-work.property.test.ts`
    - **Property 2: Over any order of repeated claims and restarts, a post reaches `posting` once for each time it was `queued`**
    - **Property 6: A post ends `posted` only through an adapter success**
    - **Validates: Requirements 7.1, 7.8, 10.1**
  - [ ] 4.5 Write tests in `apps/api/src/social-post-work.test.ts` with a fake adapter and the database: `queued → posting → posted` with the link; `→ failed` with the reason and the attempt counted; an expired login is refreshed and saved; a refused refresh marks the account "Needs reconnecting" and fails the post with the sentence; a disconnected account fails its queued post; a job that finds its post `posted` or `cancelled` does nothing; no error text, log line or stored value holds a token.
    - _Requirements: 2.4, 2.5, 7.1 to 7.11, 10.1_
  - [ ] 4.6 Run the checks.
  - Proved by: `apps/api/src/social-post-work.property.test.ts`, `apps/api/src/social-post-work.test.ts`.

- [ ] 5. The API
  - [ ] 5.1 Add the account routes in `apps/api/src/app.ts` and `apps/api/src/user-worlds.ts`, written like the episode routes beside them: list, connect (signed `state`), complete, set mode, disconnect. Owner only. Read each Platform's app settings from the environment in `apps/api/src/server.ts`, and report a Platform as unavailable when its settings or `SOCIAL_CREDENTIAL_KEY` are missing.
    - _Requirements: 1.1 to 1.8, 2.2, 3.1, 3.2, 3.4_
  - [ ] 5.2 Add the post routes (create, edit, approve, cancel). Reviewer only. Add `posts` to `EpisodeView` and `projectEpisode`'s caller for a Member, and none for a public viewer.
    - _Requirements: 4.5, 4.8, 5.4, 5.5, 8.1 to 8.7_
  - [ ] 5.3 Make `finishEpisode`'s caller in `packages/episodes/src/daily-job.ts` pass the drafts: one `draftPost(postText, platform)` for each connected account, read through the social repository. A World with no account passes none.
    - _Requirements: 4.1, 4.2, 5.1, 10.5_
  - [ ]* 5.4 Write the property test in `apps/api/src/social-posts.property.test.ts`
    - **Property 7: No response from any social route, for any role, contains a login or a client secret**
    - **Validates: Requirements 2.2**
  - [ ] 5.5 Write tests in `apps/api/src/social-posts.test.ts`: each route as owner, operator, other member and public visitor; a `state` that is unsigned, old, for another World or another Platform is refused and saves nothing; a caption over the limit is refused; Try again only on `failed`; "Post this episode" for an existing episode makes a `waiting` post and nothing else; the list for a World with no account is unchanged.
    - _Requirements: 1.4, 1.7, 4.5, 5.4, 5.5, 7.7, 7.10, 8.5, 10.5_
  - [ ] 5.6 Run the checks.
  - Proved by: `apps/api/src/social-posts.property.test.ts`, `apps/api/src/social-posts.test.ts`, the unchanged episode tests in `packages/episodes/src/daily.test.ts` and `apps/api/src/user-worlds.test.ts`.

- [ ] 6. The screens
  - [ ] 6.1 Read `apps/mission-control/src/Episodes.tsx` and the host components it uses (props from source, not guessed) before changing it.
  - [ ] 6.2 Add the Accounts section to the Episodes tab: a row for each Platform, its needs folded, Connect, the Ask or Auto control with the Auto confirmation, Disconnect with its confirmation, the "Needs reconnecting" and "Not available on this server" states, and owner-only buttons.
    - _Requirements: 1.1, 1.7, 1.8, 2.5, 2.6, 3.2, 3.3, 9.1_
  - [ ] 6.3 Add the callback screen at `/social/:platform/callback` in `apps/mission-control/src/Platform.tsx`'s routing, which sends the code and `state` and returns to Episodes with a plain message on refusal.
    - _Requirements: 1.3, 1.4, 1.5_
  - [ ] 6.4 Add the post lines under each episode with Edit and the character count, Post now, Don't post, Try again, the link, and the polling; replace the "Nothing is posted for you." text as Requirement 6.6 says.
    - _Requirements: 4.5, 5.4, 6.6, 8.1 to 8.7, 10.3_
  - [ ] 6.5 Search the existing tests for "Nothing is posted for you." and update only a test that asserts it, listing it in the pull request with Requirement 6.6.
  - [ ] 6.6 Write tests in `apps/mission-control/src/social-accounts.test.tsx`: the Accounts rows in each state; the Auto confirmation; each post line in each state, including a link, a failure and Try again; no buttons for a member; nothing for a public visitor; no "public" or "live" claim on a `posted` line.
    - _Requirements: 1.7, 3.3, 8.1 to 8.7, 10.3_
  - [ ] 6.7 Run the checks. Run `npm run build` and open the Episodes tab against a local server with no Platform configured, and check it shows "Not available on this server" five times and the list is unchanged.
  - Proved by: `apps/mission-control/src/social-accounts.test.tsx`, and the unchanged Episodes and Platform tests.

- [ ] 7. Owner: set it up and try it on real accounts (needs the owner)
  - [ ] 7.1 Needs the owner. Choose which Platforms to connect first. The spec expects Instagram, YouTube and X to be easiest to try; the owner decides.
  - [ ] 7.2 Needs the owner. For each chosen Platform, register an app with the Platform, using the account type its Platform_Needs names, and set the redirect address to `<ANIMATES_PUBLIC_ORIGIN>/social/<platform>/callback`. Where the Platform requires review before posting to accounts other than the app's own, say whether the owner will apply for it or post as the app's own tester.
  - [ ] 7.3 Needs the owner. Add `SOCIAL_CREDENTIAL_KEY` (32 random bytes, base64) and `SOCIAL_<PLATFORM>_CLIENT_ID` and `SOCIAL_<PLATFORM>_CLIENT_SECRET` to the `animates/web` secret in AWS Secrets Manager, add them to the task definition in `infra/aws/deploy.sh`, and deploy. Apply the migration to the owner's database.
  - [ ] 7.4 Needs the owner. Connect one account. Check its name shows, then set it to Ask, make an episode, and check the post waits with a caption cut to the Platform's limit. Edit the caption, press Post now, and check the post is on the Platform and the link opens it. Say what the Platform shows about who can see it.
  - [ ] 7.5 Needs the owner. Set the account to Auto, make an episode, and check it posts without being asked. Press Disconnect and check the login is revoked on the Platform's side too.
  - [ ] 7.6 Needs the owner. Break one post on purpose (revoke the app on the Platform, then make an episode) and check the account says "Needs reconnecting", the post says why, and Try again works after reconnecting.
  - [ ] 7.7 Needs the owner. Decide whether `.kiro/steering/daily-episodes.md`, which says nothing is posted automatically, should be updated to match Auto.
