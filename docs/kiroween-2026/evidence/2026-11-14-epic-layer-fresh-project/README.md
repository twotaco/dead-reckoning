# Epic layer: first run in a fresh project

Screenshots from November 14, 2026, the first time the `kiro-epics` power ran in an empty project instead of this repository. Kiro IDE 1.4.86. Kept for the Kiro usage write-up.

The `project/` folder holds what Kiro wrote in that project: the epic, the epics README and standalone list, and the steering file.

## The epic question never came

| File | What it shows |
|---|---|
| `01-spec-session-skips-epic.png` | "Let's build an MCP factory." in a Spec session, with the power installed. Kiro asks its own two questions and hands straight to its requirements sub-agent. No epic question. |

This happened twice: once with the power as built, and again after we added "let's build", "feature" and other phrases to its activation keywords. An earlier attempt let the sub-agent run on, and it wrote nine requirements in 3 minutes 44 seconds for about 11 credits, none of it tied to an epic.

Why: Kiro switches a power on only when the conversation matches its keywords, and in a Spec session the built-in Spec agent goes straight into its own flow without checking installed powers. In this repository the layer always worked because an always-on steering file, `.kiro/steering/epics.md`, tells Kiro to start every spec from its epic. A fresh project has no such file, and Kiro's documentation does not describe a way for a power to install one.

## The fix: set up once, then every spec starts from its epic

The `story` skill now writes the steering file before anything else, and the power's README tells you to say "set up epics in this project" once.

| File | What it shows |
|---|---|
| `02-set-up-epics.png` | "set up epics in this project" switches the power on. Kiro adds the steering file, the epics README and an empty standalone list, for 0.77 credits. |
| `03-epic-boundary-and-stories.png` | The epic discussion. Asked "i want to build an mcp factory" in a plain chat, Kiro went straight into the epic skill: it said the project gave it nothing to build on, set out three different meanings of "MCP factory", and asked four questions. After our answers it proposed an MCP registry, its boundary, and six stories. |
| `04-epic-question-first.png` | A new spec session. Before any of Kiro's own spec questions: "Which epic does this work belong to?", with MCP registry recommended, a new epic, no epic, and "Something else". |
| `05-story-choice-recommended.png` | Then the story, with a recommendation and its reason: start with "Definition format", because every other story builds on how an MCP is described. Only after this did Kiro ask whether it was a feature and whether to start with requirements. |

## What it established

- **A power's skills are not enough to change how a spec starts.** Keywords did not switch the power on in a Spec session, however we phrased them.
- **One always-on steering file is.** Once it existed, plain wording in any chat led to the epic, and a Spec session asked for the epic and the story before its own questions.
- **The epic discussion reshaped the idea.** "MCP factory" became an MCP registry, and generating MCPs was written into "Not in this epic", so the first meaning was set aside on purpose, not lost.
- **The layer needs no code to work from.** With an empty project the agent said so, asked instead of guessing, and still produced an epic in the same format as this repository's.
