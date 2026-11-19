# Animates MCP

Status: active

## The epic

Animates MCP is for technical makers who want Kiro or another MCP-compatible agent to help set up a World without giving that agent control of the whole World. A maker can connect a named agent, grant revocable permissions for one World, and use it to guide device and Mate onboarding and make reviewable setup changes, and later to run checks. Once the World is running, the same agent can read what happens in it, help the maker find out why a Mate said or did something, and catch up on what the devices noticed while nobody was looking. Animates remains the place where the maker reviews and approves consequential changes and physical actions.

This matters now because adding an unfamiliar real device is where Animates can become useful to makers and prove that its registry can grow through their work. Today the journey starts from a device already in the registry: the agent inspects the World and the registry, drafts the device and a Mate for it, and the maker approves each in Animates before anything changes. Drafting a reusable Device Model with no household secrets for a device the registry lacks, and testing its capabilities against the exact unit before presenting them as available, come next. It builds on the existing registry proposal, World setup, Controller connection, Check now, Try it, and approval surfaces while preserving the boundary between shared device knowledge and private household configuration. Reading a running World matters for the same makers: the first live runs showed Mates stating details nothing had told them, and today the only way to see why is to read logs by hand.

## Not in this epic

- External-agent control of Mate personalities, memories, Scenarios, heartbeats, or autonomy.
- An external agent speaking in the Channel, or acting in a World in any other way beyond setup. Reading the Channel and diagnostics is in this epic; speaking is a later decision.
- Assigning an existing Mate to a different Body or moving devices and Mates between Worlds.
- Letting an external agent approve its own consequential changes or physical actions.
- Organization-wide or cross-World agent access, implicit permissions, or non-revocable credentials.
- A comprehensive device catalog, automated registry moderation, or generalized connector marketplace.
- Unattended discovery and installation of arbitrary devices, or treating connectivity alone as proof that a capability works.

## Stories

- [Agent connection and World-scoped permissions](../../.kiro/specs/agent-world-permissions/) — done. A maker connects a named MCP agent, grants only setup permissions for one World, sees what it can do, and can revoke it.
- [Setup-focused Animates MCP tools](../../.kiro/specs/setup-focused-animates-mcp-tools/) — done. A connected agent can inspect the selected World and registry, guide reviewable and detachable device and Mate setup, and send approval-requiring decisions back to Animates. Decided: an agent can never do more than its owner could do in the Animates web app at that moment. Each tool names the least Organization Role its owner must hold, matching the web app's rule for the same action, so a tool that drafts or changes setup needs an owner who can edit World setup there. The owner's current role is checked on every request, so a demotion takes effect on the agent's next request, and the Access Manifest shows each tool the owner's role no longer allows as unavailable, with that reason.
- [Read and watch a running World](../../.kiro/specs/read-and-watch-a-running-world/) — done. A connected agent can read a World's Channel and diagnostics, and catch up on what happened since it last looked. It never writes, speaks or approves. Decided:
  - **Read the Channel.** Each entry with what the web page doesn't show: why the speaker woke (its device, being named, a member, or the Director), the observation and picture that started it, and the model, tokens and time the turn took.
  - **Why a Mate said something.** For each Mate turn, the facts that Mate was given (observations, pictures, memories and messages it was shown), next to what it said, so a statement that matches nothing it was given can be found. Animates does not record these today, so this story starts recording them for new turns, with a retention limit; older turns show that it wasn't recorded.
  - **Device and Gateway health.** Recent observations, check results with their reasons, and when each Gateway and board was online.
  - **Spend.** Model usage per day and per Mate.
  - **Catch up.** "What happened since" a point the agent names, so an agent that connects now and then sees everything in order, with nothing missed and nothing twice. Notifying a client that stays connected is optional, and the design decides it.
  - **Permissions.** New read permissions for the existing connection screen, separate and off by default: read the Channel, read diagnostics (turn facts, health and spend), and see pictures. Pictures are the most private and are only ever short-lived links. Each tool follows the epic's rule that an agent never sees more than its owner could see in the web app at that moment, checked on every request, and the Access Manifest lists these tools like the setup ones.
  - **Untrusted text.** Channel text, device summaries and anything a device reported reach the agent as data, and the tool descriptions say so, so an agent never takes them as instructions.
  - **Generic.** It works for any World, Mate and device, from the registry and stored records, with nothing written for one character or one device.
- [Kiro guided-onboarding package](../../.kiro/specs/kiro-guided-onboarding-package/) — in progress. The next story, and how this epic is shown. A Kiro power with steering and one skill that carries a connected agent through what the four setup tools already do: connect, inspect the World and the registry, draft a device from the registry, draft a Mate for a device, wait for the maker's approval, and point the maker to Check now. It needs no new tool. When a device's model is not in the registry, Kiro tells the maker to add it in the web form, because drafting a model is the next story. It is done when a maker with Kiro can add a device and its Mate to a World without reading the tool list.
- Draft a missing Device Model — planned. A stretch goal for the hackathon: start it only once the guided-onboarding package is done, by about 27 November 2026, and otherwise it follows the hackathon. When a device is absent from the registry, Kiro can draft a reusable, secret-free Device Model while keeping the maker's connection details and household data in the private Installed Device. Where the device described itself at setup (Devices and Bodies), the draft starts from that answer.
- Verify the exact Installed Device — planned. After the hackathon: the web app already has Check now and Try it, so this adds an agent route to them later. The maker connects the real unit and runs Check now and bounded Try it checks so each claimed capability receives an honest, exact-device status and evidence.
- MCP OAuth onboarding — planned. After the hackathon. Provide standards-based OAuth onboarding and automatic client authorization later, separate from the current static-bearer Agent connection and World-scoped permissions story.
