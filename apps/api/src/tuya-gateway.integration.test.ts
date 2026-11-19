import { createHash, randomBytes } from "node:crypto";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { projectWorld } from "./animates-world.js";
import { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const NAME = "Tuya api test";
const UNLOCK = "tuya.action.remote-unlock";
const ALARM_TEST = "tuya.action.alarm-test";
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner = (operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("the Gateway API for Tuya devices against PostgreSQL", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateways: GatewayService;
  let token: string;
  let gatewayId: string;
  const added: Record<"lock" | "sensor" | "alarm", string> = { lock: "", sensor: "", alarm: "" };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    gateways = new GatewayService(pool, new ControllerService(pool, runner));
    const code = randomBytes(18).toString("base64url");
    gatewayId = await runner.run(owner(), (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} home`, sha(code), new Date(Date.now() + 60_000)));
    token = (await gateways.pair({ code, computer: "macOS 15", speaks: [{ protocol: "tuya-cloud", version: 1 }] })).token;
    for (const [key, alias, model] of [["lock", "lock", "tuya-door-lock"], ["sensor", "sensor", "tuya-temperature-humidity"], ["alarm", "alarm", "tuya-smoke-alarm"]] as const) {
      added[key] = await runner.run(owner(), (repositories) =>
        repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} ${alias}`, model, gatewayId }));
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  const capability = async (providerId: string, name: string) =>
    (await pool.query("SELECT status, owner_enabled FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [providerId, name])).rows[0];

  it("lists the Tuya devices with their capability definitions and no login", async () => {
    const listed = await gateways.devices(token, "tuya-cloud@1");
    expect(listed.map((device) => device.id).sort()).toEqual(Object.values(added).sort());
    const lock = listed.find((device) => device.id === added.lock)!;
    expect(lock.protocol).toEqual({ slug: "tuya-cloud", version: 1 });
    expect(lock.features["operation:door-lock-remote-unlock"]).toBe(UNLOCK);
    expect(lock.capabilities).toContainEqual(expect.objectContaining({ name: UNLOCK, sensitive: true }));
    expect(lock.connectionFields.accessSecret).toMatchObject({ secret: true });
    expect(lock.connectionFields.accessSecret).not.toHaveProperty("default");
    expect(lock.connectionFields.deviceId).not.toHaveProperty("default");
  });

  it("stores a Control's check without making it Available, and a failed one Unavailable", async () => {
    await gateways.checks(token, added.lock, { checks: [
      { capability: UNLOCK, ok: true, result: "The lock offers remote unlock." },
      { capability: "tuya.reading.battery-state", ok: true, result: "high" },
    ] });
    await gateways.checks(token, added.alarm, { checks: [{ capability: ALARM_TEST, ok: false, result: "the device does not offer that code" }] });
    await gateways.checks(token, added.sensor, { checks: [{ capability: "tuya.reading.temperature", ok: true, result: "21.5" }] });
    for (const [id, slug] of [[added.lock, "tuya-door-lock"], [added.alarm, "tuya-smoke-alarm"], [added.sensor, "tuya-temperature-humidity"]] as const) {
      await runner.run(owner(), (repositories) => repositories.worldSetup.confirmFound(seed.environment, id, [slug]));
    }
    expect((await capability(added.lock, UNLOCK)).status).toBe("unverified");
    expect((await pool.query("SELECT observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [added.lock, UNLOCK]))
      .rows[0].observed_result).toBe("The lock offers remote unlock.");
    expect((await capability(added.lock, "tuya.reading.battery-state")).status).toBe("available");
    expect((await capability(added.alarm, ALARM_TEST)).status).toBe("unavailable");
    expect((await capability(added.sensor, "tuya.reading.temperature")).status).toBe("available");
  });

  it("claims and finishes an action for its one device, and not for another's", async () => {
    // The remote unlock starts Off, so Try it is refused until the owner turns it on.
    expect((await capability(added.lock, UNLOCK)).owner_enabled).toBe(false);
    await expect(runner.run(owner("action_approval"), (repositories) =>
      repositories.deviceActions.tryAction(seed.environment, added.lock, UNLOCK, {})))
      .rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });
    await runner.run(owner("action_approval"), (repositories) => repositories.deviceActions.setSwitch(seed.environment, added.lock, UNLOCK, true));
    const actionId = await runner.run(owner("action_approval"), (repositories) =>
      repositories.deviceActions.tryAction(seed.environment, added.lock, UNLOCK, {}));

    expect(await gateways.claim(token, added.alarm)).toBeNull();
    const claimed = await gateways.claim(token, added.lock);
    expect(claimed).toMatchObject({ actionId, command: { action: "tuya-operation", operation: "door-lock-remote-unlock" } });
    expect(await gateways.claim(token, added.lock)).toBeNull();
    await expect(gateways.finish(token, added.alarm, actionId, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: {} }))
      .rejects.toMatchObject({ code: "invalid_input" });
    await gateways.finish(token, added.lock, actionId, { claimId: claimed!.claimId, sent: "sent", outcome: "inconclusive", response: { summary: "did not reach the lock, which may be asleep" } });
    const [latest] = (await runner.run(owner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment)))
      .filter((action) => action.providerId === added.lock);
    expect(latest).toMatchObject({ id: actionId, commandStatus: "sent", outcome: "inconclusive" });
  });

  it("marks a Reading whose device time was not given, so the Device_Card never calls it old", async () => {
    const at = new Date(Date.now() - 400 * 60_000);
    await gateways.observe(token, added.sensor, {
      key: "temp-unknown", observationType: "tuya.reading.humidity", at: at.toISOString(),
      fact: { capability: "tuya.reading.humidity", summary: "60 %", value: 60, unit: "%", deviceTime: "unknown" },
    });
    const snapshot = await runner.run(owner("tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    const world = projectWorld(snapshot!, (id) => id);
    const humidity = world.smallWorld.devices.find((item) => item.id === added.sensor)!.capabilities
      .find((item) => item.name === "tuya.reading.humidity")!;
    expect(humidity).toMatchObject({ readingAt: at.toISOString(), readingTimeUnknown: true });
  });

  it("carries the switch, each capability's definition and each Reading's time into the World view", async () => {
    const at = new Date(Date.now() - 90 * 60_000);
    await gateways.observe(token, added.sensor, {
      key: "temp-1", observationType: "tuya.reading.temperature", at: at.toISOString(),
      fact: { capability: "tuya.reading.temperature", summary: "21.5 °C", value: 21.5, unit: "°C", deviceTime: "reported" },
    });
    const snapshot = await runner.run(owner("tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    const world = projectWorld(snapshot!, (id) => id);
    const device = (id: string) => world.smallWorld.devices.find((item) => item.id === id)!;
    const unlock = device(added.lock).capabilities.find((item) => item.name === UNLOCK)!;
    expect(unlock).toMatchObject({ enabled: true, sensitive: true, readingAt: null });
    const temperature = device(added.sensor).capabilities.find((item) => item.name === "tuya.reading.temperature")!;
    expect(temperature).toMatchObject({ readingAt: at.toISOString(), readingTimeUnknown: false });
    expect(device(added.lock).capabilities.find((item) => item.name === "tuya.event.unlock-fingerprint")?.reports).toBe("event");
    const model = world.registry.find((item) => item.id === "tuya-smoke-alarm")!;
    expect(model.capabilities.find((item) => item.name === ALARM_TEST)).toMatchObject({ command: { code: "self_checking", value: true } });
    // Nothing in what the page reads can carry a login.
    expect(JSON.stringify(world)).not.toMatch(/accessSecret"\s*:\s*"|local_key|localKey/u);
  });

  async function cleanup(db: Pool): Promise<void> {
    const found = await db.query<{ id: string; service_principal_id: string }>("SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Tuya api test%'");
    const providers = await db.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Tuya api test%'");
    const providerIds = [providers.rows.map((row) => row.id)];
    const gatewayIds = [found.rows.map((row) => row.id)];
    const principalIds = [found.rows.map((row) => row.service_principal_id)];
    await db.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", providerIds);
    await db.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", providerIds);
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
