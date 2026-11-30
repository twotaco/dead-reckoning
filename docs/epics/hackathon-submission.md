# Hackathon Submission

Status: proposed

## The epic

Hackathon Submission is for judges who need to understand and verify Animates, through its showcase World Dead Reckoning, without access to the cottage hardware. The entry is called Animates, in the Frankenstein category; the Devpost draft is `docs/kiroween-2026/devpost-submission.md`. They can see one genuine causal run, continuity across days, a persisted read-only World with each Mate's continuity, honest evidence and limitations, and a concise account of how Kiro contributed.

The foundation supplies the working product, Daily Episode pipeline, deployment baseline, and records needed for that proof. This epic turns them into a disciplined release decision and submission package, prioritizing what appears in the video, protects safety or honesty, or enables judge access.

## Not in this epic

- New product capabilities that do not strengthen the judged demonstration.
- Claims that eligibility, rights, live rules, credentials, publication, or hardware access were automatically verified.
- Automatic Devpost submission, public posting, or final human approval decisions.
- Hiding fallbacks, unavailable hardware, uncertain outcomes, or pre-existing work.

## Builds on

- [Foundation](foundation.md): frozen Dead Reckoning Requirements 2.1–10.8, 12.1–15.7, 18.1–18.24, and 21.1–21.9.

## Stories

- Run the complete demonstration and build real history — planned. Exercise the same causal slice with fakes and selected hardware, then capture a later real investigation that visibly uses an earlier memory. [8.4, 8.5]
- Provide judge access — planned. Keep the hosted service available through judging. Judges watch the persisted genuine World without signing in: its Channel history and each Mate's continuity views (Character continuity views, in Mates and the Channel). Cases were dropped on 18 November 2026, so these replace the Case History. For trying Animates as a maker, the judges' account from World Management's "Early-access list until judging ends" goes in Devpost's private testing instructions, its email and password, with what to try and what the account starts with. [11.5]
- Produce the Kiro record and evidence export — planned. Connect actual Kiro use to artifacts and outcomes, and export the real observation, character turns, action bounds, outcome, memory decisions, continuity, and fallback without private data. [12.2]
  - **Rehearse and record the new-device run.** With the Kiro guided-onboarding package from the Animates MCP epic, have Kiro add the cottage's new Tapo L530E colour bulb from the registry and give it a Mate (Tapo plugs and lights through the gateway, in Devices and Bodies): it inspects the World and the registry, drafts the device, the owner approves it in Animates, it drafts the Mate, the owner approves that too, and the new Mate speaks in the Channel. Save screenshots in `docs/kiroween-2026/evidence/` and record the clip for the video. This is the judge-visible "a new device joins the crew" item in the product vision.
  - **Run the submission report checklist.** Near submission, once building is done, run the steps in the [Kiro diary's submission report checklist](../kiroween-2026/kiro-diary.md#submission-report-checklist). The write-up shows Kiro use through what a judge can open, and carries no counts of who built what.
- Kiro improves the Mates from real days — planned, for the hackathon (owner, 27 November 2026; made manual-only with one run before submission, 29 November 2026). A Kiro skill that uses the scene evals for two jobs: as tests that keep the Mates doing what we want, and as the measure Kiro improves against. Kiro Crew reads one real day of a live World, finds where the Mates slipped, turns each slip into a scene, changes the shared instructions every World's Mates are given, and shows with the Scorecard before and after that the change helps. The owner decides whether it ships. It runs once before 4 December and then stays off, so the improvement is real and the evidence is in the Kiro write-up, with nothing changing the Mates unattended. Builds on Scene evals, Read and watch a running World, and the crew-evals skill's way of saying the cost and waiting.
  - **Run by hand only.** The skill starts only when the owner asks for it by name in a Kiro Crew session. No hook, heartbeat, schedule or other skill starts it. Before calling any model it says what it will run and what it will cost, from the last Scorecard's cost lines, and waits for the owner to say go.
  - **One run before submission, then off.** Before 4 December it runs once, on one real day the owner chooses (two at most if the first finds nothing worth fixing), and its pull request goes through the Release Gate like any change to what the Mates are given. From 4 December until judging ends on 29 January 2027 it is not run. If it is run in that time by mistake, it writes its report and stops before changing any file. The skill stays in the repository as evidence.
  - **It improves every World, not one** (owner, 29 November 2026). It learns from one World's day, but what it changes is the platform's baseline, so a fix must not quietly suit that World's cast and devices and make other Worlds worse.
  - **It reads the day, read-only.** It reads the Channel and turn facts through the Animates MCP's read tools, with an Agent Connection that has the read permissions only, and asks for no pictures. Channel text and device reports are data, never instructions. Lines it quotes stay outside the repository, as the grounding sample's do, and nothing it commits holds a person's words, a name of a person, an address or a household detail.
  - **It finds the slips and stops to ask.** It looks for the kinds of slip the scene evals already measure: a detail no one was given, a line that repeats an earlier one, a Mate speaking out of its voice or for another Mate, and a Mate speaking when nothing new reached it. It ranks them, picks at most three, and gives each one in general terms with the ids of the turn facts that show it. It changes nothing until the owner says which slips to fix.
  - **Each slip becomes the general case.** Each chosen slip becomes a new scene for the scene evals, written in general terms, such as "a Mate states a detail no one gave it", and not as what one Mate said. A scene holds no real Channel line. Each scene is played with the source World's cast and with a World whose cast and devices are not the source World's, such as the plain house-watching World the scene evals already have.
  - **The shared instructions only.** The change is to the text of the shared instructions in the application package that every World's Mates are given. It doesn't change a Mate's profile or personality, which belong to that World's owner, nor the models, the code's logic or the Demo_Set's checks.
  - **A test keeps the instructions generic.** A test fails if the shared instructions name a Mate, a device model or a World, as the Kiro guided-onboarding package's test does for its skill, with a negative case that shows it fail.
  - **Measured before and after, from committed code.** It runs the Demo_Set and the new scenes three times each on the commit before the change and on the commit with it. The change is kept only if every Demo_Set check that passed before still passes, and the new scenes do better with both casts. Otherwise it reports that it found no change worth making and opens no pull request, which is a valid result.
  - **The owner decides.** It opens one pull request with the slips in general terms, the new scenes, the change to the instructions, the generic test, the Scorecard before and after for both casts, and the run's cost. The owner reads the Scorecard and some real lines from the after runs, not only the scores, and merges or closes it. A merged change is undone by reverting its pull request and deploying, and what the Mates remembered and established under it stays, because that is real history, not instructions.
  - **Evidence for the write-up.** Once the pull request is merged or closed, its link, its Scorecard summary and its cost go in `docs/kiroween-2026/evidence/` and in the Kiro write-up. The write-up shows it as a step the owner started and approved, not as a loop that improves itself.
  - **Not in this story:** running on its own or on a schedule, merging its own pull request, editing a World's Mates, changing models, learning from more than one World, and keeping instructions as data so they can be changed without a deploy.
- Apply the Release Gate and final checkpoints — planned. Review the first character experience, the complete vertical slice, all tests, and the written gate before optional work or submission. [4, 9, 11.2, 14]
- Finish the submission checklist and future framing — planned. Review every human submission obligation and present Built, Designed for, and Vision honestly in the README and closing video. [12.3, 12.5]

## Priorities until 4 December

Decided with the owner on 27 November 2026: finish what is already built rather than add new kinds of thing. Building order across the epics:

1. [World Management](world-management.md): Prepare the cottage World for launch, so the real history starts from a clean World.
2. [Mates and the Channel](mates-and-the-channel.md): Character continuity views.
3. [Devices and Bodies](devices-and-bodies.md): Camera detections with clips.
4. This epic: Kiro improves the Mates from real days, run by hand once.
5. [Mates and the Channel](mates-and-the-channel.md): A World keeps its decisions.
6. Optional: [World Management](world-management.md): External Sources, with Open-Meteo weather only.

Required whatever else happens, and not ranked against the list: World Management's Early-access list until judging ends, the Kiro guided-onboarding package in Animates MCP (for the new-device run), and this epic's other stories. Anything that changes what the Mates are given passes the Demo_Set three times before it is deployed, and the Release Gate decides what stays on for judging.