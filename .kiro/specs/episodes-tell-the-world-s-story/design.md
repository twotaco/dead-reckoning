# Design Document

## Overview

The episode pipeline keeps its shape: load the day, assemble material, plan, voice, render, store a draft. This story changes three stages and adds one beside them:

1. **Load and assemble.** `loadDay` reads the Channel, Thoughts, actions, World_Facts, Memories, Beliefs and the World's configuration, as well as the Observations it reads today. `assembleDay` turns those rows into Day_Material grouped by Moment. It stays a pure function, so the Episode_Eval can feed it rows from an in-memory World.
2. **Plan.** Two model calls in place of one. A story call settles the Day_Story, and a script call writes the shots from it. Each answer is checked in code and asked for once more, with the problems, when it fails or cannot be read.
3. **Voice and render.** Speakers are the World's Mates, each in its Mate_Voice. A Thought is captioned as a thought, and a member's words appear as text with no voice.
4. **History (new).** The running summary keeps every version, and each Belief keeps when it formed and changed. Both are stored beside what the Mates use and never given to them.

Nothing the Mates or the Director are given changes. The Channel worker gains one call, `stampBeliefs`, at each place it saves a Mate's continuity. It adds fields that no Mate input reads, and a test proves the inputs are unchanged (Requirement 9.4).

## What exists today, and what changes

| Piece | Today | After |
|---|---|---|
| `packages/postgres/src/episode-repository.ts` `loadDay` | Observations, media, `character_turn`, Mate names, last 3 episodes | Adds Channel_Lines, Thoughts, actions, World_Facts, Memories and Beliefs of the day, the Crew's profiles and voices, members' names, the World's description and Scenario, the Summary_Version at the start of the day, and earlier episodes' Open_Questions and covers. Drops `character_turn`. |
| `packages/episodes/src/assemble.ts` | Flat items from Observations and old turns | `assembleDay(DayRecords, { dayNumber, fetchMedia, budget? })`: Day_Material grouped by Moment, with exclusions and a budget that keeps Moments before Memories and Beliefs. Also exports `withinBudget`, `shownMaterial`, `readingsOf` and `DAY_MATERIAL_BUDGET` |
| `packages/application/src/short-ids.ts` | Prefixes `m b l r p f` | Adds the `ShortIdPrefix` union with `c t a y e k`, and `ShortIds` is exported from the package. The Channel's keys are unchanged |
| `packages/episodes/src/plan.ts` | One call, a hard-coded premise and two characters, and no retry on unreadable JSON | Story call and script call, World-driven instructions, schemas built per World, a retry on every failure |
| `packages/episodes/src/validate.ts` | Visuals, beat order, words ≤ 24, 20 to 60 s | Adds the Requirement 7 checks |
| `packages/episodes/src/types.ts` | `SPEAKERS = moulder, scullery, none` | Day_Material, Moment, Day_Story, Episode_Plan, Shot, and the stored plan's `StoredShot` and `StoredEpisodePlan`. Speakers are the Crew's keys, and a shot has a `kind` |
| `packages/episodes/src/voice.ts` | `VOICES` map of two names | `speechVoiceFor` from `@dead-reckoning/application` |
| `packages/episodes/src/render.ts` | Name from the speaker key, one caption style | Name from the Crew, a Thought style, member text with no voice, and the World's name as the series |
| `packages/episodes/src/daily-job.ts` | `EXPERIENCE_SERIES` map | The World's name. A plan that failed twice ends the episode `failed` with its problems as the reason |
| `packages/episodes/src/cli/daily.ts` | The daily task | Also `--plan-only --out DIR` (reads the day read-only and plans it) and `--render-only DIR` (renders such a folder's plan to an MP4 on the machine: captures read from the evidence bucket, Polly and ffmpeg, nothing stored or posted) |
| `apps/mission-control/src/Episodes.tsx` | Title and summary | Adds the Day_Story throughline and the Open_Questions, for reviewers |
| Migration `1762100000092_episodes_tell_the_world_s_story.sql` | — | Thoughts readable under `episode_write`, plus `app.world_summary_version` and its triggers |
| `packages/application/src/memory.ts` | — | `stampBeliefs` |
| `apps/api/scripts/episode-eval.ts` | — | The Episode_Eval |

## Loading the day

Everything runs as the World's character agent with operation `episode_write`, in one read transaction per query group, as `loadDay` does today. The local day is the same `[local midnight, next local midnight)` range, and `DayRecords` gives it as `day: { localDate, from, to }`.

| Rows | Source | Notes |
|---|---|---|
| World | `app.environment` | name, description, `director->>'scenario'`, time zone |
| Crew | `app.mate` | every Mate of the World, a paused one too: id, `display_name`, `profile` as stored (identity, traits, voice, background, sample lines, `speechVoice`), and its live Body. The Body is its capabilities that are neither hidden nor removed, with reads and queries only when turned on, each with its registry summary, read with the same registry lookup `ChannelRepository.crew` uses. The rest of that query is not needed |
| Members | `app.member_profile` | the name each member uses in the World |
| Channel_Lines | `app.channel_message` | in range: sender kind, Mate id or member id, label, body, `media_ids`, `observation_ids`, `request->>'picture'` |
| Thoughts | `app.mate_thought` | in range: Mate, `perception_id`, `perception_kind`, `moment_id`, `thought`, `importance`, `spoke`, `channel_message_id`, `cited_ids` |
| Actions | `app.action_record` | created in range: Mate, `requested_by`, the device and capability, `purpose` (what it asked for), `channel_message_id` (the line that proposed it), `asked_in_message_id`, `approval_status`, `command_status`, `outcome`, `outcome_reason`, `blocked_reason`, `result_observation_id` |
| Observations and media | as today | with today's filters: hidden or turned-off capabilities and `NOT_HEARD_SQL` |
| Excluded observation ids | `app.observation` | failing either filter, and either in range or referred to by the day's Thoughts (`perception_id`, `cited_ids`), lines (`observation_ids`), actions (`result_observation_id`), Memories, Beliefs or World_Facts (their sources), or by the earlier lines below, so their Moments can be dropped. Only the ids are read, as a `UNION` of a read by time and a read by id, so each uses its index |
| Excluded line ids | `app.channel_message` | lines of earlier days that the day's records refer to (a Thought's Perception or citation, an action's lines, a Memory's, Belief's or fact's sources) and that rest on an excluded observation: the line cites one, or a Thought that became the line was about or cited one. The Thoughts are read with one join on `channel_message_id = ANY(…)`, scoped to the World. Only the ids are given |
| Cited Memories | `app.mate.continuity` | Memories the day's Thoughts cite that are not among the Memories above (older, or retired), with the Observation and line ids their sources cite, so a Thought resting on something heard or hidden through a Memory can be judged. Never given to the Episode_Writer |
| World_Facts | `app.world_fact` | those holding at the end of the day (established before it ended and not retired by then), and those established during the day. `since` is `established_at`, `before` is the statement of the fact it replaced, and the Observation and line ids its `sources` cite are kept |
| Memories | `app.mate.continuity` | active memories with `createdAt` in the day, plus up to 5 per Mate by importance, the newest first on a tie, created before the day ended, that bear on the day (a source cites one of the day's Observations or lines) |
| Beliefs | `app.mate.continuity` | active beliefs, except one formed after the day, with `formedAt`, `changedAt` and `earlier` where present. A Belief changed today when `changedAt` or `formedAt` falls in the day |
| Summary at start | `app.world_summary_version` | the latest version saved before local midnight, else `app.world_summary` |
| Earlier episodes | `app.episode` | last 3 drafts or approved: title, summary, `plan->'openQuestions'`, and the cover capture's stored media id, `object_key` and day number |

Thoughts need the new policy (migration below). The other tables already allow a read in scope under any operation.

The two Observation filters are one SQL fragment, `OBSERVATION_SHOWN_SQL`, used for the day's Observations and for the excluded ids, so the two can never drift apart. The filters themselves are unchanged.

## Day_Material

```ts
type DayMaterial = {
  world: { name: string; description: string; scenario: string; timeZone: string; localDate: string; dayNumber: number };
  crew: { key: string; mateId: string; name: string; profile: CrewProfile; body: string; voice: string }[];
  members: { key: string; memberId: string; name: string }[];
  summaryAtStart: string;
  previousEpisodes: { dayNumber: number; title: string; summary: string; openQuestions: string[]; cover?: Capture }[];
  facts: { key: string; storedId: string; text: string; since: string; before?: string; changedToday: boolean; holds: boolean; retiredAt?: string }[];
  beliefs: { key: string; storedId: string; mateKey: string; summary: string; disposition: string; changedToday: boolean; before?: string }[];
  memories: { key: string; storedId: string; mateKey: string; account: string; take: string; keptToday: boolean }[];
  moments: Moment[];
  leftOut: { moments: number; memories: number; beliefs: number; trimmed: string[]; reason: string } | null;
};
type CrewProfile = { identity: string; traits: string[]; voice: string; background: string; sampleLines: string[] };
type Capture = {
  key: string; kind: "still" | "clip" | "reading";
  storedId: string;                         // the media object's id for a still or clip, the Observation's for a reading
  observationId: string; at: string; localTime: string; source: string; text: string;
  mediaPath?: string; reading?: { label: string; value: string; unit?: string };
};
type Moment = {
  key: string; startedAt: string; localTime: string;
  began: { kind: "sensed" | "told" | "result"; captureKeys: string[]; lineKey?: string };
  captures: Capture[];
  thoughts: { key: string; storedId: string; mateKey: string; text: string; spoke: boolean; importance: number; lineKey?: string }[];
  lines: { key: string; storedId: string; by: { kind: "mate" | "member" | "director" | "card"; key?: string; label: string };
           text: string; pictureNote?: string; captureKeys: string[] }[];
  actions: { key: string; storedId: string; mateKey?: string; asked: string; lineKey?: string; outcome: string; reason?: string;
             resultCaptureKeys: string[] }[];
};
```

Where the fields come from:

- **Crew.** `body` is the Body as one line of text, `"<alias>. Senses: …. Does: …."`, and is empty when the Mate has none. `voice` is `speechVoiceFor(profile.speechVoice, speechVoicesFor("generative"))`. `CrewProfile` maps `identitySummary`, `personalityTraits`, `voice`, `background` and `sampleLines`. A profile with no `background` gets its `lens`, `recurringConcerns` and `establishedFacts` joined instead, as the Mate page folds them.
- **Facts.** A fact that began during the day and was retired or replaced before it ended has `holds: false` and its `retiredAt`, so the writer never takes a replaced statement as current.
- **Members.** A member who wrote but has no name in the World is named by the line's label.
- **Memories.** `take` is empty when the Memory has none.
- **Actions.** `mateKey` is absent for an action the owner asked for directly. `asked` is `purpose`. `outcome` is the stored outcome, or else the approval status, or `no outcome yet` when approved. `reason` is `outcome_reason`, or else `blocked_reason`.
- **Lines.** A member's line that only showed a picture reads `<name> showed a picture`, as the Mates were told it. A line's `captureKeys` are the pictures it showed and the captures of the Observations it cites. `pictureNote` is given only to a line that is not a member's and whose pictures include a still or clip of the day.

**Keys.** The model sees short keys, made with `short-ids.ts` as the Channel does: `m` a Mate, `y` a member, `c` a capture, `t` a Thought, `l` a line, `a` an action, `f` a fact, `b` a Belief, `e` a Memory and `k` a Moment, numbered without padding (`c3`, `t12`). Each prefix is numbered on its own, so the Channel's keys are unchanged. They are shorter than uuids, and they leave no stored id for the model to copy. Every item keeps its stored id beside its key. The saved plan holds both (Requirement 6.5). Keys are given in a fixed order before the budget leaves anything out, so the same rows always give the same keys and trimming never renumbers them.

**Grouping into Moments** (Requirement 1.3):

- A Thought belongs to its `moment_id`. A Moment begins with the Perception of its earliest Thought. A `perception_id` is matched to an Observation first, whose captures join the Moment, then to a Channel_Line, otherwise to nothing. A `told` Perception is a line. A `sensed` one is usually an Observation. A `result` is an Observation, or a line for a Director's refusal. A Perception the platform gives a Mate privately matches nothing.
- A Moment's `startedAt` is when its Perception arrived, when that is known, otherwise its first Thought's time. So a card posted for a reading before the first Thought about it joins that Moment.
- A Mate line belongs to the Moment of the Thought whose `channel_message_id` is that line.
- Any other line that began a Moment belongs to it: a member's line, a Director's refusal, or any line no Thought became.
- A line no Thought places joins the latest kept Moment that started before it, or starts its own.
- An action joins the Moment of the line that proposed it. Its result Observation's captures join that action. An action whose proposing line is not in the day has a Moment of its own, which begins with `result`.
- A lone capture, one that no Thought, line or action took, joins the Moment it falls inside: one whose start and last Thought, line or action span its time. Failing that, it joins the nearest Moment that began up to 10 minutes before it with something from the same device, or a Thought or line of the Mate whose Body that device is. It is then part of that Moment for the script's scope and the picture check. Otherwise it forms a Moment of its own, one for each Observation, so the writer can still use a reading card.

**Exclusions** (Requirements 1.4, 1.5):

- A Moment is dropped whole, with its captures, Thoughts, lines and actions, when any of its Thoughts is about or cites an excluded observation id, a line that was dropped, or a Memory (of the day's or only cited) whose sources cite either. So is a Moment that holds a line citing an excluded observation id, and a Moment holding an action whose result is an excluded observation. Lines of earlier days among the excluded line ids count as dropped lines. This repeats until nothing more is dropped, so a Moment told from a dropped one goes too.
- The captures of a dropped Moment go with it: those it began with, its lines' and its actions' results. They never come back as Moments of their own. A capture that a kept Moment also holds stays there.
- An action whose result is an excluded observation is dropped, with its Moment.
- A line that cites an excluded observation id is dropped, and so is an action whose proposing line was dropped.
- A World_Fact, Memory or Belief whose sources cite an excluded observation id, or a line that was dropped, is left out.
- A member's line keeps its words and loses its `media_ids`.
- Assembly writes nothing and changes nothing it is given. Media is fetched only after the budget, for the captures kept and the earlier episodes' covers.

**Budget** (Requirement 1.6). The Day_Material sent to the model is capped at 100,000 characters of JSON (`DAY_MATERIAL_BUDGET`). Past the cap, Moments come first: they are ranked and kept whole, in this order:

1. having an action;
2. having a still or clip;
3. the highest Thought `importance`;
4. the most lines.

The size is the JSON the model is sent: the Day_Material without media paths or stored ids, with the `leftOut` note counted at its longest. The day's fixed parts (the World, Crew, members, facts, earlier episodes and the summary) are counted first. Only if they alone are over the cap are they trimmed: first the summary, then the oldest earlier episodes, then the facts that no longer hold, each named in `leftOut.trimmed`. Then assembly keeps Moments from the top of the ranking, the earlier first on a tie, until the next would not fit. Only then do Memories and Beliefs fill the room left, each while it fits: first those that belong with a kept Moment (one that a kept Moment's Thoughts cite, or whose sources cite a line or capture the Moment holds), then those kept or changed that day, then the newest: a Memory by when it was kept, a Belief by when it changed or formed, and a Belief with neither by its place in the continuity, below any with a time. Ties go by kind, then key. A Memory or Belief never pushes out a Moment. Assembly keeps everything in its order and sets `leftOut` with how many Moments, Memories and Beliefs it left out. When not one Moment fits, the day is skipped with that reason, never sent empty.

The recorded story day of the Episode_Eval is about 86,000 characters with all 17 of its Moments, which the earlier 60,000 cap cut to 7.

**Too little to show.** The existing rule stands (21.7): with fewer than 2 still, clip or reading captures, the day is skipped.

## The Episode_Writer

### Instructions

The instructions are generic. They name no World or character, and everything specific to a World arrives as data: `world`, `crew` and `members`. The key passages:

- **What it is.** "You make the daily episode of a World of devices with characters: a 20 to 60 second vertical video of what really happened there today, told in its characters' own words."
- **How to tell it.** "Read `world.description` and `world.scenario`. They say what this World is for and how its days feel. When they ask for a story, tell today as the next chapter of that story, in their tone. When they ask for a place to be watched or reported on, make it a plain, warm account of what happened and what matters, with no mystery or stakes. Otherwise do as they ask. Never give the day conflict, mystery or stakes that the material doesn't show." (Requirement 2.3 to 2.5)
- **What makes it worth watching.** "The story is already in the material. Find what someone wanted or asked for, where they disagreed, where a thought someone kept to themself differs from what they said, what someone misread and whether anyone set them straight, what an action found, and what changed. Choose, order and set real moments side by side. Never invent an event, visitor, reading, action, outcome, conversation, motive or feeling." (Requirement 3.2, 3.6)
- **People.** "Refer to a member only by the name the World uses for them. Never guess anyone's gender: when a pronoun is needed for a member, use they." Both calls get it, with the rest of the instructions.
- **Familiar things.** "What earlier episodes, facts and beliefs show has happened before is familiar. Treat it as a return, not a first meeting." (Requirement 3.5)
- **Stored ids.** The writer is sent no stored id: id fields are dropped by name, and any uuid left in free text is replaced with `[id]` in one pass over the JSON.
- **Grounding.** The section of the Channel's `HONESTY` passage that says pictures carry the speaker's interpretation applies here too: a `pictureNote` is what the speaker said the picture shows, not a record of it.

### Call 1: story

Input: the Day_Material without media paths, and the earlier episodes.

Output schema:

```json
{ "throughline": "string | ''", "noThroughline": "boolean",
  "moments": [{ "momentKey": "…", "why": "…", "cites": ["…"] }],
  "centre": ["m1"], "changed": [{ "text": "…", "cites": ["…"] }],
  "open": [{ "text": "…", "cites": ["…"] }], "tone": "story | account | other" }
```

`moments` holds at most 3 items. When the day has any capture, at least one chosen Moment must hold one, since every shot shows a capture of the chosen Moments; a story that chooses only Moments with nothing to show is asked again. The `momentKey` and `centre` enums are built from this day's keys, so the model can only pick keys that exist. `tone` is the writer's own reading of the configuration, recorded for the owner. No code branches on it (Requirement 2.4).

### Call 2: script

Input: the Day_Story, the chosen Moments in full, the rest as one-line digests, the Crew and the earlier episodes.

Output schema per shot:

```json
{ "part": "hook | title | previously | moment | settled | action | close | end_card",
  "captureKey": "c03 | ''", "speaker": "m1 | y2 | ''",
  "kind": "said | thought | member_text | none", "line": "…", "sources": ["l07", "t12"], "seconds": 3.2 }
```

The plan around the shots adds `title`, `summary`, `openQuestions` (each with `cites`), `postCaption` and `hashtags`. The `speaker`, `captureKey` and `sources` enums are built per World and day from the keys. `member_text` is allowed only for member keys, and `said` and `thought` only for Mate keys.

The script may use only what it was shown in full. Its `captureKey` enum holds the captures of the Moments the Day_Story chose, plus earlier episodes' covers for "previously". Its `sources` enum holds those Moments' lines and Thoughts, plus the day's Memories and Beliefs. The other Moments come only as one-line digests, for context. The settled and close shots may also show and cite what the Day_Story's `changed` and `open` items cite: a cited line or Thought, a cited capture, and the captures of the Moments those come from. The script is given those as `forTheClose`, and the schema's enums offer them, while the checks hold every other part to the chosen Moments. A Day_Story with no throughline chooses no Moments, and then the whole day is given in full and open to the script. The checks reject a shot that shows or cites anything outside that scope.

The series name and day number on the title card come from the World. The model never writes them.

### Retries

Each call is retried once on any failure: a model error, JSON that cannot be parsed (an answer wrapped in a Markdown code fence is read), or problems found by the checks. The retry carries the earlier answer and the problems, and after a throttle it waits 5 seconds first. Each call may take at most 170 seconds, so the four calls of the worst case take under 12 minutes; the episode task has no time limit. When the second answer fails too, the episode ends `failed` with the problems as the reason (Requirement 7.2). Parsing moves inside the retry loop, which fixes the 24 and 25 November failures.

### Model

The model is set by the episode task's `EPISODE_MODEL_ID`, which replaces its `BEDROCK_MODEL_ID`. The episode CLI reads `EPISODE_MODEL_ID`, with today's model as its default until task 8.2 sets it in the deploy. The Episode_Eval chooses it (Requirement 8.5). Candidates:

- Kimi K3 on Bedrock, the model today;
- Claude on Bedrock, for which one call a day per World is nothing against the shared limit;
- Gemini on Vertex AI, through `VertexChannelClient`.

The eval can try every candidate, because it runs in `apps/api`, where both clients live. If a Gemini model wins, `VertexChannelClient` and `googleTokens` move to `packages/application`, so the episode task can use them. The task role `animates-episodes-task` then joins the Google Workload Identity binding that the web task role has. That task is written to happen only if the eval picks Gemini.

## The checks (Requirement 7)

`validateEpisodePlan(plan, material, story)` returns a list of problems:

- **Parts.** They come in Episode_Shape order. A `title` or `end_card` has no capture, and every other part shows a still, clip or reading from the Day_Material, or an earlier episode's cover for `previously`.
- **Scope.** A shot shows a capture of a Moment the Day_Story chose (or an earlier cover for `previously`), and cites only those Moments' lines and Thoughts, besides Memories and Beliefs. A settled or close shot may also use what the story's `changed` and `open` items cite. With no Moment chosen, the whole day is open.
- **Messages.** Each problem names the shot and part, says what is wrong with it, and says how to fix it, since the retry hands it to the model as is.
- **Speaker.**
  - `said` and `thought`: the speaker is a Crew key, and every source is a Line_Source of that same Mate: its own line or Thought of the day, a Memory kept that day, or a Belief formed or changed that day.
  - A Thought is always shown as a thought: a shot that cites a Thought, said or unsaid, must be `thought`. A `said` line cites the line the Thought became.
  - `member_text`: the speaker is a member key, with exactly one source, that member's line, and no voice. Its text is that line's own words, whole or a contiguous part with whitespace and punctuation trimmed at the ends, never reworded.
  - `none`: no line, no speaker and no sources.
- **Nothing added** (Requirements 4.2, 3.6). Every number in a `said` or `thought` line, in digits or in words (zero to a hundred, such as "sixty-one"), appears in its sources, and the line shares at least one content word, not a stopword, with them. The check is loose on purpose, so rewording passes.
- **No clock times.** A `said` or `thought` line never says a clock time such as 06:40: the shot's stamp shows the time.
- **No labels** (Requirement 4.7). A line that starts with, or holds in brackets, a label such as opinion, fiction, satire, parody or "just a story" is rejected.
- **Picture match** (Requirement 4.6). When a `said` or `thought` source is a line with a still or clip, or a Thought whose Moment began with one, and the shot shows a still or clip, it must be one of those. And every captured shot with a line shows a capture of its sources' Moments when those Moments hold any: a line about the deer is never shown over the battery's reading card. Sources in a Moment with no capture, and Memories and Beliefs, leave the capture open within the chosen Moments. This is the simplest rule that blocks that case.
- **Cards.** Exactly one title card and one end card, at most one hook, and the end card last.
- **Length.** A line has at most 24 words and two sentences. The instructions ask for 4 to 14.
- **Citations.** The Day_Story's throughline (unless `noThroughline`), each moment, each `changed` and `open` item, and each Open_Question cite at least one key in the Day_Material.
- **Duration.** Estimated seconds total 20 to 60. The voice length still sets the final length, as today.

The checks are pure, with the same rules for every World (Requirement 7.3), and are tested with a plan that passes and one that fails each.

## Voice and render

- **Voice.** `voice = speechVoiceFor(profile.speechVoice, speechVoicesFor("generative"))` from `packages/application/src/speech.ts`. A Mate with no voice, or a voice that lacks the generative engine, gets `DEFAULT_SPEECH_VOICE`. That is the only voice named in code (Requirements 2.2, 5.2).
- **Name.** The Mate's name comes from the Crew, upper-cased, in the accent colour, 60 pt on a dark backing so it reads over any picture.
- **Safe area.** The name and caption end above 80% of the height, anchored there and growing upward. A caption that would need more than four lines steps its font down from 72 to 64, 56 and then 50 pt.
- **Thought.** The label reads `NAME · THINKING` in grey (`0xB8BEC6`), and the caption box is drawn at half opacity. It is voiced in the Mate's own voice, as a thought would be in a voice-over.
- **Member text.** The label is the member's name in white. The text is the caption with no audio. The shot lasts `1.2 + words / 3` seconds, between 2 and 5.
- **Series.** `material.world.name` appears on the title and end cards. `EXPERIENCE_SERIES` is deleted.
- **Previously.** The cover capture is fetched by its `object_key` like any other media, and the stamp shows `PREVIOUSLY · DAY N`, as today.

Nothing else in the look changes.

## Stored plan

`app.episode.plan` and `plan.json` hold:

- the Day_Story;
- the shots, each with its key and stored id for every capture and source: `shots[i].captureId` is the media object's id for a still or clip and the Observation's id for a reading, and `shots[i].sourceIds` holds the sources' stored ids (`StoredShot` and `StoredEpisodePlan` in `types.ts`);
- `openQuestions` with their cites;
- `leftOut`;
- the writer's model id.

The first shot whose `captureId` is a still or clip that is still available is the episode's cover. `loadDay` finds it that way. A plan stored before this story has no `captureId`, so its episode has no cover. `openQuestions` are read back as strings, or from the `text` of each. `Episodes.tsx` shows reviewers the throughline (or "No story today") and the Open_Questions under the summary (Requirement 3.8). The Instagram caption still comes from `post_text`.

## History (Requirement 9)

### Summary_Versions (migration)

```sql
CREATE TABLE app.world_summary_version (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  organization_id uuid NOT NULL, environment_id uuid NOT NULL,
  summary text NOT NULL, through_sequence bigint NOT NULL, thoughts_through timestamptz,
  saved_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  FOREIGN KEY (organization_id, environment_id) REFERENCES app.environment (organization_id, id));
CREATE INDEX world_summary_version_at_idx ON app.world_summary_version (organization_id, environment_id, saved_at DESC);
```

- **Who writes.** A `SECURITY DEFINER` trigger function on `app.world_summary` appends the new row: `AFTER INSERT` always, and `AFTER UPDATE` only `WHEN` the summary or `through_sequence` changed, so an update that only moves `thoughts_through` adds no version. The runtime role gets `SELECT` only: no insert, update or delete. The read policy is the summary's: environment scope. As with `app.pending_work`, the function inserts as the migration owner, which must bypass row security, since the table forces it and has no insert policy.
- **Clearing.** An `AFTER DELETE` trigger on `app.world_summary` deletes that World's versions, so clearing the summary clears its history (Requirement 9.6).
- **Isolation.** The table joins `world-isolation-manifest.ts`.
- **No backfill.** History begins at the migration.
- **Size.** About one row per wrap-up, each at most 4,000 characters: a few megabytes a month for a busy World.

### Belief_History (code)

`stampBeliefs(previous, next, at)` in `packages/application/src/memory.ts` is pure:

- For each belief in `next`, it finds the same id in `previous`.
- **New:** `formedAt = changedAt = at`.
- **Same wording and disposition:** it copies `formedAt`, `changedAt` and `earlier` from `previous`.
- **Changed:** `changedAt = at`, and `earlier = [{ summary, disposition, until: at }, ...previous.earlier].slice(0, 5)`. `formedAt` is copied, so it stays absent for a belief that predates the story (Requirement 9.3).

It is called at the two places a Mate's continuity is saved in `apps/api/src/channel-work.ts`: after Consolidation (`continuityForSave(stampBeliefs(mate.continuity, applied.continuity, at), at)`) and after reflection (`stampBeliefs(mate.continuity, continuity, at)`). Resetting a Mate's continuity clears its beliefs and their history together.

### No Mate is given it (Requirement 9.4)

Every Mate input maps beliefs field by field: `recalled.beliefs.map(({ summary, disposition, … }))` for Thoughts and lines, the reflection's `{ id, summary, disposition }`, and `consolidationView`. The Director is given no beliefs. A test builds each of these inputs from a continuity with and without the new fields and asserts the JSON is identical. A second test does the same for the summary, which is read from `app.world_summary` and never from versions.

## Migration `1762100000092_episodes_tell_the_world_s_story.sql`

1. `CREATE POLICY mate_thought_select_episode ON app.mate_thought FOR SELECT TO dead_reckoning_runtime USING (app.current_principal_type() = 'background_agent' AND app.principal_has_environment_scope(organization_id, environment_id) AND app.operation_is('episode_write'));` This is the same as the existing policy with only the operation changed (Requirement 1.8).
2. `app.world_summary_version`, its grants, RLS, read policy, the two append triggers (insert, and update when the summary or its position changed) and the delete trigger.
3. Indexes on `(organization_id, environment_id, created_at)` for `app.mate_thought`, `app.channel_message` and `app.action_record`, which the day's reads use (checked with `EXPLAIN` on 60,000 rows).
4. Down: drop all of the above.

The migration grants no write to the runtime role and weakens no policy. The migration test checks that the old policy is unchanged, and that a member principal still reads no Thoughts.

## The Episode_Eval (Requirement 8)

`npm run episode:eval` runs `apps/api/scripts/episode-eval.ts`.

- **Record** (`--record`). It plays `scenes/day-story-cottage.json` (a Story_World) and `scenes/day-calm-home.json` (a Watching_World) once through the scene-test machinery. It turns the in-memory World's rows into `DayRecords`, runs `assembleDay` and saves `apps/api/scripts/episodes/<scene>.day.json`. Pictures are the scene's fixture JPEGs, so no real person's words or pictures are included.
- **Run** (`--writer MODEL --judge MODEL --runs 3`). For each recorded day it makes plans without voice or render, applies `validateEpisodePlan` and asks the Judge. Reports and the Scorecard go to `~/.animates-evals/episodes/`.
- **Judge.** It scores 1 to 5 for: follows the day's story, fits the World, in character, grounded (quoting each line that adds what its sources don't hold) and easy to follow and worth watching for a newcomer (Requirement 8.3). The Judge gets the Day_Material and the plan, never the Day_Story alone.
- **Scorecard.** For each day it shows code-check pass rates, Judge averages, cost and time, for the before plans and for each writer model (Requirement 8.4).
- **Before.** The before plans were made once, in task 5.2, with the planner as it was. That planner was deleted in task 7.6, and the plans stand as the comparison.
- **Live day.** `node packages/episodes/dist/cli/daily.js --organization … --environment … [--date …] --plan-only --out DIR` reads a real day with an administrator's connection in one READ ONLY transaction (`loadDayReadOnly`, always rolled back; a role that does not bypass row security is refused), assembles and plans it, and writes `day.json`, `story.json`, `plan.json` and `calls.json` to `DIR`, storing and rendering nothing. `--render-only DIR` then renders that plan to an MP4 on the same machine. The owner runs both on the Mac, and the output stays local (Requirement 8.6).

The eval calls hosted models, so it is never part of `npm test`.

## Testing

| What | How |
|---|---|
| Grouping, exclusions and budget | `assemble.test.ts`: whole-Moment drops for heard and hidden captures, member pictures dropped and words kept, budget order and `leftOut`, nothing written |
| Checks | `validate.test.ts`: one passing and one failing plan for each rule in Requirement 7.1 |
| Retries | `plan.test.ts`: unparseable then valid gives a draft; invalid twice fails with reasons; a story-call failure is retried |
| No names in code | A test greps `packages/episodes/src` (excluding tests and fixtures) for the names in `workspaces/*.json` and finds none |
| Voices | Mate voice, the default for a missing or unsupported voice, member text unvoiced |
| Render | `episodes.test.ts` renders a fixture plan with a Thought and a member line, with ffmpeg where present, as today |
| History | `stampBeliefs` property test: `earlier` grows only on change, is at most 5 long and newest first; Mate inputs identical with and without (9.4); migration test for versions, triggers, clearing and RLS; isolation manifest |
| Database | `episode-repository` reads under `episode_write` with `POSTGRES_TEST_DATABASE_URL`: Thoughts visible, other Worlds not |

Existing tests that pin two speakers (17 references to the two names in `packages/episodes` tests) are rewritten to use fixture Crews.

## Docs

- `.kiro/steering/daily-episodes.md` is rewritten for any World, with the cottage as its example.
- `apps/docs/src/content/docs/channel-and-episodes.mdx` gets the same change once another session's open edit to it is committed.
- The Feed Management epic and the Instagram spec point here.
