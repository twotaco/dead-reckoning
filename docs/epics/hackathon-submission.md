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
- Kiro improves the Mates from real days — planned, for the hackathon (owner, 27 November 2026). A Kiro skill, run by hand and never on a heartbeat. Kiro Crew reads a day of the live World through the Animates MCP's read tools (the Channel and turn facts), picks the worst slips, such as a detail no one was given, a repeated line or a voice that broke, turns each into a scene for the scene evals, changes the shared instructions every World's Mates are given, runs the Demo_Set three times, and opens a pull request with the Scorecard before and after. The owner reviews and merges. Before 4 December it runs on one or two real days, and its pull requests are evidence for the Kiro write-up. From 4 December until judging ends on 29 January 2027 the code does not change, so it only writes its report and its proposed pull request, merged after judging. What the Mates learn while running, in their memories and World facts, is the product working and not a code change. Each run is one Crew session and three rounds of the Demo_Set, and its cost is reported with the pull request. Builds on Scene evals and Read and watch a running World.
  - **It improves every World, not one** (owner, 29 November 2026). It learns from one World's real days, but what it changes is the platform's baseline, so a fix must not quietly suit that World's cast and devices and make other Worlds worse.
  - **The shared instructions only.** Its pull request changes only the instructions every World's Mates are given. It never edits a Mate's profile or personality, which belong to that World's owner.
  - **A test keeps the instructions generic.** A test fails if the shared instructions name a Mate, a device model or a World, as the Kiro guided-onboarding package's test already does for its skill.
  - **Each slip becomes the general case.** A slip is written as a scene in general terms, such as "a Mate states a detail no one gave it", not as what one Mate said. The scene is played with a cast and devices that are not the source World's as well as with the source World's own, and the Scorecard before and after shows both.
- Apply the Release Gate and final checkpoints — planned. Review the first character experience, the complete vertical slice, all tests, and the written gate before optional work or submission. [4, 9, 11.2, 14]
- Finish the submission checklist and future framing — planned. Review every human submission obligation and present Built, Designed for, and Vision honestly in the README and closing video. [12.3, 12.5]

## Priorities until 4 December

Decided with the owner on 27 November 2026: finish what is already built rather than add new kinds of thing. Building order across the epics:

1. [World Management](world-management.md): Prepare the cottage World for launch, so the real history starts from a clean World.
2. [Mates and the Channel](mates-and-the-channel.md): Character continuity views.
3. [Devices and Bodies](devices-and-bodies.md): Camera detections with clips.
4. This epic: Kiro improves the Mates from real days, run by hand once or twice.
5. [Mates and the Channel](mates-and-the-channel.md): A World keeps its decisions.
6. Optional: [World Management](world-management.md): External Sources, with Open-Meteo weather only.

Required whatever else happens, and not ranked against the list: World Management's Early-access list until judging ends, the Kiro guided-onboarding package in Animates MCP (for the new-device run), and this epic's other stories. Anything that changes what the Mates are given passes the Demo_Set three times before it is deployed, and the Release Gate decides what stays on for judging.