# Mates and the Channel

Status: proposed

## The epic

Mates and the Channel is for owners and followers who should meet recognizable characters living a daily life together, not isolated model replies. A World is a place, and its Mates live there. Each Mate has a Body with senses, a personality, a memory, things it wants, and a day. Mates share one Channel with each other and with the World's people, and nothing tells a Mate which of the others are people and which are characters.

A Mate does not speak because something happened. It notices things, remembers them, has thoughts about them, and speaks when it has something it wants to say. Most of what it senses is never mentioned. The World's configuration decides what that life feels like: its description and Scenario, and each Mate's personality and goals. A quiet home helper and an unfolding story run on the same code, and nothing in the platform decides the genre. The design and the research behind it are in [How Mates live in a World](../research/how-mates-live-in-a-world.md) and [Characters in a shared world](../research/characters-in-a-shared-world.md).

The foundation already has persisted profiles and turns, a shared Channel, Director decisions and heartbeats, Mate action proposals, and a running World summary with Mate reflection. This epic replaces "a reading wakes a Mate and the Director picks who speaks" with each Mate's own life loop (perceive, think, choose to speak, plan its day, reflect), and keeps the memory, Bodies, actions, and honesty rules already built.

## Not in this epic

- Private messages between Mates or a Mate using another Mate’s Body directly.
- Device onboarding, command execution, or capability verification.
- Replacing the completed running World summary with a nightly diary.
- Predetermined plots, fabricated observations, or arbitrary personality rewrites.
- Any setting or code path that decides a World's genre or how much it investigates. The World's configuration decides that.
- Cases that turn Channel talk into investigations. The story Complete Channel decisions and investigation openings was replaced on 18 November 2026 and never built; its spec is archived in `docs/archive/complete-channel-decisions-and-investigation-openings/`.
- A separate voice-validation story. Complete character voice validation was dropped on 18 November 2026: Bedrock schema checks and the model timeout are built, the default model temperature needs no change, and aligning character profiles with the canon is World configuration, not code. [6.9]

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 3.1–3.16, 4.1–4.15, 5.1–7.7, 8.1–8.10, 9.1–9.10, 18.10–18.20, and 22.13–22.14.

## Stories

- [Mates choose when to speak](../../.kiro/specs/mates-choose-when-to-speak/) — in progress. Readings and Channel lines become perceptions, not turns. Each Mate thinks about what it perceives and speaks only when it wants to, from its own urge and its own talkativeness setting. The Mate who knows the answer to a member's question answers it. The platform delivers perceptions and never picks speakers. It carries the honesty rules that every World needs: say only what you were given, label what a picture shows as interpretation, a failing step never stalls the World, and a daily spend alarm. [new] Decided (owner, 18 November 2026): what the World's configuration says about its people is given to the Mates, and the rest they learn. Each Mate has its own talkativeness, starting in the middle. Time is the World's own local day, in real time only.
- A Mate's day — planned. Each Mate plans its day in the World's morning from its personality, goals, beliefs, and what happened yesterday. Quiet moments let it act on that plan, and reflection at night updates its beliefs, feelings, goals, and tomorrow's plan. This replaces the Director's Heartbeat. [new]
- [Mates choose to move](../../.kiro/specs/mates-choose-to-move/) — done. Let a Mate whose Body can move choose a bounded move, on its own or when asked, and look, move, and look again from where it stopped, with the others following through the Channel. [new]
- [Grounded memory and continuity](../../.kiro/specs/grounded-memory-and-continuity/) — in progress: built and live since 17 November 2026; measuring the result on a live World is all that remains. Each Mate keeps the memories that matter most, records where each one came from, turns repeated episodes into beliefs, learns about the people it has met, and shares facts the cast has established, with only evidence-supported changes to memories, beliefs, goals, or relationships. [8.3] Decided, from comparing the Mates with how current assistants keep long-term memory:
  - **Chosen by importance, not age.** Today a Mate keeps its last 30 memories and the 31st pushes the oldest out for good. Instead, each memory gets an importance when it is kept, and each turn a Mate is given the memories that matter most for what is happening now (relevance, importance and recency together) within the same budget. Nothing important falls off just because it is old.
  - **Consolidated over time.** A regular step turns repeated episodes into lasting beliefs, for example many similar nights into one belief about what usually happens, and merges or retires memories that say the same thing. A belief that later evidence contradicts is changed or dropped, and the Mate remembers that it was wrong, in character. Personality still grows slowly and only from what really happened.
  - **Where each memory came from.** Every memory and belief records its source: the Mate's own device sensed it, another character said or showed it, a member said it, or the Mate concluded it. A conclusion never becomes a sensed fact, and nothing with no source in a stored observation or message is kept as something that happened. This stops an invented detail from entering memory, then the running summary, and then becoming what the World believes happened.
  - **The people, not only the other Mates.** A Mate also keeps what it has learned about the members it has really met: real visits, what they did, how they spoke to it. Only from real events, never invented visits.
  - **What the World has established.** Alongside each Mate's private memory, a small shared record of facts the cast has established from real evidence about their home, its devices and its routines, each with its source. It adds to the running World summary and does not replace it. Mates may still disagree about what the facts mean.
  - **Measured.** Before and after this story, the same Worlds are scored for continuity (earlier events brought up correctly), growth (beliefs change with evidence), relationships (consistent towards each other and the members), grounding (every claim traceable to something the Mate was given) and freshness (no repetition), using Scene evals and, for live Worlds, the Animates MCP's read and turn-facts tools.
  - **Generic.** It works for any World, Mate and device, with nothing written for one character.
  - **Seen on a live World (16 November 2026).** Reading a running World's Channel and turn facts through the Animates MCP showed why the dialogue circles instead of moving forward:
    - A memory is written after each exchange in the Mate's own voice, so it records how the Mate sounded rather than what it learned. One Mate's twelve memories shown on a turn each restated the same complaint about being stuck on its dock, and that line returned in almost every message it spoke.
    - Memories are the last ones kept, never merged, so hours of watching the same person at the same shelf stayed a dozen separate episodes and never became a belief about what usually happens there.
    - With nothing ever established, each new motion event set off the same exchange: one Mate guessed, another ruled the guess unproven, and the case stayed open. 710 of 1,550 messages were Mates answering one another, and none of those threads reached a conclusion.
    - The Mates did not know the member they were watching, so they treated the owner's ordinary visits as a mystery they had no way to resolve.

    Capping replies would only hide this. Memory comes first. Mates choose when to speak then stops every reading from becoming a conversation.
- [Scene evals](../../.kiro/specs/scene-evals/) — in progress. Play seeded events through the real Channel in a story World and a watching World, check the rules in code, have a judge score character, grounding, and purpose, and report averages over several runs, so instruction and model changes are measured. [new]
- Character continuity views — planned, after A Mate's day. Show each Mate's inner life beside the Channel: what it is thinking now, including thoughts it chose not to say; its plan for the day; what it believes; how it feels about the others and the World's people; and what it remembers. Also show its action history, and say honestly when its device is unavailable. [11.1]
- Tune models and cost — planned, after Character continuity views. Measure each kind of model call (thoughts, lines, reflection, summary, facts, consolidation) by count, tokens and cost per World per day from the recorded usage, then cut cost without losing quality, with every change checked against the scene evals. Ideas to test: combine steps that share the same input (one call that thinks for all Mates hearing a line, instead of one per Mate; summary, facts and reflections in one wrap-up call), a smaller model for the thought step and a larger one for the line, prompt caching for the long fixed instructions and character profiles, and moving to the newer models once AWS grants access. [new]
