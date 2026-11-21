# Implementation Plan: Share Daily Episodes to Instagram

## Overview

Tasks 1 to 6 build the whole story and need no deploy, no live account and no real platform app. The build runs in one go, with a review after each top-level group. Every group from 1 to 6 ends with `npm run build`, `npm run lint` and `npm test`, with `POSTGRES_TEST_DATABASE_URL` forwarded on the command line from `~/dead-reckoning-test.env` (sourcing the file alone has not been enough in a worker's shell), and it reports the count of tests that ran, with none skipped. A group's checks must pass before the next group starts.

Task 7 needs the owner and is the last group. Nothing in tasks 1 to 6 touches production, a real account or a real platform. The Platform in this story is Instagram. Threads, X, YouTube and TikTok are later stories; build nothing for them here.

Rules that hold for every group:

- **Base first.** Before task 1, run `git fetch origin` and confirm the spec pull request for this story is merged into `origin/main`. If it is not, stop and ask. Do not build on a stale base.
- Before task 1, confirm the migration number: the next free number on `origin/main` and in every open story branch. It is 1762100000067 at the time of writing, which Device cards at a glance also plans. Add one migration. Never edit an existing one. Update `packages/postgres/MIGRATIONS.md` in the same commit, and give the migration a `-- Down Migration` section.
- Never weaken or replace a row-level security policy. Add only the policies and function grants the design lists.
- No existing test is changed unless this story replaces the behaviour it checks. The only candidate is a test that asserts the text "Nothing is posted for you." (task 6.5); list it in the pull request with Requirement 6.6. The tenant-isolation and transaction-runner tests, and every existing episode test, pass unchanged. If any other test fails, stop and ask.
- No real network call in any test. A real post is task 7.
- Before the pull request is updated, run `git fetch origin` and merge `origin/main`.
- A database that holds migrations from another unmerged branch is not used. Create a throwaway database, run the migrations on a fresh one as well as on the existing one, and say which was done. Ask the owner to drop a database; never run a drop from a shell.

## Tasks

- [x] 1. The database: accounts, posts, and what may read a login
  - [x] 1.1 Read the code the design names: `finishEpisode`, `beginEpisode` and `review` in `packages/postgres/src/episode-repository.ts`; the pending-work kind check in `1762100000059_general_actions.sql` and `app.enqueue_pending_work`; the `episode_*` policies in `1762100000009`; how `app.operation_is` and `app.interactive_role_allows` are used by `app.set_capability_switch`. Note in the migration's header comment which migration each reused form came from.
  - [x] 1.2 Add the migration `1762100000067_share_episodes.sql` (or the next free number):
    - `app.social_account`, `app.episode_post` and `app.social_connect_state` as the design says, row-level security enabled and forced, select policies copied from `episode_select`, column-level select on `social_account` that leaves out `credential_ciphertext`, no select on `social_connect_state`, and no insert or update grant on any of them.
    - On `episode_post`, the partial unique index `(episode_id, account_id) WHERE state <> 'cancelled'`, not a plain unique constraint: a re-render reuses the episode id.
    - Every function in the design's table, each `SECURITY DEFINER`, each with `REVOKE ALL … FROM PUBLIC` and `GRANT EXECUTE … TO dead_reckoning_runtime`, each checking its role and operation. `fail_interrupted_posts` fails only posts whose `work_id` job is not running under a live claim.
    - The `app.pending_work` kind check re-created with `social_post`, `social_post_check` and `social_refresh` added, and nothing else changed.
    - Down: drop the functions, drop the three tables, and restore the kind check exactly as `...059` has it.
    - _Requirements: 1.4, 2.3, 2.7, 4.1, 4.3, 4.4, 4.6, 7.1, 7.7, 7.8, 7.10_
  - [x] 1.3 In `episode-repository.ts`, call `app.create_episode_posts` from `finishEpisode` with the drafts passed in a new optional argument (`drafts`, none by default, so existing callers and tests are unchanged), `app.cancel_episode_posts(..., true)` from `beginEpisode`, and `app.cancel_episode_posts(..., false)` from `review` when the status is `discarded`. Add `PgSocialRepository` in `packages/postgres/src/social-repository.ts` (new) for the account, post and worker calls, and export it with its types from `packages/postgres/src/index.ts` and `repositories.ts` the way the episode repository is.
    - _Requirements: 4.1, 4.3, 4.4_
  - [x] 1.4 Update `packages/postgres/MIGRATIONS.md` with one entry, and `packages/postgres/src/migrations.test.ts` only where it asserts a count or list this migration changes, listing each change.
  - [x]* 1.5 Write the property test in `packages/postgres/src/social-posts.property.test.ts`
    - **Property 1: For any episode, any set of accounts and any sequence of finishes, re-renders and discards, each account has at most one post for the episode that is not `cancelled`, and after a re-render an account with no `posted` or `posting` post gets exactly one new post**
    - **Validates: Requirements 4.1, 4.6**
  - [x] 1.6 Write database integration tests in `packages/postgres/src/social-posts.integration.test.ts`, with `POSTGRES_TEST_DATABASE_URL` set:
    - A signed-in user, an operator and the episode task cannot read a login, directly or through a function; the worker operation can.
    - Only the owner can save, set the mode of, or delete an account; an operator can edit and approve a post; a member who is neither cannot.
    - `create_episode_posts` makes `waiting` for `ask` and `queued` with one `social_post` job for `auto`; a second call creates nothing.
    - A discard cancels `waiting` and `queued` posts. A re-render also cancels `failed` ones, and the next finish creates a new post for each account with no `posted` or `posting` post. Neither touches `posted` or `posting` posts.
    - `start_episode_post` succeeds once; a second call returns nothing. `finish_episode_post` with a stale `work_id` changes nothing.
    - A connect state is spent once; a second spend, another owner, World or Platform, or an expired one returns nothing.
    - Disconnect deletes the login, cancels waiting and queued posts, and keeps posted and failed ones with their link and name.
    - `fail_interrupted_posts` marks `posting` as `failed` with the interrupted sentence when its job is done, failed or past its claim, leaves it when its job is running under a live claim, and sends nothing.
    - `social_refresh_due` queues one job per due account and none for an account not due.
    - Another World's accounts and posts are invisible.
    - Running the Down section in a rolled-back transaction restores the kind check.
    - The existing row-level security and tenant-isolation tests pass.
    - _Requirements: 1.4, 2.3, 2.4, 2.6, 2.7, 3.5, 4.1, 4.3, 4.4, 4.6, 7.8, 7.10_
  - [x] 1.7 Run the checks, on a fresh throwaway database and on the existing one, and say which was done.
    - _Done on a fresh throwaway database only. The checks on the existing `dead_reckoning_test` were not run: it holds an out-of-order record `1762100000065_capability_verbs`._
  - Proved by: `packages/postgres/src/social-posts.property.test.ts`, `packages/postgres/src/social-posts.integration.test.ts`, `packages/postgres/src/migrations.test.ts`, the unchanged episode tests, and the unchanged tenant-isolation tests.

- [x] 2. Sealing logins, drafting captions, and the Platform table
  - [x] 2.1 Add `packages/application/src/social-credentials.ts` with `seal`, `open`, `signState`, `verifyState` and `redact`: two keys derived from `SOCIAL_CREDENTIAL_KEY` with HKDF-SHA-256 under fixed labels, AES-256-GCM with a 12-byte nonce for each save, `<environmentId>:<platform>` as additional data, a version byte and key id byte at the front of the stored value, a key that is not 32 bytes refused, and a constant-time signature check. Export from the package index.
    - _Requirements: 1.4, 2.1, 2.2, 2.8_
  - [x] 2.2 Add `packages/episodes/src/social/platforms.ts` with one Platform, Instagram: its caption limit and hashtag limit, its Post_Format, the renewal rule behind `refreshDueAt`, and `needs` (account type, app approval, any charge for posting, a link, `checkedOn`). Before writing them, read Instagram's current official documentation and note the page used for each fact in a comment. Confirm or correct every cell of the design's Instagram row, in particular:
    - that Instagram Login (no Facebook Page) allows Reels publishing, and which permissions it needs;
    - what standard access allows for people with a role on the app;
    - the long-lived token swap, its lifetime, and the refresh rules;
    - the caption, hashtag and daily publishing limits;
    - the Reels video requirements, checked against the Daily Episodes format.

    Where the documentation differs from the design in a way that changes the design, not only a number, stop and ask.
    - _Requirements: 2.4, 5.2, 5.3, 9.1, 9.2, 9.3_
  - [x] 2.3 Add `packages/episodes/src/social/caption.ts` with `draftPost(postText, platform)` and `fitsLimit(caption, hashtags, platform)` as the design says, with the Platform's caption and hashtag limits. Export from `packages/episodes/src/index.ts`.
    - _Requirements: 5.1, 5.2, 5.4, 5.6_
  - [x]* 2.4 Write the property tests in `packages/episodes/src/social/social.property.test.ts` and `packages/application/src/social-credentials.property.test.ts`
    - **Property 3: `draftPost` stays within the limit, never splits a word or hashtag, and adds nothing the input lacked**
    - **Property 4: `open(seal(x)) = x`, and another World, Platform or key is refused**
    - **Property 5: `redact` leaves no given secret in its output**
    - **Validates: Requirements 2.2, 5.2, 5.6**
  - [x] 2.5 Write unit tests beside them: the real `post_text` shape from `produceEpisode`, Instagram's caption limit, more hashtags than Instagram allows, an empty hashtag list, a caption that is only hashtags, a limit smaller than the first word, and no caption text that claims fiction or consciousness.
    - _Requirements: 5.1, 5.2, 5.6, 5.7_
  - [x] 2.6 Run the checks.
  - Proved by: `packages/episodes/src/social/social.property.test.ts`, `packages/application/src/social-credentials.property.test.ts`, and the unit tests in `packages/episodes/src/social/`.

- [x] 3. The Instagram adapter
  - [x] 3.1 Add the `SocialPlatform` interface and `PostError` in `packages/episodes/src/social/platform.ts`, and the Instagram adapter in `packages/episodes/src/social/instagram.ts`, using `fetch` with an injected `fetch` argument for tests and no new dependency. It implements `authorizeUrl`, `exchange` (with the long-lived token swap), `refresh`, `refreshDueAt`, `start` (create the Reels container from the video link) and `check` (read the container's status, and publish it once it is finished). It has no `revoke`, since Instagram offers none. It turns a Platform answer into a `PostError` with the right `kind` as the design defines it, and a reason in plain words, with the Platform's reason where it gives one. The "app is not approved" case is named (Requirement 9.4). No error carries a request URL.
    - _Requirements: 1.2, 1.3, 1.5, 2.4, 2.5, 6.5, 7.2, 7.3, 7.5, 9.4_
  - [x] 3.2 Make `start` return as soon as the Platform has the video, with a `ref` when the Platform is still processing, and `check` make one status call. Neither waits or sleeps.
    - _Requirements: 7.1, 7.4_
  - [x] 3.3 Write unit tests for the adapter against recorded responses kept in `packages/episodes/src/social/fixtures/`: a successful exchange with the long-lived swap, and a post; a refused consent; an account type that cannot publish; a refresh, and one refused because the token is under 24 hours old; a revoked login (`login_dead`, error code 190); a 429, a 5xx, a rate-limit error code and a 200 with an error body (`temporary`); a refusal because the app is not approved; a container still processing, then finished and published; a container that failed processing; and the daily publishing limit reached. Assert in each failure case that the reason holds no token.
    - _Requirements: 1.5, 2.2, 2.5, 6.5, 7.4, 7.5, 9.4, 10.2_
  - [x] 3.4 Run the checks.
  - Proved by: `packages/episodes/src/social/instagram.test.ts`.

- [x] 4. The sender
  - [x] 4.1 Add `social_post`, `social_post_check` and `social_refresh` to `PendingWorkKind` in `packages/postgres/src/pending-work.ts`.
  - [x] 4.2 Add `S3EpisodeMedia.signedLink(key, seconds)` in `apps/api/src/episodes.ts`, beside `videoUrl`, leaving `videoUrl` and `VIDEO_LINK_SECONDS` unchanged. The sender signs a link just before the call that hands it over.
    - _Requirements: 7.2_
  - [x] 4.3 Add `apps/api/src/social-post-work.ts` with the three handlers the design describes, and register them in the handler table in `apps/api/src/channel-work.ts`. Each handler catches every error and returns normally, so the worker's own retry never runs for them. No handler waits or sleeps. Add `social_refresh_due`, `fail_interrupted_posts` and the connect-state clean-up as upkeep steps in the worker's `idleTask` in `apps/api/src/server.ts`, beside the existing ones. Nothing runs at start-up. A Platform with no adapter configured fails its post with "Not available on this server".
    - _Requirements: 2.4, 2.5, 7.1 to 7.11, 10.1, 10.2_
  - [x]* 4.4 Write the property test in `apps/api/src/social-post-work.property.test.ts`
    - **Property 2: Over any order of repeated claims, crashes and two overlapping workers, a post reaches `posting` once for each time it was `queued`**
    - **Property 6: A post ends `posted` only through an adapter success, and is never failed as interrupted while its job runs under a live claim**
    - **Validates: Requirements 7.1, 7.8, 10.1**
  - [x] 4.5 Write tests in `apps/api/src/social-post-work.test.ts` with a fake adapter and the database:
    - `queued → posting → posted` with the link;
    - a processing step, then a check that finishes it, then one that passes the deadline;
    - `→ failed` with the reason and the attempt counted;
    - an expired login is refreshed and saved;
    - a `login_dead` refresh marks the account "Needs reconnecting" and fails the post with the sentence, while a `temporary` error fails the post and leaves the account connected;
    - a due login is refreshed by `social_refresh` with no post;
    - a disconnected account fails its queued post;
    - a job that finds its post `posted` or `cancelled` does nothing;
    - an adapter or database that throws still leaves the job finished, not retried;
    - no error text, log line or stored value holds a token.
    - _Requirements: 2.4, 2.5, 7.1 to 7.11, 10.1_
  - [x] 4.6 Run the checks.
  - Proved by: `apps/api/src/social-post-work.property.test.ts`, `apps/api/src/social-post-work.test.ts`.

- [x] 5. The API
  - [x] 5.1 Add the account routes in `apps/api/src/app.ts` and `apps/api/src/user-worlds.ts`, written like the episode routes beside them: list, connect (signed `state`, recorded with `begin_social_connect`), complete (spends the state once), set mode, disconnect. Owner only. Read the Platform's app settings from the environment in `apps/api/src/server.ts`, and report a Platform as unavailable when its settings or `SOCIAL_CREDENTIAL_KEY` are missing.
    - _Requirements: 1.1 to 1.8, 2.2, 3.1, 3.2, 3.4_
  - [x] 5.2 Add the post routes (create, edit, approve, cancel). Reviewer only. Approve on a Draft approves the episode first in the same transaction. Add `posts` to `EpisodeView` and `projectEpisode`'s caller for a Member, and none for a public viewer.
    - _Requirements: 4.5, 4.8, 5.4, 5.5, 8.1 to 8.7_
  - [x] 5.3 Make `finishEpisode`'s caller in `packages/episodes/src/daily-job.ts` pass the drafts: one `draftPost(postText, platform)` for each Platform in the table, every time, without reading the World's accounts. The SQL uses only the drafts for accounts that exist, so a World with no account gets no post.
    - _Requirements: 4.1, 4.2, 5.1, 10.5_
  - [x]* 5.4 Write the property test in `apps/api/src/social-posts.property.test.ts`
    - **Property 7: No response from any social route, for any role, contains a login or a client secret**
    - **Validates: Requirements 2.2**
  - [x] 5.5 Write tests in `apps/api/src/social-posts.test.ts`: each route as owner, operator, other member and public visitor; a `state` that is unsigned, old, already used, for another World or another Platform is refused and saves nothing; a caption over the limit is refused; "Approve and post" on a Draft approves the episode and queues the post together; Try again only on `failed`; "Post this episode" for an existing episode makes a `waiting` post and nothing else; the list for a World with no account is unchanged.
    - _Requirements: 1.4, 1.7, 4.5, 4.8, 5.4, 5.5, 7.7, 7.10, 8.5, 10.5_
  - [x] 5.6 Run the checks.
  - Proved by: `apps/api/src/social-posts.property.test.ts`, `apps/api/src/social-posts.test.ts`, the unchanged episode tests in `packages/episodes/src/daily.test.ts` and `apps/api/src/user-worlds.test.ts`.

- [x] 6. The screens
  - [x] 6.1 Read `apps/mission-control/src/Episodes.tsx` and the host components it uses (props from source, not guessed) before changing it.
  - [x] 6.2 Add the Accounts section to the Episodes tab: a row for each Platform, its needs folded, Connect, the Ask or Auto control with the Auto confirmation, Disconnect with its confirmation, the "Needs reconnecting" and "Not available on this server" states, and owner-only buttons.
    - _Requirements: 1.1, 1.7, 1.8, 2.5, 2.6, 3.2, 3.3, 9.1_
  - [x] 6.3 Add the callback screen at `/social/:platform/callback` in `apps/mission-control/src/Platform.tsx`'s routing, which sends the code and `state` and returns to Episodes with a plain message on refusal.
    - _Requirements: 1.3, 1.4, 1.5_
  - [x] 6.4 Add the post lines under each episode with Edit and the character count, Post now ("Approve and post" on a Draft), Don't post, Try again, the link, and the polling; replace the "Nothing is posted for you." text as Requirement 6.6 says.
    - _Requirements: 4.5, 5.4, 6.6, 8.1 to 8.7, 10.3_
  - [x] 6.5 Search the existing tests for "Nothing is posted for you." and update only a test that asserts it, listing it in the pull request with Requirement 6.6.
  - [x] 6.6 Write tests in `apps/mission-control/src/social-accounts.test.tsx`: the Accounts rows in each state; the Auto confirmation; each post line in each state, including a link, a failure and Try again; no buttons for a member; nothing for a public visitor; no "public" or "live" claim on a `posted` line.
    - _Requirements: 1.7, 3.3, 8.1 to 8.7, 10.3_
  - [x] 6.7 Run the checks. Run `npm run build` and open the Episodes tab against a local server with no Platform configured, and check it shows the Instagram row as "Not available on this server" and the list is unchanged.
    - _The checks ran. Opening the Episodes tab in a browser against a local server was not done: it needs a signed-in session (Supabase) that this machine does not have. The "no Platform configured" rows ("Not available on this server", no Connect, list unchanged) are covered by `social-accounts.test.tsx` and by the API test for a server with no key. The questions before Auto, Disconnect and replacing, and the callback's refusal message, are covered as far as static rendering and plain functions reach: what each question says, what a yes does (`confirmedStep`), and what the callback sends or says for a code, a refusal or a bad state (`callbackRequest`). What happens after a click or a fetch (the effect that sends the code once, the redirect, the state changes in `EpisodeReview`) is not covered: the project has no DOM test environment, so it needs the hand check in task 7._
  - Proved by: `apps/mission-control/src/social-accounts.test.tsx`, and the unchanged Episodes and Platform tests.

- [ ] 7. Owner: set it up and try it on real accounts (needs the owner)
  - [ ] 7.1 Needs the owner. Make sure the World's Instagram account is a professional account (Business or Creator).
  - [ ] 7.2 Needs the owner. Create a Meta app with Instagram Login and the content-publishing permission, give the owner's Instagram account a role on the app, and set the redirect address to `<ANIMATES_PUBLIC_ORIGIN>/social/instagram/callback`. App review is not needed while only accounts with a role on the app post.
  - [ ] 7.3 Needs the owner. In this order, because the new code reads the new tables: merge the pull request; apply migration `1762100000070_share_episodes.sql` to the owner's database; add the values `SOCIAL_CREDENTIAL_KEY` (32 random bytes, base64: `openssl rand -base64 32`), `SOCIAL_INSTAGRAM_CLIENT_ID` and `SOCIAL_INSTAGRAM_CLIENT_SECRET` to the `animates/web` secret in AWS Secrets Manager; then deploy. `infra/aws/deploy.sh` already passes the three to the web task, and the task does not start while any of them is missing from the secret, so add all three before deploying.
  - [ ] 7.4 Needs the owner. Connect the Instagram account. Check its name shows, then set it to Ask, make an episode, and check the post waits with a caption cut to the Platform's limit. Edit the caption, press Post now, and check the Reel is on Instagram and the link opens it.
  - [ ] 7.5 Needs the owner. Set the account to Auto, make an episode, and check it posts without being asked. Press Disconnect and check the account shows "Not connected" and the login is gone.
  - [ ] 7.6 Needs the owner. Break one post on purpose (remove the app from the account's Instagram settings, then make an episode) and check the account says "Needs reconnecting", the post says why, and Try again works after reconnecting.
  - [ ] 7.7 Needs the owner. Regenerate an episode that has a waiting post and one that was posted, and check the waiting one is replaced by a new post and the posted one is left alone with no second post.
