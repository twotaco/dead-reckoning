# Design Document: A quick Channel

## Overview

The Mates' work stays the same. This story removes the waiting around it: slow database reads that held connections, a single worker shared by all work, a page that checked for replies only four times, and a Send that rebuilt the whole World.

```text
 member posts ──▶ POST /channel {after} ──▶ line stored, Perception queued ──▶ answer: New_Lines (not the whole World)
                                                       │
            conversation worker (every 0.5 s) ◀────────┘      background worker: wrap_up, consolidate, heartbeat, social, upkeep
                     │
             perceive: scene ─▶ think (all Mates at once) ─▶ record ─▶ speak ─▶ post (+ voice) ─▶ next Perception
                     │                                                                    │
                     └── "perceive timing: …" and "job timing: …" in the logs             ▼
                                                                  page: GET /channel?after=N every 2 s ─▶ line shows
```

## Baseline, measured on the live World (24 November 2026)

Read-only, from the database's statement statistics (since 6 November) and the service's logs (the last 3 days):

| What | Before |
|---|---|
| Each device's latest action (`deviceActions.latest`) | 5.4 s mean, 38.6 s max, 3,854 calls |
| Actions proposed on lines (`deviceActions.proposals`) | 3.2 s mean, 26 s max, 3,221 calls |
| Worker failed to get a database connection | 32 times in 3 days; 22 jobs retried, each 30 s later |
| Line posted → its audio queued (`voice latency: choice→audio`) | 13.4 s median, 31.3 s p90, 101 s max (102 lines) |
| Making the audio itself (`voice audio: … made in`) | 0.11 s median |
| Page checks for replies | at 6, 15, 30 and 60 s, each loading the whole World |
| Web service CPU | 3% average, 40% peak: not the bottleneck |
| Gemini answering "busy" (429) | never in 3 days |

The World had 268 actions, 1,906 readings and 2,923 lines, so these are small tables. The cost was the shape of the reads.

## Why the action reads were slow

`SUMMARY_COLUMNS` builds each action's cited readings with:

```sql
o.id::text IN (SELECT jsonb_array_elements_text(a.post_observation_ids))
```

Comparing `o.id` as text can't use the primary key, so for every action the database read every reading in the World. Every reading also passes the row-level access check `app.principal_has_environment_scope`, a PL/pgSQL function with several lookups, which cost about 0.3 ms per row for the character agent. The plan for 50 proposals showed 26 scans of 1,914 readings each: 16 s. `latest` also built the full summary for all 136 non-speech actions before keeping one per device.

The fix:

- **By id.** `o.id = ANY (ARRAY(SELECT cited_id::uuid … WHERE cited_id ~ '<lowercase uuid>'))`. Only well-formed lowercase ids are cast, so a stray value can't make the read fail. The old text comparison could only ever match a lowercase uuid's text, so the same readings match.
- **Choose first.** `latest` and `proposals` pick the action ids in a subquery, with the same filters, joins, order and limit, then build summaries only for those.

Measured on production as the app's own role, in a read-only transaction, from Tokyo (about 0.2 s of each figure is the network):

| Read | Before | After | Same rows (md5 of the full result) |
|---|---|---|---|
| `latest` | 15.1 s | 0.27 s | yes |
| `proposals` (newest 50) | 4.6 s | 0.41 s | yes |

No policy, index or table changes. The access check is unchanged; it now runs on a handful of rows instead of thousands.

## Worker lanes

`app.claim_pending_work(worker_id, lease_seconds, lane)` (migration `1762100000081_a_quick_channel.sql`) takes `all`, `conversation` or `background`, and returns `ready_at` too. The function is otherwise copied unchanged, so claiming once, leases and retries work as before. `all` (the default) orders conversation work first, so an older caller that passes two arguments still works.

`server.ts` runs two `PendingWorkWorker`s on one set of handlers:

- **conversation**: looks every 500 ms; no idle task.
- **background**: looks every 2 s, as before, and runs the idle task (due Heartbeats and upkeep).

Two jobs can now run at once in one World, a Perception beside a wrap-up. The code already allows this: the service scales to two tasks, each with its own worker, and wrap-ups and consolidation save a Mate's continuity with a version check ("its profile changed meanwhile"). Perceptions still run one at a time, because only one conversation worker runs per task.

## Quick retry on a connection wait

`isConnectionWait` matches node-postgres's `timeout exceeded when trying to connect` and `Connection terminated unexpectedly`. Those jobs are retried after 2 s; any other failure keeps `30 × attempts` seconds. A retry still uses up one of the job's attempts.

The pool rises from 6 to 8 (`DATABASE_POOL_MAX` overrides it), because two workers now share it with the site. Production showed 6 runtime connections against `max_connections` 60. Two tasks during a deploy would hold 16.

## Timing logs

- `job timing: <kind> <id> waited <ms>, ran <ms>, done|failed`: for every `perceive`, and for any job that waited or ran 3 s or more.
- `perceive timing: <id>: scene <ms>, think <ms> (<n> Mates), record <ms>, speak <ms>, post <ms>`: one line per Perception, written in a `finally`, so a turn that ends early lists only the steps it reached. `post` includes saying the line aloud.
- `[api] slow request: <METHOD> <route pattern> <status> <ms>`: from an `onResponse` hook, for 1 s or more, except routes ending in `/claim` (board and Gateway long polls).

None of them includes words, payloads, path ids or tokens.

## Send and new lines

- `ChannelRepository.channelAfter(environmentId, after, limit)`: lines with `sequence > after`, ascending, `limit + 1` read to set `more`.
- `UserWorldsService.channelAfter` and `speakAndRead` share `#channelPage` with `channelBefore`: the same entries, proposals, Saved_Views and `clientId` for the member's own lines.
- `POST /api/worlds/:environmentId/channel` with `after` answers with the New_Lines; without `after` it answers with the whole World, so a page still open from before the deploy keeps working.
- `GET /api/worlds/:environmentId/channel?after=N` reads New_Lines. `channelAfterCursor` accepts 0, for a Channel with no lines.

On the page (`ChannelTab.tsx`):

- `deliver` posts with `after: line.afterSequence ?? 0` and merges the answer with `withLines` (which uses `mergeLines`), then settles the line as before.
- `checkBack` asks for New_Lines every `CHECK_NEW_MS` (2 s), at once again when `more` is set, and stops after `QUIET_AFTER_MS` (45 s) with no new line or `CHECK_NEW_FOR_MS` (5 min) in all. It then loads the whole World once, for proposal states and devices. A newer send takes over through `thinkingTurn`.
- The 30-second full refresh of the World page is unchanged.

## Deploying

1. Apply the migration to production first (the usual `npm run migrate` with the production URL). The code before this change keeps working with it: its two-argument call uses the default lane.
2. Then deploy the code, which calls the three-argument form.

## Testing

- `apps/api/src/worker.test.ts`: the lane passed to `claim`, the 2 s retry on a connection wait, and which jobs are logged with what timings.
- `apps/api/src/a-quick-channel.test.ts`: posting with `after` answers with the New_Lines, the member's line among them, queues the Perception, and never loads the whole World; a bad `after` is refused; `?after=` pages of 60 with `more`; a non-member gets 404; the cursor; and the step timer's line.
- `apps/api/src/channel-work.test.ts`: a Perception logs its timing line, with the step names and no words.
- `apps/mission-control/src/a-quick-channel.test.tsx`: `withLines` merges in order, a newer copy wins, nothing new leaves the view as it was; and the timing constants.
- `packages/postgres/src/pending-work.integration.test.ts`: conversation work before an older wrap-up for `all`, each lane takes only its own kinds, `ready_at` is returned, and an unknown lane is refused.
- The existing database tests of action summaries, including their cited readings (`classify-outcomes.integration.test.ts`), pass unchanged.
- The migration was applied to a fresh database, rolled back and applied again.

## After deploying: what to look at

- `job timing: perceive …` waits should be under a second, and `perceive timing` should be mostly `think` and `speak`.
- `voice latency: choice→audio` should fall from about 13 s to about 1 s.
- `timeout exceeded when trying to connect` should stop appearing.
- `[api] slow request:` lines name anything still slow.

## Live test, and Priority PayGo (24 November 2026)

After the deploy, a member's post took 1.6 s and Perceptions waited 14–18 ms in the queue. The time left was the model: with 7 Mates thinking at once, the slowest Gemini call set the pace (one took 116 s). The last 4 days of calls showed it grows with calls in flight: 90% within 6.1 s with one call, 17.5 s with 7 to 10.

A side-by-side from a script, no deploy: 7 rounds, each a burst of 7 calls shaped like a Thought (about 15,000 tokens in, Gemini 3.8 Flash, thinking low), standard and priority alternating which went first:

| | Standard PayGo | Priority PayGo |
|---|---|---|
| Single call, median / 90% / max | 29.9 s / 45.9 s / 139 s | 4.2 s / 5.5 s / 23 s |
| Slowest call per burst, median (what a line waits for) | 57.1 s | 6.1 s |
| Served at priority (`usageMetadata.trafficType`) | — | 49 of 49 |

So every Channel call now sends `X-Vertex-AI-LLM-Request-Type: shared` and `X-Vertex-AI-LLM-Shared-Request-Type: priority` (`PRIORITY_HEADERS` in `vertex-channel.ts`). It is billed at a higher per-token rate, and served at the standard tier, at the standard rate, when Google has no spare priority capacity. Nothing else in the request changes.

### After the Priority PayGo deploy (24 November 2026)

A live test about 30 minutes after the deploy: 14 Perceptions in production logs.

| | Before Priority PayGo | After |
|---|---|---|
| `think`, 6 or 7 Mates at once | 90% within 17.5 s, worst 116 s | 3.4–5.1 s, all 9 |
| `think`, one Mate | 90% within 6.1 s | 2.4–4.6 s |
| A whole Perception, from claim to posted line | — | 3.1–10.2 s |
| Queue wait for a Perception | 14–18 ms | mostly under 0.3 s |

The model is no longer the slow part. What is left in a Perception is `speak` (2.3–3.3 s) and `scene` (0.5–1.6 s). One Perception waited 5.2 s in the queue behind the one before it, because the conversation lane takes one job at a time.

## Correctness properties

### Property 1: Each line joins the Channel once and in order, and the copy that arrived last wins

Whatever pages of New_Lines the page receives, and in whatever order, its Channel holds every line once, oldest first, and each line as its copy that arrived last.

Validates: Requirements 5.2

### Property 2: A post with a position that is not a whole number posts nothing

A post whose `after` is not a whole number is refused, and nothing is posted or queued. A post with the page's newest line is answered with the lines after it, the member's own line among them, and one Perception is queued.

Validates: Requirements 4.1, 4.2
