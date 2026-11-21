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
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const NAME = "Tapo api test";
const SWITCH = "tapo.action.switch";
const BRIGHTNESS = "tapo.action.set-brightness";
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner = (operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const agent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

describeDatabase("the Gateway API for Tapo devices against PostgreSQL", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateways: GatewayService;
  let token: string;
  const added = { bulb: "", plug: "" };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    gateways = new GatewayService(pool, new ControllerService(pool, runner));
    const code = randomBytes(18).toString("base64url");
    const gatewayId = await runner.run(owner(), (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} home`, sha(code), new Date(Date.now() + 60_000)));
    token = (await gateways.pair({ code, computer: "macOS 11", speaks: [{ protocol: "tapo-local", version: 1 }] })).token;
    for (const [key, model] of [["bulb", "tapo-l530e"], ["plug", "tapo-p105"]] as const) {
      added[key] = await runner.run(owner(), (repositories) =>
        repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} ${key}`, model, gatewayId }));
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  const capability = async (providerId: string, name: string) =>
    (await pool.query("SELECT status, owner_enabled, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [providerId, name])).rows[0];
  const observed = (providerId: string, key: string, type: string, fact: Record<string, unknown>) =>
    gateways.observe(token, providerId, { key, observationType: type, at: new Date().toISOString(), fact: { capability: type, ...fact } });

  it("lists the Tapo devices with three connection fields, the password secret, and no value for any", async () => {
    const listed = await gateways.devices(token, "tapo-local@1");
    expect(listed.map((device) => device.id).sort()).toEqual(Object.values(added).sort());
    const bulb = listed.find((device) => device.id === added.bulb)!;
    expect(bulb.protocol).toEqual({ slug: "tapo-local", version: 1 });
    expect(Object.keys(bulb.connectionFields).sort()).toEqual(["address", "email", "password"]);
    for (const field of Object.values(bulb.connectionFields)) expect(field).not.toHaveProperty("default");
    expect(bulb.connectionFields.password).toMatchObject({ secret: true });
    expect(bulb.capabilities.find((item) => item.name === BRIGHTNESS)).toMatchObject({ tapo: { answer: "brightness" } });
  });

  it("stores a control's check without making it Available, and a failed one Unavailable", async () => {
    await gateways.checks(token, added.bulb, { checks: [
      { capability: BRIGHTNESS, ok: true, result: "The bulb reports the fields it sets." },
      { capability: "tapo.reading.brightness", ok: true, result: "Brightness 40 percent" },
      { capability: "tapo.reading.hue", ok: false, result: "this device does not report that" },
    ] });
    await gateways.checks(token, added.plug, { checks: [{ capability: SWITCH, ok: false, result: "this device does not report that" }] });
    await runner.run(owner(), (repositories) => repositories.worldSetup.confirmFound(seed.environment, added.bulb, ["tapo-l530e"]));
    await runner.run(owner(), (repositories) => repositories.worldSetup.confirmFound(seed.environment, added.plug, ["tapo-p105"]));
    expect((await capability(added.bulb, BRIGHTNESS)).status).toBe("unverified");
    expect((await capability(added.bulb, BRIGHTNESS)).observed_result).toBe("The bulb reports the fields it sets.");
    expect((await capability(added.bulb, "tapo.reading.brightness")).status).toBe("available");
    expect((await capability(added.bulb, "tapo.reading.hue")).status).toBe("unavailable");
    expect((await capability(added.plug, SWITCH)).status).toBe("unavailable");
  });

  it("claims and finishes an action for its own device, and links a reading that answers it, but only that device's", async () => {
    const actionId = await runner.run(owner("action_approval"), (repositories) =>
      repositories.deviceActions.tryAction(seed.environment, added.bulb, BRIGHTNESS, { brightness: 40 }));
    expect(await gateways.claim(token, added.plug)).toBeNull();
    const claimed = await gateways.claim(token, added.bulb);
    expect(claimed).toMatchObject({ actionId, command: { action: "tapo-set-brightness", brightness: 40 } });
    expect(await gateways.claim(token, added.bulb)).toBeNull();
    await expect(gateways.finish(token, added.plug, actionId, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: {} }))
      .rejects.toMatchObject({ code: "invalid_input" });

    const answer = await observed(added.bulb, "answer-1", "tapo.reading.brightness", { summary: "Brightness 40 percent", value: 40, answersAction: actionId });
    const stranger = await observed(added.plug, "answer-2", "tapo.reading.power", { summary: "The plug is on", value: true, answersAction: actionId });
    await gateways.finish(token, added.bulb, actionId, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: { summary: "Brightness is 40." } });

    await runner.run(agent, (repositories) => repositories.deviceActions.recordActionResult(actionId, answer.observation.id));
    const linked = await pool.query("SELECT result_observation_id FROM app.action_record WHERE id = $1", [actionId]);
    expect(linked.rows[0].result_observation_id).toBe(answer.observation.id);
    await expect(runner.run(agent, (repositories) => repositories.deviceActions.recordActionResult(actionId, stranger.observation.id)))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses an Observation of a control, a check for a capability the model does not map, and another World's device", async () => {
    await expect(observed(added.bulb, "bad-1", BRIGHTNESS, { summary: "x" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.checks(token, added.bulb, { checks: [{ capability: "tapo.made-up", ok: true, result: "" }] })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.claim(token, "7f000000-0000-4000-8000-0000000000aa")).rejects.toMatchObject({ code: "unauthenticated" });
  });

  async function cleanup(db: Pool): Promise<void> {
    const found = await db.query<{ id: string; service_principal_id: string }>("SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Tapo api test%'");
    const providers = await db.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Tapo api test%'");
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
