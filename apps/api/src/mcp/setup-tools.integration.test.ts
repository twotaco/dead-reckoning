/**
 * The two inspect tools end to end (Setup-focused Animates MCP tools, task 3.4):
 * real Agent Connections and credentials, the Agent runner, the database
 * functions and row data. They run only when POSTGRES_TEST_DATABASE_URL points
 * at an isolated PostgreSQL with every migration applied.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
  type AgentSession,
} from "@dead-reckoning/postgres";

import { SetupTools, type SetupToolArguments } from "./setup-tools.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "65000000-0000-4000-8000-000000000001",
  world: "65000000-0000-4000-8000-000000000002",
  emptyWorld: "65000000-0000-4000-8000-000000000003",
  admin: "65000000-0000-4000-8000-000000000004",
  otherOrganization: "65000000-0000-4000-8000-000000000011",
  foreignWorld: "65000000-0000-4000-8000-000000000012",
  camera: "65000000-0000-4000-8000-000000000021",
  foreignCamera: "65000000-0000-4000-8000-000000000022",
  mate: "65000000-0000-4000-8000-000000000031",
  foreignMate: "65000000-0000-4000-8000-000000000032",
  gateway: "65000000-0000-4000-8000-000000000051",
  foreignGateway: "65000000-0000-4000-8000-000000000052",
});
const CANARY = "CANARY-do-not-leak";
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));
const gatewayToken = createHash("sha256").update(CANARY).digest();
const foreignGatewayToken = createHash("sha256").update(`${CANARY}-foreign`).digest();

async function removeFixture(pool: Pool): Promise<void> {
  const orgs = [ids.organization, ids.otherOrganization];
  for (const table of [
    "embodiment", "gateway_status_event", "provider_capability", "installed_device_part", "installed_device", "gateway", "provider", "mate",
    "agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection",
  ]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
  }
  await pool.query("DELETE FROM app.service_principal_environment WHERE organization_id = ANY($1::uuid[])", [orgs]);
  await pool.query("DELETE FROM app.service_principal WHERE organization_id = ANY($1::uuid[])", [orgs]);
  for (const table of ["membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [orgs]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Setup Org'), ($2, 'Setup Other Org')", [ids.organization, ids.otherOrganization]);
  await pool.query(`INSERT INTO app.environment (id, organization_id, name, description) VALUES
    ($1, $2, 'Setup World', 'A cottage.'), ($3, $2, 'Empty World', NULL), ($4, $5, 'Foreign World', 'Not yours.')`,
  [ids.world, ids.organization, ids.emptyWorld, ids.foreignWorld, ids.otherOrganization]);
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'setup-tools-admin')", [ids.admin]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);

  const principal = await pool.query<{ id: string }>(`INSERT INTO app.service_principal (organization_id, kind, token_subject)
    VALUES ($1, 'environment_gateway', 'gateway:setup-tools') RETURNING id`, [ids.organization]);
  await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)",
    [ids.organization, principal.rows[0]!.id, ids.world]);
  const foreignPrincipal = await pool.query<{ id: string }>(`INSERT INTO app.service_principal (organization_id, kind, token_subject)
    VALUES ($1, 'environment_gateway', 'gateway:setup-tools-foreign') RETURNING id`, [ids.otherOrganization]);
  await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)",
    [ids.otherOrganization, foreignPrincipal.rows[0]!.id, ids.foreignWorld]);
  // A Gateway with a token hash and a computer name that must never leave; the other Organization has one too.
  await pool.query(`INSERT INTO app.gateway (id, organization_id, environment_id, name, service_principal_id, token_hash, computer, last_seen_at)
    VALUES ($1, $2, $3, 'Study Mac', $4, $5, $6, now()), ($7, $8, $9, 'Foreign Mac', $10, $11, $6, now())`,
  [ids.gateway, ids.organization, ids.world, principal.rows[0]!.id, gatewayToken, `${CANARY}-computer`,
    ids.foreignGateway, ids.otherOrganization, ids.foreignWorld, foreignPrincipal.rows[0]!.id, foreignGatewayToken]);

  for (const [provider, org, world, alias, gateway] of [
    [ids.camera, ids.organization, ids.world, "Deck cam", ids.gateway],
    [ids.foreignCamera, ids.otherOrganization, ids.foreignWorld, "Foreign cam", ids.foreignGateway],
  ] as const) {
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, placement) VALUES ($1, $2, $3, 'installed_device', $4, 'the deck')",
      [provider, org, world, alias]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id, gateway_id, private_config_reference, trigger_settings)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'), $4, $5, $6::jsonb)`,
    [provider, org, world, gateway, `secret://${CANARY}`, JSON.stringify({ note: CANARY })]);
  }
  await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, observed_result)
    VALUES ($1, $2, $3, 'onvif.snapshot', 'read', 'available', $4)`, [ids.organization, ids.world, ids.camera, `${CANARY}-result`]);
  await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES
    ($1, $2, $3, 'Deep Focus', $4::jsonb, $5::jsonb), ($6, $7, $8, 'Foreign Mate', '{}'::jsonb, '{}'::jsonb)`,
  [ids.mate, ids.organization, ids.world,
    JSON.stringify({ identitySummary: "Terse and guarded.", personalityTraits: ["terse", "proud"], secretNote: CANARY }),
    JSON.stringify({ memories: [{ text: `${CANARY}-memory` }] }),
    ids.foreignMate, ids.otherOrganization, ids.foreignWorld]);
  await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
    [ids.organization, ids.world, ids.mate, ids.camera]);
}

describePostgres("the inspect tools, end to end", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
  void new AgentAccessService({ runner, agentRunner, connections });
  const tools = new SetupTools({ runner: agentRunner, gatewayOnlineMs: 600_000 });

  async function connect(permissions: string[], environmentId = ids.world): Promise<string> {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(), agentName: "Setup agent", environmentId, permissions,
      credentialExpiresAt: new Date(Date.now() + 3600_000),
    });
    return delivery.credential!.consume();
  }
  const run = (credential: string, args: SetupToolArguments) => tools.run({ credential, args });
  const inspectWorld = (credential: string) => run(credential, { tool: "inspect_world_setup" });
  const inspectRegistry = (credential: string, search: string | null, limit: number) =>
    run(credential, { tool: "inspect_registry", search, limit });

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => {
    await pool.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
  });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("shows this World's setup from the field list, and nothing from another World or Organization", async () => {
    const result = await inspectWorld(await connect(["inspect_world_setup"]));
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    expect(result.value).toEqual({
      world: { id: ids.world, name: "Setup World", description: "A cottage.", timeZone: expect.any(String) },
      devices: [{
        id: ids.camera, alias: "Deck cam", model: "tplink-tapo-c520ws", parts: [], placement: "the deck", paused: false,
        gatewayId: ids.gateway, mateId: ids.mate,
        capabilities: [{ name: "onvif.snapshot", kind: "read", status: "available" }],
      }],
      mates: [{ id: ids.mate, name: "Deep Focus", identitySummary: "Terse and guarded.", traits: ["terse", "proud"], deviceId: ids.camera }],
      gateways: [{ id: ids.gateway, name: "Study Mac", online: true }],
    });
    const text = JSON.stringify(result.value);
    expect(text).not.toContain(CANARY);
    for (const foreign of ["Foreign", "Not yours", ids.foreignWorld, ids.foreignCamera, ids.foreignMate, ids.foreignGateway]) {
      expect(text).not.toContain(foreign);
    }
  });

  it("returns empty lists for a World with nothing in it", async () => {
    const result = await inspectWorld(await connect(["inspect_world_setup"], ids.emptyWorld));
    expect(result).toMatchObject({
      outcome: "ok", value: { world: { id: ids.emptyWorld, name: "Empty World", description: null }, devices: [], mates: [], gateways: [] },
    });
  });

  it("lets an Observer inspect, and refuses a connection without the permission that names the tool", async () => {
    // Only an Administrator can create a connection; the owner is demoted afterwards.
    const world = await connect(["inspect_world_setup"]);
    const registry = await connect(["inspect_registry"]);
    await pool.query("UPDATE app.membership SET role = 'observer' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    expect(await inspectWorld(world)).toMatchObject({ outcome: "ok" });
    expect(await inspectRegistry(registry, null, 5)).toMatchObject({ outcome: "ok" });
    expect(await inspectWorld(registry)).toMatchObject({ outcome: "denied" });
    expect(await inspectRegistry(world, null, 5)).toMatchObject({ outcome: "denied" });
  });

  it("searches the registry ignoring case, caps the limit, and says when more matched", async () => {
    const credential = await connect(["inspect_registry"]);
    const upper = await inspectRegistry(credential, "TAPO", 50);
    const lower = await inspectRegistry(credential, "tapo", 50);
    if (upper.outcome !== "ok" || lower.outcome !== "ok") throw new Error("expected ok");
    expect(upper.value).toEqual(lower.value);
    const models = upper.value.models as { slug: string; manufacturer: string; model: string }[];
    expect(models.map((model) => model.slug)).toContain("tplink-tapo-c520ws");
    for (const model of models) expect(`${model.manufacturer} ${model.model}`.toLowerCase()).toContain("tapo");

    const everything = await inspectRegistry(credential, null, 50);
    const one = await inspectRegistry(credential, null, 1);
    if (everything.outcome !== "ok" || one.outcome !== "ok") throw new Error("expected ok");
    expect((everything.value.models as unknown[]).length).toBeLessThanOrEqual(50);
    expect((one.value.models as unknown[]).length).toBe(1);
    expect(one.value.more).toBe(true);
    expect((await inspectRegistry(credential, "no such device anywhere", 5)).outcome === "ok").toBe(true);
    expect(await inspectRegistry(credential, "no such device anywhere", 5)).toMatchObject({ value: { models: [], more: false } });
  });

  it("returns each model's type and each capability's verbs, an empty list for a battery or status reading", async () => {
    const credential = await connect(["inspect_registry"]);
    const result = await inspectRegistry(credential, "roomba", 5);
    if (result.outcome !== "ok") throw new Error("expected ok");
    type Registry = { slug: string; type: string; capabilities: { name: string; verbs: string[] }[] }[];
    const roomba = (result.value.models as Registry).find((model) => model.slug === "irobot-roomba-960")!;
    expect(roomba.type).toBe("robot");
    expect(Object.fromEntries(roomba.capabilities.map((capability) => [capability.name, capability.verbs]))).toEqual({
      "local.telemetry.robot-state": [], "local.telemetry.robot-path": ["moves"], "local.action.bounded-start-stop": ["moves"],
      "local.action.find": ["sounds"], "local.action.dock": ["moves"],
    });
    const everything = await inspectRegistry(credential, null, 50);
    if (everything.outcome !== "ok") throw new Error("expected ok");
    for (const model of everything.value.models as Registry) {
      expect(typeof model.type, model.slug).toBe("string");
      for (const capability of model.capabilities) expect(Array.isArray(capability.verbs), capability.name).toBe(true);
    }
  });

  it("returns registry fields only, with no proposer and none of this World's data", async () => {
    const result = await inspectRegistry(await connect(["inspect_registry"]), "tapo", 5);
    if (result.outcome !== "ok") throw new Error("expected ok");
    const [model] = result.value.models as Record<string, unknown>[];
    expect(Object.keys(model!).sort()).toEqual(["capabilities", "category", "connection", "manufacturer", "model", "origin", "proven", "slug", "type"]);
    const text = JSON.stringify(result.value);
    for (const leaked of [CANARY, "Deck cam", "Setup World", ids.organization, ids.world]) expect(text).not.toContain(leaked);
  });
  it("returns data longer than the web app's limits, cut to the limit with an ellipsis, instead of failing", async () => {
    // Mates loaded from a workspace file never went through the web form's limits.
    const longMate = "65000000-0000-4000-8000-000000000033";
    const trait = "often wrong, occasionally brilliant, and never once in doubt about it";
    expect(trait.length).toBeGreaterThan(60);
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Moulder', $4::jsonb, '{}'::jsonb)`, [longMate, ids.organization, ids.world,
      JSON.stringify({ identitySummary: "A retired Roomba.", personalityTraits: [trait] })]);
    const summary = "s".repeat(200);
    await pool.query(`INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, slug, origin, capability_definitions)
      VALUES ('LongText Co', 'LT-1', 'LongText Co LT-1', 'none', 'long-text-test', 'proposed', $1::jsonb)`,
    [JSON.stringify([{ name: "long.reading", kind: "read", summary }])]);
    try {
      const world = await inspectWorld(await connect(["inspect_world_setup"]));
      if (world.outcome !== "ok") throw new Error(`expected ok, got ${world.outcome}`);
      const mate = (world.value.mates as { name: string; traits: string[] }[]).find((item) => item.name === "Moulder");
      expect(mate!.traits).toEqual([`${trait.slice(0, 57)}...`]);
      expect(mate!.traits[0]).toHaveLength(60);

      const registry = await inspectRegistry(await connect(["inspect_registry"]), "LongText", 5);
      if (registry.outcome !== "ok") throw new Error(`expected ok, got ${registry.outcome}`);
      const [model] = registry.value.models as { capabilities: { summary: string }[] }[];
      expect(model!.capabilities[0]!.summary).toBe(`${summary.slice(0, 157)}...`);
      expect(model!.capabilities[0]!.summary).toHaveLength(160);
    } finally {
      await pool.query("DELETE FROM catalog.device_model WHERE slug = 'long-text-test'");
      await pool.query("DELETE FROM app.mate WHERE id = $1", [longMate]);
    }
  });
});
