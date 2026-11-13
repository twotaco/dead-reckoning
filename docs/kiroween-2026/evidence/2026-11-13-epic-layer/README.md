# Epic layer: first day in Kiro

Screenshots from November 13, 2026, the day the epic layer first ran inside the Kiro IDE. They record five runs and the changes each one led to. Kept for the Kiro usage write-up.

The `first-run/` folder holds the epic and spec that run 1 produced, moved out of `docs/epics/` and `.kiro/specs/` so later runs started clean.

## Setting up

| File | What it shows |
|---|---|
| `01-lets-build-built-in-agents.png` | Kiro's new-session screen: Spec, Plan, Bug Fix and Quick Spec. |
| `02-epic-agent-in-picker.png` | Our `epic` custom agent listed under Workspace in the agent picker. |
| `03-slash-epic-name-collision.png` | Typing `/epic` listed the agent and a skill of the same name. We renamed the skill to `epic-page`. |

## Run 1: the first version works end to end

Started with "lets write a new spec" in a Spec session.

| File | What it shows |
|---|---|
| `04-spec-asks-feature-or-bugfix.png` | Kiro's own first question. |
| `05-spec-loads-story-skill.png` | Kiro's built-in Spec agent asks to load our `story` skill without being told to. |
| `06-story-reviews-epics-runs-check.png` | The skill lists the epics folder and asks to run `check-epics.sh`. |
| `07-always-allow-pattern.png` | Kiro's approval prompt and its "Always allow" pattern options. |
| `08-run1-kiro-asks-requirements-or-design.png` | Kiro's second built-in question. |
| `09-run1-epic-question-inside-spec-flow.png` | Our question appears in the same style as Kiro's: write a new epic first, or go ahead with none. |
| `10-run1-epic-sub-agent-approval.png` | Kiro hands the epic to our `epic` agent as a sub-agent. |
| `11-run1-epic-agent-loads-epic-page-skill.png` | The epic agent loads the `epic-page` skill. |
| `12-run1-press-release-approve-or-revise.png` | One answer in, a press release out, with approve or revise. This felt like a survey, not a discussion. |
| `13-run1-boundary-approve-or-adjust.png` | The "not in this epic" list, again as approve or adjust. |
| `14-run1-story-plan-proposed.png` | Kiro proposes five stories for the epic and recommends the first. This was the part that felt like working with a product manager. |
| `15-run1-requirements-start-hook-triggered.png` | The requirements sub-agent starts. "1 hook triggered" is our free check, and its output is visible. |
| `16-run1-result-and-credits.png` | Result: epic created, story placed, requirements written. About 84 credits and 24 minutes. |
| `17-run1-analyze-requirements-running.png` | Kiro's built-in Analyze Requirements on the new spec. |
| `18-run1-analyze-requirements-question.png` | One of its clarifying questions, on credential verification. |

What we changed after run 1: the epic became a discussion. The agent now researches, comes back with a point of view, asks open questions, and only then writes. The press release became optional.

## Run 2: the order was wrong

| File | What it shows |
|---|---|
| `19-run2-lets-build-start.png` | Starting again from a clean slate. |
| `20-run2-story-skill-then-feature-or-bugfix.png` | The story skill loads first this time, then Kiro's own question. |
| `21-run2-requirements-or-design.png` | Kiro's second question. |
| `22-run2-asks-feature-before-epic.png` | Kiro asks what the feature is before asking about an epic. |

What we changed after run 2: epic first, then story. The first question is now which epic the work belongs to, with each existing epic as a choice.

## Run 3: our wording made Kiro hang

| File | What it shows |
|---|---|
| `23-run3-new-session-queued-agent-busy.png` | A second session, opened by the agent itself, waits for the first: "The agent is currently busy." |
| `24-run3-active-session-stuck-working.png` | The first session, stuck on "Working..". |

Our skill said to "hand over to the spec workflow", and the agent read that as an instruction to start a new spec session, which then queued behind itself. We reworded it to say that everything happens in the current session.

## Run 4: slow, and a list with no way out

| File | What it shows |
|---|---|
| `25-run4-area-list-with-no-free-text.png` | After 22 tool calls of research, the epic agent offers six product areas to pick from, with no way to describe your own. |

What we changed after run 4: a script lists the epics in one call, so the first question comes quickly. The epic agent asks what the epic is about before it researches. Any list of choices must end with "Something else".

## Run 5: the flow we wanted

Started with the feature description as the first message.

| File | What it shows |
|---|---|
| `26-run5-one-call-then-epic-choice.png` | One tool call, then the epic question. The epic agent starts its research. |
| `27-run5-epic-agent-research.png` | The research: specs, design, and the code for the existing setup screens. |
| `28-run5-point-of-view-and-open-questions.png` | The agent says what it found, proposes a shape, names the main tension (physical authority), and asks four questions. |
| `29-run5-answering-something-else.png` | Answering in our own words through "Something else". |
| `30-run5-epic-agent-researches-again.png` | The sub-agent starts cold after the answer and repeats its reading. |
| `31-run5-epic-written-story-choice.png` | The epic is written, with five stories, and Kiro asks which to specify first. |
| `32-run5-story-chosen-requirements-start.png` | Story chosen, Kiro's own two questions, then the requirements sub-agent starts with the epic in hand. |

## What the day established

- A workspace custom agent appears in the agent picker, not in the "Let's build" list.
- Kiro's built-in Spec agent follows workspace steering and loads a workspace skill, so an epic question can be added to its flow without changing Kiro.
- A shell-command hook on spec creation fires and costs no credits.
- The wording of a skill decides the experience. The same layer went from a survey to a design discussion, and from a hang to a working flow, through changes to its instructions alone.
