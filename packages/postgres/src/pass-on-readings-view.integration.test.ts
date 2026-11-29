import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { WorldSetupError } from "./world-setup-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const ids = Object.freeze({
  alarm: "7f100000-0000-4000-8000-000000000001",
  plain: "7f100000-0000-4000-8000-000000000002",
  operator: "7f100000-0000-4000-8000-0000000000f1",
});
const STATE = "tuya.reading.alarm-state";
const SMOKE = "tuya.reading.smoke-level";
const BATTERY = "tuya.reading.battery";
const PERCENT = "tuya.reading.battery-percentage";
const MUTE = "tuya.action.alarm-mute";
const NAME = "Pass on readings view test";

const as = (principalId: string, organizationRole: "administrator" | "operator", operation: string): VerifiedPrincipalContext => ({
  principalId, principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("PostgreSQL: pass on readings that changed (the owner's view of a device's triggers)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  async function addDevice(id: string, alias: string, slug: string, capabilities: readonly (readonly [string, string])[]) {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, seed.environment, `${NAME} ${alias}`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))`, [id, seed.organization, seed.environment, slug]);
    for (const [name, kind] of capabilities) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, $5)`, [seed.organization, seed.environment, id, name, kind]);
    }
  }
  const triggersOf = async (providerId: string) => {
    const snapshot = await runner.run(as(seed.owner, "administrator", "tenant_read"), (repositories) =>
      repositories.world.loadWorkspace(seed.environment));
    return { snapshot, triggers: snapshot?.devices.find((device) => device.providerId === providerId)?.triggers };
  };
  const save = (setting: Readonly<Record<string, unknown>>, capability = BATTERY, principal = seed.owner,
    role: "administrator" | "operator" = "administrator") =>
    runner.run(as(principal, role, "action_approval"), (repositories) =>
      repositories.worldSetup.setTriggerSetting(seed.environment, ids.alarm, capability, setting));
  const refusal = async (work: Promise<unknown>) => {
    const error = await work.then(() => null, (caught: unknown) => caught);
    expect(error).toBeInstanceOf(WorldSetupError);
    return { code: (error as WorldSetupError).code, message: (error as WorldSetupError).message };
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    // The smoke alarm has no smoke level reported here, so that sense is not on it.
    await addDevice(ids.alarm, "alarm", "tuya-smoke-alarm", [[STATE, "read"], [BATTERY, "read"], [PERCENT, "read"], [MUTE, "physical_action"]]);
    await addDevice(ids.plain, "plain", "tuya-smoke-alarm", [[MUTE, "physical_action"]]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids.operator, `${NAME} operator`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("lists each sense on the device with a trigger, in the registry's order, with what it watches, its default and that it is on", async () => {
    const { triggers } = await triggersOf(ids.alarm);
    expect(triggers).toEqual([
      { capability: STATE, label: "What the alarm reported: alarm or normal.", kind: "value", watches: "When it is alarm",
        default: { values: ["alarm"] }, yours: null, options: ["alarm", "normal"], enabled: true },
      { capability: BATTERY, label: "What the alarm reported for its battery: low, middle or high.", kind: "value", watches: "When it is low",
        default: { values: ["low"] }, yours: null, options: ["low", "middle", "high"], enabled: true },
      { capability: PERCENT, label: "The battery charge the alarm reported, in percent.", kind: "threshold", watches: "Below 20",
        default: { below: 20 }, yours: null, enabled: true },
    ]);
    expect(triggers?.map((trigger) => trigger.capability)).not.toContain(SMOKE);
    expect(triggers?.map((trigger) => trigger.capability)).not.toContain(MUTE);
    expect((await triggersOf(ids.plain)).triggers).toEqual([]);
  });

  it("leaves out a sense the owner hid", async () => {
    await pool.query("UPDATE app.provider_capability SET hidden_by_owner = true WHERE provider_id = $1 AND name = $2", [ids.alarm, PERCENT]);
    try {
      expect((await triggersOf(ids.alarm)).triggers?.map((trigger) => trigger.capability)).toEqual([STATE, BATTERY]);
    } finally {
      await pool.query("UPDATE app.provider_capability SET hidden_by_owner = false WHERE provider_id = $1 AND name = $2", [ids.alarm, PERCENT]);
    }
  });

  it("shows the owner's saved setting with the registry's default beside it, and the default again after a reset", async () => {
    await save({ values: ["high", "middle"] });
    await save({ below: 10, enabled: false }, PERCENT);
    let { triggers } = await triggersOf(ids.alarm);
    expect(triggers?.find((trigger) => trigger.capability === BATTERY)).toMatchObject({
      watches: "When it is high or middle", default: { values: ["low"] }, yours: { values: ["high", "middle"] }, enabled: true,
    });
    expect(triggers?.find((trigger) => trigger.capability === PERCENT)).toMatchObject({
      watches: "Below 10", default: { below: 20 }, yours: { below: 10, enabled: false }, enabled: false,
    });
    await save({});
    await save({}, PERCENT);
    ({ triggers } = await triggersOf(ids.alarm));
    expect(triggers?.find((trigger) => trigger.capability === BATTERY)).toMatchObject({ watches: "When it is low", yours: null, enabled: true });
    expect(triggers?.find((trigger) => trigger.capability === PERCENT)).toMatchObject({ watches: "Below 20", yours: null, enabled: true });
  });

  it("never puts the last judgement in the World view", async () => {
    await pool.query(`UPDATE app.installed_device SET trigger_state = $2::jsonb WHERE provider_id = $1`,
      [ids.alarm, JSON.stringify({ [BATTERY]: { inCondition: true, value: "secret-judged-value", at: "2026-11-28T00:00:00.000Z" } })]);
    try {
      const { snapshot } = await triggersOf(ids.alarm);
      expect(JSON.stringify(snapshot)).not.toContain("secret-judged-value");
      expect(JSON.stringify(snapshot)).not.toContain("inCondition");
    } finally {
      await pool.query(`UPDATE app.installed_device SET trigger_state = '{}'::jsonb WHERE provider_id = $1`, [ids.alarm]);
    }
  });

  it("gives the database's refusals as plain sentences, keeping a capability's name as it is", async () => {
    expect(await refusal(save({ below: 30, above: 2 }, PERCENT))).toEqual({
      code: "invalid_input", message: "The lower limit (30) must be under the upper one (2).",
    });
    expect(await refusal(save({ values: ["smoky"] }))).toEqual({
      code: "invalid_input", message: "Smoky is not a value this device reports; choose from low, middle, high.",
    });
    expect(await refusal(save({ enabled: false }, MUTE))).toEqual({ code: "invalid_input", message: `${MUTE} has no trigger to change.` });
    expect(await refusal(save({ enabled: false }, SMOKE))).toMatchObject({ code: "not_found" });
    expect(await refusal(save({ enabled: false }, BATTERY, ids.operator, "operator"))).toEqual({
      code: "not_authorized", message: "Only the owner changes when a device tells the World.",
    });
    expect((await pool.query("SELECT trigger_settings FROM app.installed_device WHERE provider_id = $1", [ids.alarm])).rows[0].trigger_settings).toEqual({});
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.alarm, ids.plain]];
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
}
