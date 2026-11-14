# Kiro static-header smoke test

Not yet run live. Fill in the record at the bottom when it is, with no credentials in it.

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

| Item | Value |
| --- | --- |
| Kiro build | |
| Protocol version | |
| Create, initialize, list, introspect | |
| Rotation: old denied, new works | |
| Last-success time unchanged until first success | |
| Revocation: denied after reconnect and restart | |
