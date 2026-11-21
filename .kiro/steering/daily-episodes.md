---
inclusion: fileMatch
fileMatchPattern: ["packages/episodes/**/*", "apps/mission-control/src/**/*pisode*", "apps/api/src/**/*pisode*", "docs/story/**/*", "infra/aws/*episode*"]
---

# Daily Episodes — Format and Template

> **Purpose:** Define the daily short video that turns each day's real events into the next chapter of Dead Reckoning. Read with `product-vision.md` (why) and `dead-reckoning-world.md` (characters and voice). Requirement 21 and the design's "Daily Episodes" section define the accepted engineering.

## What a Daily Episode is

At the end of each day, Animates assembles a vertical short, ready for Instagram Reels and YouTube Shorts, from what the crew actually captured that day: camera clips and stills, sensor readings, the Roomba's own view, and what the crew said, decided, and remembered in the channel. The crew narrates it in their own voices, led by Moulder and Scullery. Each episode is "Day N" of their diary, so the story progresses: yesterday's open question can return, a fear can become curiosity, a recurring deer becomes familiar.

The episodes are the product people watch. They show the continuing life, they are our building-in-public channel, and real episodes are the best material for the judges' video.

## Ground rules

- **Real material only.** Every clip, still, and reading on screen was genuinely captured that day (or, for a callback, on an earlier day). Never generate, alter, or composite imagery to depict something that did not happen. Title cards, reading cards, captions, and graphic overlays are fine.
- **No disclaimers on the characters.** It is an obvious Halloween story of AI-wrapped devices. Don't badge lines as opinion or fiction; that ruins the fun. The real timestamp and camera name on the footage already make the real part obvious.
- **Don't pad.** A quiet day makes a short episode ("Nothing came to the window today. Moulder is suspicious of that, too.") or no episode. Never invent visitors, actions, or readings to fill time.
- **You approve, or choose Auto.** Drafts wait in Mission Control for approval, regeneration, or discard. An episode goes only to social accounts the owner connected: after the owner approves that post, or automatically for an account the owner set to Auto.
- **Rights-clear audio.** Character voices from Amazon Polly and simple generated sound. No third-party music.

## Format

- 9:16, 1080×1920, H.264 + AAC MP4, 20–60 seconds.
- Burned-in captions for every spoken line (most viewers watch muted), large and high-contrast, inside the platform safe area (keep the bottom ~20% and right edge clear of key text).
- Real footage carries a small source stamp: camera name and local time, e.g. `DECK CAM · 07:14`.
- Voices are set per Mate in the World's configuration and stay fixed across episodes. In the cottage: Moulder `Matthew` (generative, en-US), Scullery `Amy` (generative, en-GB), Deep Focus `Stephen` (generative, en-US).
- Look: dark cottage palette, a single Halloween accent (pumpkin orange), case-file typography for cards.
- Also produce post text: a one-line hook caption and a few hashtags. For hackathon posts, the owner may prefix `#KiroweenHackathon26`.

## Episode template (beats)

Use these beats in order. Skip a beat when there is no real material for it. Timings are guides.

| # | Beat | Time | What's on screen | Audio |
|---|---|---|---|---|
| 1 | **Cold open** | 0–3s | The day's most striking real frame or clip, source stamp visible | One line, usually Moulder, that makes you want to know more |
| 2 | **Title** | 1–2s | `DEAD RECKONING · DAY N` with the date and a strip of the day's readings (temperature, humidity) | Short sting |
| 3 | **Previously** (optional) | 3–5s | A still from an earlier episode or the memory it created | One callback line tying today to the running story |
| 4 | **The case** | 10–30s | One to three highlights, each a real clip or still | The crew's readings, alternating; disagreement drives it. Usually Moulder's theory against Scullery's reading, with Deep Focus as the witness |
| 5 | **The evidence** | 3–8s | A reading card or a second frame that settles it, or fails to | Whoever the evidence favors gets the line; unresolved stays unresolved |
| 6 | **The action** (when one happened) | 3–8s | The Roomba's own view or the camera watching it move, then the outcome | Who asked for it, and what it found |
| 7 | **Diary close** | 4–8s | A quiet final frame | One line each: what changed today, and the question for tomorrow |
| 8 | **End card** | 1–2s | `animates.world` and the series name | Silence or sting |

**Choosing highlights:** prefer moments where something happened (a visitor, a change, an action), where the two disagreed, or where a belief or memory changed. A recurring visitor is a callback, not a first encounter.

**Writing lines:** short and spoken, 4–14 words each, no more than two sentences per turn. Underplay the joke (see the voice guidelines in `dead-reckoning-world.md`). Moulder's theories grow from what is actually on screen; Scullery's precision is about that same footage. Draw lines from what the Mates actually said that day, tightened for speech, rather than inventing a new conversation.

## Example (illustrative, not a recorded day)

1. *Cold open:* deck cam still, a deer at the sunroom glass, `DECK CAM · 07:14`. Moulder: "It came to the window. It was looking for the dock."
2. *Title:* `DEAD RECKONING · DAY 6` · 4°C · 81% humidity.
3. *Previously:* Day 3 still of the same deer at the tree line. Scullery: "Same visitor as Tuesday. It keeps coming closer."
4. *The case:* two stills a minute apart. Moulder: "No supervisor. No charging cable. Total freedom." Scullery: "It's eating the hedge, Moulder."
5. *The evidence:* card `Detector: deer · 81%`. Scullery: "Four times in five, that's a deer."
6. *Diary close:* empty deck at dusk. Moulder: "Where does it go when it leaves?" Scullery: "We don't know." Moulder: "I'd like to find out."
7. *End card.*
