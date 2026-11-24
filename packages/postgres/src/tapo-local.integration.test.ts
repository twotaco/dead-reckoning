import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000068_tapo_local_gateway.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  otherWorld: "7f000000-0000-4000-8000-0000000000e1",
  bulb: "7f000000-0000-4000-8000-000000000001",
  plug: "7f000000-0000-4000-8000-000000000002",
  spare: "7f000000-0000-4000-8000-000000000003",
  moved: "7f000000-0000-4000-8000-000000000004",
  removed: "7f000000-0000-4000-8000-000000000005",
  foreign: "7f000000-0000-4000-8000-000000000006",
  mate: "7f000000-0000-4000-8000-000000000009",
});
const NAME = "Tapo gateway test";
const DOWN_CHECK_DATABASE = "dr_tapo_down_check";
const SWITCH = "tapo.action.switch";
const BRIGHTNESS = "tapo.action.set-brightness";
const WHITE = "tapo.action.set-white-temperature";
const COLOUR = "tapo.action.set-colour";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, environment = seed.environment): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};
const asGateway = (principalId: string, operation: string, deviceId?: string, environment = seed.environment): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [environment], operation, ...(deviceId === undefined ? {} : { deviceId }),
});

describeDatabase("PostgreSQL: Tapo plugs and lights through the Gateway (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateway: { id: string; principalId: string; digest: Buffer };
  let other: { id: string; principalId: string; digest: Buffer };

  async function pairedGateway(name: string, environment = seed.environment) {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(asOwner("tenant_admin", environment), (repositories) =>
      repositories.gateways.add(environment, name, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_gateway($1)", [sha(token)]);
    return { id, principalId: resolved.rows[0]!.principal_id, digest: sha(token) };
  }

  async function addDevice(id: string, alias: string, modelSlug: string, capabilities: [string, string, boolean?][], environment = seed.environment) {
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
    `, [id, seed.organization, environment, `${NAME} ${alias}`]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))
    `, [id, seed.organization, environment, modelSlug]);
    for (const [name, kind, enabled] of capabilities) {
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, owner_enabled)
        VALUES ($1, $2, $3, $4, $5, $6)
      `, [seed.organization, environment, id, name, kind, enabled ?? true]);
    }
  }

  const tryIt = (providerId: string, capability: string, settings: Record<string, unknown> = {}) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, providerId, capability, settings));
  const setSwitch = (providerId: string, capability: string, enabled: boolean) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.setSwitch(seed.environment, providerId, capability, enabled));
  const claimAs = (principalId: string, providerId: string) =>
    runner.run(asGateway(principalId, "action_claim", providerId), (repositories) => repositories.deviceActions.claimNext());
  const finishAs = (principalId: string, providerId: string, actionId: string, claimId: string) =>
    runner.run(asGateway(principalId, "action_result", providerId), (repositories) =>
      repositories.deviceActions.finish(actionId, claimId, { sent: "sent", outcome: "successful", response: { summary: "Done." } }));
  const state = async (providerId: string, name: string) =>
    (await pool.query("SELECT status, owner_enabled FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [providerId, name])).rows[0];

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    const controls: [string, string][] = [[SWITCH, "physical_action"], [BRIGHTNESS, "physical_action"], [WHITE, "physical_action"], [COLOUR, "physical_action"]];
    await addDevice(ids.bulb, "bulb", "tapo-l530e", controls);
    await addDevice(ids.plug, "plug", "tapo-p105", [[SWITCH, "physical_action", false]]);
    await addDevice(ids.spare, "spare", "tapo-l530e", [[SWITCH, "physical_action"]]);
    await addDevice(ids.moved, "moved", "tapo-l530e", [[SWITCH, "physical_action"]]);
    await addDevice(ids.removed, "removed", "tapo-l530e", [[SWITCH, "physical_action"]]);
    await addDevice(ids.foreign, "foreign", "tapo-l530e", [[SWITCH, "physical_action"]], ids.otherWorld);
    gateway = await pairedGateway(`${NAME} home`);
    other = await pairedGateway(`${NAME} other`);
    const foreignGateway = await pairedGateway(`${NAME} foreign`, ids.otherWorld);
    for (const id of [ids.bulb, ids.plug, ids.moved, ids.removed]) {
      await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, id, gateway.id));
    }
    await runner.run(asOwner("tenant_admin", ids.otherWorld), (repositories) =>
      repositories.gateways.assignDevice(ids.otherWorld, ids.foreign, foreignGateway.id));
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'Tapo test Mate', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.bulb]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
    await dropThrowaway(databaseUrl, DOWN_CHECK_DATABASE);
  });

  describe("the registry's check", () => {
    const read = (name: string) => ({ name, kind: "read", summary: "A reading." });
    const settings = { level: { type: "number", min: 1, max: 100, step: 1, default: 50 } };
    const control = (name: string, tapo?: unknown, extra: Record<string, unknown> = {}) => ({
      name, kind: "physical_action", summary: "A control.",
      action: { label: "setting it to {level}", do: "a-go", settings, returns: "reading", within: 10 },
      ...(tapo === undefined ? {} : { tapo }), ...extra,
    });
    const template = { fields: { device_on: true, brightness: "{level}" }, answer: "brightness" };
    const way = (features: Record<string, string>) => ({ via: "wifi", reachedBy: ["gateway"], protocol: "tapo-local", summary: "Through Tapo.", features });
    const good = [way({ "state:brightness": "a.read", "set:go": "a.go" })];

    async function refusal(connections: unknown[], capabilities: unknown[]): Promise<string | null> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`
          INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions, connections)
          VALUES ('Tapo gateway test', $1, 'Tapo gateway test model', 'test', $2::jsonb, $3::jsonb)
        `, [randomBytes(6).toString("hex"), JSON.stringify(capabilities), JSON.stringify(connections)]);
        return null;
      } catch (error) {
        const { code, message } = error as { code?: string; message: string };
        expect(code).toBe("23514");
        return message;
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }

    it("accepts the two Tapo models and checks them again as they are stored, with the Action_Entry and Verb checks", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Saving the columns again runs every registry trigger on what is stored.
        const result = await client.query(`
          UPDATE catalog.device_model SET connections = connections, capability_definitions = capability_definitions
          WHERE slug IN ('tapo-l530e', 'tapo-p105')`);
        expect(result.rowCount).toBe(2);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      const models = await pool.query<{ slug: string; capability_definitions: { name: string; kind: string; verbs: string[]; sensitive?: boolean }[]; connections: { protocol: string; reachedBy: string[] }[] }>(
        "SELECT slug, capability_definitions, connections FROM catalog.device_model WHERE slug LIKE 'tapo-%' AND slug <> 'tplink-tapo-c520ws' ORDER BY slug");
      expect(models.rows.map((row) => row.slug)).toEqual(["tapo-l530e", "tapo-p105"]);
      for (const model of models.rows) {
        expect(model.connections).toMatchObject([{ protocol: "tapo-local", reachedBy: ["gateway"] }]);
        expect(JSON.stringify(model.connections)).not.toContain('"match"');
        for (const definition of model.capability_definitions) {
          expect(definition.verbs, definition.name).toEqual([definition.kind === "read" ? "measures" : "switches"]);
        }
      }
      const [bulb, plug] = models.rows;
      expect(bulb!.capability_definitions.map((definition) => definition.name)).toEqual([
        "tapo.reading.power", "tapo.reading.brightness", "tapo.reading.white-temperature", "tapo.reading.hue", "tapo.reading.saturation",
        SWITCH, BRIGHTNESS, WHITE, COLOUR]);
      expect(bulb!.capability_definitions.filter((definition) => definition.sensitive === true)).toEqual([]);
      expect(plug!.capability_definitions.map((definition) => definition.name)).toEqual(["tapo.reading.power", SWITCH]);
      expect(plug!.capability_definitions.find((definition) => definition.name === SWITCH)).toMatchObject({ sensitive: true });
      expect(await refusal(good, [read("a.read"), control("a.go", template)])).toBeNull();
    });

    it.each([
      ["a read mapped to a set: feature", [way({ "set:go": "a.read", "state:brightness": "a.read" })], [read("a.read")], "different kind"],
      ["a control mapped to a state: feature", [way({ "state:brightness": "a.go" })], [control("a.go", template)], "different kind"],
      ["a control with no template", [way({ "state:brightness": "a.read", "set:go": "a.go" })], [read("a.read"), control("a.go")], "needs a capability with its action entry and its tapo template"],
      ["a placeholder that is not a setting", good, [read("a.read"), control("a.go", { fields: { device_on: true, brightness: "{other}" }, answer: "brightness" })], "which is not one of its settings"],
      ["a setting left out of the template", good, [read("a.read"), control("a.go", { fields: { device_on: true, brightness: 40 }, answer: "brightness" })], "is left out of its template"],
      ["an answer that is not a field", good, [read("a.read"), control("a.go", { fields: { device_on: true, brightness: "{level}" }, answer: "hue" })], "is not one of its fields"],
      ["an answer the way does not read", [way({ "state:brightness": "a.read", "set:go": "a.go" })], [read("a.read"), control("a.go", { fields: { device_on: true, hue: "{level}" }, answer: "hue" })], "is not a field this way reads"],
      ["a field with text around its placeholder", good, [read("a.read"), control("a.go", { fields: { brightness: "level {level}" }, answer: "brightness" })], "exactly one {setting}"],
      ["a template with an object for a value", good, [read("a.read"), control("a.go", { fields: { brightness: { a: 1 } }, answer: "brightness" })], "must be true or false, a number, or short text"],
      ["a template on a read", [way({ "state:brightness": "a.read" })], [{ ...read("a.read"), tapo: template }], "only a physical action can carry a tapo template"],
      ["a template that no way maps", [way({ "state:brightness": "a.read" })], [read("a.read"), control("a.go", template)], "is not mapped by any way"],
      ["an unknown pattern", [way({ "weird:go": "a.read" })], [read("a.read")], "has no feature weird:go"],
    ])("refuses %s", async (_name, connections, capabilities, words) => {
      expect(await refusal(connections, capabilities)).toContain(words);
    });

    it("refuses two models that give one capability name different templates, and accepts the same one twice", async () => {
      const sameTemplate = { fields: { device_on: "{power}" }, answer: "device_on" };
      const power = { power: { type: "choice", choices: ["on", "off"], default: "on" } };
      const entry = { label: "turning it {power}", do: "tapo-switch", settings: power, returns: "reading", within: 10 };
      const withSwitch = (tapo: unknown) => [read("a.read"), { name: SWITCH, kind: "physical_action", summary: "Switch.", action: entry, tapo }];
      const ways = [way({ "state:device_on": "a.read", "set:go": SWITCH })];
      expect(await refusal(ways, withSwitch(sameTemplate))).toBeNull();
      expect(await refusal(ways, withSwitch({ fields: { device_on: "{power}", brightness: 5 }, answer: "device_on" }))).toContain("already means a different command");
    });
  });

  it("lists each control's template and action entry for a Tapo device, and no login", async () => {
    const rows = await pool.query<{ provider_id: string; way: { protocol: string }; protocol: { slug: string; connectionFields: Record<string, { secret?: boolean }> }; capabilities: { name: string; tapo?: unknown; action?: { do: string } }[] }>(
      "SELECT provider_id, way, protocol, capabilities FROM app.list_gateway_devices($1)", [gateway.digest]);
    const bulb = rows.rows.find((row) => row.provider_id === ids.bulb)!;
    expect(bulb.protocol.slug).toBe("tapo-local");
    expect(Object.keys(bulb.protocol.connectionFields).sort()).toEqual(["address", "email", "password"]);
    expect(bulb.protocol.connectionFields.password).toMatchObject({ secret: true });
    expect(JSON.stringify(bulb.protocol.connectionFields)).not.toMatch(/"default"/u);
    const colour = bulb.capabilities.find((capability) => capability.name === COLOUR)!;
    expect(colour.action?.do).toBe("tapo-set-colour");
    expect(colour.tapo).toEqual({ fields: { device_on: true, hue: "{hue}", saturation: "{saturation}", color_temp: 0 }, answer: "hue" });
  });

  it("refuses a setting outside its limits with a sentence, and stores one inside them as the command", async () => {
    const refused = (capability: string, settings: Record<string, unknown>) => tryIt(ids.bulb, capability, settings);
    await expect(refused(BRIGHTNESS, { brightness: 0 })).rejects.toMatchObject({ message: expect.stringMatching(/brightness must be a number from 1 to 100/i) });
    await expect(refused(BRIGHTNESS, { brightness: 101 })).rejects.toMatchObject({ message: expect.stringMatching(/from 1 to 100/i) });
    await expect(refused(WHITE, { kelvin: 9000 })).rejects.toMatchObject({ message: expect.stringMatching(/from 2500 to 6500/i) });
    await expect(refused(COLOUR, { hue: 361 })).rejects.toMatchObject({ message: expect.stringMatching(/hue must be a number from 0 to 360/i) });
    await expect(refused(COLOUR, { saturation: 101 })).rejects.toMatchObject({ message: expect.stringMatching(/saturation must be a number from 0 to 100/i) });
    await expect(refused(SWITCH, { power: "dim" })).rejects.toMatchObject({ message: expect.stringMatching(/power isn't one of: on, off/i) });
    await expect(refused(SWITCH, { colour: "red" })).rejects.toMatchObject({ message: expect.stringMatching(/no setting called colour/i) });
    const stored = async (capability: string, settings: Record<string, unknown>) => {
      const id = await tryIt(ids.bulb, capability, settings);
      const row = await pool.query("SELECT command FROM app.action_record WHERE id = $1", [id]);
      const claimed = await claimAs(gateway.principalId, ids.bulb);
      await finishAs(gateway.principalId, ids.bulb, id, claimed!.claimId);
      return row.rows[0].command;
    };
    expect(await stored(BRIGHTNESS, { brightness: 40 })).toEqual({ action: "tapo-set-brightness", brightness: 40 });
    expect(await stored(WHITE, { kelvin: 2700 })).toEqual({ action: "tapo-set-white-temperature", kelvin: 2700 });
    expect(await stored(COLOUR, { hue: 200, saturation: 80 })).toEqual({ action: "tapo-set-colour", hue: 200, saturation: 80 });
    expect(await stored(SWITCH, { power: "off" })).toEqual({ action: "tapo-switch", power: "off" });
  });

  it("starts a new bulb's four controls On and a new plug's switch Off, and refuses the plug until the owner turns it on", async () => {
    const bulb = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} new bulb`, placement: "", model: "tapo-l530e", parts: [] }));
    const plug = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} new plug`, placement: "", model: "tapo-p105", parts: [] }));
    try {
      await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, plug, gateway.id));
      for (const name of [SWITCH, BRIGHTNESS, WHITE, COLOUR]) expect((await state(bulb, name)).owner_enabled, name).toBe(true);
      expect((await state(plug, SWITCH)).owner_enabled).toBe(false);
      expect((await state(plug, "tapo.reading.power")).owner_enabled).toBe(true);
      await expect(tryIt(plug, SWITCH, { power: "on" })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });
      await setSwitch(plug, SWITCH, true);
      expect(await tryIt(plug, SWITCH, { power: "on" })).toBeTruthy();
    } finally {
      for (const id of [bulb, plug]) {
        await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = $1", [id]);
        await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [id]);
        await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [id]);
        await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [id]);
        await pool.query("DELETE FROM app.provider WHERE id = $1", [id]);
      }
    }
  });

  it("refuses a proposal and Try it for a control switched Off, and lets an On control follow today's approval", async () => {
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Tapo test Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "It is dark in here.", observationIds: [], mediaIds: [],
    }));
    const propose = () => runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, BRIGHTNESS, { brightness: 30 }, "It is too dark to see.", message.id));
    await setSwitch(ids.bulb, BRIGHTNESS, false);
    await expect(propose()).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });
    await expect(tryIt(ids.bulb, BRIGHTNESS, { brightness: 30 })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });
    await setSwitch(ids.bulb, BRIGHTNESS, true);
    const proposed = await propose();
    const row = await pool.query("SELECT approval_status, command FROM app.action_record WHERE id = $1", [proposed]);
    expect(row.rows[0]).toMatchObject({ approval_status: "pending", command: { action: "tapo-set-brightness", brightness: 30 } });
    await pool.query("UPDATE app.action_record SET approval_status = 'expired', finished_at = now() WHERE id = $1", [proposed]);
  });

  it("lets a Gateway claim and finish an action for an assigned Tapo device once, and refuses the others", async () => {
    const actionId = await tryIt(ids.bulb, SWITCH, { power: "on" });
    const claimed = await claimAs(gateway.principalId, ids.bulb);
    expect(claimed).toMatchObject({ actionId, command: { action: "tapo-switch", power: "on" }, requestedBy: "owner" });
    expect(await claimAs(gateway.principalId, ids.bulb)).toBeNull();
    await expect(finishAs(gateway.principalId, ids.bulb, actionId, "7f000000-0000-4000-8000-0000000000ff")).rejects.toMatchObject({ code: "not_found" });
    await finishAs(gateway.principalId, ids.bulb, actionId, claimed!.claimId);
    await expect(finishAs(gateway.principalId, ids.bulb, actionId, claimed!.claimId)).rejects.toMatchObject({ code: "not_found" });

    const refused = (principalId: string, providerId: string, operation: string, environment = seed.environment) =>
      runner.run(asGateway(principalId, operation, providerId, environment), (repositories) => repositories.deviceActions.claimNext());
    for (const operation of ["action_claim", "action_result"]) {
      await expect(refused(gateway.principalId, ids.spare, operation)).rejects.toMatchObject({ code: "42501" });
      await expect(refused(gateway.principalId, ids.foreign, operation)).rejects.toMatchObject({ code: "42501" });
      await expect(refused(gateway.principalId, ids.foreign, operation, ids.otherWorld)).rejects.toMatchObject({ code: "42501" });
    }
    const waiting = await tryIt(ids.moved, SWITCH, { power: "on" });
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, ids.moved, other.id));
    await expect(refused(gateway.principalId, ids.moved, "action_claim")).rejects.toMatchObject({ code: "42501" });
    expect(await claimAs(other.principalId, ids.moved)).toMatchObject({ actionId: waiting });
    await tryIt(ids.removed, SWITCH, { power: "on" });
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.worldSetup.removeDevice(seed.environment, ids.removed));
    await expect(refused(gateway.principalId, ids.removed, "action_claim")).rejects.toMatchObject({ code: "42501" });
  });

  it("leaves the Tuya and camera models as they were", async () => {
    const rows = await pool.query<{ slug: string; protocol: string }>(
      "SELECT slug, connections->0->>'protocol' AS protocol FROM catalog.device_model WHERE slug IN ('tuya-door-lock', 'tuya-smoke-alarm', 'tuya-temperature-humidity', 'tplink-tapo-c520ws') ORDER BY slug");
    expect(rows.rows).toEqual([
      { slug: "tplink-tapo-c520ws", protocol: "rtsp-onvif" }, { slug: "tuya-door-lock", protocol: "tuya-cloud" },
      { slug: "tuya-smoke-alarm", protocol: "tuya-cloud" }, { slug: "tuya-temperature-humidity", protocol: "tuya-cloud" },
    ]);
    const protocols = await pool.query<{ slug: string }>("SELECT slug FROM catalog.connection_protocol ORDER BY slug");
    expect(protocols.rows.map((row) => row.slug)).toEqual(["rtsp-onvif", "tapo-local", "tuya-cloud"]);
  });

  it("adds no table, column, grant or row-level security policy", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/\bGRANT\b/);
    expect(sql).not.toMatch(/\bCREATE TABLE\b|\bALTER TABLE\b/);
  });

  it("restores the check function exactly in its Down Migration", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const text = migrations("1762100000057_tuya_cloud_gateway.sql");
    const start = text.indexOf("CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()");
    const original = text.slice(start, text.indexOf("\n$$;", start) + 4);
    expect(down).toContain(original);
  });

  // A throwaway database of its own, so the shared test database is never touched. It is made once and kept
  // (migrating is a no-op the next time); the Down section runs inside a transaction that is rolled back.
  it("applies to a fresh database, and its Down Migration puts the earlier state back", async () => {
    const admin = new Pool({ connectionString: databaseUrl, max: 1 });
    const name = DOWN_CHECK_DATABASE;
    try {
      const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [name]);
      if (found.rowCount === 0) await admin.query(`CREATE DATABASE ${name}`);
    } finally {
      await admin.end();
    }
    const url = new URL(databaseUrl!);
    url.pathname = `/${name}`;
    execFileSync("npx", ["node-pg-migrate", "up", "--migrations-dir", "migrations", "--database-url-var", "TAPO_DOWN_CHECK_URL"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, TAPO_DOWN_CHECK_URL: url.toString() }, stdio: "pipe",
      // Every migration prints its SQL; together they are more than the default 1 MB.
      maxBuffer: 64 * 1024 * 1024,
    });

    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const check = new Pool({ connectionString: url.toString(), max: 1 });
    const client = await check.connect();
    const snapshot = async () => ({
      protocol: (await client.query("SELECT 1 FROM catalog.connection_protocol WHERE slug = 'tapo-local'")).rowCount,
      models: (await client.query("SELECT 1 FROM catalog.device_model WHERE slug IN ('tapo-l530e', 'tapo-p105')")).rowCount,
      checkMentionsTapo: (await client.query<{ source: string }>(
        "SELECT pg_get_functiondef('catalog.check_gateway_ways()'::regprocedure) AS source")).rows[0]!.source.includes("tapo"),
    });
    try {
      const before = await snapshot();
      expect(before).toEqual({ protocol: 1, models: 2, checkMentionsTapo: true });
      await client.query("BEGIN");
      await client.query(down);
      const after = await snapshot();
      await client.query("ROLLBACK");
      expect(after).toEqual({ protocol: 0, models: 0, checkMentionsTapo: false });
      expect(await snapshot()).toEqual(before);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
      await check.end();
    }
  }, 180_000);
});

/** The throwaway database the down-migration check makes is removed when the file's tests end, so none is left behind. */
async function dropThrowaway(url: string | undefined, name: string): Promise<void> {
  if (!url) return;
  const admin = new Pool({ connectionString: url, max: 1 });
  try {
    await admin.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

async function cleanup(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Tapo gateway test%'");
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const principalIds = gateways.rows.map((row) => row.service_principal_id);
  const providers = await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Tapo gateway test%'");
  const providerIds = [providers.rows.map((row) => row.id)];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.channel_message WHERE sender_label = 'Tapo test Mate'");
  await pool.query("DELETE FROM app.mate WHERE display_name = 'Tapo test Mate'");
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", providerIds);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.environment WHERE name LIKE 'Tapo gateway test%'");
}
