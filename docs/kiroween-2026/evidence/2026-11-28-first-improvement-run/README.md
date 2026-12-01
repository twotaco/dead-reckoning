# First Improvement_Run (28 November 2026)

The first run of the `kiro-improves-mates` skill on the cottage World, reading 28 November 2026 (JST). The owner started the skill, chose the day, reviewed the slips, and ran the measurement on a Mac. The instruction change was not kept.

## What it read

28 November JST, an ordinary living day at the cottage. The skill called `read_events_since` and `read_turn_facts` on the Dead Reckoning Agent Connection (all nine permissions granted; only the two read tools were called).

## Slips found

Two slips were chosen from the day's Mate lines (ranked by severity, ungrounded first):

**Slip A — reports something already reported.** A sensor changed state repeatedly at regular intervals (a smoke detector alternating between two states twelve times). Each time, a Mate reported the change in similar words. The `repeatedPhrases` measure in `scene-measures.ts` catches this: a Mate that reports the same kind of change should vary its wording or say what changed since last time.

**Slip B — narrates every update from a running action.** A device was running a long action and sending small telemetry updates. A Mate commented on each update, producing a stream of similar lines. The measure is again `repeatedPhrases`: when an action is running, a Mate should speak on meaningful changes (started, blocked, finished, surprised), not on every small update.

No ungrounded details or out-of-voice slips were found on this day.

## Scenes written

Four scene fixtures, each testing one slip with two casts:

| Scene | Cast | Measure |
|---|---|---|
| `reports-already-reported` | Source (cottage) | repeatedPhrases |
| `reports-already-reported-other` | Other (house-watch) | repeatedPhrases |
| `narrates-every-update` | Source (cottage) | repeatedPhrases |
| `narrates-every-update-other` | Other (house-watch) | repeatedPhrases |

## Instruction change tried

Two sentences were added to the end of the "How you speak" paragraph in `MATE_SYSTEM_ALWAYS`:

> When you report something already reported, say what changed since last time; if nothing changed, keep it brief and do not reuse your earlier wording — but never suppress a real state change, especially a safety one.

> While one of your own actions is running, speak when something meaningful changes — started, blocked, finished, or surprised — not on every small update.

## Measurement

Before commit `6552913` (scenes only), after commit `b360d38` (with instruction change). Three runs each, on the owner's Mac, because a Kiro Crew chat's sandbox can't hold a gcloud sign-in. Both commits were on this branch before it was rewritten to drop the change, so they are no longer reachable; the change is quoted in full above, and `run-measurement.sh` replays any pair of commits.

| Scene | Before (3 runs) | After (3 runs) | Verdict |
|---|---|---|---|
| **reports-already-reported** | 2, 2, 4 = 8 | 3, 4, 1 = 8 | not lower; worse in runs 1 and 2 |
| reports-already-reported-other | 0 | 0 | 1 Mate line per run; watch World stays quiet |
| **narrates-every-update** | 1, 0, 0 = 1 | 2, 0, 0 = 2 | worse |
| narrates-every-update-other | 0 | 0 | 0 Mate lines; same reason |
| Demo_Set total repeatedPhrases | 11 | 14 | worse |
| Demo_Set code checks | all passed | all passed | held |
| Ungrounded details | 0 | 1 (moving-search run 2) | worse |
| narrates-every-update Mate lines | 63 | 66 | — |

**Cost**: $20.15 for 72 scene runs (8 Demo_Set scenes and 4 Slip_Scenes, 3 runs each, before and after), about $0.28 a run and three hours.

## Decision: not kept

This wording did not move the model. Slip A's scores were flat (8 vs 8) and worse in two individual runs. Slip B's scene reproduced the slip only weakly (1 repeat in 3 runs before, 2 after). The Other_Cast scenes guard against harm but cannot show gains in a quiet watch World where the Mates rightly stay silent. Demo_Set repeats rose from 11 to 14. One new ungrounded detail appeared. The instruction change was reverted and not shipped.

**Likely next step (not done):** give a Mate its own recent lines so it can avoid reusing them. That is a code change to what the Mate receives, not a wording change to the instructions, and is out of scope for this story.

## What it showed

- The skill ran end to end: read the day, found slips, wrote scenes, changed instructions, measured, and correctly decided not to ship.
- More wording on top of "Never repeat what was already said" did not fix repeats. The likely fix is data: a Mate seeing its own recent lines.
- The Other_Cast (house-watch) is a useful safety net: it shows whether an instruction change harms a different World, but it cannot demonstrate gains when the watch World's Mates have no reason to speak.
- A "no change" result is a valid outcome of an Improvement_Run, as the skill specifies.
