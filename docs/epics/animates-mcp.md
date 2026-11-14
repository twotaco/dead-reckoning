# Animates MCP

Status: proposed

## The epic

Animates MCP is for technical makers who want Kiro or another MCP-compatible agent to help set up a World without giving that agent control of the whole World. A maker can connect a named agent, grant revocable permissions for one World, and use it to guide device and Mate onboarding, make reversible setup changes, and run checks. Animates remains the place where the maker reviews and approves consequential changes and physical actions.

This matters now because adding an unfamiliar real device is where Animates can become useful to makers and prove that its registry can grow through their work. The first usable journey starts even when the device is absent from the registry: Kiro drafts a reusable Device Model with no household secrets, the maker adds the private Installed Device to a World, and Animates tests the proposed capabilities against that exact unit before presenting them as available. It builds on the existing registry proposal, World setup, Controller connection, Check now, Try it, and approval surfaces while preserving the boundary between shared device knowledge and private household configuration.

## Not in this epic

- Broad external-agent control of Mate personalities, memories, the Channel, Scenarios, heartbeats, or autonomy.
- Assigning an existing Mate to a different Body or moving devices and Mates between Worlds.
- Letting an external agent approve its own consequential changes or physical actions.
- Organization-wide or cross-World agent access, implicit permissions, or non-revocable credentials.
- A comprehensive device catalog, automated registry moderation, or generalized connector marketplace.
- Unattended discovery and installation of arbitrary devices, or treating connectivity alone as proof that a capability works.

## Stories

- [Agent connection and World-scoped permissions](../../.kiro/specs/agent-world-permissions/) — in progress. A maker connects a named MCP agent, grants only setup permissions for one World, sees what it can do, and can revoke it.
- MCP OAuth onboarding — planned. Provide standards-based OAuth onboarding and automatic client authorization later, separate from the current static-bearer Agent connection and World-scoped permissions story.
- Setup-focused Animates MCP tools — planned. A connected agent can inspect the selected World and registry, guide reversible device and Mate setup, and send approval-requiring decisions back to Animates. Decided: an agent can never do more than its owner could do in the Animates web app at that moment. Each tool names the least Organization Role its owner must hold, matching the web app's rule for the same action, so a tool that drafts or changes setup needs an owner who can edit World setup there. The owner's current role is checked on every request, so a demotion takes effect on the agent's next request, and the Access Manifest shows each tool the owner's role no longer allows as unavailable, with that reason.
- Draft a missing Device Model — planned. When a device is absent from the registry, Kiro can draft a reusable, secret-free Device Model while keeping the maker's connection details and household data in the private Installed Device.
- Verify the exact Installed Device — planned. The maker connects the real unit and runs Check now and bounded Try it checks so each claimed capability receives an honest, exact-device status and evidence.
- Kiro guided-onboarding package — planned. Kiro receives the instructions and workflow needed to carry one device from registry search through model drafting, private installation, optional Mate creation, approval, and verified checks.
