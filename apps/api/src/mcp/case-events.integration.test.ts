/**
 * The Animates MCP's events carry the case a Channel message belongs to and its role in it (Complete Channel
 * decisions and investigation openings, task 8.1). Runs only when POSTGRES_TEST_DATABASE_URL points at an isolated
 * PostgreSQL with every migration applied.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
  type AgentSession,
} from "@dead-reckoning/postgres";

import { ReadTools } from "./read-tools.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "66000000-0000-4000-8000-000000000001",
  world: "66000000-0000-4000-8000-000000000002",
  admin: "66000000-0000-4000-8000-000000000004",
  mate: "66000000-0000-4000-8000-000000000031",
  plain: "66000000-0000-4000-8000-000000000061",
  challenge: "66000000-0000-4000-8000-000000000062",
  opened: "66000000-0000-4000-8000-000000000063",
  caseId: "66000000-0000-4000-8000-000000000071",
});
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of ["turn_input_record", "channel_message", "mate", "agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.environment WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}

describePostgres("the MCP's events and the Channel_Case", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
  void new AgentAccessService({ runner, agentRunner, connections });
  const tools = new ReadTools({ runner: agentRunner, gatewayOnlineMs: 600_000 });

  beforeAll(async () => {
    await removeFixture(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Case Org')", [ids.organization]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Case World')", [ids.world, ids.organization]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'case-events-admin')", [ids.admin]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Moulder', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, ids.organization, ids.world]);
    const post = (id: string, kind: "mate" | "director", label: string, body: string, request: object | null, caseId: string | null) => pool.query(`
      INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_label, body, request, investigation_id)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb, $9)`,
    [id, ids.organization, ids.world, kind, kind === "mate" ? ids.mate : null, label, body, request === null ? null : JSON.stringify(request), caseId]);
    await post(ids.plain, "mate", "Moulder", "Just a line.", null, null);
    await post(ids.opened, "director", "Director", "Case opened: What is at the rail?", { case: { id: ids.caseId, role: "opened", event: "opened", question: "What is at the rail?" } }, ids.caseId);
    await post(ids.challenge, "mate", "Moulder", "That is a shadow.", { case: { id: ids.caseId, role: "challenge" } }, ids.caseId);
  });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("carries caseId and caseNote on a Channel entry that belongs to a case, and null on one that does not", async () => {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(), agentName: "Case reader", environmentId: ids.world, permissions: ["read_channel"],
      credentialExpiresAt: new Date(Date.now() + 3600_000),
    });
    const result = await tools.run({ credential: delivery.credential!.consume(), args: { tool: "read_events_since", cursor: null, limit: 50 } });
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    const events = result.value.events as { entryId: string; caseId: string | null; caseNote: Record<string, unknown> | null }[];
    const byId = new Map(events.map((event) => [event.entryId, event]));
    expect(byId.get(ids.plain)).toMatchObject({ caseId: null, caseNote: null });
    expect(byId.get(ids.opened)).toMatchObject({ caseId: ids.caseId, caseNote: { id: ids.caseId, role: "opened", event: "opened" } });
    expect(byId.get(ids.challenge)).toMatchObject({ caseId: ids.caseId, caseNote: { id: ids.caseId, role: "challenge" } });
  });

  it("keeps migration 39's body word for word in its Down section", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync(new URL("../../../../packages/postgres/migrations/1762100000048_case_event_detail.sql", import.meta.url), "utf8");
    const original = readFileSync(new URL("../../../../packages/postgres/migrations/1762100000039_agent_read_tools.sql", import.meta.url), "utf8");
    const body = (text: string) => text.slice(text.indexOf("FUNCTION app.agent_read_events(after_seq"), text.indexOf("$$;", text.indexOf("FUNCTION app.agent_read_events(after_seq")) + 3);
    // The down section is migration 39's function, word for word.
    expect(body(sql.slice(sql.indexOf("-- Down Migration")))).toBe(body(original));
    expect(body(sql.slice(0, sql.indexOf("-- Down Migration")))).toContain("'caseNote', m.request -> 'case'");
    expect(body(original)).not.toContain("caseNote");
  });
});
