import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MAKER = "Capability verbs test";
const VERBS = ["sees", "hears", "moves", "measures", "unlocks", "alerts", "switches", "sounds"];
const TYPES = ["sensor", "camera", "lock", "alarm", "robot", "switch", "light", "board", "other"];

// Models and their types, as the migration's table gives them.
const CURATED_TYPES: Record<string, string> = {
  bme280: "sensor", bmp280: "sensor", dht22: "sensor", ds18b20: "sensor", "tuya-temperature-humidity": "sensor",
  "raspberry-pi-camera": "camera", "tplink-tapo-c520ws": "camera", "tplink-tapo-c200": "camera",
  "tuya-door-lock": "lock", "tuya-smoke-alarm": "alarm",
  "irobot-roomba-960": "robot", "irobot-braava-jet-m6": "robot",
  "smart-light-switch": "switch", "raspberry-pi-zero-w": "board", "something-built": "other",
  "tapo-l530e": "light", "tapo-p105": "switch", // Tapo plugs and lights through the gateway, Requirement 2.6
  "respeaker-2mics-hat-v2": "other", adxl345: "sensor", // A board's voice and sense of motion, Requirement 1.1
};
const HOUSEKEEPING = [
  "tuya.reading.battery", "tuya.reading.battery-percentage", "tuya.reading.battery-state",
  "local.telemetry.robot-state", "pi.usb.serial-relay",
];

describeDatabase("verbs and types in the device registry", () => {
  let pool: Pool;
  let subject: string;
  let counter = 0;

  const cap = (extra: Record<string, unknown> = {}) => ({ name: "vtest.reading.value", kind: "read", summary: "A value.", ...extra });

  async function propose(capabilities: unknown, type: string | null = "sensor") {
    counter += 1;
    return pool.query<{ id: string }>(
      "SELECT catalog.propose_device_model($1, $2, $3, 'Sensor', 'direct', 'x', $4::jsonb, 'x', '[]'::jsonb, $5) AS id",
      [subject, MAKER, `Model ${counter}`, JSON.stringify(capabilities), type]);
  }

  /** Stores a model with these capability definitions inside a transaction that is rolled back; true when accepted. */
  async function accepts(definitions: unknown): Promise<boolean> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      counter += 1;
      await client.query(
        "INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions) VALUES ($1, $2, $2, 'test', $3::jsonb)",
        [MAKER, `Check ${counter}`, JSON.stringify(definitions)]);
      return true;
    } catch (error) {
      if ((error as { code?: string }).code === "23514") return false;
      throw error;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    await pool.query("DELETE FROM catalog.device_model WHERE manufacturer = $1", [MAKER]);
    const found = await pool.query<{ auth_subject: string }>("SELECT auth_subject FROM app.app_user LIMIT 1");
    subject = found.rows[0]!.auth_subject;
  });

  afterAll(async () => {
    await pool.query("DELETE FROM catalog.device_model WHERE manufacturer = $1", [MAKER]);
    await pool.end();
  });

  it("holds the eight verbs and nine types the design lists", async () => {
    const { rows } = await pool.query("SELECT catalog.capability_verbs() AS verbs, catalog.device_types() AS types");
    expect(rows[0]).toEqual({ verbs: VERBS, types: TYPES });
  });

  it("accepts a definition with no verbs and an empty list, and refuses each malformed form naming the capability", async () => {
    expect(await accepts([cap()])).toBe(true);
    expect(await accepts([cap({ verbs: [] })])).toBe(true);
    expect(await accepts([cap({ verbs: ["measures", "sees"] })])).toBe(true);
    const bad: [string, unknown, RegExp][] = [
      ["not a list", "measures", /the verbs of vtest\.reading\.value must be a list/u],
      ["an object", { a: 1 }, /the verbs of vtest\.reading\.value must be a list/u],
      ["four", ["sees", "hears", "moves", "measures"], /vtest\.reading\.value has more than three verbs/u],
      ["unknown", ["flies"], /vtest\.reading\.value has a verb that is not one of: sees, hears/u],
      ["not text", [3], /vtest\.reading\.value has a verb that is not one of/u],
      ["repeated", ["sees", "sees"], /vtest\.reading\.value repeats a verb/u],
    ];
    for (const [name, verbs, message] of bad) {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await expect(client.query(
          "INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions) VALUES ($1, $2, $2, 'test', $3::jsonb)",
          [MAKER, `Bad ${name}`, JSON.stringify([cap({ verbs })])]), name)
          .rejects.toMatchObject({ code: "23514", message: expect.stringMatching(message) });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }
  });

  it("Property 6: accepts no verbs, or up to three distinct known verbs, and refuses anything else", async () => {
    const item = fc.oneof(fc.constantFrom(...VERBS), fc.constantFrom("flies", "SEES", ""), fc.integer());
    await fc.assert(fc.asyncProperty(fc.option(fc.array(item, { maxLength: 5 }), { nil: undefined }), async (verbs) => {
      const valid = verbs === undefined
        || (verbs.length <= 3 && new Set(verbs).size === verbs.length && verbs.every((v) => typeof v === "string" && VERBS.includes(v)));
      expect(await accepts([cap(verbs === undefined ? {} : { verbs })])).toBe(valid);
    }), { numRuns: 40 });
  });

  it("gives every curated capability a verbs list, every curated model a verb, and housekeeping none", async () => {
    const { rows } = await pool.query<{ slug: string; definitions: Array<{ name: string; verbs?: string[] }> }>(
      "SELECT slug, capability_definitions AS definitions FROM catalog.device_model WHERE origin = 'curated'");
    expect(rows.length).toBeGreaterThan(10);
    for (const model of rows) {
      const all = model.definitions.flatMap((definition) => {
        expect(Array.isArray(definition.verbs), `${model.slug} ${definition.name}`).toBe(true);
        expect(definition.verbs!.every((verb) => VERBS.includes(verb)), definition.name).toBe(true);
        if (HOUSEKEEPING.includes(definition.name)) expect(definition.verbs, definition.name).toEqual([]);
        return definition.verbs!;
      });
      // A model with no capabilities at all ("something-built", not listed on the page) has nothing to tag.
      if (model.definitions.length > 0) expect(all.length, model.slug).toBeGreaterThan(0);
    }
    const byName = new Map(rows.flatMap((model) => model.definitions.map((d) => [`${model.slug}/${d.name}`, d.verbs] as const)));
    expect(byName.get("tuya-door-lock/tuya.event.unlock-card")).toEqual(["unlocks"]);
    expect(byName.get("tuya-smoke-alarm/tuya.reading.battery")).toEqual([]);
    expect(byName.get("irobot-roomba-960/local.action.find")).toEqual(["sounds"]);
    expect(byName.get("smart-light-switch/local.action.bounded-on-then-off")).toEqual(["switches"]);
  });

  it("types every curated model, and refuses a type outside the list", async () => {
    const { rows } = await pool.query<{ slug: string; device_type: string }>("SELECT slug, device_type FROM catalog.device_model WHERE origin = 'curated'");
    expect(Object.fromEntries(rows.map((row) => [row.slug, row.device_type]))).toEqual(CURATED_TYPES);
    await expect(pool.query("UPDATE catalog.device_model SET device_type = 'toaster' WHERE slug = 'bme280'")).rejects.toMatchObject({ code: "23514" });
  });

  it("stores the type and verbs of a proposal through the ten-argument form, and refuses a bad type or verb", async () => {
    const { rows } = await propose([cap({ verbs: ["measures"] })], "light");
    const stored = await pool.query("SELECT device_type, capability_definitions FROM catalog.device_model WHERE id = $1", [rows[0]!.id]);
    expect(stored.rows[0]).toMatchObject({ device_type: "light", capability_definitions: [expect.objectContaining({ verbs: ["measures"] })] });

    await expect(propose([cap()], "toaster")).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/the type must be one of: sensor, camera/u) });
    await expect(propose([cap()], null)).rejects.toMatchObject({ code: "23514" });
    await expect(propose([cap({ verbs: ["flies"] })])).rejects.toMatchObject({ code: "23514", message: expect.stringMatching(/vtest\.reading\.value has a verb/u) });
    const left = await pool.query("SELECT 1 FROM catalog.device_model WHERE manufacturer = $1 AND device_type IN ('toaster')", [MAKER]);
    expect(left.rowCount).toBe(0);

    counter += 1;
    const nine = await pool.query<{ id: string }>(
      "SELECT catalog.propose_device_model($1, $2, $3, 'Sensor', 'direct', 'x', $4::jsonb, 'x', '[]'::jsonb) AS id",
      [subject, MAKER, `Model ${counter}`, JSON.stringify([cap()])]);
    const old = await pool.query("SELECT device_type FROM catalog.device_model WHERE id = $1", [nine.rows[0]!.id]);
    expect(old.rows[0]?.device_type).toBe("other");
  });

  it("loads each model's type and each capability's verbs into the World's registry list", async () => {
    const seed = {
      organization: "70adca9e-1562-4f58-bc85-d810278f33c1", environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
      owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
    };
    const runner = new PgTenantTransactionRunner(pool);
    const snapshot = await runner.run({
      principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
      organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_read",
    }, (repositories) => repositories.world.loadWorkspace(seed.environment));
    const lock = snapshot!.registry.find((model) => model.slug === "tuya-door-lock")!;
    expect(lock.type).toBe("lock");
    expect(lock.capabilities.find((capability) => capability.name === "tuya.event.unlock-card")?.verbs).toEqual(["unlocks"]);
    expect(lock.capabilities.find((capability) => capability.name === "tuya.reading.battery-state")?.verbs).toEqual([]);
    expect(snapshot!.registry.every((model) => typeof model.type === "string")).toBe(true);
  });
});
