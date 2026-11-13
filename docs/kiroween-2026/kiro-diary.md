# Kiro Diary

A running record of how we use Kiro on this project: what we tried, what happened, and what we changed because of it. It is the source for the Kiro usage write-up in our Kiroween 2026 submission.

Each entry says who did what. Kiro, Kiro Crew and Claude all work on this repository, and we keep them distinct.

Related: [checkpoint of November 13](kiro-checkpoint-2026-11-13.md), [epic layer evidence](evidence/2026-11-13-epic-layer/README.md), [epics](../epics/README.md).

## Kiro features in use

| Feature | What we use it for | Where | Status |
|---|---|---|---|
| Specs | Requirements, design and tasks for each story | `.kiro/specs/` | In use since October 31 |
| Correctness properties | Properties in each design, tested with fast-check | `design.md` in each spec | In use; results not yet logged automatically |
| Steering | Product vision, world canon, episode format, the epics convention | `.kiro/steering/` | In use; always-on and file-matched |
| Skills | `story` and `epic-page`, which add epics to the spec flow | `.kiro/skills/` | Ran in the Kiro IDE on November 13 |
| Custom agent | `epic`, a product owner that can write only in `docs/epics/` | `.kiro/agents/epic.md` | Ran in the Kiro IDE as a sub-agent; visible to Kiro Crew |
| Hooks | A no-credit check that every spec is placed in an epic | `.kiro/hooks/story-needs-epic.json` | Fired in the Kiro IDE; does not run under Crew (see below) |
| Hooks | GoodVibes capture and a turn log, both shell commands | `.kiro/hooks/evidence.json` | Built and tested with simulated input; not yet run in Kiro |
| Evidence reporter | Logs what the property tests catch | `.kiro/scripts/property-reporter.mjs` | Wired into the test run; tested with a deliberate failure |
| Analyze Requirements | Kiro's built-in review of a requirements document | Kiro IDE | Used on the first story |
| Kiro Crew | A hosted crew that implements a story's tasks | AWS, launched with `kirocrew cloud launch` | First job started November 13 |
| MCP | An Animates MCP server for makers | Epic and first story specified | Not built yet |
| Powers | Packaging the epic layer and the onboarding guide | Planned | Not started |

## Before November 13

Kiro produced the requirements, design and tasks for the whole proof of concept in one spec, `dead-reckoning`, after long discussion. Kiro credits ran out during the build, so Claude carried out many of the tasks from that spec, reading the same steering through `AGENTS.md`. The spec held up as the contract when the executing agent changed.

## November 13, 2026

### Morning: a checkpoint

With the proof of concept working, we reviewed how we were using Kiro. The full review is in the [checkpoint](kiro-checkpoint-2026-11-13.md). The main findings:

- One spec had become the whole application, so new features had no home.
- Strategy discussions kept turning into requirements.
- We had used specs and steering, and little else.

The plan that came out of it: epics above specs, a crew working from them, an MCP server for makers, and automatic evidence.

### An epic layer for Kiro

Kiro's specs are a good shape for a feature. A product needs a level above. We added one from Kiro's own parts, without changing Kiro:

- **Vision, then epics, then stories.** A story is an ordinary Kiro spec. An epic is one page in `docs/epics/`.
- **Two skills and an agent.** The `story` skill makes the epic the first question when a spec is started. The `epic-page` skill and the `epic` agent discuss and write the epic.
- **One line of steering and one hook** keep it dependable.

Claude wrote these files. Everything they produce is written by Kiro.

**It took five runs in the Kiro IDE to get right,** and each run changed the instructions:

1. **It worked, but felt like a survey.** Kiro's own Spec agent loaded our skill unprompted and handed the epic to our agent. The agent asked for one sentence, wrote a press release and asked us to approve it. We rewrote the epic as a discussion: research, a point of view, open questions, then the page.
2. **The order was wrong.** Kiro asked about the feature before the epic. We made it epic first, then story.
3. **Our wording made Kiro hang.** We had written "hand over to the spec workflow". The agent read that as "start a new spec session", which queued behind itself. We reworded it to stay in the current session.
4. **Slow, and a list with no way out.** The agent researched for a minute, then offered six product areas with no way to describe our own. We made it ask first and research second, and required every list to end with "Something else".
5. **The flow we wanted.** One tool call, then the epic question. The agent came back with what it had found in the code, a proposed shape, a real tension about who may approve physical actions, and four questions.

The lesson we would pass on: the wording of a skill decides the experience. The same layer went from a survey to a design discussion, and from a hang to a working flow, through changes to its instructions alone.

Screenshots of all five runs are in the [evidence folder](evidence/2026-11-13-epic-layer/README.md).

### The first epic and story, written in Kiro

- **Epic:** [Animates MCP](../epics/animates-mcp.md). Technical makers connect Kiro or another agent to one World to help set it up, while approvals stay in Animates. Kiro broke it into stories on its own.
- **First story:** `agent-world-permissions`, the authority boundary the other stories stand on.

Two things worth recording about the spec:

- **We questioned the design and it got simpler.** The first design built an OAuth authorization server inside Animates. We asked Kiro whether a copied, expiring, revocable token would meet the requirements. It checked its own MCP documentation, confirmed Kiro supports a static bearer header, listed what we would lose, and recommended the token. The OAuth server moved to a later story in the same epic.
- **The documents did not get shorter.** Removing a subsystem took requirements from 109 criteria to 165, because Kiro specified the replacement just as thoroughly. Kiro's specs do not shrink when the architecture does. We stopped refining the documents and decided to control scope at the task level instead.

The first run of this flow cost about 84 credits and 24 minutes for an epic and a requirements document.

### Afternoon: Agile Crew

A laptop does not have the memory to run Kiro Crew alongside everything else, so we launched one in AWS with Crew's own launcher, `kirocrew cloud launch`. It created a 32 GB machine with no open inbound ports, installed the Crew gateway and signed Kiro in.

Claude then prepared the machine for this project:

- A scoped GitHub token that reaches only this repository.
- A throwaway PostgreSQL container for the database tests, with no production credentials on the machine.
- A clone, a build, and the migrations applied.

**The crew machine can verify its own work.** The full suite passes there: 46 test files and 286 tests, including the database and row-level-security tests. Getting there surfaced something no agent had been told: the tests fail to load on a fresh clone until `npm run build` has run. We added that to `AGENTS.md`.

**The first job.** In a Crew mode chat on the conductor agent, we asked for task group 1 of `agent-world-permissions` on its own branch, ending in a pull request and no merge. The conductor read the spec, recorded the goal in its work ledger, and wrote a brief for a crew member that carried over every rule, quoted the three tasks with their requirement numbers, and told the crew member to read the existing code conventions first. The crew member started by creating the branch.

The outcome of this job is not recorded yet.

What we learned about Crew on the first day:

- **Crew reads the repository's `.kiro/` folder.** Our `epic` agent appeared in Crew's agent list.
- **Crew does not run a project's hooks.** It cannot confirm a checkout is trusted, so only hooks installed on the crew machine itself run. Our evidence hooks will have to live there.
- **An old Kiro CLI drops an agent's own prompt.** The machine came with a CLI older than Crew wanted, and Crew warned that the conductor was running without its prompt. This first job tests the plumbing more than the conductor's judgement.
- **Tool approval is per session.** Trusting the conductor's tools did not extend to its crew member.

### Evening: evidence that collects itself

While the crew worked, Claude built the logging the checkpoint asked for. None of it uses a model call.

- **What the property tests catch.** A Vitest reporter appends a line to `evidence/property-catches.jsonl` whenever a fast-check property fails: the property, the shrunk counterexample, the seed, the commit and the agent that ran the tests.
- **GoodVibes capture.** A Prompt Submit hook saves each request to a local inbox that git ignores. This is the first half of GoodVibes; the sync that folds requests back into a spec comes later.
- **A turn log.** A Stop hook records each turn locally.
- **A usage log.** `npm run kiro:usage` rolls those up into `kiro-usage-log.md`, with counts and names only.

The first time the usage log ran, it told us something we had not measured: of the eleven correctness properties in the foundation design, one has a test that names it. The nine properties of the new story have none yet, which is expected, since the crew is still on its first task group.

## Open threads

- Run the two evidence hooks in a real Kiro session and confirm what Kiro passes to them.
- Write tests for the foundation properties that have none.

- Record the result of the crew's first job, and review its pull request against the spec.
- Update the Kiro CLI on the crew machine and repeat the job, to see the conductor with its prompt.
- Install the evidence hooks on the crew machine.
- Try the epic layer in an empty project, where the agent has no code to research.
- Give the crew agile roles and a board, once one bot works.
