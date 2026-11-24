# Design Document

## Overview

Everything in this story runs on the existing paths: proposals, For_Itself, the outcome classifier, Saved_Views, Perceptions and the heartbeat. It adds one registry field (Risk), one table (`app.body_fact`), one column (`app.device_view.saved_by_mate_id`), one pending work kind (`body_change`), two fields in a Mate's turn output (`learned`, `saveView`), and two in its turn input (`bodyKnowledge`, `unexplored` on a brief). The Gateway and the board agent do not change.

All database changes are in one migration, `1762100000080_a_mate_learns_its_own_body.sql`. Every function it replaces is an exact copy of its latest form with only the lines marked `-- changed` different, and its header lists where each latest form came from.

## Risk

A capability definition gains `risk` (`"none" | "low" | "high"`), read for `physical_action` capabilities only. The definition checker that validates `sensitive`, `purpose` and `reachesAs` (latest in `…075`) refuses any other value. A missing `risk` means `high`; code reads it through one helper, `riskOf(definition)`, in `packages/domain`.

The migration sets `risk` on every model already in `catalog.device_model`, by what each action does (`action.do`) and its verbs:

| What it does | Risk |
|---|---|
| `take-picture`, and any action that `returns` a picture or reading and has no `moves` or `switches` verb | `none` |
| `camera-look`, `camera-free-look` (they turn back) | `low` |
| a light's switch, brightness, white temperature and colour (the model's category is a light) | `low` |
| `find` (a sound so it can be found) | `low` |
| `dock`, any movement, any plug or socket switch, everything else | `high` |

The migration lists each model and capability it set, in its header, so a reviewer can check the table above was applied as written.

**Where Risk is used:**

- `app.propose_device_action` (latest `…074`): the line that decides a Mate's proposal runs without a person becomes `live AND (capability.status = 'available' OR risk IN ('none','low'))`. Nothing else in it changes.
- `capabilityBriefs` (`packages/application/src/capability-brief.ts`): `BodyCapability` gains `risk`. While the World acts on its own (`actsOnItsOwn`), a `none`/`low` action that is `untried` gives `LIMITS.explore` ("It has not been tried yet: use it for yourself to learn what it does.") and one that is `unavailable` gives `LIMITS.retry` ("Its last run failed: try it again for yourself to see whether it works now."). For an action a Mate cannot use for itself (it returns nothing, or it moves the Body), those become `LIMITS.exploreByTrying` ("It has not been tried yet: try it to learn what it does.") and `LIMITS.retryByTrying` ("Its last run failed: try it again to see whether it works now."). `working` (the brief's field) is true for all of them, and there is no approval limit. A `high` action, and every action in a World that does not act on its own (Requirement 2.5), keeps `LIMITS.untried` / `LIMITS.notWorking` and the approval rule as today.

## Every run is a test

`app.finish_device_action` (latest form: find it; first `…019`) and `app.settle_action_outcome` (latest `…071`) lose `requested_by = 'owner'` from the condition that sets `provider_capability.status`. `behavior_checked` becomes `CASE WHEN requested_by = 'owner' THEN 'Tried from the device card' ELSE 'Used by its Mate' END`, and `observed_result` the outcome's reason as today. An action whose entry says `mate: false` (the system queues it, as a line said aloud, or only the owner uses it) keeps `requested_by = 'owner'` in that condition, so only the owner's Try it tests it (Requirement 1.5); `app.owner_tests_only(capability)` reads that from the device's registry entries. An entry whose action speaks (`do: speak`) counts the same, whatever it says of `mate`: a spoken line is never a test.

## Body_Knowledge

**Table** `app.body_fact`: `id`, `organization_id`, `environment_id`, `mate_id`, `provider_id`, `capability_name`, `fact` (text, 1–300 after trim), `observation_ids uuid[]` (at least one), `replaces uuid` (nullable, same table), `retired_at`, `retired_reason` (`replaced | limit | removed`), `created_at`. Foreign keys to the Mate and the provider in the same World. Row-level security like `app.device_view`'s (`…072`): forced, select for members of the World, no direct writes for the runtime role.

**Functions** (definer, `REVOKE ALL … FROM PUBLIC`, granted to the runtime role):

- `app.learn_body_fact(environment, mate, capability, fact, observation_ids, replaces)`: background agent under `character_write`. The Mate must be embodied in a provider that has that capability, live. Every observation must belong to that provider and World and be at most 24 hours old. `replaces`, when given, must be an active fact of the same Mate and capability; it is retired as `replaced`. After inserting, any active facts of that Mate and capability beyond the newest 8 are retired as `limit`. Refusals raise with a plain message the Mate is told.
- `app.remove_body_fact(environment, fact)`: an administrator of the World under `action_approval`, like `app.steerable_device`. Retires the fact as `removed`.
- `app.body_knowledge(environment, mate)`: the active facts, newest first, limit 24 (or a repository query doing the same).

**Turn input:** `MateTurnInput.mate.bodyKnowledge: { capability: string; fact: string; ago: string }[]` (`ago` in the words the brief already uses for a reading's age), from `ChannelRepository`, read for each speaking and thinking Mate. Each entry also carries its `id`, which `learned.replaces` names. Every sense brief carries its capability `id`, as an action does, so a Body_Fact may name a sense; the id is not counted in the brief's words.

**Turn output:** the speak schema gains `learned?: { capability: string; fact: string; cites: string[]; replaces?: string }[]` (at most 2). `channel-work.ts` applies each after the line is stored, through `app.learn_body_fact`; words over 300 characters are passed whole, so the database refuses them and the Mate is told, rather than cut short; a refusal is told to the Mate privately the same way a refused For_Itself use is (`channel-work.ts`, the `forItself` refusal branch). The Mate is given the ids it may cite: the observations in its `sensed` and its own linked results already carry ids in its input.

**Thought output:** the Thought schema gains the same `learned`, offered when the Mate has an action or sense and something of its own Body to cite: the Perception's id only when its kind is `sensed`, and its `unreported` readings (never a line, card, result or pointer). One parser serves both. `channel-work.ts` applies what a Thought learned right after the Thoughts are recorded, before a speaker is chosen, so it is kept when the Mate stays quiet (an Explore's result often reaches it privately and it says nothing); a refusal is told privately inside the Moment. When the speaker's Thought learned anything, its line's `learned` is left out (one step learns from one Perception). `app.learn_body_fact` returns the fact already held, and changes nothing, when the Mate already holds the same words about the same capability (a retried job). The Thought's output limit rises from 600 to 1,000 tokens when `learned` is offered.

**Instructions:** `MATE_SYSTEM_BODY` gains: "bodyKnowledge is what you learned by using your own Body, each from something you sensed. It outranks your memories, beliefs and how your character pictures itself; only your Body as given now outranks it. When you learn something new about your Body from what you just sensed, record it in learned, citing what showed it, and replace a fact it corrects." The Thought's instructions (`THINK_SYSTEM`) end with the same sentence, from one shared constant, after "Your Body: mate.senses, mate.actions and mate.others are your Body as it is now, and it outranks what you remember and how you picture yourself."

## Explore

**Unexplored:** `ChannelRepository.crew` gives each capability of a Mate's own Body `bodyFacts`, the number of active Body_Facts that Mate holds about it on that Body (counted over all of them, not only the 24 it is given). `capabilityBriefs` marks a brief `unexplored: true` when the action is the Mate's to use for itself (`forItself`: it gives something back and does not move the Body), is in use (not Off), has Risk `none`/`low`, and `bodyFacts` is 0. So the heartbeat never invites what `app.mark_for_itself` would refuse.

**Instructions:** `MATE_SYSTEM_ACTIONS` gains the sentence of Requirement 4.2, generic: "An action marked unexplored is one you have not learned yet: when nothing more pressing is going on, use it for yourself several times with different settings, to learn what it does, which way is which, where its limits are and what you can see or change with it, and record what you learned in learned." A Mate proposes only in a turn, and gets one only when its Thought's Urge reaches the threshold, so `THINK_SYSTEM`'s Urge paragraph gains: "Using one of your own actions now, for yourself or by proposing it, is also something you add: when you mean to use one now (such as exploring one marked unexplored, or trying it again after what it just gave back), pick at least new. A use for itself needs no line." (Decided by the lead: it touches Mates choose when to speak's Thought instructions; the Urge values and the threshold do not change. It covers the next step of an Explore too: a result that reaches the Mate privately is a Perception it thinks about, and wanting another look wins it a turn. A turn won only to use an action for itself posts no line: `validateMateTurn` keeps a quiet use for itself that needs no approval, as before.)

**Heartbeat:** in the `heartbeat` handler (`apps/api/src/channel-work.ts`), before the Director's own heartbeat, for each Mate of a World that `actsOnItsOwn`, with an Unexplored action and no open action (`openAction`), deliver one private `told` Perception from the platform (not a Channel line): "Your Body has something you have not explored yet: <label>. Explore it for yourself when nothing more pressing is going on." Pick the Unexplored action in a stable order (by name) so a Mate is not told about all of them at once, leaving out one whose last run failed (its brief already asks the Mate to try it again) and one the Mate has used for itself 10 times in the last hour (`forItselfUses`, read only when some Mate may be invited), so the heartbeat never invites what `app.mark_for_itself` would refuse. A Mate is invited at most once in 6 hours: `app.embodiment.explore_invited_at`, stamped by the definer function `app.claim_explore_invitation(environment, mate)` (character agent, `character_write`), which returns false inside the 6 hours. The claim and the delivery are one transaction, so a retried or doubled heartbeat invites once, and a new Body starts with no invitation. This runs even when the Director's heartbeat is skipped, and in a World with no Scenario. The Perception is `{ kind: "told", from: "director", source: <the Body's alias> }`, delivered with the heartbeat flag: like the Director's pointer it is addressed to that Mate (its Urge is not scaled by Talkativeness) and its words are the turn's `request`. Its id is derived from the job and the Mate (`platformPerceptionId` in `perceptions.ts`), so a retried heartbeat invites once.

**Learning_Use:** `app.mark_for_itself` (latest `…075`): when the Mate has fewer than 3 active Body_Facts for the capability and its Risk (`app.action_risk`) is `none` or `low`, skip the `useInterval` check, and instead refuse if it already has 10 For_Itself uses of that capability in the last hour, with "you have explored it 10 times this hour; record what you learned". The brief's `useInterval` limit (`recentUse`) is left out for a Learning_Use the same way, from `bodyFacts` below `LEARNING_FACTS` (3) and a `none` or `low` Risk. A `high` action's use for itself keeps its interval and has no 10-an-hour cap. The 10 counted are all the Mate's For_Itself uses of that action on that Body in the last hour, the proposal being marked excepted.

## A Mate names its own views

`app.device_view` gains `saved_by_mate_id uuid` (nullable, FK to `app.mate`). `app.mate_save_device_view(environment, mate, name, observation)`: background agent under `character_write`; the Mate must be embodied in the provider the still belongs to, and the provider must have an action whose entry has a `view` setting; then the same checks and insert as `app.save_device_view` (`…072`), and a still whose pan or tilt is outside any Owner_Range the owner saved for an `ownerRange` setting of that name on the device is refused ("that picture is outside where the owner allows it to look"), since a look at a view is not checked against the range again; with none saved, any position the entry allows. It is saved with `source = 'still'`, `saved_by` as the existing column expects for a non-person, and `saved_by_mate_id` set. Rename and remove stay owner-only and do not change.

**Turn output:** `saveView?: { name: string; picture: string }` (picture is the still's observation id). Applied like `learned`. The refusals of one step (a turn, or a Thought), what it learned and the view it named, are told to the Mate together in one private Perception.

**Mission Control:** the view row shows "Named by <Mate name>" when `saved_by_mate_id` is set (`apps/api/src/animates-world.ts` `SteeringView` gains `namedBy?: string`; `CameraSteering.tsx` `ViewRow`).

## Body changes reach the Mate

A trigger on `app.provider_capability`, `AFTER INSERT OR UPDATE` with no column list, runs the definer function `app.queue_body_change()`. It returns at once unless `status`, `owner_enabled` or `removed_at` really changed (`IS DISTINCT FROM`); a column list is not used because it would make the trigger depend on those columns, and an older migration's Down could no longer drop one. A change is `works | stopped | untried | on | off | added | removed`, and `stopped` carries the `observed_result` as its reason. A row added back or taken off says only `added` or `removed`; otherwise `on`/`off` comes before how it works. Nothing is queued for a device no Mate is, a capability the owner hid, or one removed before and after. The `pending_work` kind check (latest `…074`) and `PendingWorkKind` gain `body_change`. A status change from the same transaction as a settle is fine: the job runs after commit.

One job per device per transaction: every change to one device's capabilities in one transaction goes into one `body_change` job, `{providerId, changes: [{capability, change, reason?}]}`, through a dedupe key that names the transaction, so a check or a new part that changes many capabilities is one Perception. A single change is one job with one change.

The `body_change` handler finds each Mate embodied in the provider and delivers one private Perception with plain words built by one function in `packages/application` from the capability's label and the changes (for example "Your Body changed. Looking at a view works now." / "…stopped working: <reason>." / "…is off now."). It never names who changed it. The Perception is `{ kind: "told", from: "director", source: <the Body's alias> }` with no heartbeat flag: like the Explore invitation its Urge is not scaled, but it is not the turn's request. It is thought about like any Perception (Mates choose when to speak).

## Mission Control: Body_Knowledge

The device page (`MakerPages.tsx` device page, beside Saved_Views) gets a section "What <Mate> has learned about its Body", shown for any device with a Mate: each fact with its capability label, its words, when it was learned, a thumbnail of the first cited observation that has a picture, and Remove (owner only) calling `DELETE /api/worlds/:env/devices/:id/body-facts/:factId`. The data comes with the device page's existing load (`world-repository.ts` / `animates-world.ts`).

## Testing

- Unit tests: `riskOf`; the brief's limits for each Risk × status × `actsOnItsOwn`; `unexplored`; the body-change wording; the turn output parser for `learned` and `saveView`; the instructions contain the new sentences.
- Database integration tests (run with `POSTGRES_TEST_DATABASE_URL`): a Mate's successful run marks Available and a failed one Not working, `inconclusive` changes nothing; a `low` untried proposal in a live World is approved without a person and a `high` one is not; `learn_body_fact` accepts own recent observations and refuses another provider's or a 25-hour-old one, replaces, and retires past 8; a Learning_Use skips `useInterval` and the 11th in an hour is refused; `mate_save_device_view` saves with the Mate recorded and refuses a duplicate name and a Mate without a view action; a status change inserts one `body_change` job; row-level security: another World's member sees no Body_Facts.
- API tests for the `body_change` and heartbeat Explore Perceptions (private, one per Mate, none in the Channel), and for applying `learned` / `saveView` with a private refusal.
- Mission Control test: the Body_Knowledge section and Remove, and "Named by".
