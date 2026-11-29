# Episode_Eval: Recorded fixture days

Judge: us.anthropic.claude-opus-4-6-v1. Runs per writer and day: 3. Made 2026-11-28T03:16:15.169Z.

## day-story-cottage

| Writer | Passed the checks | Story | Fits the World | In character | Grounded | Newcomer | Lines that add | Time per plan | Tokens per plan |
|---|---|---|---|---|---|---|---|---|---|
| Before (global.moonshotai.kimi-k3, old writer) | 2 of 3 | 4.0 | 5.0 | 5.0 | 3.0 | 5.0 | 8 | 21.0 s | not recorded |
| global.moonshotai.kimi-k3 | 3 of 3 | 5.0 | 5.0 | 5.0 | 4.3 | 4.3 | 5 | 105.1 s | 34180 in, 17066 out (no price) |
| gemini-3.8-flash | 3 of 3 | 4.0 | 5.0 | 5.0 | 4.0 | 4.0 | 7 | 22.0 s | 57351 in, 3100 out ($0.055) |

## day-calm-home

| Writer | Passed the checks | Story | Fits the World | In character | Grounded | Newcomer | Lines that add | Time per plan | Tokens per plan |
|---|---|---|---|---|---|---|---|---|---|
| Before (global.moonshotai.kimi-k3, old writer) | 3 of 3 | 4.0 | 4.3 | 5.0 | 3.3 | 4.7 | 13 | 27.6 s | not recorded |
| global.moonshotai.kimi-k3 | 3 of 3 | 5.0 | 5.0 | 5.0 | 4.7 | 5.0 | 2 | 61.8 s | 12547 in, 11639 out (no price) |
| gemini-3.8-flash | 3 of 3 | 4.0 | 5.0 | 5.0 | 4.0 | 4.0 | 4 | 19.2 s | 22431 in, 2254 out ($0.025) |

Scores are the Judge's, 1 to 5, averaged over the plans that passed the checks. "Lines that add" counts the lines the Judge quoted as adding what their sources do not hold.

## Verdict (task 8.1)

**Kimi K3 (`global.moonshotai.kimi-k3`) stays the Episode_Writer.** Both writers passed every code check on the recorded days (6 of 6 each). Kimi K3 scored higher on following the day's story on all three days, the two recorded days above and the live day below. It also scored higher for a newcomer on all three, and for grounding on both recorded days, with fewer lines that add (5 and 2 against 7 and 4). On the live day the two tied on grounding (4.0 each). Gemini 3.8 Flash is about five times faster (about 20 s a plan against 60 to 105 s) and costs a few cents a plan at its list price, but its plans are flatter: story 4.0 on both recorded days against Kimi's 5.0. The episode is made once a day per World, so the writer's time and cost matter less than the episode's quality.

Kimi K3's failures in the first run of this eval (2 of 6 passed) came from our own rules, not the model. A close was held to the chosen Moments, though the story's changes and open questions cite others. And a problem message stated a rule instead of what to fix. Both were fixed in commit d36d455, and this second run passed 6 of 6. Both writers beat the plans made before this story on grounding on every day: the old writer's plans had 8 and 13 lines that add on the recorded days. Kimi K3 beat them on story too, and Gemini 3.8 Flash matched them or fell below.

### The live day, in summary

A plan-only run of the live World's day of 28 November 2026, judged the same way. Only the numbers are kept here: the plans and the day stay on the owner's machine.

| Writer | Passed the checks | Story | Fits the World | In character | Grounded | Newcomer | Lines that add | Time per plan |
|---|---|---|---|---|---|---|---|---|
| Before (old writer) | 1 of 1 | 4.0 | 4.0 | 4.0 | 3.0 | 3.0 | 7 | 40.9 s |
| global.moonshotai.kimi-k3 | 3 of 3 | 4.7 | 5.0 | 5.0 | 4.0 | 4.7 | 4 | 88.3 s |
| gemini-3.8-flash | 3 of 3 | 3.7 | 4.7 | 4.7 | 4.0 | 3.7 | 4 | 17.9 s |
