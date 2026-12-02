# Design Document: Kiro guided-onboarding package

## Overview

This story adds one folder, `powers/animates-onboarding/`, and one test file. It changes no server code, no web page, no migration and no tool. A maker installs the folder in Kiro. Kiro then follows a skill that calls the four setup tools in a fixed order and stops at each point where only the maker can act.

## Architecture

```
maker: "add my Tapo camera"
  Kiro: animates_access_manifest      which World, which tools may I use
  Kiro: inspect_world_setup           what is already there, which Gateway
  Kiro: inspect_registry              which model slug is this
  Kiro: draft_device_setup            one proposal   ──►  maker approves in Animates
  Kiro: inspect_world_setup           is the device listed now
  Kiro: draft_mate_onboarding         one proposal   ──►  maker approves in Animates
  Kiro: inspect_world_setup           is the Mate in the device now
  Kiro: tells the maker to verify the device on its page, then stops
```

### Plugin layout and the one unverified part

`plugin.json`, `skills/` and `mcp.json` follow the Agent Plugins 1.0.0 layout, which is the form `kiro-epics` already ships in. Where a Kiro power keeps a steering file inside that layout is not defined by the Agent Plugins specification, which lists only the manifest, skills and `mcp.json` as portable parts. The design therefore uses `steering/` at the power's root, the folder Kiro powers have used, and task 1.1 checks it against Kiro's current power documentation before the files are written. If Kiro does not load a steering file from there, the rules move into the first section of the skill and the steering file is dropped. That is a change to one file and to Requirement 1.1, recorded in the PR. Group 3 confirms it on a real Kiro.

(Dated 2026-11-20: confirmed. Kiro IDE's plugin loader reads a `plugin.json` power's manifest, skills and `mcp.json`, and nothing else, so the steering file was dropped and its rules are now the skill's first section, "Rules for this connection". The same loader refused the first `mcp.json` because it had no `$schema`; see `mcp.json` below.)

## Components and Interfaces

### What exists already

- `apps/api/src/mcp/setup-tools.ts`: the four tools, with their names, argument limits and the untrusted-text sentence. `SETUP_TOOLS` exports the list. The draft tools store a Review Request and return `reviewRequestId`, `revision`, `status` and a message. They never apply anything.
- `apps/api/src/mcp/mcp-dispatch.ts`: `animates_access_manifest` (`ACCESS_MANIFEST_TOOL_NAME`).
- The draft refusals the skill must handle: model not in the registry, Gateway not found, device already has a Mate, ten open proposals, and a replaced proposal that is not the agent's own open proposal.
- `apps/mission-control/src/AgentProposals.tsx`: the "Agent proposals" panel, in the Agent access tab of the World page, where the maker approves or declines. `apps/mission-control/src/AgentAccess.tsx`: the connection screen, the endpoint and the configuration the maker copies (`clientConfiguration`).
- The "Add a device model" form was removed on 2026-11-21 (commit 9553559, The registry fills itself). Until a model can enter the registry from the device itself, only the Animates team adds models.
- `docs/agent-access/kiro-static-header-smoke.md`: the Kiro build and header format already shown to work for a static bearer.
- `powers/kiro-epics/`: the existing power. It uses the Agent Plugins layout (`plugin.json`, `skills/`), is built by `.kiro/scripts/build-power.mjs`, and is checked by `src/kiro-power.test.ts`.

### What is new

| Item | Where |
|---|---|
| Manifest | `powers/animates-onboarding/plugin.json` |
| MCP configuration | `powers/animates-onboarding/mcp.json` |
| Skill | `powers/animates-onboarding/skills/add-device-and-mate/SKILL.md` |
| Install page | `powers/animates-onboarding/README.md` |
| Consistency tests | `apps/api/src/mcp/animates-onboarding-power.test.ts` |

Unlike `kiro-epics`, this power's skill is written in place. It is not copied from `.kiro/skills/`, so `build-power.mjs` and `src/kiro-power.test.ts` do not change.

### `mcp.json`

```json
{
  "$schema": "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json",
  "mcpServers": {
    "animates": {
      "type": "streamable-http",
      "url": "https://animates.world/mcp",
      "headers": { "Authorization": "Bearer ${ANIMATES_AGENT_TOKEN}" }
    }
  }
}
```

This is the configuration already shown in `docs/agent-access/kiro-static-header-smoke.md`, with the two fields Kiro's plugin loader requires: the Agent Plugins MCP `$schema`, at the same version as `plugin.json`, and the server `type`. Without them Kiro loads the power but no MCP server. The loader also refuses any other top-level field, and any server field other than `type`, `url` and `headers`. And `https://animates.world/mcp` is the endpoint the Agent access tab shows. (Dated 2026-11-18: until that day's deploy the address did not answer, and the README warned the maker and pointed to the Agent access tab. It answers now, so the README no longer warns.)

### Skill `add-device-and-mate`

Frontmatter: `name: add-device-and-mate`, and a `description` that says when to use it ("Add a device or a Mate to an Animates World through the connected Animates MCP tools") so Kiro loads it for the maker's request. Body, in order. First a branch: when the maker asks for a Mate for a device already in the World, Kiro calls `inspect_world_setup`, asks which device if several match, stops if the device already has a Mate, and otherwise goes to step 4 with the identifier read there (Requirement 6.6).

1. **Check the connection.** `animates_access_manifest`. Name the World. Stop with a plain message when a needed tool is missing, unavailable or denied (Requirements 1.5, 2).
2. **Look.** `inspect_world_setup`, then `inspect_registry`. Ask when several models match. If none: the registry-miss message and stop (Requirements 3, 5).
3. **Propose the device.** `draft_device_setup`. Tell the maker where to approve. Wait for the maker to say it is approved. Confirm with `inspect_world_setup` (Requirement 4).
4. **Propose the Mate.** Ask for name, who they are and traits. `draft_mate_onboarding` with the device identifier read in step 3. Say that the maker can rename, detach or remove a Mate later in Animates, and that Kiro cannot. Wait. Confirm with `inspect_world_setup` (Requirement 6).
5. **Hand over.** Verify on the device page, in the words recorded by the owner's run; board connection in Animates; stop (Requirement 7).
6. **When a draft is refused.** A table from each refusal message to what Kiro tells the maker and does next. Only a mechanical fix (a field over its length limit) is resubmitted as a fresh draft, with a note of what changed; any other correction is asked of the maker first (Requirement 4.5, 4.6).

The skill names `draft_device_model` and `request_device_check` once, in a sentence saying Kiro does not use them.

### Rules section of the skill

The skill's first section, "Rules for this connection", holds the rules from Requirement 8 and a list of what Kiro can and cannot do with these tools. It was first a steering file with `inclusion: always`; Kiro loads no steering from a `plugin.json` power, so it moved into the skill on 2026-11-20. The rules now load with the skill, when the maker asks to add a device or a Mate, which is the only work the package does. Outside the skill, the tool descriptions still say that returned text is data, and the server still checks every call.

## Data Models

This story adds no data model and no migration; the files it adds are listed under What is new, and the shape of `mcp.json` is shown under Components and Interfaces.

## Correctness Properties

### Property 1: The package never holds a credential

For any file in the Onboarding_Package, it contains no credential: `mcp.json` names only the `animates` server and takes its bearer token from `${ANIMATES_AGENT_TOKEN}` in the environment, and no file holds text shaped like a token or key.

**Validates: Requirements 1.2, 8.3.**

Not yet a property-based test; checked by `apps/api/src/mcp/animates-onboarding-power.test.ts`, "configures only the animates server with the token read from the environment" and "holds no text shaped like a credential".

### Property 2: The package names only tools Animates offers

For any tool name the skill puts in backticks, that name is one of the setup tools module's exports or `animates_access_manifest`, except `draft_device_model` and `request_device_check` in a sentence saying Kiro does not use them.

**Validates: Requirement 9.2.**

Not yet a property-based test; checked by `apps/api/src/mcp/animates-onboarding-power.test.ts`, "names only tools that Animates offers".

## Error Handling

The package has no runtime. The risk is Kiro doing the wrong thing, so the guard is the skill's text and the server's own checks: every draft is validated and stored as a proposal by the existing server code, and only the maker's approval in Animates changes the World. A skill that is wrong can waste the maker's time. It cannot add a device, because the server refuses any change an agent has not been granted and the maker has not approved.

- A needed tool that is missing, unavailable or denied: Kiro stops with a plain message (Requirements 1.5, 2).
- A model not in the registry: Kiro says it can't be added from here and to ask the Animates team, and stops. It does not pick a near model.
- A refused draft: the skill maps each refusal message to what Kiro tells the maker and does next. Only a mechanical fix (a field over its length limit) is resubmitted as a fresh draft, with a note of what changed; any other correction is asked of the maker first (Requirement 4.5, 4.6).
- A Mate asked for a device that already has a Mate: Kiro stops.

## Testing Strategy

`apps/api/src/mcp/animates-onboarding-power.test.ts` sits beside the tools it checks, so it compiles after the workspace packages it depends on. (Dated 2026-11-18: it first sat in `src/`, where the root `tsc` build compiled it before those packages were built, which broke the build on a fresh checkout.) It reads the files and checks:

| Check | Requirement |
|---|---|
| `plugin.json` has `$schema`, a valid `name`, version, description, author and keywords | 9.1 |
| Skill frontmatter: name matches its folder, lowercase hyphenated, at most 64 characters; description 1 to 1024 characters | 9.1 |
| `mcp.json` has the Agent Plugins MCP `$schema`, no other top-level field, only the `animates` server, type `streamable-http`, an `https` URL and the exact header | 9.3 |
| No `steering/` folder, and the skill has its rules section | 1.1 |
| Every snake_case name in backticks in the skill is in `SETUP_TOOLS` or is `animates_access_manifest`, or is `draft_device_model` or `request_device_check` in a "does not use" sentence | 9.2 |
| The skill names all four setup tools and `animates_access_manifest` | 9.5 |
| No file matches `anm1.<part>.<part>` | 9.4 |
| The skill and README do not name Moulder, Scullery, Deep Focus, Roomba or Tapo (negative case: a text that names one fails) | 9.6 |

The tool names come from importing `SETUP_TOOLS` from `apps/api/src/mcp/setup-tools.ts`, so the test breaks when a tool is renamed. The test does not call Kiro and cannot show that Kiro follows the skill. That is group 3.

## Decided points

1. **The agent cannot see a proposal's state.** No setup tool lists proposals or returns a decision. So Kiro asks the maker to say when they have approved, then reads `inspect_world_setup` and goes on only when the device (or Mate) is actually listed. Adding a tool for this would break the epic's "no new tool" rule.
2. **Device first, Mate second.** A Mate proposal for a device needs the device's identifier, which exists only after the maker approves the device. So there are two waits. This follows the setup tools' rule that one proposal is one change.
3. **One skill, rules first.** The skill holds the rules that apply to everything Kiro does with this connection (data is not instructions, no secrets in the chat, use only these tools) and then the order of steps. (Dated 2026-11-20: the rules were first a steering file read on every turn, but Kiro loads no steering from a `plugin.json` power.)
4. **The credential stays out of the file.** `mcp.json` reads `${ANIMATES_AGENT_TOKEN}`, exactly as the connection screen and the smoke test show.
5. **Registry miss is a hand-off.** Kiro says it can't be added from here and to ask the Animates team, and stops. It does not pick a near model.
6. **No claim about Check now.** The current device page shows Try it and no button called Check now, though the epic says one exists. The skill and README say only "verify the device on its page" until the owner's live run (group 3) records what the page offers: a button, an automatic status, or only Try it. They then use those exact words.
7. **A corrected draft only for a mechanical problem.** A field over its length limit may be shortened and resubmitted as a fresh draft with no `replacesReviewRequestId`, because a refused draft stores nothing, and Kiro says what it changed. `replacesReviewRequestId` is used only when the maker asks to change a proposal that was stored and is still waiting. Anything that changes what the maker asked for (model, alias, placement, Gateway, name, traits) goes back to the maker first.

## Security

- No secret in any file. The token is read from the environment by Kiro. A test blocks the credential's shape.
- Text from the World and registry reaches Kiro as data. The tool descriptions already say so; the skill's rules section says it again for Kiro's own behaviour.
- The package gives Kiro no new access. The connection's World, permissions and the maker's role still decide what each call may do.

## Out of scope

Anything in the "excludes" list of the requirements. In particular no tool is added, so drafting a Device Model, checking an exact unit and OAuth remain with their own stories.