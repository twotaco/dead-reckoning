/**
 * Live Kiro static-header smoke harness (task 8.4).
 *
 * Repeats, from outside Kiro, the exact wire sequence Kiro sends with the
 * static header `Authorization: Bearer ${ANIMATES_AGENT_TOKEN}`, so each step
 * of the live run has a repeatable, secret-free record. The credential comes
 * only from the environment and is never printed.
 *
 *   ANIMATES_AGENT_TOKEN=... npx tsx apps/api/scripts/kiro-static-header-smoke.ts connect  [--url https://animates.world/mcp]
 *   ANIMATES_AGENT_TOKEN=... npx tsx apps/api/scripts/kiro-static-header-smoke.ts denied   [--url ...]
 *
 * `connect`: initialize, initialized notification, tools/list, then
 * Connection Introspection; expects success. `denied`: expects 401 on every
 * step (an old, rotated or revoked credential). Create, rotate and revoke are
 * done by hand in the Animates web app; the runbook is
 * docs/agent-access/kiro-static-header-smoke.md.
 *
 * Prints JSON with the protocol version, the status of each step, the
 * connection state and last-success time, and nothing secret.
 */
const mode = process.argv[2];
const urlFlag = process.argv.indexOf("--url");
const url = urlFlag > 0 ? process.argv[urlFlag + 1]! : "https://animates.world/mcp";
const token = process.env.ANIMATES_AGENT_TOKEN;
if ((mode !== "connect" && mode !== "denied") || token === undefined || token === "") {
  console.error("Usage: ANIMATES_AGENT_TOKEN=... kiro-static-header-smoke.ts connect|denied [--url URL]");
  process.exit(2);
}

const PROTOCOL = "2025-11-25";
const headers = (version: boolean): Record<string, string> => ({
  "content-type": "application/json",
  accept: "application/json, text/event-stream",
  authorization: `Bearer ${token}`,
  ...(version ? { "mcp-protocol-version": PROTOCOL } : {}),
});
async function post(body: unknown, version = true): Promise<{ status: number; json: any }> { // eslint-disable-line @typescript-eslint/no-explicit-any
  const response = await fetch(url, { method: "POST", headers: headers(version), body: JSON.stringify(body) });
  const text = await response.text();
  return { status: response.status, json: text === "" ? null : JSON.parse(text) };
}

const steps: Record<string, unknown> = {};
const initialize = await post({ jsonrpc: "2.0", id: 1, method: "initialize", params: { protocolVersion: PROTOCOL, capabilities: {}, clientInfo: { name: "kiro-smoke", version: "1" } } }, false);
steps.initialize = initialize.status;
const initialized = await post({ jsonrpc: "2.0", method: "notifications/initialized" });
steps.initialized = initialized.status;
const tools = await post({ jsonrpc: "2.0", id: 2, method: "tools/list" });
steps.toolsList = tools.status;
const manifest = await post({ jsonrpc: "2.0", id: 3, method: "tools/call", params: { name: "animates_access_manifest", arguments: {} } });
steps.introspection = manifest.status;

const result: Record<string, unknown> = { mode, url, steps, protocolVersion: initialize.json?.result?.protocolVersion ?? null };
if (mode === "connect") {
  const m = manifest.json?.result?.structuredContent;
  result.tools = tools.json?.result?.tools?.map((tool: { name: string }) => tool.name) ?? null;
  result.connectionState = m?.state ?? null;
  result.lastSuccessfulUseAt = m?.lastSuccessfulUseAt ?? null;
  result.expectedOk = Object.values(steps).every((status, index) => status === (index === 1 ? 202 : 200));
} else {
  result.expectedOk = Object.values(steps).every((status) => status === 401);
}
console.log(JSON.stringify(result, null, 2));
process.exit(result.expectedOk === true ? 0 : 1);
