# Epics

Kiro's requirements, design and tasks are a good shape for a feature. A product needs a layer above that. This folder is that layer.

- **Vision:** one guiding document for the whole product, `.kiro/steering/product-vision.md`.
- **Epics:** large areas of the product, one page each, in this folder.
- **Stories:** each one an ordinary Kiro spec in `.kiro/specs/`. Specs stay flat, as Kiro expects, and an epic links to its stories, so one story can serve more than one epic.

## An epic is one page

- **The epic:** two short paragraphs. Who it is for and what changes for them, then why it matters now. The epic is done when that is true.
- **Not in this epic:** what is deliberately left out.
- **Stories:** the Kiro specs that deliver it, each with a link and a status.

The page is short, but it comes out of a discussion. The agent first reads the vision, the other epics and what is already built, says what it sees, and asks a few open questions before it writes anything.

## Working with epics in Kiro

- The `epic` agent discusses and writes an epic. Pick it from the agent picker, or type `/epic` in any session to hand the task to it.
- Starting a spec begins with the epic. Kiro lists the existing epics to choose from, or offers a new epic or none. A new epic is discussed and written first and broken into stories, and then you pick the story to spec. `/story` runs the same step by hand.
- `standalone.md` lists specs that belong to no epic.
- A hook lists any spec that is in no epic when Kiro creates one.

The agent is `.kiro/agents/epic.md`. The skills are in `.kiro/skills/epic-page/` and `.kiro/skills/story/`.
