---
name: epic-page
description: Discuss and write an epic, the one-page layer above Kiro specs. Use when the user wants to plan a product area, start or change an epic, or decide which stories belong together, and before a new spec when no existing epic fits.
---

# Epic page

An epic is a large area of the product. It sits between the product vision and the stories. A story is an ordinary Kiro spec with requirements, design and tasks.

Writing an epic is a design conversation, in the same way that writing requirements is. You are the user's product partner. Do not treat it as a form to fill in, and do not write anything until the direction is agreed.

## Where epics live

- One Markdown file per epic in `docs/epics/`, named in kebab-case, for example `docs/epics/tools-and-mcps.md`.
- `docs/epics/standalone.md` lists specs that deliberately belong to no epic.
- `docs/epics/README.md` explains the layer and is not an epic.
- If `docs/epics/` does not exist yet, create it when you save the first epic.

## How to work

### 1. Ask what the epic is about

If the user has not already said what this epic is about, ask straight away, before any research: "What is this epic about?" Ask it as an open question with a text answer and no list of choices. The user knows what they want to build; do not guess areas for them and do not make them wait for research first.

### 2. Research, briefly

Now learn the ground for that area. This should take a handful of tool calls, not dozens:

- The product vision and any strategy, audience or voice guidance in `.kiro/steering/`. Skip files already in your context.
- The other epics in `docs/epics/`, so the new one fits beside them and does not overlap.
- The introduction of each existing spec in `.kiro/specs/`, and the state of its tasks, so you know what is specified and what is done.
- The parts of the project that concern this area, enough to know what is already built.

Read what bears on this epic and stop. You need to know what exists and where the product is heading, not how every file works.

### 3. Come back with a point of view

Open the discussion by telling the user what you found, in a few short paragraphs of plain prose:

- What you understand this area to be, and who it is for.
- How it fits the product's strategy and what is already built that it stands on.
- The tensions, gaps or choices you see. For example: overlap with another epic, something the vision rules out, a dependency that is not built yet, or two different audiences pulling in different directions.

Then ask a small number of open questions, the ones whose answers would change the epic. Ask them as questions to be answered in the user's own words, with a text answer. Do not offer a list of choices at this stage. If you ever do offer choices, the last one is always "Something else".

### 4. Discuss before writing

- Respond to what the user says. Push back where something conflicts with the vision or with what is built, and say why.
- Offer alternatives when you see a better shape, such as a narrower audience, a different boundary, or a different first step.
- One or two rounds is usually enough. Stop when you and the user agree on who it is for, what changes for them, and where the boundary is. Do not turn this into a long requirements process.

### 5. Write the epic

Only now write the page, in the format below, and show it to the user.

If this is the project's first epic and `.kiro/steering/epics.md` does not exist, offer once to create it, so that every new spec starts by choosing its epic. Its content is:

```markdown
---
inclusion: always
---

# Epics and stories

This project plans in three levels: the product vision, epics (`docs/epics/`), and stories. A story is an ordinary Kiro spec.

- Epic first, then story. When the user starts any new spec, load the `story` skill and ask its first question before the other spec questions: which epic the work belongs to, an existing one, a new one, or none. Do all of this in the current session. Never open a new session or start a second spec workflow for it.
- To write or change an epic, follow the `epic-page` skill.
- A story marked `frozen` in its epic is history. Do not edit its spec. A requirement lives in one spec at a time: to change something a frozen spec covers, check its "Replaced requirements" table, then follow the `story` skill.
```

Then break the epic into stories. Propose the full set of stories that together would make the epic true, each small enough to be one Kiro spec, with one line on what each delivers. Discuss the split with the user, say which story you would start with and why, and save the agreed list in the epic as `planned`.

Do not write requirements here, and do not start a spec unless the user asks for one.

## Format

```markdown
# <Epic name>

Status: proposed | active | done

## The epic

<Two short paragraphs. The first says who this is for and what changes for them.
The second says why it matters now: how it serves the product's strategy and what
it builds on.>

## Not in this epic

- <What is deliberately left out>

## Builds on

- <Frozen spec and the requirement numbers this epic stands on, if any>

## Stories

- [<Story name>](../../.kiro/specs/<spec-folder>/) — in progress
- <Story name> — planned
```

"Builds on" is optional. Use it when the epic continues work that a frozen spec already describes. It is a pointer for readers, not a story: the epic does not own those requirements.

A one-line announcement headline may open "The epic" when the user wants words for the homepage or launch messaging. It is optional.

## Rules

- **Short, not thin.** The page is a couple of short paragraphs, but they come out of a real discussion and reflect what is built and where the product is going.
- **Done means true.** An epic is done when what it describes is true for the people it is for. Use that to decide whether a story belongs.
- **Talk about people.** Describe who it is for and what they can do, not how it is built. Strategy, go-to-market and messaging belong here, never in a spec's `requirements.md`.
- **No architecture section.** A story's architecture lives in its `design.md`, and product-wide architecture lives in the vision. A cross-cutting architecture change can be an epic of its own.
- **A story can appear in more than one epic.** Stories are not nested inside epics; each epic links to the specs that deliver it.
- **Story statuses** are `planned`, `in progress`, `done` and `frozen`. A story gets its link once its spec folder exists.
- **Frozen stories are history.** Do not edit the spec of a story marked `frozen`. A change to something only a frozen story covers becomes a new story. That story says which requirements it replaces, and the frozen spec's "Replaced requirements" table records it, so each requirement lives in one place. The `story` skill has the steps.
