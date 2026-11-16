# Read tools: a live check from Claude Code

The read tools from [Read and watch a running World](../../.kiro/specs/read-and-watch-a-running-world/) checked live, with Claude Code as the MCP client. Record any later run at the bottom, with no credentials in it.

## Steps

1. In the Animates web app's Agent access tab, create an Agent Connection for the World with `read_channel`, `read_diagnostics`, and `see_pictures`. Copy the credential shown once.
2. Save it where only you can read it: `pbpaste > ~/.animates-agent-token && chmod 600 ~/.animates-agent-token`.
3. Initialize, then send every later request with the `mcp-protocol-version` header the server returned. Requests are stateless `POST /mcp` calls with `Authorization: Bearer <credential>`.
4. `tools/list`: expect `animates_access_manifest` and the four read tools.
5. Call `animates_access_manifest`: expect the three read permissions granted and `implemented`.
6. Call `read_events_since` with no cursor, then with each returned cursor until `more` is false.
7. Call `read_turn_facts` with a Mate's `entryId` from an event, passed as `entry_id`, the name in the tool's input schema.
8. Call `read_health` and `read_spend`.
9. Run `npm run channel:freshness -- --url <address>/mcp` for the same check as a script.

## Record (redacted)

Run live on 2026-11-16 against production at the ECS address (`https://an-ba0f4766fd634602b6984d2e49017130.ecs.us-east-1.on.aws/mcp`), since animates.world does not point at the service yet. The connection, "Claude on laptop", was created for Yamanakako cottage with all nine permissions and a one-week expiry. The client was Claude Code, calling the endpoint over HTTPS from the Mac.

| Item | Value |
| --- | --- |
| Protocol version | `2025-11-25`, returned by `initialize`. A request without the `mcp-protocol-version` header was refused with `unsupported_protocol_version` |
| Tools listed | `animates_access_manifest`, `read_events_since`, `read_turn_facts`, `read_health`, `read_spend` |
| Access Manifest | Passed. The right World and agent name, active, the expiry; the six setup permissions granted and unavailable, the three read permissions granted and implemented |
| `read_events_since` | Passed. 1,970 events in four pages of up to 500, in order: 1,550 Channel messages, 419 observations, 1 Gateway change. Each Mate message carried its speaker, whom it addressed, why it woke, and the model, tokens and time of the turn |
| `read_turn_facts` | Passed. Two Mate turns returned `recorded`, with the running summary, the observations, the 12 memories and the recent messages the Mate was given, in order |
| `read_health` | Passed. Five devices with each capability's status, and the Gateway online |
| `read_spend` | Passed. The day's calls, failures and tokens per Mate and for the Director |
| Live freshness | 24 hours to 2026-11-16 13:48 UTC: Moulder 57% of lines fresh, Scullery 67%, Deep Focus 70% |

Learned on the way:

- `animates.world` has no address on public DNS, so the documented `https://animates.world/mcp` does not resolve; the ECS address works.
- `read_events_since` refuses `cursor: null`. Leave the cursor out to start from the beginning, as the schema says.
- The first `read_turn_facts` call passed `entryId`, copied from the event, and was refused with `Invalid params`. The input schema names it `entry_id`. The tools return camelCase fields and take snake_case arguments, so an agent that copies a field from a result into a call will trip on this, and `Invalid params` does not say which argument was wrong.
- What the turn facts showed is in the [Mates and the Channel](../epics/mates-and-the-channel.md) epic, under Grounded memory and continuity: each memory restated how the Mate sounded rather than what it learned, and that is why the dialogue circled.
