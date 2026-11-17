# Mates and the Channel

Status: proposed

## The epic

Mates and the Channel is for owners and followers who should encounter recognizable characters living together rather than isolated model replies. Mates remember selectively, carry beliefs and relationships forward, speak in distinct voices, share evidence in the Channel, and let disagreement change what the World investigates or does.

The foundation already has persisted profiles and turns, a shared Channel, Director decisions and heartbeats, Mate action proposals, and a running World summary with Mate reflection. This epic finishes the path from those conversations to cited decisions, durable cases, grounded continuity, purposeful movement, and character views that make yesterday visibly matter.

## Not in this epic

- Private messages between Mates or a Mate using another Mate’s Body directly.
- Device onboarding, command execution, or capability verification.
- Replacing the completed running World summary with a nightly diary.
- Predetermined plots, fabricated observations, or arbitrary personality rewrites.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 3.1–3.16, 4.1–4.15, 5.1–7.7, 8.1–8.10, 9.1–9.10, 18.10–18.20, and 22.13–22.14.

## Stories

- [Complete Channel decisions and investigation openings](../../.kiro/specs/complete-channel-decisions-and-investigation-openings/) — in progress. Let evidence-sharing, cited challenges, bounded retries, and the Director’s choices open and advance honest cases. [6.8, 17.4]
- [Mates choose to move](../../.kiro/specs/mates-choose-to-move/) — in progress. Let a Mate propose a bounded move during an investigation, either on its own or after the Director asks it to act, so the crew can coordinate a look, move, and look-again loop with Deep Focus through the Channel. [new]
- [Grounded memory and continuity](../../.kiro/specs/grounded-memory-and-continuity/) — planned. Finalize each case with one Memory Decision per participating Mate and only evidence-supported changes to memories, beliefs, goals, or relationships. [8.3] Decided, from comparing the Mates with how current assistants keep long-term memory:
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

    Capping replies would only hide this. Memory comes first; the Channel decisions story then lets cases advance and close.
- Complete character voice validation — planned. Add narrative temperature and verify the production Bedrock schema while preserving the character guidance already written. [6.9]
- [Scene evals](../../.kiro/specs/scene-evals/) — in progress. Play seeded events through the real Channel in a story World and a watching World, check the rules in code, have a judge score character, grounding, and purpose, and report averages over several runs, so instruction and model changes are measured. [new]
- Character continuity and case views — planned. Show active and completed cases, prior-memory influence, continuity, unavailable states, and action history around the Mates. [11.1]
