# Design Document: Share Daily Episodes to Social Accounts

## Overview

The episode pipeline already makes a finished MP4, a caption and hashtags (`post_text`), and a review step. Nothing sends the result anywhere. This story adds four things around it, and changes none of the pipeline:

1. **Accounts.** One row per World and Platform holding the Platform's login, encrypted, and the Ask or Auto choice.
2. **Posts.** When an episode becomes a Draft, one Episode_Post per account, with its caption, hashtags and format.
3. **A sender.** A new kind of pending work, `social_post`, that the web worker already knows how to claim, with one adapter per Platform behind one interface.
4. **Screens.** An Accounts section and a line for each post in the Episodes list.

```text
 episode task ── finishEpisode ──▶ app.create_episode_posts ──▶ episode_post  (waiting | queued)
                                                                     │ Ask: owner presses Post now      │ Auto
                                                                     ▼                                  ▼
                                                         app.approve_episode_post ───────▶ enqueue pending_work 'social_post'
                                                                                                         │
 web worker: social_post ─▶ read Credential (worker only) ─▶ refresh if due ─▶ adapter.post(video, caption)
                                      │                                                    │
                                      └──────────────▶ episode_post: posted + link | failed + reason

 owner: Connect ─▶ Platform consent page ─▶ /api/social/:platform/callback ─▶ encrypt Credential ─▶ social_account
```

## What already exists

| Piece | Where | What this story does with it |
|---|---|---|
| Episode table and states | `app.episode` in `1762100000009_media_and_episodes.sql` | Read only. Gains no column. |
| `post_text`, `plan.postCaption`, `plan.hashtags` | `finishEpisode` in `packages/postgres/src/episode-repository.ts`; `produceEpisode` in `packages/episodes/src/produce.ts`, which writes the caption then the hashtags into `post_text` | The source of every draft caption. |
| Finishing, re-rendering, reviewing | `finishEpisode`, `beginEpisode`, `review` in `episode-repository.ts` | Each calls one new SQL function (see Database). Their signatures do not change. |
| Episode API and the video link | `apps/api/src/episodes.ts` (`EpisodeView`, `projectEpisode`, `S3EpisodeMedia.videoUrl`), routes in `apps/api/src/app.ts`, `reviewEpisode`, `#reviewer` in `apps/api/src/user-worlds.ts` | `EpisodeView` gains `posts`. `S3EpisodeMedia` gains a method for a longer link. The reviewer rule is reused. |
| Episodes list screen | `apps/mission-control/src/Episodes.tsx`, with `STATUS_LABELS` and the "Nothing is posted for you." text | Gains Accounts and the post lines. |
| Pending work and the worker | `PendingWorkKind` in `packages/postgres/src/pending-work.ts`; the kind check in `app.pending_work` (last changed in `1762100000059_general_actions.sql`); `app.enqueue_pending_work`, `app.claim_pending_work`; handlers in `apps/api/src/channel-work.ts` | A new kind `social_post`, a new handler. The kind check is re-created with the extra value, as `059` did. |
| Roles and operations | `app.interactive_role_allows`, `app.operation_is`, `app.principal_has_environment_scope`; `episode_write` and `episode_review` operations | Reused. Two new operations: `social_account_manage` and `social_post`. |
| Row-level security pattern | `episode_select/insert/update` policies in `1762100000009` | The new tables copy it. No existing policy is changed. |
| Server secrets | AWS Secrets Manager `animates/web`, read into the task in `infra/aws/deploy.sh`; `AGENT_CREDENTIAL_PEPPER` is the model | One new key `SOCIAL_CREDENTIAL_KEY`, and the Platform app ids and secrets, are added the same way (task 7). |
| Private video | `EVIDENCE_BUCKET`, `S3EpisodeMedia`, `VIDEO_LINK_SECONDS` (300) | The worker signs a longer link for the Platforms that fetch a video. |
| A per-World secret in the cloud | None. Gateway and device logins are kept on the owner's computer (`logins/<deviceId>.json`, home-gateway design). | This story adds the first. See "The login store". |

## New: the database

One migration, the next free number on `origin/main` at build time. It is `1762100000067` at the time of writing, which Device cards at a glance also plans; whichever builds second takes the next one. It never edits an existing migration, has a `-- Down Migration` section, and has an entry in `packages/postgres/MIGRATIONS.md`.

**`app.social_account`**: `id`, `organization_id`, `environment_id`, `platform` (check: the five), `account_name`, `post_mode` (`ask`|`auto`, default `ask`), `status` (`connected`|`needs_reconnect`; a disconnected account's row is deleted), `credential_ciphertext bytea`, `credential_expires_at timestamptz`, `connected_at`, `updated_at`; `UNIQUE (organization_id, environment_id, platform)`; foreign key to `app.environment`.

**`app.episode_post`**: `id`, `organization_id`, `environment_id`, `episode_id`, `account_id`, `platform`, `account_name` (a copy, so history survives a disconnect), `state` (check: the six), `caption`, `hashtags text[]`, `format`, `post_url`, `failure_reason`, `attempts integer`, `attempt_log jsonb` (start and end of each attempt), `visibility_note`, `created_at`, `updated_at`; `UNIQUE (episode_id, account_id)`. The foreign key to `social_account` is `ON DELETE SET NULL` so Disconnect keeps the post (Requirement 2.6).

**Row-level security.** Both tables: `ENABLE` and `FORCE`, select through `app.principal_has_environment_scope`, as `app.episode` does. No existing policy is touched.

**The login stays out of reach.** `GRANT SELECT` on `social_account` is given by column and leaves out `credential_ciphertext`. `GRANT INSERT, UPDATE` on `episode_post` is not given: every write goes through a `SECURITY DEFINER` function, each with `REVOKE ALL … FROM PUBLIC` and `GRANT EXECUTE … TO dead_reckoning_runtime`:

| Function | Who may call it (operation) | What it does |
|---|---|---|
| `app.save_social_account(env, platform, name, ciphertext, expires_at)` | owner, `social_account_manage` | Inserts or replaces the row; sets `status = connected`; keeps `post_mode` on replace. |
| `app.set_social_post_mode(env, account, mode)` | owner, `social_account_manage` | Sets the mode. Touches no post. |
| `app.delete_social_account(env, account)` | owner, `social_account_manage` | Deletes the row; cancels its `waiting` and `queued` posts. |
| `app.read_social_credential(env, account)` | the worker, `social_post` | Returns the ciphertext. Refused to every other operation, so a signed-in user cannot read it even through a crafted query. |
| `app.update_social_credential(env, account, ciphertext, expires_at, status)` | the worker, `social_post` | Saves a refreshed login or marks `needs_reconnect`. |
| `app.create_episode_posts(env, episode, drafts jsonb)` | the episode task, `episode_write` | One post per account that is not deleted, `waiting` or `queued` by its `post_mode`; skips an account that already has a post for the episode; enqueues `social_post` for each `queued` one. |
| `app.cancel_episode_posts(env, episode)` | `episode_write`, `episode_review` | Sets `waiting` and `queued` posts to `cancelled`. Called by `beginEpisode` on a re-render and by `review` on discard. |
| `app.edit_episode_post(env, post, caption, hashtags)` | Reviewer, `episode_review` | Only while `waiting` or `failed`. |
| `app.approve_episode_post(env, post)` | Reviewer, `episode_review` | `waiting` → `queued` and enqueues `social_post`. Also used by Try again on a `failed` post (attempt counted). |
| `app.start_episode_post(env, post)` | worker, `social_post` | `queued` → `posting`, adds an attempt. Returns nothing when the state was not `queued`, so two workers cannot both send. |
| `app.finish_episode_post(env, post, state, url, reason, note)` | worker, `social_post` | `posting` → `posted` or `failed`. |
| `app.fail_interrupted_posts()` | worker at start-up, `social_post` | `posting` → `failed` with the restart sentence (Requirement 7.8). |

`create_episode_posts` takes the drafts from the application, which computes the caption for each Platform (below), so the character limits live in TypeScript in one table and not in SQL.

**Hooks into the episode repository.** `finishEpisode` calls `app.create_episode_posts` after its update, in the same transaction. `beginEpisode` calls `app.cancel_episode_posts` for that date's episode. `review(..., "discarded")` calls it as well. Their signatures and returns are unchanged, so existing episode tests pass as they are.

**No data change.** Existing episodes get no posts. The owner can press "Post this episode" on one (Requirement 4.5), which is a function the API calls that creates a `waiting` post for one account.

## New: the login store

The login is the Platform's access and refresh token. It is sealed in the web service with AES-256-GCM, using a 32-byte key from the environment variable `SOCIAL_CREDENTIAL_KEY` (Secrets Manager, task 7), with a random 12-byte nonce per save, and the account's id as the additional authenticated data so a sealed value cannot be moved to another row. The stored `bytea` is nonce, tag and ciphertext. The key never reaches PostgreSQL, so a database dump holds nothing usable. A module `packages/application/src/social-credentials.ts` (new) has `seal` and `open` and a `redact(text, secrets)` that every Platform error passes through before it is stored (Requirement 2.2). When the key is not set, the server reports each Platform as "Not available on this server" (Requirement 1.8).

*Shortcut: one key for the whole server, with no rotation. Upgrade to a key per World or to AWS KMS when more than the owner's own Worlds use this.* The alternative, AWS Secrets Manager with one secret per account, costs money for each and needs the web role to create secrets. It is not chosen for now. See "Decisions".

## New: the Platform adapters

`packages/episodes/src/social/` (new) holds one small module per Platform behind one interface, plus a table of facts, so adding a sixth is one file and one table row:

```ts
interface SocialPlatform {
  needs: PlatformNeeds;                         // Requirement 9, data, with a checkedOn date
  captionLimit: number;                         // characters, hashtags included
  format: PostFormat;
  authorizeUrl(state: string, redirectUri: string): string;
  exchange(code: string, redirectUri: string): Promise<{ credential: Credential; accountName: string }>;
  refresh(credential: Credential): Promise<Credential>;
  revoke?(credential: Credential): Promise<void>;
  post(input: { credential: Credential; video: VideoSource; caption: string }): Promise<PostResult>;
}
type VideoSource = { url: string; bytes(): Promise<Uint8Array> };   // a signed link, or the bytes for an upload
type PostResult = { postUrl?: string; visibilityNote?: string };     // throws PostError(reason) otherwise
```

Each adapter uses `fetch` against the Platform's HTTP API with no new dependency. The five, as understood when this was written (task 1.1 re-reads each Platform's current documentation and writes `checkedOn`; these are not promises):

| Platform | Format | Way to send the video | What the owner needs, to be shown in setup |
|---|---|---|---|
| Instagram | `reel` | Content Publishing API: the Platform fetches the video from a link, then publishes the container | An Instagram professional account (Business or Creator) linked to a Facebook Page, and a Meta app with the publishing permission, which needs app review for accounts that are not the app's own testers |
| X | `post` | v2 media upload (chunked video), then a post with the media id | A developer account with a plan that allows posting, and a user token with write access |
| YouTube | `short` | Data API resumable upload; a video 60 seconds or less in 9:16 is a Short | A Google Cloud project with the YouTube Data API on; an app that has not passed Google's audit has its uploads locked as private |
| TikTok | `tiktok` | Content Posting API, upload by chunks or by link | A TikTok developer app with the Content Posting product approved; until the app is audited, posts are private to the poster |
| Threads | `thread_video` | Threads API: create a video container from a link, then publish | A Threads profile and a Meta app with the Threads publishing permission |

Each adapter is tested against recorded HTTP responses (no network in the tests). A real post to a real account is an owner step (task 7).

## New: captions

`draftPost(postText, platform)` in `packages/episodes/src/social/caption.ts` (new) is a pure function. `postText` is the caption, a blank line, then hashtags (what `produceEpisode` writes). It splits them, trims the caption at a word boundary so that caption, one space and the hashtags fit `captionLimit`, drops whole hashtags from the end if they still do not fit, and returns `{ caption, hashtags, format }`. It uses no model, adds no words and invents no hashtag (Requirement 5.6). Text from the owner's edit is checked against the same limit by the same table (Requirement 5.4).

## New: the sender

`social_post` joins `PendingWorkKind`. The handler, in a new `apps/api/src/social-post-work.ts` and registered beside the others in `apps/api/src/channel-work.ts`'s handler table, does this for one post:

1. `start_episode_post`. If it returns nothing, stop: another worker has it or it is no longer `queued`.
2. Read the account's login (`read_social_credential`), open it, and refresh it if it expires within 5 minutes. A refused refresh calls `update_social_credential(... 'needs_reconnect')` and finishes the post `failed` with "This account needs to be connected again."
3. Make the video source: a signed link for 1 hour for the Platforms that fetch (`S3EpisodeMedia.signedLink(key, seconds)`, new), or a reader of the S3 object for those that take an upload. The link is never stored.
4. `adapter.post(...)`, with a 10-minute ceiling on waiting for the Platform to finish processing (Requirement 7.4).
5. `finish_episode_post`: `posted` with the Platform's link, or `failed` with the reason after `redact`.

No automatic retry (Requirement 7.6): a failure is `failed` and waits for Try again. On start-up the worker calls `fail_interrupted_posts` once, so a restart never sends a post a second time on its own (Requirement 7.8). The job is claimed under the existing lease; a job that finds its post not `queued` does nothing.

*Shortcut: no automatic retry, so a short Platform outage fails the post and the owner presses Try again. Upgrade to one automatic retry on a network error that happened before the Platform answered, because that is the only case where a second send is safe.*

## New: connecting an account

- `GET /api/worlds/:environmentId/social/:platform/connect` (owner only) returns `{ url }`. The `state` value is `base64url(JSON{environmentId, platform, userId, expires})` signed with HMAC-SHA-256 using `SOCIAL_CREDENTIAL_KEY` as the key, valid 10 minutes (Requirement 1.4). PKCE is used where the Platform asks for it.
- The Platform sends the owner back to `ANIMATES_PUBLIC_ORIGIN` + `/social/:platform/callback`, which is a page of the web app, not an API route, so the owner's own session is there. The page sends the code and `state` to `POST /api/worlds/:environmentId/social/:platform/complete` (owner only). That route checks `state` (signature, expiry, World, Platform, user), exchanges the code, seals the login and calls `save_social_account`.
- `PUT /api/worlds/:environmentId/social/:accountId/mode` `{ mode }`; `DELETE /api/worlds/:environmentId/social/:accountId` (also calls `revoke` where the adapter has it, best effort and reported).
- `GET /api/worlds/:environmentId/social` returns each Platform's row: `platform`, `needs`, `available` (server has its app and the key), `account` (`name`, `mode`, `status`) or null. It never carries a login or a client secret.

Platform apps' client ids and secrets are server settings, `SOCIAL_<PLATFORM>_CLIENT_ID` and `SOCIAL_<PLATFORM>_CLIENT_SECRET`, read once in `apps/api/src/server.ts` the way `episodeServicesFromEnvironment` reads its settings. A Platform with neither is "Not available on this server".

## New: the post routes

All under `/api/worlds/:environmentId/episodes/:episodeId/posts`, Reviewer only except the read:

- `GET` is part of the episode list: `EpisodeView.posts` is an array of `{ id, platform, accountName, state, caption, hashtags, format, postUrl, failureReason, visibilityNote, attempts, updatedAt, charsLeft }`. A public viewer's episode list carries no `posts`.
- `POST …/posts` `{ accountId }` creates a `waiting` post (Requirement 4.5).
- `PUT …/posts/:postId` `{ caption, hashtags }`; `POST …/posts/:postId/approve` (Post now and Try again); `POST …/posts/:postId/cancel` (Don't post).

Each is written like `reviewEpisode`: `#reviewer`, then one repository call inside `runner.run(contextFor(membership, "episode_review"), …)`.

## New: the screens

- **Accounts** (Episodes page, owner): five rows; each shows the Platform's needs (folded, with its link and "checked on" date), Connect or the account name, the Post_Mode control and Disconnect. Switching to Auto opens a confirmation (Requirement 3.3). "Needs reconnecting" is shown in red text with Connect again. The callback page `/social/:platform/callback` is a small screen that finishes the connection and returns to Episodes.
- **Post lines** under each episode in `Episodes.tsx`: one line per post, as Requirement 8 words it. A `waiting` line opens an edit box with the character count. The list polls while any post is `queued` or `posting`, using the polling the page already does for rendering.
- The sentence "Nothing is posted for you." becomes "Posts go out only to accounts you set to Auto, or that you approve." and names the Auto accounts when there are any.

The page wears the World's skin, like the rest of the Episodes tab. No new route inside the World page is needed besides the callback screen.

## What does not change

The pipeline (`packages/episodes`), the daily job, the render task, episode statuses, `EpisodeRepository`'s signatures, the existing episode tests, tenant isolation, and the public World page.

## Correctness properties

1. For any episode and set of accounts, `create_episode_posts` creates exactly one post per account and never two for one pair, however many times it runs.
2. A post is sent only from `queued`, and `start_episode_post` succeeds for one caller only.
3. `draftPost` returns a caption and hashtags whose joined length is within the Platform's limit, never splits a word or hashtag, and never adds text the input did not have.
4. `open(seal(x)) = x`, and a sealed value opened with another account id or key is refused.
5. `redact` leaves no given secret in any output.
6. A state sequence from the worker ends in `posted` only through a Platform success.
7. No response from any social route, for any role, contains a login or a client secret.

## Error handling

| Case | Result |
|---|---|
| Key or Platform app not set | Platform is "Not available on this server"; no Connect |
| Consent refused or wrong account type | Row stays "Not connected" with the reason |
| Callback with a wrong or old state | Refused, nothing saved |
| Refresh refused | Account "Needs reconnecting"; post `failed` |
| Platform refuses a video | Post `failed`, reason with secrets removed |
| Platform still processing after 10 minutes | Post `failed` with that said |
| Restart during `posting` | Post `failed`, "Check the account before trying again" |
| Episode discarded or re-rendered while `waiting` or `queued` | Post `cancelled` |
| Account disconnected | Login deleted and revoked; `waiting` and `queued` posts cancelled; others kept |

## Testing

- **Property** (`packages/episodes/src/social/social.property.test.ts`): properties 3 and 5, with fast-check as the other property tests use. A second file in `packages/application` for property 4.
- **Unit** (`packages/episodes/src/social/*.test.ts`): each adapter against recorded responses for success, refusal, refresh, revoked login and processing timeout; the Platform table; the caption cases.
- **Database** (`packages/postgres/src/social-posts.integration.test.ts`, needs `POSTGRES_TEST_DATABASE_URL`): properties 1 and 2; the login is unreadable to a signed-in user and to `episode_write`; another World's rows are invisible; Disconnect keeps posted posts; discard and re-render cancel; `fail_interrupted_posts`; the Down section.
- **API** (`apps/api/src/social-posts.test.ts`): the routes, owner and Reviewer rules, a bad state, no login in any response, the worker handler with a fake adapter through `queued → posting → posted` and `→ failed`.
- **Web** (`apps/mission-control/src/social-accounts.test.tsx`): Accounts rows, Auto confirmation, post lines in each state, Try again, no buttons for a Member, nothing for a public visitor.
- **Existing tests** pass unchanged. The one visible text change, "Nothing is posted for you.", is asserted in an existing Episodes test only if one exists; task 6.5 looks, and lists it in the pull request with Requirement 6.6 if so.

## Decisions the spec took, and one it left open

- **Auto posts a finished draft without the episode being approved**, because the epic says Auto posts a "finished" episode and Requirement 4.8 says so. This differs from the Daily Episodes guide, which says nothing is posted automatically, and from the product vision's "owner approves each draft before posting, or turns on automatic posting for an account", which it matches. The guide is a steering file and is not edited here; the owner should confirm and update it.
- **Login storage** is sealed in PostgreSQL with one server key, not a secret per account in AWS Secrets Manager. Listed in the PR as a decision.
- **Who connects accounts:** the owner only. Who approves posts: the owner or an operator, as episode review is today.
- **Left open:** whether a platform that keeps unapproved apps' posts private (YouTube, TikTok) is worth connecting before its approval. The spec says so honestly (Requirement 9.3) and leaves the choice to the owner.
