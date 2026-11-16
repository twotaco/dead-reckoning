import { createHash, randomBytes } from "node:crypto";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const NAME = "Gateway api test";
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};
const jpeg = new Uint8Array(300).fill(1).map((_, i) => (i === 0 ? 0xff : i === 1 ? 0xd8 : 1));

describeDatabase("the Gateway API against PostgreSQL", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateways: GatewayService;
  const stored: string[] = [];
  const mediaIds: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    const controllers = new ControllerService(pool, runner, { put: async (key) => { stored.push(key); } });
    gateways = new GatewayService(pool, controllers);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  const addDevice = async (alias: string, model: string, gatewayId?: string | null) => {
    const id = await runner.run(owner, (repositories) => repositories.worldSetup.addDevice(seed.environment, {
      alias, model, ...(gatewayId === undefined ? {} : { gatewayId }),
    }));
    return id;
  };

  it("pairs, lists assigned devices with merged defaults, and reports only for them", async () => {
    const code = randomBytes(18).toString("base64url");
    const gatewayId = await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} study`, sha(code), new Date(Date.now() + 60_000)));
    const { token, gatewayName } = await gateways.pair({ code, computer: "macOS 15", speaks: [{ protocol: "rtsp-onvif", version: 1 }] });
    expect(gatewayName).toBe(`${NAME} study`);
    expect(await gateways.devices(token)).toEqual([]);

    // A device is set up with the Gateway that reaches it; a model that has no such way refuses one.
    const camera = await addDevice(`${NAME} camera`, "tplink-tapo-c520ws", gatewayId);
    const other = await addDevice(`${NAME} other camera`, "tplink-tapo-c520ws");
    await expect(addDevice(`${NAME} built`, "something-built", gatewayId)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(addDevice(`${NAME} lost`, "tplink-tapo-c520ws", "7e000000-0000-4000-8000-0000000000ff"))
      .rejects.toMatchObject({ code: "not_found" });

    const listed = await gateways.devices(token, "rtsp-onvif@1");
    expect(listed.map((device) => device.id)).toEqual([camera]);
    expect(listed[0]).toMatchObject({
      model: "tplink-tapo-c520ws", protocol: { slug: "rtsp-onvif", version: 1 },
      features: { still: "rtsp.frame-observation", motion: "onvif.event-observation", "pan-tilt": "onvif.ptz-control" },
    });
    expect(listed[0]?.connectionFields.eventPort).toMatchObject({ default: 2020 });
    expect(listed[0]?.connectionFields.streamPath).toMatchObject({ default: "stream2" });
    expect(listed[0]?.connectionFields.password).toEqual({ label: "Camera password", required: true, secret: true });
    const seen = await pool.query("SELECT speaks, last_seen_at FROM app.gateway WHERE id = $1", [gatewayId]);
    expect(seen.rows[0]).toMatchObject({ speaks: [{ protocol: "rtsp-onvif", version: 1 }] });
    expect(seen.rows[0]?.last_seen_at).not.toBeNull();

    // Checks are stored as the device's one part, so "Looks right" works unchanged.
    await gateways.checks(token, camera, { checks: [{ capability: "rtsp.frame-observation", ok: true, result: "A still." }] });
    const inventory = await pool.query("SELECT inventory FROM app.device_inventory WHERE provider_id = $1", [camera]);
    expect(inventory.rows[0]?.inventory.parts[0]).toMatchObject({ model: "tplink-tapo-c520ws", via: "wifi" });

    const mediaId = await gateways.addStill(token, camera, jpeg);
    mediaIds.push(mediaId);
    expect(stored).toHaveLength(1);
    const result = await gateways.observe(token, camera, {
      key: "motion-1", observationType: "onvif.event-observation", at: new Date().toISOString(),
      fact: { capability: "onvif.event-observation", summary: "Motion in view." }, mediaIds: [mediaId],
    });
    expect(result.disposition).toBe("created");
    const row = await pool.query("SELECT provider_id, source_identity FROM app.observation WHERE id = $1", [result.observation.id]);
    expect(row.rows[0]?.provider_id).toBe(camera);
    expect(row.rows[0]?.source_identity).toMatch(/^gateway:/u);

    // A device that belongs to no Gateway, or another one, is refused whatever it sends.
    await expect(gateways.checks(token, other, { checks: [] })).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.addStill(token, other, jpeg)).rejects.toMatchObject({ code: "unauthenticated" });

    // Removing the Gateway stops it at once.
    await runner.run(owner, (repositories) => repositories.gateways.remove(gatewayId));
    await expect(gateways.devices(token)).rejects.toMatchObject({ code: "unauthenticated" });
    await expect(gateways.checks(token, camera, { checks: [] })).rejects.toMatchObject({ code: "unauthenticated" });
  });

  it("refuses a pairing code that was already used", async () => {
    const code = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} once`, sha(code), new Date(Date.now() + 60_000)));
    await gateways.pair({ code });
    await expect(gateways.pair({ code })).rejects.toMatchObject({ code: "invalid_input" });
  });

  async function cleanup(db: Pool): Promise<void> {
    const found = await db.query<{ id: string; service_principal_id: string }>(
      "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Gateway api test%'");
    const providers = await db.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Gateway api test%'");
    const providerIds = [providers.rows.map((row) => row.id)];
    const gatewayIds = [found.rows.map((row) => row.id)];
    const principalIds = [found.rows.map((row) => row.service_principal_id)];
    await db.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.media_object WHERE id = ANY($1)", [mediaIds]);
    await db.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", providerIds);
    await db.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.gateway_status_event WHERE gateway_id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
    await db.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
    await db.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.provider WHERE id = ANY($1)", providerIds);
  }
});
