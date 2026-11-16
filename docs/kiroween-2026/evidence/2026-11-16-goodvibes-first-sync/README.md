# GoodVibes, first sync (16 November 2026)

The first time the `good-vibes` skill ran on this project, with `/good-vibes all`, in a Kiro CLI session. It read the requests captured in `.goodvibes/sessions/` since 13 November, matched them to what the code now does, and proposed spec changes. The owner approved all three. This file records what it found and what it cost to check. The raw requests are chat, so they stay in the git-ignored `.goodvibes/` folder and are quoted here only briefly.

## What it read

| | Count |
|---|---|
| Sessions | 8 (7 Claude Code, 1 Kiro) |
| Requests captured | 598 |
| Requests that could change a requirement | about 25 |
| Spec changes proposed and approved | 3 |

About 570 requests were set aside: pull request review replies, git and deploy help, pasted logs, hardware checks, questions, and Epic Board work in another repository. 238 of them were one session about Epic Board.

## What it found

All three are behaviour a user can see, built because of a request, and described by no spec.

| Spec | Requirement | Request | Commit |
|---|---|---|---|
| `home-gateway` | 2.8: the install line goes away once the gateway connects | "I would like that it now would hide that curl URL" (15 November) | 253afcd |
| `home-gateway` | 4.4: a running gateway uses a changed login within seconds, without a restart | "can you use the animates mcp to see why our Deck cam… is not connected?" (16 November) | 88e9c65 |
| `mates-choose-to-move` | 6.6: a refused proposal is reported in the Channel with the real reason, and the Mate is told | "you can do the open gap 1 while we wait" (14 November) | 64d49fb |

Each spec now carries a "Changes from iteration" table with the request and commit, plus ticked tasks marked "(added by GoodVibes)". `home-gateway/design.md` has a dated note for the login check.

## What it left alone

- The Channel feed order, "Send to World" and Enter-to-send (4a15ed5): layout and wording, so every requirement stays true.
- The cooldown removal: already Requirement 6.4 of `mates-choose-to-move`, and recorded in the frozen spec's index.
- Gateway 0.1.5 and 0.1.6: code brought back in line with requirements 4.1 and 7.3.
- Gateway 0.1.4's visit cap and computer name: no request asked for them, so no requirement was written.
- Specs that the requests themselves produced.

The frozen `dead-reckoning` spec was not edited.

## What it showed

- **Drift was real and small.** Three behaviours had reached production with no requirement behind them in about three days of fast building with several agents. None would have been found by reading the code alone, because the code does not say which behaviour was wanted.
- **The request told "changed" from "drifted".** The curl line was removed because the owner asked for it. The visit cap was not asked for, so it was reported rather than turned into a requirement.
- **Per-session capture mattered.** An earlier design kept one inbox for everything. Splitting it by session let this sync run in one pass and keep each proposal about one piece of work.
- **Sessions that are still open need care.** Three sessions received new requests while the sync ran. The sync marks were set to the last request actually reviewed, so those later requests come up next time.
- **Review is still the owner's.** Nothing was edited before the owner approved the proposal.

## Limits

- One of the three, 6.6, was matched to its request through the commit message, because the request ("the open gap 1") refers to an earlier reply. The owner confirmed the owning spec.
- The count of about 25 candidate requests is a manual triage count, not a number the script produces.
- A single run proves it works once, not that it always will.
