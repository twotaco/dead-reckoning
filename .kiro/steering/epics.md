---
inclusion: always
---

# Epics and stories

This project plans in three levels: the vision (`product-vision.md`), epics (`docs/epics/`), and stories. A story is an ordinary Kiro spec.

- Epic first, then story. When the user starts any new spec, load the `story` skill and ask its first question before the other spec questions: which epic the work belongs to, an existing one, a new one, or none. Do all of this in the current session. Never open a new session or start a second spec workflow for it.
- To write or change an epic, use the `epic` agent, or follow the `epic-page` skill.

## The frozen spec

This project has one frozen spec, `.kiro/specs/dead-reckoning/`: the record of the proof of concept as built to November 13. It was written for the whole project before epics existed, so it was too large to keep current. Do not edit it, and this applies to the `story` and `good-vibes` skills too. A requirement lives in one spec at a time, so a change to something the frozen spec covers takes three steps:

1. **Check the index.** The frozen spec's `requirements.md` opens with a "Replaced requirements" table. If the requirement is listed there, edit the story named in that row. Do not write a new one.
2. **Say what the story replaces.** If it is not listed, the change belongs in a story. Open that story's `requirements.md` with a line under the introduction: `Replaces dead-reckoning requirements <numbers>.` Restate each replaced requirement in full in the story, so it stands on its own.
3. **Record it in the index.** Add one row per replaced requirement to the frozen spec's "Replaced requirements" table: the requirement number, the story that replaces it, and the date. This is the only edit the frozen spec ever receives.

When two stories would replace the same requirement, ask the user which one owns it.
