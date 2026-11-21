# Design Document: Share Daily Episodes to Instagram

## Overview

The episode pipeline already makes a finished MP4, a caption and hashtags (`post_text`), and a review step. Nothing sends the result anywhere. This story sends it to Instagram as a Reel. It adds four things around the pipeline, and changes none of it. Each is written for any Platform, so the later Platform stories (Threads, X, YouTube, TikTok) each add an adapter and a table row, not a second system:

1. **Accounts.** One row per World and Platform holding the Platform's login, encrypted, and the Ask or Auto choice.
2. **Posts.** When an episode becomes a Draft, one Episode_Post per account, with its caption, hashtags and format.
3. **A sender.** New kinds of pending work (`social_post`, `social_post_check`, `social_refresh`) that the web worker already knows how to claim, each one short, with one adapter per Platform behind one interface. This story writes the Instagram adapter.
4. **Screens.** An Accounts section and a line for each post in the Episodes list.

```text
 episode task ── finishEpisode ──▶ app.create_episode_posts ──▶ episode_post  (waiting | queued)
                                                                     │ Ask: owner presses Post now      │ Auto
                                                                     ▼                                  ▼
                                                         app.approve_episode_post ───────▶ enqueue pending_work 'social_post'
                                                                                                         │
 web worker: social_post ─▶ read Credential (worker only) ─▶ refresh if due ─▶ adapter.start(video, caption)
                                      │                                                    │ still processing
                                      │                              social_post_check ◀───┘ (re-queued, ≤ 10 min)
                                      └──────────────▶ episode_post: posted + link | failed + reason
 worker upkeep: social_refresh_due ─▶ social_refresh;  fail_interrupted_posts (only posts whose job is gone)

 owner: Connect ─▶ Platform consent page ─▶ /api/social/:platform/callback ─▶ encrypt Credential ─▶ social_account
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| Episode table and states | `app.episode` in `1762100000009_media_and_episodes.sql` | Read only. Gains no column. |
| `post_text`, `plan.postCaption`, `plan.hashtags` | `finishEpisode` in `packages/postgres/src/episode-repository.ts`; `produceEpisode` in `packages/episodes/src/produce.ts`, which writes the caption then the hashtags into `post_text` | The source of every draft caption. |
| Finishing, re-rendering, reviewing | `finishEpisode`, `beginEpisode`, `review` in `episode-repository.ts`. A re-render does not make a new episode: `beginEpisode` upserts on `(organization_id, environment_id, local_date)` and sets the same row back to `rendering`, unless it is approved | Each calls one new SQL function (see Database). Their signatures do not change, except an optional `drafts` argument on `finishEpisode`. Because a re-render reuses the episode id, posts are unique per episode and account only among posts that are not cancelled. |
| Episode API and the video link | `apps/api/src/episodes.ts` (`EpisodeView`, `projectEpisode`, `S3EpisodeMedia.videoUrl`), routes in `apps/api/src/app.ts`, `reviewEpisode`, `#reviewer` in `apps/api/src/user-worlds.ts` | `EpisodeView` gains `posts`. `S3EpisodeMedia` gains a method for a longer link. The reviewer rule is reused. |
| Episodes list screen | `apps/mission-control/src/Episodes.tsx`, with `STATUS_LABELS` and the "Nothing is posted for you." text | Gains Accounts and the post lines. |
| Pending work and the worker | `PendingWorkKind` in `packages/postgres/src/pending-work.ts`; the kind check in `app.pending_work` (last changed in `1762100000059_general_actions.sql`); `app.enqueue_pending_work`, `app.claim_pending_work`; handlers in `apps/api/src/channel-work.ts`; `PendingWorkWorker` in `apps/api/src/worker.ts`, which runs **one job at a time for every World** with a 300-second claim (`PgPendingWorkQueue`'s `leaseSeconds`), retries a job that throws with backoff, and has an `idleTask` in `apps/api/src/server.ts` that runs upkeep steps | Three new kinds and handlers. The kind check is re-created with the extra values, as `059` did. Because one job holds up every World, no social job waits on a Platform: each makes at most one Platform call and re-queues itself. Social handlers never throw, so the worker's own retry never resends a post. |
| Roles and operations | `app.interactive_role_allows`, `app.operation_is`, `app.principal_has_environment_scope`; `episode_write` and `episode_review` operations | Reused. Two new operations: `social_account_manage` and `social_post`. |
| Row-level security pattern | `episode_select/insert/update` policies in `1762100000009` | The new tables copy it. No existing policy is changed. |
| Server secrets | AWS Secrets Manager `animates/web`, read into the task in `infra/aws/deploy.sh`; `AGENT_CREDENTIAL_PEPPER` is the model | One new key `SOCIAL_CREDENTIAL_KEY`, and the Platform app ids and secrets, are added the same way (task 7). |
| Private video | `EVIDENCE_BUCKET`, `S3EpisodeMedia`, `VIDEO_LINK_SECONDS` (300) | The worker signs a link for Instagram to fetch the video. |
| A per-World secret in the cloud | None. Gateway and device logins are kept on the owner's computer (`logins/<deviceId>.json`, home-gateway design). | This story adds the first. See "The login store". |

## New: the database

One migration, the next free number on `origin/main` at build time. It is `1762100000067` at the time of writing, which Device cards at a glance also plans; whichever builds second takes the next one. It never edits an existing migration, has a `-- Down Migration` section, and has an entry in `packages/postgres/MIGRATIONS.md`.

**`app.social_account`**: `id`, `organization_id`, `environment_id`, `platform` (check: `instagram`; a later Platform story widens it), `account_name`, `post_mode` (`ask`|`auto`, default `ask`), `status` (`connected`|`needs_reconnect`; a disconnected account's row is deleted), `credential_ciphertext bytea`, `credential_issued_at timestamptz`, `credential_expires_at timestamptz`, `refresh_due_at timestamptz` (set by the application from the Platform's renewal rule; null when the login needs no early renewal), `connected_at`, `updated_at`; `UNIQUE (organization_id, environment_id, platform)`; foreign key to `app.environment`.

**`app.episode_post`**: `id`, `organization_id`, `environment_id`, `episode_id`, `account_id`, `platform`, `account_name` (a copy, so history survives a disconnect), `state` (check: the six), `caption`, `hashtags text[]`, `format`, `platform_ref` (the Platform's container id while it processes; never a secret), `work_id uuid` (the pending work that is sending or checking it), `check_until timestamptz`, `post_url`, `failure_reason`, `attempts integer`, `attempt_log jsonb` (start and end of each attempt), `visibility_note`, `created_at`, `updated_at`. **A partial unique index `(episode_id, account_id) WHERE state <> 'cancelled'`**, not a plain unique constraint, because a re-render reuses the episode id (Requirements 4.3, 4.6). The foreign key to `social_account` is `ON DELETE SET NULL` so Disconnect keeps the post (Requirement 2.6).

**`app.social_connect_state`**: `state_hash bytea PRIMARY KEY` (SHA-256 of the random nonce in the `state` value), `organization_id`, `environment_id`, `platform`, `user_id`, `expires_at`, `spent_at`. Row-level security as the others; no direct grants. Rows older than a day are deleted by the worker's upkeep.

**Row-level security.** Both tables: `ENABLE` and `FORCE`, select through `app.principal_has_environment_scope`, as `app.episode` does. No existing policy is touched.

**The login stays out of reach.** `GRANT SELECT` on `social_account` is given by column and leaves out `credential_ciphertext`. `GRANT INSERT, UPDATE` on `episode_post` is not given: every write goes through a `SECURITY DEFINER` function, each with `REVOKE ALL … FROM PUBLIC` and `GRANT EXECUTE … TO dead_reckoning_runtime`:

| Function | Who may call it (operation) | What it does |
|---|---|---|
| `app.begin_social_connect(env, platform, state_hash, expires_at)` | owner, `social_account_manage` | Records a sign-in the owner started. |
| `app.spend_social_connect_state(env, platform, state_hash)` | owner, `social_account_manage` | Sets `spent_at` and returns true once, only for this owner, World and Platform, unexpired and unspent; returns false otherwise (Requirement 1.4). |
| `app.save_social_account(env, platform, name, ciphertext, issued_at, expires_at, refresh_due_at)` | owner, `social_account_manage` | Inserts or replaces the row; sets `status = connected`; keeps `post_mode` on replace. |
| `app.set_social_post_mode(env, account, mode)` | owner, `social_account_manage` | Sets the mode. Touches no post. |
| `app.delete_social_account(env, account)` | owner, `social_account_manage` | Deletes the row; cancels its `waiting` and `queued` posts. |
| `app.read_social_credential(env, account)` | the worker, `social_post` | Returns the ciphertext. Refused to every other operation, so a signed-in user cannot read it even through a crafted query. |
| `app.update_social_credential(env, account, ciphertext, issued_at, expires_at, refresh_due_at, status)` | the worker, `social_post` | Saves a refreshed login or marks `needs_reconnect`. |
| `app.social_refresh_due()` | worker upkeep | Enqueues one `social_refresh` job (deduplicated per account) for each connected account whose `refresh_due_at` has passed, in every World, as `app.enqueue_due_heartbeats` does for Heartbeats. Returns no login. |
| `app.create_episode_posts(env, episode, drafts jsonb)` | the episode task, `episode_write` | `drafts` holds one draft per Platform in the Platform table. Creates one post for each account in the World that has no `posted`, `posting`, `waiting`, `queued` or `failed` post for the episode, `waiting` or `queued` by its `post_mode`; enqueues `social_post` for each `queued` one. |
| `app.cancel_episode_posts(env, episode, include_failed boolean)` | `episode_write`, `episode_review` | Sets `waiting` and `queued` posts, and `failed` ones when `include_failed`, to `cancelled`. Called by `beginEpisode` on a re-render with `include_failed = true` (Requirement 4.3) and by `review` on discard with `false`. |
| `app.edit_episode_post(env, post, caption, hashtags)` | Reviewer, `episode_review` | Only while `waiting` or `failed`. |
| `app.approve_episode_post(env, post)` | Reviewer, `episode_review` | `waiting` → `queued` and enqueues `social_post`. Also used by Try again on a `failed` post (attempt counted). The API calls `review(..., "approved")` first in the same transaction when the episode is a Draft (Requirement 4.8). |
| `app.start_episode_post(env, post, work_id)` | worker, `social_post` | `queued` → `posting`, records `work_id`, adds an attempt. Returns nothing when the state was not `queued`, so two workers cannot both send. |
| `app.await_episode_post(env, post, work_id, platform_ref, check_until)` | worker, `social_post` | Keeps `posting`, records the Platform's processing id, the deadline and the new `check_until`, and enqueues `social_post_check` with `run_after` a few seconds ahead; sets `work_id` to that job. |
| `app.finish_episode_post(env, post, work_id, state, url, reason, note)` | worker, `social_post` | `posting` → `posted` or `failed`, only when `work_id` still matches. |
| `app.fail_interrupted_posts()` | worker upkeep | `posting` → `failed` with the interrupted sentence (Requirement 7.8), only for a post whose `work_id` job is no longer `running` under a live claim (it is `done` or `failed`, or its `claimed_at` is older than the lease). A post a running container is still sending is left alone. |

`create_episode_posts` takes the drafts from the application, which computes the caption for each Platform (below), so the character limits live in TypeScript in one table and not in SQL. The episode task passes a draft for every Platform in the table every time, which is cheap and pure, so it never reads the World's accounts and an account connected while the episode renders still gets its post.

**Hooks into the episode repository.** `finishEpisode` calls `app.create_episode_posts` after its update, in the same transaction. `beginEpisode` calls `app.cancel_episode_posts(..., true)` for that date's episode. `review(..., "discarded")` calls it with `false`. Their signatures and returns are unchanged apart from `finishEpisode`'s optional `drafts`, so existing episode tests pass as they are.

**No data change.** Existing episodes get no posts. The owner can press "Post this episode" on one (Requirement 4.5), which is a function the API calls that creates a `waiting` post for one account.

## New: the login store

The login is the Platform's access and refresh token. It is sealed in the web service with AES-256-GCM, with a random 12-byte nonce per save.

- **Keys.** `SOCIAL_CREDENTIAL_KEY` (32 random bytes, base64, Secrets Manager, task 7) is never used directly. Two keys are derived from it with HKDF-SHA-256 under fixed labels: one seals logins, the other signs `state` values. One secret never serves two purposes.
- **Extra authenticated data** is the World and Platform (`<environmentId>:<platform>`), so a sealed value cannot be moved to another World's row. The account id is not used because the row does not exist yet when the first login is sealed.
- **The stored value** is a version byte, a key id byte, then nonce, tag and ciphertext. The key id is `1` today. A second key can be added later, beside the first, and old logins still open (Requirement 2.8).

The key never reaches PostgreSQL, so a database dump holds nothing usable. A module `packages/application/src/social-credentials.ts` (new) has `seal`, `open`, `signState`, `verifyState` and a `redact(text, secrets)` that every Platform error passes through before it is stored (Requirement 2.2). The adapter also keeps tokens out of what it returns: an error carries the Platform's message and code, never the request URL, since Instagram takes the token in the query string. When the key is not set, the server reports each Platform as "Not available on this server" (Requirement 1.8).

*Shortcut: one key for the whole server. Upgrade to a key per World or to AWS KMS when more than the owner's own Worlds use this.* The alternative, AWS Secrets Manager with one secret per account, costs money for each and needs the web role to create secrets. It is not chosen for now. See "Decisions".

## New: the Platform adapters

`packages/episodes/src/social/` (new) holds one small module per Platform behind one interface, plus a table of facts. This story writes one, Instagram; each later Platform story adds one module and one table row, plus anything its Platform needs that this interface lacks:

```ts
interface SocialPlatform {
  needs: PlatformNeeds;                         // Requirement 9, data, with a checkedOn date
  captionLimit: number;                         // characters, hashtags included
  hashtagLimit?: number;                        // most hashtags the Platform allows in one post
  format: PostFormat;
  refreshDueAt(credential: Credential): Date | null;   // the Platform's renewal rule, for the upkeep check
  authorizeUrl(state: string, redirectUri: string): string;
  exchange(code: string, redirectUri: string): Promise<{ credential: Credential; accountName: string }>;
  refresh(credential: Credential): Promise<Credential>;
  revoke?(credential: Credential): Promise<void>;
  start(input: { credential: Credential; videoUrl: (seconds: number) => Promise<string>; caption: string }): Promise<Step>;
  check(input: { credential: Credential; ref: string }): Promise<Step>;
}
type Step =
  | { done: true; postUrl?: string; visibilityNote?: string }
  | { done: false; ref: string };              // still processing: check again later with this ref
// Otherwise throws PostError { kind: "login_dead" | "temporary" | "refused" | "not_approved", reason }
```

`exchange` returns the longest-lived login the Platform gives. Instagram first issues a short-lived token, so `exchange` swaps it for the long-lived one before returning. `PostError.kind` decides what happens next. `login_dead` is only the Platform's documented "this login is gone" answer (for Instagram, error code 190), and only it makes an account "Needs reconnecting" (Requirement 2.5). A 429, a timeout, a 5xx, a rate-limit error code, and a reply of 200 that carries an error body are `temporary`. A refusal of the post itself is `refused`, and a refusal because the app is not approved for posting is `not_approved` (Requirement 9.4).

The adapter uses `fetch` against the Platform's HTTP API with no new dependency. Instagram, as understood when this was written. Task 2.2 re-reads Instagram's current documentation, confirms or corrects every cell, and writes `checkedOn`. These are not promises:

| Platform | Format | Way to send the video | Login | Limits | What the owner needs, to be shown in setup |
|---|---|---|---|---|---|
| Instagram | `reel` | Instagram API with Instagram Login: create a Reels container from a video link, check its status until it is finished, then publish it | Instagram Login (no Facebook Page), asking for the basic and content-publishing permissions. No PKCE. The short-lived token is swapped for a long-lived one of about 60 days, renewed about 10 days before expiry and only once it is at least 24 hours old, so `refreshDueAt` drives the upkeep refresh. There is no token revoke: Disconnect deletes the login only | Caption 2,200 characters; at most 30 hashtags; a limited number of published posts per account each day | An Instagram professional account (Business or Creator). A Meta app with Instagram Login and the content-publishing permission. While the app has standard access, people with a role on the app can post without app review, which covers the owner's own account. The video meets the Reels format (9:16 MP4, H.264 and AAC), which Daily Episodes already are |

The adapter is tested against recorded HTTP responses (no network in the tests). A real post to a real account is an owner step (task 7).

## New: captions

`draftPost(postText, platform)` in `packages/episodes/src/social/caption.ts` (new) is a pure function. `postText` is the caption, a blank line, then hashtags (what `produceEpisode` writes). It splits them, trims the caption at a word boundary so that caption, one space and the hashtags fit `captionLimit`, keeps no more hashtags than `hashtagLimit`, drops whole hashtags from the end if they still do not fit, and returns `{ caption, hashtags, format }`. It uses no model, adds no words and invents no hashtag (Requirement 5.6). Text from the owner's edit is checked against the same limit by the same table (Requirement 5.4).

## New: the sender

The worker runs one job at a time for every World, so no social job may wait on a Platform. `social_post`, `social_post_check` and `social_refresh` join `PendingWorkKind`. Their handlers live in a new `apps/api/src/social-post-work.ts`, registered beside the others in `apps/api/src/channel-work.ts`'s handler table. **Each handler catches every error and returns normally**, recording the outcome on the post. A thrown error would make the worker retry the job with backoff, and a post must never be resent by itself (Requirement 7.6).

**`social_post`** (one post):

1. `start_episode_post(post, this job's id)`. If it returns nothing, stop: another worker has it or it is no longer `queued`.
2. Read the account's login (`read_social_credential`) and open it. If it expires within 5 minutes, refresh it and save it with `update_social_credential` before calling the Platform to post. A `login_dead` refresh marks the account `needs_reconnect` and finishes the post `failed` with "This account needs to be connected again."
3. Make the video link (`S3EpisodeMedia.signedLink(key, seconds)`, new). The link is never stored. A link signed with the task role's temporary credentials stops working when those credentials expire. So the link is signed just before the call that hands it over, for 15 minutes, which is enough for Instagram to fetch it.
4. `adapter.start(...)`: one Platform call that creates the container.
5. If the step is done, `finish_episode_post`: `posted` with the Platform's link. If it is not done, `await_episode_post` with the container id and a deadline 10 minutes ahead, which queues a `social_post_check`. On a `PostError`, `finish_episode_post` `failed` with the reason after `redact`.

**`social_post_check`**: one `adapter.check(...)`. Done means `posted`. Not done and before the deadline means `await_episode_post` again, a few seconds later. Past the deadline means `failed` with "Still processing at the platform after 10 minutes" (Requirement 7.4).

**`social_refresh`**: opens one account's login, refreshes it if `refresh_due_at` has passed, and saves it. A `login_dead` answer marks the account `needs_reconnect`, and a `temporary` one leaves it for the next check.

**Upkeep.** The worker's `idleTask` in `apps/api/src/server.ts` gains three steps beside the existing ones, each run even if another fails:

- `app.social_refresh_due()`;
- `app.fail_interrupted_posts()`;
- deleting spent and expired connect states.

`fail_interrupted_posts` looks at the post's own job, not at start-up. A deploy that briefly runs two containers therefore never fails a post the old container is still sending, and a crash mid-send is caught once its claim runs out (Requirement 7.8).

No automatic retry (Requirement 7.6): a failure is `failed` and waits for Try again. A job that finds its post not in the state it expects does nothing, and `finish_episode_post` checks `work_id`, so a stale job cannot overwrite a newer result.

*Shortcut: no automatic retry, so a short Platform outage fails the post and the owner presses Try again. Upgrade to one automatic retry on a network error that happened before the Platform answered, because that is the only case where a second send is safe.*

## New: connecting an account

- `GET /api/worlds/:environmentId/social/:platform/connect` (owner only) returns `{ url }`. The `state` value is `base64url(JSON{environmentId, platform, userId, nonce, expires})` signed with HMAC-SHA-256 under the derived state key, valid 10 minutes. The route records the SHA-256 of the nonce with `begin_social_connect`.
- The Platform sends the owner back to `ANIMATES_PUBLIC_ORIGIN` + `/social/:platform/callback`, which is a page of the web app, not an API route, so the owner's own session is there. The page sends the code and `state` to `POST /api/worlds/:environmentId/social/:platform/complete` (owner only). That route checks the signature in constant time, then the expiry, World, Platform and user. It spends the state once with `spend_social_connect_state`, so a replayed return is refused (Requirement 1.4). It then exchanges the code, seals the login and calls `save_social_account`.
- `PUT /api/worlds/:environmentId/social/:accountId/mode` `{ mode }`; `DELETE /api/worlds/:environmentId/social/:accountId` (also calls `revoke` where the adapter has it, best effort and reported).
- `GET /api/worlds/:environmentId/social` returns each Platform's row: `platform`, `needs`, `available` (server has its app and the key), `account` (`name`, `mode`, `status`) or null. It never carries a login or a client secret.

Platform apps' client ids and secrets are server settings, `SOCIAL_<PLATFORM>_CLIENT_ID` and `SOCIAL_<PLATFORM>_CLIENT_SECRET` (in this story `SOCIAL_INSTAGRAM_CLIENT_ID` and `SOCIAL_INSTAGRAM_CLIENT_SECRET`), read once in `apps/api/src/server.ts` the way `episodeServicesFromEnvironment` reads its settings. A Platform with neither is "Not available on this server".

## New: the post routes

All under `/api/worlds/:environmentId/episodes/:episodeId/posts`, Reviewer only except the read:

- `GET` is part of the episode list: `EpisodeView.posts` is an array of `{ id, platform, accountName, state, caption, hashtags, format, postUrl, failureReason, visibilityNote, attempts, updatedAt, charsLeft }`. A public viewer's episode list carries no `posts`.
- `POST …/posts` `{ accountId }` creates a `waiting` post (Requirement 4.5).
- `PUT …/posts/:postId` `{ caption, hashtags }`; `POST …/posts/:postId/approve` (Post now, "Approve and post" and Try again); `POST …/posts/:postId/cancel` (Don't post).

Each is written like `reviewEpisode`: `#reviewer`, then the repository calls inside one `runner.run(contextFor(membership, "episode_review"), …)`. Approve on a Draft calls `review(..., "approved")` and then `approve_episode_post` in that one transaction (Requirement 4.8).

## New: the screens

- **Accounts** (Episodes page, owner): one row per Platform, which in this story is Instagram alone; each shows the Platform's needs (folded, with its link and "checked on" date), Connect or the account name, the Post_Mode control and Disconnect. Switching to Auto opens a confirmation (Requirement 3.3). "Needs reconnecting" is shown in red text with Connect again. The callback page `/social/:platform/callback` is a small screen that finishes the connection and returns to Episodes.
- **Post lines** under each episode in `Episodes.tsx`: one line per post, as Requirement 8 words it. A `waiting` line opens an edit box with the character count. On a Draft its button reads "Approve and post". The list polls while any post is `queued` or `posting`, using the polling the page already does for rendering.
- The sentence "Nothing is posted for you." becomes "Posts go out only to accounts you set to Auto, or that you approve." and names the Auto accounts when there are any.

The page wears the World's skin, like the rest of the Episodes tab. No new route inside the World page is needed besides the callback screen.

## What does not change

The pipeline (`packages/episodes`) apart from the daily job passing drafts to `finishEpisode`, the render task, episode statuses, `EpisodeRepository`'s signatures apart from that optional argument, the worker's loop and lease, the existing episode tests, tenant isolation, and the public World page.

## Correctness properties

1. For any episode, set of accounts and sequence of finishes, re-renders and discards, each account has at most one post for the episode that is not `cancelled`. After a re-render, an account with no `posted` or `posting` post gets exactly one new post.
2. A post is sent only from `queued`, and `start_episode_post` succeeds for one caller only.
3. `draftPost` returns a caption and hashtags whose joined length is within the Platform's limit, with no more hashtags than it allows, never splits a word or hashtag, and never adds text the input did not have.
4. `open(seal(x)) = x`, and a sealed value opened with another World, Platform or key is refused.
5. `redact` leaves no given secret in any output.
6. A state sequence from the worker ends in `posted` only through a Platform success, and `fail_interrupted_posts` never fails a post whose job is running under a live claim.
7. No response from any social route, for any role, contains a login or a client secret.
8. A connect `state` is accepted at most once.

## Error handling

| Case | Result |
|---|---|
| Key or Platform app not set | Platform is "Not available on this server"; no Connect |
| Consent refused or wrong account type | Row stays "Not connected" with the reason |
| Callback with a wrong, old or already used state | Refused, nothing saved |
| Refresh answered `login_dead` | Account "Needs reconnecting"; post `failed` |
| Refresh or post answered `temporary` | Post `failed` with the reason; account stays connected |
| Platform refuses a video | Post `failed`, reason with secrets removed |
| Platform still processing after 10 minutes | Post `failed` with that said |
| Worker gone while `posting` (crash, or its claim ran out) | Post `failed`, "Check the account before trying again" |
| Deploy runs two containers while one is posting | Nothing; the running job finishes the post |
| Episode discarded while `waiting` or `queued` | Post `cancelled` |
| Episode re-rendered | `waiting`, `queued` and `failed` posts `cancelled`; a new post for each account with no `posted` or `posting` post |
| Account disconnected | Login deleted (and revoked where the Platform offers it; Instagram does not); `waiting` and `queued` posts cancelled; others kept |

## Testing

- **Property** (`packages/episodes/src/social/social.property.test.ts`): properties 3 and 5, with fast-check as the other property tests use. A second file in `packages/application` for property 4.
- **Unit** (`packages/episodes/src/social/*.test.ts`): the Instagram adapter against recorded responses for success, refusal, refresh, a refresh refused on a token under 24 hours old, revoked login, a temporary error, the long-lived token swap, a processing step and its check; the Platform table; the caption cases, including the hashtag limit.
- **Database** (`packages/postgres/src/social-posts.integration.test.ts`, needs `POSTGRES_TEST_DATABASE_URL`): properties 1, 2 and 8; the login is unreadable to a signed-in user and to `episode_write`; another World's rows are invisible; Disconnect keeps posted posts; discard cancels; a re-render cancels and the next finish creates new posts; `fail_interrupted_posts` fails a post whose job is done or past its claim and leaves one whose job is running; the Down section.
- **API** (`apps/api/src/social-posts.test.ts`, `apps/api/src/social-post-work.test.ts`): the routes, owner and Reviewer rules, a bad or replayed state, no login in any response, "Approve and post" approving a Draft, the handlers with a fake adapter through `queued → posting → posted`, through a check, past the deadline, and `→ failed`. A handler never throws, even when the adapter or the database does.
- **Web** (`apps/mission-control/src/social-accounts.test.tsx`): Accounts rows, Auto confirmation, post lines in each state, Try again, no buttons for a Member, nothing for a public visitor.
- **Existing tests** pass unchanged. The one visible text change, "Nothing is posted for you.", is asserted in an existing Episodes test only if one exists; task 6.5 looks, and lists it in the pull request with Requirement 6.6 if so.

## Decisions the spec took

- **Auto posts a finished draft without the episode being approved**, because the epic says Auto posts a "finished" episode and the product vision says "the owner approves each draft before posting, or turns on automatic posting for an account". The owner confirmed this, and `.kiro/steering/daily-episodes.md` is updated in this same pull request to match. In Ask mode, approving a post on a Draft also approves the episode, so nothing unapproved goes out except through Auto.
- **Login storage** is sealed in PostgreSQL with one server key, not a secret per account in AWS Secrets Manager. The stored value names its key so a second key can be added later. Confirmed by the owner.
- **Who connects accounts:** the owner only. Who approves posts: the owner or an operator, as episode review is today. Confirmed by the owner.
- **No automatic retry**, confirmed by the owner. A `temporary` error fails the post like any other and leaves the account connected.
- **Instagram first, the others later**, decided by the owner. Instagram is the format the Daily Episodes guide names first, and the owner's own account can post publicly through standard access without app review. Threads, X, YouTube and TikTok are later stories in the Feed Management epic. Each brings what only its Platform needs: TikTok's per-post choices and Ask-only rule, X's weighted character count, and YouTube's and TikTok's uploads instead of links.
- **Instagram Login, not Facebook Login with a Page**, because it needs no Facebook Page. Task 2.2 confirms that Instagram Login allows Reels publishing, and stops to ask if it does not.
- **Instagram facts** in the adapter table are confirmed against Instagram's documentation in task 2.2, which corrects data rather than design.
