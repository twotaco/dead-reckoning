---
name: story
description: Start every new Kiro spec from its epic. Use whenever the user starts a new spec, feature spec, bugfix spec or story, or asks to build a new feature through the spec workflow, and when a hook reports specs that are in no epic.
---

# Story

A story is an ordinary Kiro spec: requirements, design and tasks. Stories belong to epics, the one-page layer above specs kept in `docs/epics/`.

The order is always epic first, then story.

You are already inside the session that is writing the spec. Everything in this skill happens in this same session, as questions to the user. Never start a new session, a new spec session or a new workflow to do any of it: a second session waits for this one to finish, and both hang.

## Steps

If you were started with the epic and the story already chosen, for example as a sub-agent asked to write the requirements for a named story, skip steps 1 to 3. Do not run the listing script and do not ask about epics. Read that epic's page and go to step 4.

### 1. Choose the epic first

Do this before asking what the feature is, and before any other spec question.

Be quick here. Run `scripts/list-epics.sh` from this skill's folder with `sh`, from the project root; it lists every epic with its summary in one call. If you cannot find or run it, read the title and the first paragraph under "The epic" of each file in `docs/epics/` instead. Do not read any other file, list any directory or run any other check before asking.

Then ask the user one question, with these choices:

- **One choice per existing epic**, shown by name with its one-line summary, so the user can simply select it.
- **Create a new epic.**
- **No epic.** A valid choice for small or one-off work.

If there are no epics yet, say so and offer only the last two.

### 2. If the user creates a new epic

Work on the epic before any story. Follow the `epic-page` skill yourself in this session, or run the `epic` agent as a sub-agent of this session. It is a discussion: research, a point of view, open questions, then the page.

The epic work ends with a list of proposed stories that together deliver the epic. Agree that list with the user and save it in the epic as `planned` stories.

### 3. Choose the story

- **New or existing epic:** show the epic's planned stories and say which you would start with and why. The user picks one, or describes a different story that belongs in this epic. If they describe a new one, check it against the epic's description and its "Not in this epic" list, and add it to the epic as `planned`.
- **No epic:** ask what the story is, and add it to `docs/epics/standalone.md`.

Do not ask "what feature should this spec cover" before this point. The epic and its story list answer most of that question.

### 4. Write the spec

Now carry on, in this session, with the spec steps you would have taken anyway for the chosen story. The spec files themselves are unchanged by this layer. Carry what was agreed in the epic into the requirements discussion, so the user is not asked the same things twice.

Before writing, read the introduction and scope of every other story in this epic that already has a spec. Build on what those specs decided: refer to their requirements by name and number, and do not restate or redefine them. If this story needs one of those decisions changed, say so to the user instead of quietly writing a different rule.

### 5. Link it and keep it current

Once the spec folder exists, turn the story's line in the epic into a link and set its status:

`- [<Story name>](../../.kiro/specs/<spec-folder>/) — in progress`

Set it to `done` when the spec's tasks are complete.

## Other uses

- **A hook or the user reports specs in no epic.** Run `scripts/check-epics.sh` from this skill's folder with `sh`, from the project root, to list them, then place each one with the user: in an existing epic, in a new epic, or in `docs/epics/standalone.md`.

## Rules

- Epic first. Never start requirements, design or tasks before the epic choice is made and recorded.
- Whenever you give the user a list of choices, make the last choice "Something else" so they can answer in their own words. Never offer a list that has no way out.
- A story can belong to more than one epic. List it in each epic it helps deliver.
- Offer the epic choice once per spec. If the user picks no epic, do not ask again for that spec.
- Do not edit the spec of a story marked `frozen`, except to add a row to its "Replaced requirements" table as described below.
- Product strategy, go-to-market and messaging go in the epic. Keep them out of `requirements.md`.

## One place for every requirement

A requirement lives in exactly one spec at a time. Work that changes something a frozen spec covers follows three steps, so nothing is ever described in two places.

1. **Check the index.** A frozen spec's `requirements.md` opens with a "Replaced requirements" table. If the requirement you want to change is listed there, edit the story named in that row. Do not write a new one.
2. **Say what the story replaces.** If it is not listed, the change belongs in a story. Open that story's `requirements.md` with a line under the introduction: `Replaces <spec> requirements <numbers>.`, or `Replaces nothing.` for entirely new work. Restate each replaced requirement in full in the new story, so the story stands on its own.
3. **Record it in the index.** Add one row per replaced requirement to the frozen spec's "Replaced requirements" table: the requirement number, the story that replaces it, and the date. This is the only edit a frozen spec ever receives.

When two stories would replace the same requirement, stop and ask the user which one owns it.
