---
inclusion: fileMatch
fileMatchPattern: ["packages/episodes/**/*", "apps/mission-control/src/**/*pisode*", "apps/api/src/**/*pisode*", "docs/story/**/*", "infra/aws/*episode*"]
---

# Daily Episodes — Format and Template

> **Purpose:** Describe the daily short video that turns each day of a World into its next chapter. Read with `product-vision.md` (why) and, for the showcase World, `dead-reckoning-world.md` (its cast and voice). The engineering is the story `.kiro/specs/episodes-tell-the-world-s-story/`, with the frozen Dead Reckoning spec's Requirements 21.3 and 21.6 to 21.10 and Share Daily Episodes to Instagram.

## What a Daily Episode is

At the end of each day, Animates makes a vertical short, ready for Instagram Reels and YouTube Shorts, from what the World really lived that day:

- the pictures, clips and readings its devices captured;
- what its Mates said in the Channel, and what they thought and kept to themselves;
- what they asked their devices to do, and what came of it;
- what they came to know or changed their minds about.

The Mates narrate it in their own words and voices. Each episode is "Day N" of the World, so the story moves forward: yesterday's open question can return, a fear can become curiosity, and a recurring visitor becomes familiar.

The World's own configuration decides how the day is told. Nothing in the platform does.

- **A World made for a story** gets the next chapter of that story, in the tone its description and Scenario set. Its tension is whatever was really there: what someone wanted, where they disagreed, what someone misread, what an action found.
- **A World made to watch a home** gets a plain, warm account of what happened and what matters, with no mystery or stakes.
- **Anything in between** gets told the way its description and Scenario ask.

The episodes are what people follow. For the showcase World, real episodes are also the best material for the judges' video.

## Ground rules

- **Real material only.** Every clip, still and reading on screen was genuinely captured, that day or, for a callback, on an earlier one. Never generate, alter or composite imagery to depict something that did not happen. Title cards, reading cards, captions and graphic overlays are fine.
- **The drama is in the editing, never invented.** Choose, order and set real moments side by side. Every line comes from that Mate's own words or thoughts that day. It may be shortened or reworded for speech, but never given an event, reading, claim or feeling its sources don't hold.
- **Thoughts are shown as thoughts.** Something a Mate thought and didn't say can be the best line of the day, like a confessional. It is labelled as thinking, never shown as said.
- **People are not voiced.** A member's words may appear as on-screen text under their name, and are never given a synthetic voice.
- **Nothing heard goes in.** What a device's microphone heard, readings the owner hid, and pictures a member showed stay out, along with the Mates' talk about what was heard or hidden.
- **No disclaimers on the characters.** Don't badge lines as opinion or fiction; that ruins the fun. The timestamp and source stamp on real footage already make the real part obvious.
- **Don't pad.** A quiet day makes a short episode or none. Never invent visitors, actions or readings to fill time.
- **You approve, or choose Auto.** Drafts wait on the World page for approval, regeneration or discard. An episode goes only to social accounts the owner connected: after the owner approves that post, or automatically for an account the owner set to Auto.
- **Rights-clear audio.** Mate voices from Amazon Polly and simple generated sound. No third-party music.

## Format

- 9:16, 1080×1920, H.264 + AAC MP4, 20–60 seconds.
- **Captions.** Burned in for every line, because most viewers watch muted. Large and high-contrast, inside the platform safe area: keep the bottom ~20% and the right edge clear of key text. Each line shows its Mate's name; a thought is marked as thinking.
- **Source stamp.** Real footage carries a small stamp with the source and local time, e.g. `DECK CAM · 07:14`.
- **Voices.** Each Mate speaks in the voice set on its Mate settings, the same one it speaks aloud in, or the platform default. Voices stay fixed while the setting does. Read them from the World; don't copy them into code or docs.
- **Titles.** The title and end cards carry the World's name and the day number.
- **Look.** Dark background, one accent colour, case-file typography for cards.
- **Post text.** Also produce a one-line hook caption and a few hashtags. For hackathon posts, the owner may prefix `#KiroweenHackathon26`.

## Episode shape

First the writer settles **the day's story**: one throughline, one to three moments that carry it, who is at its centre, what changed and what is still open. Then it writes these parts in order, skipping any part with no real material for it. Timings are guides.

| # | Part | Time | What's on screen | Audio |
|---|---|---|---|---|
| 1 | **Hook** | 0–3s | The day's most striking real frame or clip, source stamp visible | One line that makes you want to know more |
| 2 | **Title** | 1–2s | The World's name, `DAY N`, the date and a strip of the day's readings | Short sting |
| 3 | **Previously** (optional) | 3–5s | A still from an earlier episode, marked with its day | One callback line tying today to the running story |
| 4 | **The moments** | 10–30s | One to three highlights, each a real clip or still | The Mates' own lines and thoughts: whoever saw it, whoever has a theory, whoever teases them about it |
| 5 | **What settled it** | 3–8s | A reading card or second frame that settles it, or fails to | Whoever the evidence favours; what is unresolved stays unresolved |
| 6 | **The action** (when one happened) | 3–8s | The device's own view, or a camera watching it, then the outcome | Who asked for it, and what it found |
| 7 | **Close** | 4–8s | A quiet final frame | What changed today, and the question for tomorrow |
| 8 | **End card** | 1–2s | `animates.world` and the World's name | Silence or sting |

**Choosing moments:** prefer moments where something happened (a visitor, a change, an action), where Mates disagreed or a kept thought differs from what was said, or where a belief changed. A recurring visitor is a callback, not a first encounter.

**Writing lines:** short and spoken, 4–14 words each, no more than two sentences, in each Mate's own voice as its profile describes. Each line cites the Mate's own words or thoughts it came from.

## Example: the cottage World (illustrative, not a recorded day)

The cottage World's Scenario asks for a warm, silly Saturday-morning cartoon, so its episodes are stories. The cast and voices are in `dead-reckoning-world.md`.

1. *Hook:* deck cam still, a deer at the sunroom glass, `DECK CAM · 07:14`. Deep Focus: "Her Ladyship, at the window! Absolute perfection, gang!"
2. *Title:* `DEAD RECKONING · DAY 6` · 4°C · 81%.
3. *Previously:* Day 3 still of the same deer at the tree line. Scullery: "Same visitor as Tuesday. She keeps coming closer."
4. *The moments:* two stills a minute apart. Moulder: "No dock. No charging cable. TOTAL FREEDOM." Scullery: "She's eating the hedge, Moulder." Scullery, thinking: "He's going to ask to go outside again."
5. *Close:* empty deck at dusk. Moulder: "Where does it go when it leaves?" Scullery: "We don't know." Moulder: "I'd like to find out."
6. *End card.*

The same day in a World set up to watch the house would be two shots and a reading card: the deer at the window at 07:14, the camera's Mate noting it came closer than on Tuesday, and that nothing else happened.
