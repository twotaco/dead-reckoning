# Implementation Plan: Kiro guided-onboarding package

## Overview

This plan adds the power folder and a test that keeps it consistent with the tools. It changes no server or web code, so no migration is needed. Group 1 writes the files, group 2 adds the tests, and group 3 is the owner's live run in Kiro.

Each group ends with `npm run build`, `npm run lint` and `npm test` passing. Run `npm run build` before `npm test`. Database tests run only when `POSTGRES_TEST_DATABASE_URL` is set: point it at a throwaway local PostgreSQL with every migration applied (never production), forward the variable on the `npm test` command line, and report the full count and that none were skipped. No existing test is changed.

## Tasks

- [x] 1. The power folder
  - [x] 1.1 Check the layout, then write the manifest and MCP configuration
    - Check Kiro's current power documentation for where a steering file lives in a power that uses `plugin.json`. If it is not `steering/` at the power's root, use the place it names, or fold the rules into the skill and drop the steering file (see the design). Record the answer in the PR.
    - Create `powers/animates-onboarding/plugin.json` (name `animates-onboarding`, version `0.1.0`, description, author, keywords, repository and licence as in `kiro-epics`) and `powers/animates-onboarding/mcp.json` as in the design.
    - _Requirements: 1.1, 1.2_

  - [x] 1.2 Write the skill
    - Create `skills/add-device-and-mate/SKILL.md` with the six sections in the design, including the branch for a Mate for a device already in the World, using only the tools in the design and no tool that does not exist.
    - _Requirements: 1.5, 2.1–2.3, 3.1–3.4, 4.1–4.6, 5.1–5.3, 6.1–6.6, 7.1–7.4_

  - [x] 1.3 Write the steering file and the install page
    - Create `steering/animates-onboarding.md` with the rules in Requirement 8.
    - Create `README.md`: what the power does, install steps in Kiro, creating the Agent Connection with the four setup permissions, `ANIMATES_AGENT_TOKEN`, a plain statement that the default `https://animates.world/mcp` does not answer today and the maker must use the endpoint shown in the Agent access tab (dropped on 2026-11-18, see 3.2), first steps, and a line that the package has not yet been run in Kiro. Name no button or status for verifying a device.
    - _Requirements: 1.3, 1.4, 7.1, 8.1–8.4, 10.3_

  - [x] 1.4 Checks for group 1
    - Run `npm run build`, `npm run lint` and `npm test`. The existing `src/kiro-power.test.ts` must pass unchanged.
    - _Requirements: 1.1_

- [x] 2. Tests that keep the package honest
  - [x] 2.1 Write `apps/api/src/mcp/animates-onboarding-power.test.ts`
    - Cover the checks in the design table, reading tool names from `SETUP_TOOLS` and `ACCESS_MANIFEST_TOOL_NAME`.
    - Add the cottage-name check: the skill, steering file and README must not name Moulder, Scullery, Deep Focus, Roomba or Tapo.
    - Add one negative case per check that builds a bad input in memory (for example a skill text that names `draft_device_model` outside a "does not use" sentence, a header with a literal token, or a text that names Moulder) and shows the check fails, so the checks are known to bite.
    - _Requirements: 9.1–9.6_

  - [x] 2.2 Checks for group 2
    - Run `npm run build`, `npm run lint` and `npm test`. Report the number of tests that ran and that database tests were not skipped.
    - Tests that prove this group: `apps/api/src/mcp/animates-onboarding-power.test.ts` (manifest, skill frontmatter, `mcp.json`, tool names, credential shape, no cottage names, negative cases).
    - _Requirements: 9.1–9.6_

  - [x] 2.3 Match Kiro's plugin loader (added 2026-11-20)
    - The installed power showed "mcp.json has an unsupported or missing $schema, so no MCP servers were loaded" and no steering. Kiro's plugin loader loads only a `plugin.json` power's manifest, skills and `mcp.json`.
    - Add the Agent Plugins MCP `$schema` and `"type": "streamable-http"` to `mcp.json`. Move the steering file's rules into the skill's first section, "Rules for this connection", and delete `steering/`. Update the README's file table, and add the line that a running Kiro does not see a variable set after it started.
    - Update the test: `mcp.json` checks the `$schema`, no other top-level field and the server type; a new check that there is no `steering/` folder and the skill has its rules section; the steering file leaves the tool-name and cottage-name checks.
    - Run `npm run build`, `npm run lint` and `npm test`.
    - _Requirements: 1.1, 1.2, 8.1–8.4, 9.2, 9.3, 9.6_

- [ ] 3. Live run in Kiro: needs the owner
  - [ ] 3.1 Install the power and run it once
    - Owner: in Kiro IDE (the build recorded in `docs/agent-access/kiro-static-header-smoke.md`, or the current one, recorded with the run), reinstall or update the power after task 2.3 so Kiro loads its MCP server, then install `powers/animates-onboarding/`, set `ANIMATES_AGENT_TOKEN` from an Agent Connection with the four setup permissions, and ask Kiro to add a device from the registry and a Mate for it. Approve each proposal in the Agent proposals panel, in the Agent access tab of the World page.
    - Use the default endpoint in `mcp.json`, `https://animates.world/mcp`. It is the one the Agent access tab shows.
    - This run can be the hackathon's new-device run: have Kiro add the new device from the registry and then give it a Mate in the same session, so one run covers this task and the recorded clip.
    - Record exactly what the device page offers for verifying a new device: a button (and its label), an automatic status, or only Try it.
    - Also try one device whose model is not in the registry, and one connection missing a draft permission.
    - Check that the power's page in Kiro lists the `animates` MCP server with no component issues. Note whether the skill started on the maker's request, and whether the skill's wording matches the page.
    - _Requirements: 10.1_

  - [ ] 3.2 Record the run
    - Owner, or the worker with the owner's notes: add the record to `powers/animates-onboarding/README.md` (Kiro build, result per step, surprises, no credential) and replace the "not yet run" line. Put the exact words for verifying a device, as recorded in 3.1, into the README and the skill. Drop the endpoint warning only if the default address now answers. (Dropped on 2026-11-18: `https://animates.world/mcp` answers since that day's deploy.) Fix the skill where the run showed it was wrong, and mark the story done in the epic page.
    - _Requirements: 10.2, 10.3_
