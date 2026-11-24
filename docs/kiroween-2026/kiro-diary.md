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
| Skills | `good-vibes`, which folds captured requests into the specs after the owner approves | `.kiro/skills/good-vibes/` | First sync ran on November 16 in the Kiro CLI; three requirements added ([evidence](evidence/2026-11-16-goodvibes-first-sync/README.md)) |
| Evidence reporter | Logs what the property tests catch | `.kiro/scripts/property-reporter.mjs` | Wired into the test run; tested with a deliberate failure |
| Analyze Requirements | Kiro's built-in review of a requirements document | Kiro IDE | Used on the first story |
| Kiro Crew | A hosted crew that implements a story's tasks | AWS, launched with `kirocrew cloud launch` | Delivered the whole first MCP story, nine task groups as pull requests #1 to #9, by November 14 |
| MCP | An Animates MCP server for makers | `POST /mcp` in production | Live since November 14; Kiro IDE connects to it with a per-World token |
| Powers | `kiro-epics` packages the epic layer and GoodVibes; an Animates power for device onboarding comes later | `powers/kiro-epics` | Installed and run in a fresh project on November 14 |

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

**The result.** The crew delivered task group 1 as [pull request #1](https://github.com/twotaco/dead-reckoning/pull/1): the MCP dependency pinned to an exact version with a guard against drift, the immutable transport configuration, the Agent Client types with the six-value permission catalog, and contract tests. It worked on its own branch, left `main` alone, ticked its tasks and stopped where it was told to.

It also reported its own doubt. The crew member flagged that its version guard found the dependency through a fixed relative path and might break under a different install layout.

**The review.** Claude reviewed the branch and re-ran everything on the crew machine before the pull request was opened. Four things came out of it:

- **The crew's test run had skipped the database tests.** It reported 345 passing. With the test database connected, 380 run. The tests skip silently without the database address, so the crew had no way to notice.
- **The linter had not been run.** One unused import failed it.
- **The version guard was brittle,** as the crew had suspected.
- **The crew could not open its own pull request.** Its GitHub token lacked that permission.

We sent the first three back to the conductor. The crew fixed them on the same branch in one round, using Node's module resolution for the guard, and reported lint clean and 380 of 380 tests with the database. That round took 5 minutes 27 seconds and 1.67 credits. While fixing lint it also corrected two lint errors that were already on `main`, in files outside its task.

What this showed us about working with a crew:

- **A good brief carries the rules.** The conductor's handoff repeated every constraint, and the crew member kept all of them.
- **A crew verifies what it is told to verify.** It ran the tests we named and not the linter we did not. The checks have to be written down where every agent reads them.
- **Silent skips are the dangerous kind.** A test that skips without a database looks the same as a test that passes.
- **Review is still a human-and-agent job.** The crew's report was accurate about what it did. What it had not done only showed up when someone else ran the checks.

What we learned about Crew on the first day:

- **Crew reads the repository's `.kiro/` folder.** Our `epic` agent appeared in Crew's agent list.
- **Crew does not run a project's hooks.** It cannot confirm a checkout is trusted, so only hooks installed on the crew machine itself run. Our evidence hooks will have to live there.
- **An old Kiro CLI drops an agent's own prompt.** The machine came with a CLI older than Crew wanted, and Crew warned that the conductor was running without its prompt. This first job tests the plumbing more than the conductor's judgement.
- **Tool approval is per session.** Trusting the conductor's tools did not extend to its crew member.
- **A crew needs a name.** The machine had no git identity, so the first commits are authored as "EC2 Default User". We set it to "Kiro Crew" afterwards, so its work is labelled in the history.

### Evening: evidence that collects itself

While the crew worked, Claude built the logging the checkpoint asked for. None of it uses a model call.

- **What the property tests catch.** A Vitest reporter appends a line to `evidence/property-catches.jsonl` whenever a fast-check property fails: the property, the shrunk counterexample, the seed, the commit and the agent that ran the tests.
- **GoodVibes capture.** A Prompt Submit hook saves each request to a local inbox that git ignores. This is the first half of GoodVibes; the sync that folds requests back into a spec comes later.
- **A turn log.** A Stop hook records each turn locally.
- **A usage log.** `npm run kiro:usage` rolls those up into `kiro-usage-log.md`, with counts and names only.

The first time the usage log ran, it told us something we had not measured: of the eleven correctness properties in the foundation design, one has a test that names it. The nine properties of the new story have none yet, which is expected, since the crew is still on its first task group.

### Evening: Moulder finds the rhino

Moulder's body is a Raspberry Pi Zero W with a camera, wired by USB to a Roomba 960. This was the first time anything drove it. Claude did all of it from the Mac, over SSH to the Pi; Kiro was not involved.

**The instruction, word for word:** "try using the pi on teh camera to navigate the roomba in the room to find the stool that looks like a rhino"

**What happened:**

1. **Survey.** Claude spun the Roomba in place in seven steps of about 47° and took a photo at each. The rhino stool showed up beside the sofa in two of them.
2. **Aim.** It turned back 70° to put the rhino in the centre of the frame.
3. **A surprise.** It drove 40 cm "forward" and the rhino got smaller. The camera faces the Roomba's rear.
4. **Approach.** It reversed 1 m, corrected its aim by 7°, and reversed another 0.9 m, with a photo after each move.
5. **Stop.** It parked about 0.9 m from the stool, with the rhino filling the frame, instead of bumping it.

![The rhino stool, seen from Moulder's camera at the end of the run](evidence/2026-11-13-moulder-finds-rhino/01-rhino-stool-found.jpg)

What made it possible, found the same evening:

- **The Roomba's micro-USB port is a plain serial port.** It needed no driver on the Mac or the Pi, and it speaks iRobot's Open Interface at 115200 baud.
- **Each wheel takes its own speed.** That is full steering, which the Roomba's Wi-Fi control does not give.
- **The wheel encoders are accurate.** Every straight leg landed within 1 cm of the commanded distance, and spins overshot by 1 to 2°.
- **USB carries data only.** It does not charge the Roomba, and the Roomba does not power the Pi.

What it showed us:

- **Claude was the navigator.** Each step was a photo, a look, and a choice of the next move. Nothing on the Pi recognises a rhino yet.
- **Reversing is blind to touch.** The bumper and proximity sensors are on the front, so backing toward a target relies on the camera and the cliff sensors.
- **The camera is loose.** Some survey photos came out tilted.

### Late evening: keeping the crew signed in

Group 2 nearly did not happen. The crew's machine had been signed in with a free Kiro account, which ran low on credits after group 1. What followed took most of the evening, and is worth recording because anyone running a hosted crew will meet some of it.

- **Updating the Kiro CLI to the latest version broke every crew session.** Crew asked for at least 2.33.1, and the update jumped to 3.3.0, which no longer accepts an option Crew passes when it starts an agent. Pinning 2.35.2, the version Crew's own source names, fixed it.
- **An organization (IAM Identity Center) account would not start sessions.** Every chat failed after 90 seconds waiting for Crew's tool servers. Crew's own issue tracker has the same symptom open. Reading Crew's source let us test the account directly, and the root cause turned out to be simpler: Kiro refused the user outright ("User is not authorized to make this call"), most likely because the seat was pending removal. The 90-second timeout was only how Crew reported it.
- **What worked:** signing the Kiro CLI on the crew machine in with the same account the Kiro IDE uses, and leaving Crew's own sign-in vault empty so Crew uses the CLI's sign-in. The crew and the IDE now share one credit balance.

What we would tell another team:

- **Test the account before the tool.** One prompt through the Kiro CLI on the machine would have found the real problem hours earlier than debugging Crew did.
- **Pin versions on a crew machine.** "Update to the latest" is the wrong instruction when two tools have to agree.
- **We chose Kiro credits over running the crew on Amazon Bedrock,** even though Bedrock is covered by our AWS credits. On Bedrock, Crew hands each turn to a different engine, so the work would no longer be done by Kiro, and our epic layer in `.kiro/` might not apply. Bedrock stays a disclosed fallback if credits run out.

## November 14, 2026

### The crew finishes the first MCP story

Between the evening of November 13 and the afternoon of November 14, Kiro Crew built all nine task groups of `agent-world-permissions`. The result is live: a maker connects an agent to one World with named permissions, an expiry, rotation and revocation, and the agent can ask what it has been granted. The suite went from 380 tests to 619.

**The loop was the same for every group.** We gave the conductor a short prompt: one task group, its own branch, the next free migration number, the checks in `AGENTS.md`, a pull request and no merge, then stop and report anything the spec did not settle. The crew did the work and ticked its tasks. Claude reviewed each pull request and re-ran it against a database built from empty, which the crew's machine does not allow it to do itself. The prompts stayed short because the spec, the ticked `tasks.md` and the merged code carried the context from one group to the next.

**What the reviews caught:**

- **A database function that trusted its caller (group 2).** It returned a connection chosen by its arguments, so any session could have asked for another agent's connection. Claude showed it with a query; the crew rewrote it to read only from the verified request.
- **A collision from parallel work (group 5).** While the crew worked, new migrations landed on `main` for other features and the agent migrations were renumbered. The crew's new migration took a number that was now in use. Git flagged only a text conflict; the clash only showed up when the migrations ran from empty.
- **A small bug for later (group 5).** The helper that decides whether an approval is out of date treated every date as identical. Nothing used it yet, so the fix went into the next group's prompt.

**The crew followed the spec where our prompt was wrong.** In group 5 we told it the agent should see only what it could use right now. The spec said to list every permission granted, each marked available or not, so a grant is never mistaken for a working tool. The crew followed the spec. That is the behaviour we want: the spec is the contract, and a prompt does not override it.

**Sessions, not a Bot.** Midway we asked whether one of Crew's always-on Bots would do better than a new session per group, since a Bot keeps context between tasks. For this story, no: the context already lived in the repository, and the pause between groups was where review caught problems. We plan to try a Bot on the next story.

### Kiro connects to what the crew built

The last check of the story was a live one: Kiro IDE 1.4.86 as the MCP client of Animates in production. We created a connection in the new Agent access tab, gave Kiro the token, and asked it what access it had. It named the World, the agent, the expiry, and six permissions, all granted and none yet available. We then rotated the token, which cut the old one off at once and left the "last used" time alone until the new token's first success, and revoked it, which held across a restart of the service. The record is in [the runbook](../agent-access/kiro-static-header-smoke.md).

**Kiro found a problem no test had.** The first connection failed with `Unexpected token '<'`. A mistyped token got the expected refusal, after which Kiro looked for an OAuth sign-in under `/.well-known/`. The site answered those addresses with the web app's HTML page, and Kiro tried to read it as JSON. The final task group made those addresses return a JSON "not found", so a client now sees a plain authentication failure. Two small screen fixes from the same run went in with it.

**One rule carried forward.** The crew noticed that an agent keeps working if its owner is demoted. That is harmless for an agent that can only read its own access, and not for the setup tools that come next. We wrote the rule into the epic, beside the next story: an agent can never do more than its owner could do in the web app at that moment. The `story` skill brings the epic into the requirements discussion, so the next spec starts from that decision instead of meeting the question by accident.

### The epic layer in a fresh project

The epic layer had only ever run in this repository. In the evening we installed it as a power, `kiro-epics`, in an empty project and started a spec with "Let's build an MCP factory."

**It did not ask about an epic.** Kiro asked its own two questions and its requirements sub-agent wrote nine requirements, about 11 credits, none of them tied to an epic. Adding the phrases people use to start specs to the power's activation keywords changed nothing. In a Spec session, Kiro's Spec agent goes straight into its own flow without checking installed powers. In this repository the layer had always worked because of an always-on steering file that a fresh project does not have, and a power cannot install one.

**The fix uses Kiro's own steering.** The `story` skill now writes `.kiro/steering/epics.md` first, and the power's README says to type "set up epics in this project" once. After that, a plain "i want to build an mcp factory" led to an epic discussion: Kiro said the project gave it nothing to build on, asked four questions, and turned "MCP factory" into an MCP registry with six stories, leaving MCP generation out on purpose. A new spec session then asked which epic and which story, with a recommendation, before any of Kiro's own spec questions.

Screenshots and the files Kiro wrote are in the [evidence folder](evidence/2026-11-14-epic-layer-fresh-project/README.md).

## November 15, 2026

### Epic Board: the plan as a board, with the chat beside it

Over November 14 and 15 Kiro Crew built [Epic Board](https://github.com/twotaco/epic-board), a Crew app that shows every spec of a Kiro project as a card under its epic, in Planned, In progress and Done, read only from `main`. Kiro wrote most of the specs in the IDE, and crew conductors wrote the rest. Conductors started from the board itself built them, and we reviewed and merged every pull request.

**Clicking a card starts the work.** A conductor writes the spec or builds the next task group and opens a pull request. Its chat opens beside the board, so approving, answering and steering happen without leaving it. The card shows the state of the story's work, not of one chat: a card reads Working while a worker builds, even when the conductor itself is waiting ([07](evidence/2026-11-14-epic-board/07-chat-sidebar-worker-state.png)).

**Trying Crew on Bedrock.** Partway through, we switched the crew's harness from Kiro to Amazon Bedrock, to see how Crew works on its other backend. Each turn now shows its cost in dollars where it showed Kiro credits, both visible in one chat ([08](evidence/2026-11-14-epic-board/08-credits-then-bedrock-cost.png)). On Bedrock the turns are run by Claude Sonnet 4.6, not by Kiro, as the November 13 entry expected, and the commits say so: [#32](https://github.com/twotaco/epic-board/pull/32) is the first whose commit carries `Co-Authored-By: Claude Sonnet 4.6`. Everything up to [#31](https://github.com/twotaco/epic-board/pull/31) was built by the crew on Kiro. The specs are still written by Kiro in the IDE.

**An edge case the board taught us.** We asked one story's conductor to build another story, and the board kept showing that story as not started, because a card follows only the chat started from it. Progress still showed, since the column comes from the tasks on `main`, but the live state appeared on the wrong card.

**Every story done, and back on Kiro.** By the evening all eight stories of the epic were in Done ([10](evidence/2026-11-14-epic-board/10-board-in-crew-design.png)). Midway, Bedrock's daily token limit for Claude Sonnet 4.6 ("Too many tokens per day") stopped the crew in the middle of a job, and chats started on Bedrock stayed bound to it. We switched the harness back to Kiro: the three build groups of "Board design" were built by the crew on Kiro, at under a credit per conductor turn. While the crew was blocked, Claude finished the host checks and two small fixes from the Mac, and pointed one card's record at a fresh conductor by hand.

## November 16, 2026

### Reading a live World through the MCP

The second MCP story, "Read and watch a running World", gives a connected agent read access to a World: the Channel, why each Mate spoke, what it was given before it spoke, device health and model spend. Kiro Crew on Bedrock wrote the spec from the epic, started from its card on Epic Board ([#35](https://github.com/twotaco/dead-reckoning/pull/35)), and built groups 1 and 2 ([#36](https://github.com/twotaco/dead-reckoning/pull/36), [#37](https://github.com/twotaco/dead-reckoning/pull/37)). When Bedrock's daily token limit stopped the crew, Claude fixed group 2 after review and built groups 3 and 4 ([#39](https://github.com/twotaco/dead-reckoning/pull/39), [#40](https://github.com/twotaco/dead-reckoning/pull/40)), so the crew's Bedrock use would not eat into the Mates' quota.

**The first client was Claude.** Once it was deployed, we created a read-only connection to the cottage and Claude connected from Claude Code. It read all 1,550 Channel messages since November 6, and the inputs behind individual Mate turns. The record is in [the runbook](../agent-access/read-tools-claude-code-check.md).

**It found why the dialogue circles.** The Mates sounded right but went in circles: each motion event set off the same exchange, and the same complaints came back for hours. The turn facts showed the cause. Each memory restated how the Mate sounded rather than what it had learned, so a Mate was handed a dozen copies of its own catchphrase every turn. We had suspected memory; the MCP showed it in the inputs. The finding went into the epic as evidence, and Claude wrote the spec for Grounded memory and continuity from it.

**Measured, not guessed.** The same read tool now scores freshness, the share of each Mate's lines that repeat no phrase of its own: Moulder 57%, Scullery 67%, Deep Focus 70% over the day. The memory work will be judged by whether that goes up.

### GoodVibes runs for the first time

We have captured every request in a git-ignored inbox since November 13, one file per session. Today we ran the sync for the first time, with `/good-vibes all` in a Kiro CLI session, across 8 sessions and 598 requests from Claude Code and Kiro.

**What Kiro's skill did.** It followed the skill's steps without help: it dropped the requests that cannot change a product (reviews, git help, logs, questions), matched the rest to commits, sorted each one, found the owning spec through `docs/epics/` and the frozen spec's index, and stopped to ask before editing anything. It read about 25 candidate requests closely and proposed three changes.

**What it found.** Three behaviours had been built from requests and written in no spec: the gateway panel hiding its install line once connected, a running gateway adopting a changed login without a restart, and the Director reporting a refused proposal in the Channel. They are now requirements 2.8 and 4.4 of `home-gateway` and 6.6 of `mates-choose-to-move`, each with the request and commit in a "Changes from iteration" table. It also kept the frozen `dead-reckoning` spec untouched, as the steering requires.

**What it chose not to change.** Layout and wording, a removed cooldown that a story already covers, fixes that restore the written requirement, and a visit cap that nobody asked for. It named each one instead of silently skipping it.

**What we learned.** Sessions that are still open keep adding requests while a sync runs, so the sync marks must record the last request actually reviewed, not the last one in the file. We corrected that during this run. The details, with counts and limits, are in [the evidence](evidence/2026-11-16-goodvibes-first-sync/README.md).

## November 18, 2026

### animates.world, and a build the deploy caught

**The address.** Until today the service answered only on the long address that ECS Express Mode gave it. Kiro, in a Kiro CLI session, moved the domain's DNS to Route 53, requested the certificate, added it to the load balancer and pointed `animates.world` at the service. Before the switch it copied the records that were still in use from the old DNS: the domain's Google mail, and the three DKIM records of the verified Amazon SES identity. The records of two retired projects were left behind. The owner changed the name servers at the registrar and added the new address to Supabase Auth. The steps, every resource id and how to undo them are in `infra/aws/DOMAIN.md`.

**No cutover day.** The owner asked for both addresses to keep working, so nobody has to remember to switch. `/mcp` now accepts the public address and the service's own address ([#68](https://github.com/twotaco/dead-reckoning/pull/68)), and agents connected with the long address carried on unchanged. One unknown was whether a deploy would undo the load balancer change, because Express Mode manages that rule. The address was added to the rule's own host list instead of a copied rule, and after the next deploy it was still there.

**A build the deploy caught.** The first deploy of the day failed in the Docker build. The onboarding power's new test sat in the root `src/` folder and imported the API's source, and the root build compiles that folder before the workspace packages exist. Crew's worker and the review both ran the checks on machines where the packages were already built, so they passed. A clean build in a fresh clone reproduced the failure, and moving the test beside the tools it checks fixed it (`1cdedc9`). The lesson for the checks: build once from a fresh clone before reporting.

## November 19, 2026

### A silent morning, diagnosed from 100 km away

**What happened.** No Mate spoke for 11 hours, while the camera's own app sent the owner 5 to 10 pet alerts. Claude, in Claude Code, found and fixed both causes in one session, without anyone at the cottage:

1. **It read the World through the Animates MCP.** `read_events_since` showed the camera still sending a picture every 30 minutes, but nobody had spoken since before the night's release. The server log then showed the one motion event being refused by the database: the release's migrations had not been run. The owner ran them.
2. **It asked the Gateway.** Over the cottage's private network, the Gateway's log showed one motion event since 05:00. It also showed the camera dropping the event connection a few times an hour, day and night.
3. **It asked the camera.** Using the Gateway's own code and the login already kept on that computer, it asked the camera what it can report. The answer was motion, people, line crossing, intrusion, tampering, and the maker's own smart event. The Gateway was listening only for motion.
4. **It fixed the Gateway.** The Gateway now keeps every event the camera sends and reports every kind of detection with a picture. Claude wrote the tests, committed the change and installed it on the cottage computer, then restarted the Gateway remotely.
5. **It watched the fix work.** The next motion reached the World, and within ten seconds Deep Focus described the first-light picture and Moulder answered.

**What made it possible.** The MCP gave an outside agent the World's own view of the night. The Gateway's own code doubled as a diagnostic tool. The kept pictures showed the camera had turned to follow something between routine shots.

**What we learned.** A release that adds migrations isn't live until they have run, so a deploy should say when the database is behind the code. The Gateway's new event record is how we will learn what a pet alert looks like.

## November 25, 2026

### Voyager mode: a Mate's brain on a phone charger, two hours from anyone

**The constraint.** Moulder's brain is a Raspberry Pi Zero W riding on the Roomba, powered by a phone-style power bank. It lasts about four days. The cottage is two hours' drive away, so every charge is a trip. We wanted ten days to two weeks, and the rule for the whole night was the one deep-space missions live by: assume nobody is coming.

**What the Pi was doing for nobody.** Claude, in Claude Code, read the running board over SSH and found a headless robot paying for things it would never use:

- An HDMI port powered and waiting for a screen.
- Bluetooth on, and a login prompt drawn on that missing screen.
- The driver for a microphone HAT we had removed days earlier, still loading at every boot.
- Every request to Animates building a brand-new encrypted connection, 4 to 5 times a minute. Measured on the Pi: **1.24 s** for a request that had to set up the connection, **0.28 s** on a kept one. About a second of CPU and radio, every time.

**Shedding the load, Voyager-style.** One reboot turned off what a headless body doesn't need: HDMI (the kernel's own switch, since the usual `hdmi_blanking` and `tvservice` don't work under the modern display stack), Bluetooth, the activity light, the stale driver, name discovery and the screen login. The camera and everything the Mate uses still work. Then the radio, the biggest drain: the board now keeps one encrypted connection open, asks Animates to hold each request up to 50 seconds instead of 20 (the load balancer allows 60), and checks its settings every 5 minutes instead of every minute once nothing has moved for 5 minutes. Commands and moves still arrive at once.

**What we chose not to do, and why.**
- Pin the CPU at its slowest. During a move the board reads its bumpers and cliff sensors 20 times a second with a 50 ms deadline, and the existing governor already idles at the slowest speed.
- Keep logs in RAM only. If the power bank dies, so does the record of what killed it.
- Power the Pi from the Roomba. The 960's only control port is micro-USB with the Pi as host, so power flows the wrong way.

**The same night, the other half of "nobody is coming".** A Roomba left in normal mode off its dock falls asleep after about five minutes, and then answers nothing on USB, not even Start. With nobody near it, we let it sleep and tried its Wi-Fi: one "stop" command woke it without moving it, and the board took control again. The board now does that by itself whenever the Roomba stops answering. Every red "error" that evening turned out to be our own missed-return alarm, and the board now puts the lights back to normal once the alarm has played.

**What we expect, and what we'll measure.** Our estimate is roughly a fifth less power from the first reboot and more from the radio changes, which would stretch four days to about five or six. Two weeks on this power bank needs either switching the Pi off between check-ins, which needs a small timer board, or a bigger bank. The open thread is a USB power meter reading before and after, so the write-up can give real numbers.

## Submission report checklist

Run this once, when building is done and before the write-up is final. It turns what we already record into the numbers the write-up uses. Nothing here needs a scheduled job, and none of it adds a file to git except the first three items.

1. Recount `evidence/crew-activity.json` from Crew's own records and GitHub, including the served model per session if Crew records it.
2. Copy any new property-test catches from the crew machine's checkout into `evidence/property-catches.jsonl`.
3. Run `npm run kiro:usage` to regenerate `kiro-usage-log.md`.
4. Count merged pull requests by builder from `gh` and the commit trailers (`Built with Kiro Crew`, `Co-Authored-By: Claude …`). Mark the early pull requests, which carry no builder marker, as inferred. Put the table in the write-up and do not commit it as a separate file.
5. Count specs, steering files, hooks, agents, skills, epics and powers from `.kiro/`, `docs/epics/` and `powers/`.
6. Note the Kiro credits used from the usage screen, with the date.
7. Leave `.goodvibes/` and `~/.claude/` in place until every step above is done.

What to leave out of the committed evidence: per-model quality scores, review rounds or defects per model, per-pull-request costs, and anything copied from chat. State the reason for each change of tool once, in the write-up.

## Open threads

- Let a card follow work on its story that another conductor started, for example by its branch.

- Turn Moulder's camera to face the Roomba's front and fix it in place, so it drives toward what it sees with its bumper leading.
- Move the look-and-move loop onto the platform, so a Mate can do what Claude did by hand.

- Measure the Pi's power draw with a USB meter before and after the Voyager-mode changes, for the write-up.
- Write tests for the foundation properties that have none.

- Make the database tests fail loudly when a crew is expected to run them.
- Install the evidence hooks on the crew machine.
- Around December 1–2, once building is done, run the [submission report checklist](#submission-report-checklist).
- Try a Bot on the next story, "Setup-focused Animates MCP tools", stopping at every pull request for review.
- Give the crew agile roles and a board, once one bot works.
