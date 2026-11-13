# Kiro Checkpoint: November 13, 2026

Two weeks into the build we have a proof of concept working.  Next we need to step back to review how we are using Kiro, what the project now needs that it did not need at the start, and what to change. This document records that review and the plan that came out of it.

Items marked *Agreed* are decided. Items marked *Open* still need a decision.

Related: [planning brief](README.md), [official rules reference](official-rules.md), and tasks 12.2 and 12.4 in `.kiro/specs/dead-reckoning/tasks.md`.

## How we have used Kiro so far

- **Spec-driven from the start.** Kiro produced the requirements (625 lines), design (1,106) and tasks (464) in `.kiro/specs/dead-reckoning/`, after long discussion before any building. Its execution history is in `tasks.meta.json`.
- **Correctness properties.** The design reduces the requirements to eleven properties. fast-check tests exist for some of them in `packages/application` and `packages/hardware-probes`.
- **Steering.** Three documents carry the product vision, the world canon and the daily episode format. All three load as always-on context.
- **Execution moved to a second agent.** Kiro credits ran out during the build, so Claude carried out many of the tasks from the Kiro spec, reading the same steering through `AGENTS.md`. The spec and steering worked as a contract that another agent could follow. There was no disruption which is notable.

## What worked

- Discussing the product at length before building, and having that discussion end in requirements, a design and a task list.
- The spec held up as the source of truth when the executing agent changed.
- Properties gave the tests a purpose beyond coverage.

## What did not work

- **Strategy turns into requirements.** Conversations about app strategy, business strategy, go-to-market and marketecture get pulled into requirements, because producing requirements is what the spec flow does.
- **One spec became the whole app.** The process is the same for a feature and for an entire product, so the first spec covered everything. A second spec then feels like it belongs inside the first.
- **The spec drifts.** Later requirement and strategy discussions are not reliably folded back in. `tasks.md` shows 7.6 to 7.8 (approval sheet, action timeline, autonomy setting) as not done, although those features are committed.
- **No planning layer.** There is nowhere to hold initiatives, epics, or a board of features across specs.
- **We have used a narrow slice of Kiro.** No hooks, custom agents, MCP, powers or Crew yet. We focused first on proof of concept before investing cycles in those. Nothing records what the property tests catch, and `pbtResults` is empty.
- **Hooks should be used with care.** Documentation-upkeep and refactoring hooks ran on every change and slowed development last year. They were valuable but can be used later in the build to avoid overhead while we innovate and change quickly.

## What the project needs now

- **A way for makers to add devices.** Animates is for makers, and adding a device should be something they can do with their own tools.
- **Room for several features in parallel.** The new-device flow, Cottage Guardian and remaining episode work each need their own scope.
- **A record of what our tools catch,** kept automatically, so we can describe the effect of Kiro from evidence and not from memory.
- **A team of agents for the remaining work,** now that the foundation is built.

## The plan

### 1. Animates MCP server and Kiro power — *Agreed, the centerpiece*

Extend the platform so a maker can add a device from inside Kiro and not just from the Animates UI.
- An MCP server exposes an Animates World setup to Kiro: the device registry, the Channel, observations, Check now and Try it.
- A Kiro power bundles that server with steering on how to write a device definition.
- A maker opens Kiro and says "add my smart light switch". Kiro specs it, writes the definition and tests it on the real device. Our uninstalled light switches are the first device added this way.

Tasks:

- [ ] Read the current Kiro power and MCP documentation and confirm the formats.
- [ ] Write this as its own Kiro spec.
- [ ] Build the MCP server.
- [ ] Package the power.
- [ ] Add the light switch through the power, end to end.

### 2. One spec per feature — *Agreed*

Each remaining feature gets a small Kiro spec of its own. This fixes the one-spec problem going forward and gives us a direct comparison between spec-driven and unstructured work. Each spec is a story inside one of the epics in item 3.

### 3. An epic layer above the specs — *Agreed*

Kiro's requirements, design and tasks are a good shape for a feature. A product needs a layer above that. We treat a Kiro spec as one **story**, and add two levels on top:

- **Vision:** one guiding document for the whole product. `product-vision.md` already plays this part.
- **Epics:** a few large areas of the product under the vision, each with many stories.
- **Stories:** each one an ordinary Kiro spec.

#### An epic comes out of a discussion

Writing an epic is a design conversation, the same as writing requirements. The agent acts as a product partner:

- **It researches first:** the vision, the other epics, the existing specs, and what is already built.
- **It arrives with a point of view:** what it understood, how the area fits the strategy, and the tensions or gaps it sees. Then it asks a few open questions.
- **It discusses before writing:** it pushes back and offers alternatives, and writes only once the direction is agreed.

The page that results is short, with three parts:

- **The epic:** two short paragraphs. Who it is for and what changes for them, then why it matters now. This is where strategy and go-to-market live, so they have a home that is not `requirements.md`. The epic is done when what it describes is true.
- **Not in this epic:** a short list of what is deliberately left out, so an epic cannot grow into the whole product.
- **Stories:** the Kiro specs that deliver it, each with a link and a status.

We keep the process light on purpose. Kiro's spec flow gets people building quickly, and an epic should not put a heavy requirements process in front of that. One or two rounds of discussion is usually enough, and it happens inside the same session that starts the spec.

Our first version asked for one sentence and wrote a press release from it. The first run in Kiro showed that this felt like filling in a survey, so we changed it to the discussion above. An announcement headline, in the spirit of Amazon's working-backwards press release, is now optional.

Architecture is not a part of every epic. A story's architecture lives in its `design.md`, and product-wide architecture lives in the vision. A cross-cutting architecture change can be an epic of its own.

#### Our epics so far

This list will grow.

| Epic | What it covers | First stories |
|---|---|---|
| **Foundation (proof of concept)** | Everything built up to this checkpoint | One story: the existing spec, frozen |
| **Mates and the Channel** | Characters, memory, the Director, conversations | Arrive as changes are needed |
| **Devices and Bodies** | The registry, Controllers, and hardware such as Moulder and Scullery | Arrive as changes are needed |
| **World management** | Configuring and managing Worlds | Arrive as changes are needed |
| **Tools and MCPs** | Ways to work with Animates from other tools | World Configuration MCP; the Kiro power that packages it |
| **Feed management** | Daily episodes: the feed, approval, publishing | Outstanding episode work |
| **How we build with Kiro** | Our own development practice | Epic layer; GoodVibes; evidence logging; Agile Crew and its board |

#### The foundation is frozen

The existing spec stays as the record of the proof of concept. To keep old requirements from confusing people, agents or GoodVibes:

- The spec gets a header saying it is frozen and describes what was built up to November 13.
- Steering tells agents that frozen specs are not edited, and GoodVibes never syncs into one.
- When a change touches something only the foundation covers, it opens a story in the right epic, and that story notes which foundation requirements it replaces.

Areas such as World management come out of the foundation this way, one change at a time.

#### Building it

Kiro's documentation describes feature specs and bugfix specs, and no parent layer or custom spec types. So we build the epic layer from the parts Kiro does give us:

- [ ] **Epic files** in `docs/epics/`, one page per epic. The epic links to its stories, so Kiro's own spec files stay untouched and flat, and one story can serve more than one epic.
- [ ] **An epic-page skill** that holds the epic conversation and format: research, a point of view, discussion, then the page and the first stories.
- [ ] **A story skill.** Epic first, then story. When we start a new spec, Kiro's first question is the epic: pick an existing one from the list, create a new one, or none. A new epic is discussed and written first and broken into its stories. Then we pick the story, and the normal spec flow takes over.
- [ ] **One line of steering** that tells Kiro to load the story skill before anything else whenever a spec is started, so the epic question always comes first.
- [ ] **A check that costs nothing.** A hook runs a small script when Kiro creates a spec and reminds it if the spec is in no epic and was not marked as standalone.
- [ ] **An Epic agent:** a custom agent that can be picked when starting a session, beside Kiro's Spec and Plan. It acts as product owner, loads the product vision, and can write only in `docs/epics/`, never in a spec.
- [ ] **Scoped steering:** load the world canon only when touching characters or episodes.
- [ ] Freeze the current spec as described above, with its checkboxes corrected against what is committed.
- [ ] Package the two skills as a Kiro power, so other Kiro users can install the epic layer from a GitHub link.

### 4. Automatic evidence — *Agreed*

Avoid using a model call as it can slow development cycles.

- [ ] A test reporter that, when a property test fails, appends the property number, the shrunk counterexample, the seed, the commit and the agent that ran the tests to a log in the repository.
- [ ] A turn-end hook in Kiro that appends one line per session to the Kiro Usage Record (task 12.2): spec and task, agent, hooks fired, MCP tools used.
- [ ] Map each of the eleven properties to its test and fill the gaps on the pure ones: outcome classifier, single execution, approval binding.
- [ ] Run the property tests through Kiro so the results are recorded.

### 5. Hooks, kept few — *Agreed*

#### "GoodVibes"

Once a spec is built and you can see the result, plans change. You ask for a small change here and another there, and the requirements quietly fall behind. We think this is how most people work after the first build, so we support it instead of fighting it.

A code change alone cannot tell us whether a requirement changed or the code simply drifted. The request that led to the change can. GoodVibes hook captures the request:

- [ ] **Capture.** A Prompt Submit hook runs a small script that saves each request, with its time and session, to a local inbox. It is a shell command, so it uses no credits and adds no wait.
- [ ] **Sync.** A slash command asks Kiro to read the inbox and the code changes since the last sync, then propose updates to the spec: amended requirements with a dated note quoting the request behind each, and tasks ticked or added. We review the proposal before it is applied.
- [ ] **Nudge.** A turn-end hook that offers to sync once the inbox has grown, with a yes or not-now choice.
- [ ] The inbox holds raw chat, so it stays out of the public repository and outside `.kiro`. Only the reviewed spec updates are committed.
- [ ] Confirm what a Prompt Submit hook receives; the documentation names the `USER_PROMPT` environment variable for shell commands.

Kept alongside it:

- [ ] The evidence logger in item 4.

Considered and dropped, because the history shows no real problem:

- Migration documentation: 12 of 13 migration commits already updated `MIGRATIONS.md`.
- Canon and capability-claim checks: one instance of drift found, which does not justify a hook.

Deferred: documentation hooks, until the Astro site and guides exist.

### 6. Agile Crew — *Agreed*

Kiro Crew becomes the agile team that works from the epic layer in item 3.

What we learned about Crew: it is open source and self-hosted, runs on the Kiro CLI, and draws on the same Kiro plan. It has persistent bots with goals and memory, schedules, hooks, MCP integrations, and Projects that turn a description into a spec and run it. It has no board or epic hierarchy. Apps are a manifest, a React page, skills and crons.

- [ ] **The team.** Persistent Crew bots with agile roles, each understanding how epics, stories, requirements, design and tasks relate: a product owner for epics, a planner who orders the stories, developers who run a story's spec, and a tester who owns the correctness properties.
- [ ] **The board.** A Crew app that reads the epics and specs from the repository and shows epics, stories and tasks as a board, with the state of each. The repository stays the source of truth; the board is the view.
- [ ] **Shared conventions.** The bots use the same steering and the same epic format as the Kiro IDE, so work can move between the IDE and the Crew.
- [ ] Read the Crew app and bot documentation and confirm the formats first.

We considered Crew earlier as the loop that drives the Mates and it did not fit; that loop is now built in Animates.

Crew ships a built-in app called Agent Worlds, which is unrelated to Animates Worlds. We should keep the two names clearly apart when we describe our work.

Considered and dropped: running the daily episodes on Crew. Episodes are a feature for every Animates maker, so Animates produces them itself.

## Open decisions

None at this checkpoint. We build the epic layer first, since everything else is planned through it, then the MCP server and power as its first new stories.

## Housekeeping noticed during the review

- The GitHub repository is private and has no license file. Both are needed before submission.
- The 4,000 hackathon Kiro credits are not yet requested. The request deadline is December 1, 2026 at 12:00 p.m. PT; the submission deadline is December 4 at 2:00 p.m. PT.

## Sources

- [Kiro Crew overview](https://kiro.dev/crew/)
- [Kiro Crew documentation](https://kiro.dev/docs/crew/)
- [Kiro Crew capabilities](https://kiro.dev/docs/crew/capabilities/)
- [Kiro Crew hooks](https://kiro.dev/docs/crew/capabilities/hooks/)
- [Kiro Crew repository](https://github.com/kirodotdev/KiroCrew)
- [Kiro custom agents](https://kiro.dev/docs/custom-agents/creating/)
- [Kiro hooks](https://kiro.dev/docs/hooks/actions/)
- [Kiro hook types](https://kiro.dev/docs/hooks/types/index)
- [Kiro specs](https://kiro.dev/docs/specs/)
- [Kiro powers](https://kiro.dev/docs/powers/)
- [Kiro skills](https://kiro.dev/docs/skills/)
- [Kiro steering](https://kiro.dev/docs/steering/)
