import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const DEVICE = "7d000000-0000-4000-8000-000000000001";
const MAKER = "Gateway proposal test";
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};

const capabilities = [
  { name: "gwtest.still-frame", kind: "read", summary: "A still picture." },
  { name: "gwtest.motion", kind: "read", summary: "Motion in view." },
  { name: "gwtest.pan", kind: "physical_action", summary: "Pan the camera." },
];
const gatewayWay = (patch: Record<string, unknown> = {}) => ({
  via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif", summary: "Over Wi-Fi, through a gateway at home.",
  features: { still: "gwtest.still-frame", motion: "gwtest.motion" }, defaults: { streamPath: "stream2", stillMinutes: 60 }, ...patch,
});

describeDatabase("proposing a model reached through a Gateway", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let subject: string;

  async function propose(model: string, connections: unknown, caps: unknown = capabilities) {
    return pool.query<{ id: string }>(
      "SELECT catalog.propose_device_model($1, $2, $3, 'Camera', 'local_bridge', 'x', $4::jsonb, 'x', $5::jsonb) AS id",
      [subject, MAKER, model, JSON.stringify(caps), JSON.stringify(connections)]);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    const found = await pool.query<{ auth_subject: string }>("SELECT auth_subject FROM app.app_user WHERE id = $1", [seed.owner]);
    subject = found.rows[0]!.auth_subject;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("stores the gateway way a maker proposes, and the registry reads it back", async () => {
    const { rows } = await propose("Camera one", [gatewayWay()]);
    const stored = await pool.query("SELECT connections, origin FROM catalog.device_model WHERE id = $1", [rows[0]!.id]);
    expect(stored.rows[0]).toMatchObject({ origin: "proposed", connections: [gatewayWay()] });
  });

  it("still takes a proposal with no way to connect", async () => {
    const { rows } = await propose("Camera two", []);
    const stored = await pool.query("SELECT connections FROM catalog.device_model WHERE id = $1", [rows[0]!.id]);
    expect(stored.rows[0]?.connections).toEqual([]);
  });

  it("refuses what the registry check refuses, and leaves no model behind", async () => {
    const bad: [string, Record<string, unknown>, RegExp][] = [
      ["unknown protocol", { protocol: "nope" }, /known protocol/u],
      ["unknown feature", { features: { teleport: "gwtest.motion" } }, /no feature teleport/u],
      ["missing capability", { features: { still: "gwtest.missing" } }, /does not have/u],
      ["different kind", { features: { still: "gwtest.pan" } }, /different kind/u],
      ["undeclared default", { defaults: { shoeSize: 9 } }, /no field or setting shoeSize/u],
      ["default out of range", { defaults: { stillMinutes: 1 } }, /outside its range/u],
      ["default for a secret", { defaults: { password: "hunter2" } }, /secret/u],
    ];
    for (const [name, patch, message] of bad) {
      await expect(propose(`Refused ${name}`, [gatewayWay(patch)]), name).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(message) });
    }
    const left = await pool.query("SELECT 1 FROM catalog.device_model WHERE manufacturer = $1 AND model LIKE 'Refused%'", [MAKER]);
    expect(left.rowCount).toBe(0);
  });

  it("never lets a proposal set how a board recognizes a model, or reach a model any other way", async () => {
    const refused: [string, unknown][] = [
      ["a match rule", [{ via: "i2c", reachedBy: ["gateway"], protocol: "rtsp-onvif", match: { i2cAddresses: [118] } }]],
      ["a board way", [{ via: "wifi", reachedBy: ["board"] }]],
      ["no reachedBy", [{ via: "wifi", protocol: "rtsp-onvif" }]],
      ["both", [{ via: "wifi", reachedBy: ["board", "gateway"], protocol: "rtsp-onvif" }]],
      ["not a list", { via: "wifi" }],
      ["too many", [gatewayWay(), gatewayWay(), gatewayWay(), gatewayWay()]],
    ];
    for (const [name, connections] of refused) {
      await expect(propose(`Locked ${name}`, connections), name).rejects.toMatchObject({ code: "22023" });
    }
  });

  it("gives each device the Gateway that reaches it, without its token, and lists the protocols", async () => {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, `${MAKER} Mac`, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'macOS 15', $3::jsonb)",
      [sha(code), sha(token), JSON.stringify([{ protocol: "rtsp-onvif", version: 1 }])]);
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status) VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')",
      [DEVICE, seed.organization, seed.environment, `${MAKER} camera`]);
    await pool.query("INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id) VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))",
      [DEVICE, seed.organization, seed.environment]);
    await runner.run(owner, (repositories) => repositories.gateways.assignDevice(seed.environment, DEVICE, id));

    const snapshot = await runner.run(owner, (repositories) => repositories.world.loadWorkspace(seed.environment));
    const device = snapshot!.devices.find((item) => item.providerId === DEVICE);
    expect(device?.gateway).toMatchObject({ id, name: `${MAKER} Mac`, speaks: [{ protocol: "rtsp-onvif", version: 1 }] });
    expect(device?.gateway?.lastSeenAt === null || typeof device?.gateway?.lastSeenAt === "string").toBe(true);
    expect(JSON.stringify(snapshot)).not.toContain(token);
    const camera = snapshot!.registry.find((model) => model.slug === "tplink-tapo-c520ws");
    expect(camera?.connections.find((way) => way.via === "wifi")).toMatchObject({ reachedBy: ["gateway"], protocol: "rtsp-onvif" });
    const protocol = snapshot!.protocols?.find((item) => item.slug === "rtsp-onvif");
    expect(protocol).toMatchObject({ version: 2, features: { motion: { kind: "event" } } });
    expect(protocol?.connectionFields.password).toMatchObject({ secret: true });

    // Removing the Gateway leaves the device reached by nothing.
    await runner.run(owner, (repositories) => repositories.gateways.remove(id));
    const after = await runner.run(owner, (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(after!.devices.find((item) => item.providerId === DEVICE)?.gateway).toBeNull();
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Gateway proposal test%'");
  const ids = [gateways.rows.map((row) => row.id)];
  const principals = [gateways.rows.map((row) => row.service_principal_id)];
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = $1", [DEVICE]);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", ids);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", ids);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principals);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principals);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [DEVICE]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [DEVICE]);
  await pool.query("DELETE FROM catalog.device_model WHERE manufacturer = $1", [MAKER]);
}
