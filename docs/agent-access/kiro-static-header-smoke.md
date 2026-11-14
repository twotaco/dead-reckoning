# Kiro static-header smoke test

Run live once; the record is at the bottom. Record any later run there too, with no credentials in it.

## Kiro configuration (no secret in the file)

Save as `.kiro/settings/mcp.json` in a test workspace, or in `~/.kiro/settings/mcp.json`:

```json
{
  "mcpServers": {
    "animates": {
      "url": "https://animates.world/mcp",
      "headers": { "Authorization": "Bearer ${ANIMATES_AGENT_TOKEN}" }
    }
  }
}
```

Set `ANIMATES_AGENT_TOKEN` in the shell that starts Kiro. Never commit it.

## Steps

1. In the Animates web app, create an Agent Connection. Copy the credential shown once.
2. `export ANIMATES_AGENT_TOKEN=<credential>`, start Kiro, and connect to `animates`. Kiro initializes, sends the initialized notification and lists tools. Ask Kiro to call `animates_access_manifest`.
3. Repeat the wire sequence outside Kiro: `npx tsx apps/api/scripts/kiro-static-header-smoke.ts connect`. Expect `expectedOk: true`. Note `lastSuccessfulUseAt`.
4. Rotate in the web app. Check the old credential is denied: `... denied` with the old value, expect `expectedOk: true`.
5. Put the new credential in `ANIMATES_AGENT_TOKEN`, reload the environment or Kiro configuration, reconnect Kiro. Before the first request, the web view must still show the earlier last-success time. After the first success it shows the new one.
6. Revoke in the web app. Reconnect Kiro: it is denied. Restart the Animates service and run `... denied` again: still denied.

## Record (redacted)

Run live on 2026-11-14 against production at the ECS address (`https://an-ba0f4766fd634602b6984d2e49017130.ecs.us-east-1.on.aws/mcp`), since animates.world did not point at the service yet. Connection created in the Agent access tab with all six setup permissions and a one-week expiry.

| Item | Value |
| --- | --- |
| Kiro build | Kiro IDE 1.4.86 (Kiro Agent 0.66.73, VS Code 1.131.0, commit 853cde3), macOS arm64 |
| Protocol version | Not captured: the server does not log it, and Kiro's MCP log does not print it |
| Create, initialize, list, introspect | Passed. Kiro IDE connected, listed `animates_access_manifest` and called it: the right World, the agent's name, active, all six permissions granted and unavailable, approvals not granted |
| Rotation: old denied, new works | Passed. The old credential was refused at once; the new one worked after reconnecting |
| Last-success time unchanged until first success | Passed. The web view kept the earlier time after rotation and moved only after the new credential's first success |
| Revocation: denied after reconnect and restart | Passed. Refused after reconnect. After a forced ECS redeployment, Kiro's revoked credential and the earlier rotated-out credential were both still refused |
| `${ANIMATES_AGENT_TOKEN}` in `headers` | Works, with the variable set in the environment Kiro starts from |

Learned on the way:

- A running Kiro IDE does not see a variable exported after it started; `kiro <folder>` opens a window in the running app. Either start Kiro fresh from the shell that exported it, use Kiro CLI from that shell, or, for a throwaway test only, put the credential itself in a test workspace's `mcp.json` outside any repository.
- Pasting the credential inside `${...}` sends the braces too, and the request is refused.
- After a 401 with `WWW-Authenticate: Bearer`, Kiro tries OAuth discovery under `/.well-known/`. The site answered those paths with the web app's HTML, so Kiro reported `Unexpected token '<'` instead of an authentication failure. Group 9 makes those paths return a JSON 404.
