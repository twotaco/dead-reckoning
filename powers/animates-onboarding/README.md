# Animates onboarding

Add a device and its Mate to an Animates World by asking Kiro. Kiro looks at your World and the device registry, proposes the device, waits while you approve it in Animates, proposes a Mate for it, waits again, and then points you to the device page.

Kiro only proposes. It cannot approve, decline, apply, remove or edit anything. You decide every proposal in the Agent proposals panel, in the Agent access tab of the World page.

**Status:** this package has not yet been run in Kiro.

## Install

In Kiro, open the Powers panel, choose **Add Custom Power**, then either:

- **Import power from GitHub** with this folder's URL, or
- **Import power from a folder** and pick this folder.

## Connect

1. In the Animates web app, open the Agent access tab and create an Agent Connection. Give it the four setup permissions: `inspect_world_setup`, `inspect_registry`, `draft_device_setup` and `draft_mate_onboarding`. Copy the credential. It is shown once.
2. Store the credential as `ANIMATES_AGENT_TOKEN` in the environment Kiro starts from. Never put it in a file you commit. Start Kiro after you set it, and reconnect Kiro whenever you change it. A Kiro that is already running does not see a variable set after it started, so quit it and start it again from the shell where you set the variable.
3. This power's `mcp.json` points at `https://animates.world/mcp`, the endpoint the Agent access tab shows. A connection made earlier with the service's long `ecs.us-east-1.on.aws` address keeps working with that address too.

## First steps

Ask Kiro something like "add my camera to my World". Kiro:

1. checks the connection and names the World;
2. looks at what the World has and finds your model in the registry;
3. proposes the device, and waits until you say you approved it;
4. proposes a Mate for it, and waits again;
5. tells you to verify the device on its page in Animates.

If your device's model is not in the registry yet, Kiro says it can't be added from here, asks you to ask the Animates team to add it, and stops.

## What it adds

| File | Purpose |
|---|---|
| `mcp.json` | The Animates connection. The credential is read from `ANIMATES_AGENT_TOKEN`. |
| `skills/add-device-and-mate/SKILL.md` | The steps above, and the rules Kiro keeps to on this connection. |

Built during Kiroween 2026 for [Animates](https://github.com/twotaco/dead-reckoning).
