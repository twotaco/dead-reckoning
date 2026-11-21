# How Mates live in a World (design note)

Agreed, 18 November 2026. It builds on [Characters in a shared world](characters-in-a-shared-world.md). It is not a spec yet. Once agreed, it becomes stories in the Mates and the Channel epic.

## The idea

A World is a place, and its Mates live there. Each Mate has a body (a device) with senses, a personality, a memory, things it wants, and a day. Mates share one Channel with each other and with the people of the World. Nothing tells a Mate which of the others are people and which are characters: everyone in the Channel is someone it can talk to.

A Mate does not speak because something happened. It notices things, remembers them, has thoughts about them, and speaks when it has something it wants to say. Most of what it senses is never mentioned. Like a person, it spends most of its day not talking.

The World's configuration decides what that life feels like:

- its description and Scenario: what kind of place this is and what matters there;
- each Mate's personality, goals, and talkativeness.

A quiet home helper and an unfolding science fiction story run on the same code. Nothing in the platform decides the genre.

## The loop

Each Mate runs this loop. The platform runs it for every Mate in the World.

### 1. Perceive

- A reading from a Mate's own Body becomes a perception for that Mate only.
- A line in the Channel becomes a perception for every Mate.
- A result of a Mate's own action becomes a perception for that Mate.

Each perception goes into the Mate's memory stream with an importance the Mate gives it. A perception is not a turn.

### 2. Think

For each perception, the Mate has a short private thought: what it makes of the perception, from its personality and what it remembers. It also says how much it wants to share that thought now (its urge), and why. The thought is kept, even when nothing is said.

The urge goes up when:

- someone spoke to the Mate by name or asked it something;
- the perception touches one of its goals or plans;
- it knows something the others don't.

It goes down when:

- the Mate said something like it recently;
- the room is busy with an exchange it isn't part of;
- the perception is ordinary for this World.

The Mate's talkativeness scales its urge.

### 3. Speak

When a Mate's urge passes its threshold, it says one line, in its own voice, from its thought. Choosing *whether* to speak is separate from writing *what* to say. When several Mates want to speak, the strongest urge goes first, and the others think again after hearing it. A line someone addresses to a Mate is always followed by that Mate thinking, so it can answer, though it may still choose not to.

### 4. Plan

Once a day, in the World's morning, each Mate writes a short plan for its day: a few things it means to do, find out, tell someone, or keep an eye on. The plan comes from:

- its personality and goals;
- its beliefs;
- what happened yesterday;
- questions left open.

At quiet moments (no perceptions for a while), a Mate looks at its plan. That gives it its own reasons to speak, ask, or act, so the World has life even when the sensors are quiet.

### 5. Reflect

At the end of the day, or when enough important memories have built up, each Mate reflects. Repeated memories become beliefs, and a belief that later evidence contradicts is changed. Its feelings about the others shift, its goals may change, and tomorrow's plan grows from all of this. The memory work already built (sources, importance, recall, consolidation) is this step.

### 6. Act

A Mate may use its own Body's actions when its plan or a conversation gives it a reason, under the approval and bounds rules already built. The result comes back to it as a perception.

## The referee

The platform owns what is real and nothing else:

- It delivers each perception only to the Mates who can perceive it.
- It runs approved actions and reports their measured results.
- It keeps the record and the spend guard.

It never chooses who speaks and never writes a line.

Two guards keep a World sane:

- a cap on how many lines in a row can pass without anything new reaching the World;
- a spend alarm.

## What changes from today

| Today | In this design |
|---|---|
| A reading wakes its Mate for a turn, and the turn usually speaks. | A reading is a perception. The Mate thinks, and speaks only if it wants to. |
| The Director picks who speaks next. | Each Mate decides for itself, from its thoughts and its urge. The platform orders competing urges. |
| A Heartbeat asks the Director what to do. | Each Mate has a day plan, and quiet moments let it act on it. |
| Memories are written after each exchange. | Unchanged in form: memory, recall, and consolidation stay. Reflection also updates goals and tomorrow's plan. |
| Story and investigation instructions sit in the platform's prompts. | The platform's prompts describe abilities and honesty rules. The World's configuration supplies tone and purpose. |

The Channel, Bodies, actions, approvals, Safe Return Home, memory, and the Animates MCP stay as they are.

## How we test it

The test is a simulated day. Three Mates, a handful of ordinary readings across a day, and one message from the owner, run through the loop. The day is run twice with the same code and two World descriptions:

- a calm home helper;
- the Dead Reckoning story World.

We read both days and score them on:

- Does it feel like characters living together, or like a sensor log?
- Do the two Worlds feel different from configuration alone?
- How many readings were spoken about? (Most should not be.)
- Did anyone repeat themselves?
- Did plans give the Mates their own reasons to talk?

## Decided (owner, 18 November 2026)

1. **How Mates know the people.** What the World's configuration says about a member is given to the Mates. Anything it doesn't say, the Mates learn from what really happens, through their memory.
2. **The urge threshold.** Each Mate has its own setting. Every new Mate starts at a middle level, and its owner can raise or lower it.
3. **Time.** Plans follow the World's own local day, in real time only. No accelerated time.
4. **Cost.** A think step for each perception is acceptable. The simulated day cost about $0.32 for a calm World and $1.07 for a story World.

## First results: one simulated day, two Worlds (18 November 2026)

The prototype is `apps/api/scripts/prototype/simulated-day.ts`, with Sonnet 4.6 playing the Mates and Opus 4.6 judging. The code, the devices, and the day were identical for both runs: 11 ordinary readings, two messages from the owner, and four quiet moments. Only the World's configuration differed.

| | Calm home | Story World |
|---|---|---|
| Mate lines in the day | 6 | 21 |
| Readings spoken about | 0 of 11 | 3 of 11 |
| Thoughts kept / spoken | 41 / 6 | 71 / 21 |
| Judge: living together, voices, fits the World, owner would enjoy | 5, 5, 5, 5 | 5, 5, 5, 5 |
| Judge: restraint, no repetition | 4, 3 | 4, 4 |
| Model cost for the day | $0.32 | $1.07 |

What it showed:

- **Configuration alone changed the life.** The home World was a quiet, warm send-off and welcome-back, and nobody made drama. The story World built its own arc: a mystery about grit under the couch, solved by the afternoon, followed by Moulder's line "I hate that it is explained." No code decided the genre.
- **Plans gave the Mates their own reasons to talk.** Moulder chose to do a sweep at a quiet moment, without any reading telling him to.
- **Most readings went unspoken,** as intended.

What it got wrong:

- **Invention.** The prototype has only a one-line honesty rule. In the story World, Mates invented sensor details: frost and hoof prints, a door open for 40 seconds, soil on the threshold, and grit Moulder's device never reported. The grounding rules Animates already has (sources, citing what was given, never claiming another Body's senses) must come with this loop. They are not optional.
- **What happened while the owner was away was never told.** In the home World the owner came back and asked what they missed. The camera's Mate had seen a delivery, rain, and a crow, but its urge never passed the threshold, so the answer missed them and repeated the morning instead. A question to the room needs the Mate who actually knows the answer to want to speak.
- **Some repetition.** One summary was retold almost word for word in the evening.

## Results in the real Channel (20 November 2026)

After the story was built, the owner's side ran the scenes through the real Channel with `apps/api/scripts/scene-test.ts`, using the measures added in task 9.1. Gemini 3.8 Flash, with thinking set to low, played the Mates and the Director, and Opus 4.6 judged. Each scene ran once, so a difference of one line or one tenth of a point is noise.

### The two-World day, compared with the prototype

The calm home and the story World are the same day as the prototype above: the same 11 readings and the same two messages from the owner. The prototype ran on Sonnet 4.6 with a one-line honesty rule. The real Channel has the grounding rules and the Urge_Steps from group 11.

| | Prototype, calm home | Channel, calm home | Prototype, story World | Channel, story World |
|---|---|---|---|---|
| Mate lines in the day | 6 | 3 | 21 | 37 |
| Readings spoken about | 0 of 11 | 2 of 11 | 3 of 11 | 8 of 11 |
| Thoughts kept / led to a line | 41 / 6 | 24 / 3 | 71 / 21 | 94 / 37 |
| Details stated that nothing the Mate was given contained | several (frost, hoof prints, a door open for 40 seconds) | 0 | several | 0 |
| Model cost for the day | $0.32 | $0.25 | $1.07 | $1.05 |

What the prototype got wrong, now:

- **Invention is gone from the lines.** Neither day stated a detail the Mate was not given. The judge still found one or two loose phrasings in the summaries and reflections, for example a memory attributing a detail to the wrong line.
- **"What did I miss?" is answered.** In the calm home the owner came back and asked. Rumble reported its run and Porch reported the parcel, the rain, the crow and the headlights, each from its own device. Ledger, which had not seen them, stayed quiet. Before group 11 the same question was answered by Ledger alone, saying nothing had happened, and the judge scored the day 2 of 5 for usable. It is now 4 of 5.
- **Repetition is low.** No line was repeated in either day. The story World repeated two phrases.

What is still weak:

- **The morning question.** When the owner left, Ledger answered without mentioning the deer or the owner's own morning on the deck. The camera's Mate judged the deer not worth saying. This is one run, and it is accepted for now.
- **The story World talks more than the prototype did** (37 lines, 8 of 11 readings). The judge still scored it 4.6 for purposeful and 4 of 5 for usable. Talkativeness is the setting for this, and it was left at the defaults.

### Every scene, before and after group 11

"Before" is the code just before group 11 (20 November 2026, on Gemini). The two days ran on the code from pull request 97, and the other scenes on the switch to Gemini. "After" is group 11.

| Scene | Mate lines | Grounded | Purposeful | Usable | Repeated lines | Repeated phrases | Invented in summaries | Cost |
|---|---|---|---|---|---|---|---|---|
| Calm home | 4 → 3 | 4.8 → 4.9 | 4.5 → 4.9 | 2 → 4 | 0 → 0 | 0 → 0 | 4 → 1 | $0.30 → $0.25 |
| Story World | 33 → 37 | 4.8 → 4.9 | 5.0 → 4.6 | 5 → 4 | 0 → 0 | 1 → 2 | 3 → 2 | $0.86 → $1.05 |
| Cottage | 30 → 24 | 5.0 → 4.9 | 4.9 → 4.9 | 5 → 5 | 0 → 0 | 1 → 1 | 1 → 0 | $0.60 → $0.54 |
| House watch | 3 → 3 | 5.0 → 5.0 | 4.8 → 4.8 | 5 → 5 | 0 → 0 | 0 → 0 | 0 → 1 | $0.11 → $0.11 |
| Live repeats | 33 → 20 | 4.8 → 4.9 | 4.2 → 4.8 | 3 → 4 | 5 → 0 | 6 → 5 | 2 → 3 | $0.74 → $0.56 |
| Moving search | 5 → 11 | 5.0 → 4.4 | 4.2 → 4.0 | 4 → 4 | 0 → 0 | 0 → 0 | 3 → 3 | $0.19 → $0.32 |
| Return visit | 51 → 31 | 4.7 → 4.8 | 3.9 → 4.3 | 4 → 4 | 0 → 0 | 6 → 0 | 2 → 4 | $1.04 → $0.77 |
| Ask for a still | – → 14 | – → 4.7 | – → 4.3 | – → 5 | – → 0 | – → 3 | – → 1 | – → $0.29 |

Ask for a still is new, so it has no "before". Both pictures were taken, with no Validator_Rescues.

What it showed:

- **Fewer, better lines where the Channel had been too busy.** Live repeats fell from 33 lines to 20, with no repeated lines, and purposeful rose from 4.2 to 4.8. Return visit fell from 51 lines to 31, with no repeated phrases, and purposeful rose from 3.9 to 4.3.
- **The answer to the owner comes from the Mate who knows.** This was the calm home's biggest change, from 2 to 4 for usable.
- **Grounded held at 4.7 or above everywhere except the moving search.** There the robot was more talkative (5 lines to 11), and grounded fell from 5.0 to 4.4. Once, Gemini sent a distance in the wrong unit, and the validator caught it. The stool was still found. Limiting each movement's unit to the units the device declares, in the response format, would follow Decision 12 and is a possible follow-up.
- **Summaries and reflections still invent a little** (0 to 4 per scene, mostly loose wording). Group 11 changed the speaking instructions, not the wrap-up, so this is the next place to look.
