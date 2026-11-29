import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000096_pass_on_readings_that_changed.sql", import.meta.url);

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  alarm: "7f000000-0000-4000-8000-000000000001",
  other: "7f000000-0000-4000-8000-000000000002",
  foreign: "7f000000-0000-4000-8000-000000000003",
  otherWorld: "7f000000-0000-4000-8000-0000000000e1",
  operator: "7f000000-0000-4000-8000-0000000000f1",
});
const ALARM = "tuya.reading.alarm-state";
const SMOKE = "tuya.reading.smoke-level";
const BATTERY = "tuya.reading.battery";
const PERCENT = "tuya.reading.battery-percentage";
const MUTE = "tuya.action.alarm-mute";
const NAME = "Pass on readings test";

const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

type Definition = Record<string, unknown> & { name: string };

/** An Observation id for the judgements below; the judgement functions do not look the Observation up. */
const reading = (n: number) => `7f000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

/** Each changed definition's trigger and `reports` as migration 095 left them (read from a database with 001 to 095). */
const BEFORE: ReadonlyArray<readonly [string, string, Readonly<{ trigger?: unknown; reports?: unknown }>]> = [
  ["tuya-smoke-alarm", ALARM, { trigger: { kind: "event", summary: "The alarm state changed." } }],
  ["tuya-smoke-alarm", SMOKE, {}],
  ["tuya-smoke-alarm", BATTERY, {}],
  ["tuya-smoke-alarm", PERCENT, {}],
  ["tapo-p105", "tapo.reading.power", { trigger: { kind: "event", summary: "The plug was turned on or off." } }],
  ["tapo-l530e", "tapo.reading.power", { trigger: { kind: "event", summary: "The light was turned on or off." } }],
  ["adxl345", "i2c.event.knocked", { trigger: { kind: "event", summary: "Knocked." } }],
  ["adxl345", "i2c.event.tipped", { trigger: { kind: "event", summary: "Tipped." } }],
  ["adxl345", "i2c.event.lifted", { trigger: { kind: "event", summary: "Lifted." } }],
  ["adxl345", "i2c.event.carried", { trigger: { kind: "event", summary: "Carried." } }],
  ["tplink-tapo-c200", "onvif.event-observation", { trigger: { kind: "event", summary: "Motion in view." } }],
  ["tplink-tapo-c520ws", "onvif.event-observation", { trigger: { kind: "event", summary: "Motion in view." } }],
  ["respeaker-2mics-hat-v2", "respeaker.microphone.transcript", { trigger: { kind: "event", summary: "Someone spoke to the board." } }],
  ["irobot-roomba-960", "local.telemetry.robot-state",
    { trigger: { kind: "event", summary: "Started, stuck, an error, bin full, or back on the dock." }, reports: "state" }],
];

describeDatabase("PostgreSQL: pass on readings that changed (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  async function addDevice(id: string, alias: string, environment: string = seed.environment) {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, environment, `${NAME} ${alias}`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-smoke-alarm'))`, [id, seed.organization, environment]);
    for (const [name, kind] of [[ALARM, "read"], [SMOKE, "read"], [BATTERY, "read"], [PERCENT, "read"], [MUTE, "physical_action"]]) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, $5)`, [seed.organization, environment, id, name, kind]);
    }
  }

  /** Set the runtime role and an interactive context on a client already in a transaction. */
  async function interactive(client: PoolClient, principal: string, operation: string) {
    await client.query("SET LOCAL ROLE dead_reckoning_runtime");
    await client.query("SELECT set_config('app.principal_id', $1, true)", [principal]);
    await client.query("SELECT set_config('app.principal_type', 'interactive_user', true)");
    await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
    await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
    await client.query("SELECT set_config('app.operation', $1, true)", [operation]);
  }

  /** Set the runtime role and the character agent's context on a client already in a transaction. */
  async function agent(client: PoolClient, operation = "character_write", principalType = "background_agent") {
    await client.query("SET LOCAL ROLE dead_reckoning_runtime");
    await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.agent]);
    await client.query("SELECT set_config('app.principal_type', $1, true)", [principalType]);
    await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
    await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
    await client.query("SELECT set_config('app.operation', $1, true)", [operation]);
  }

  async function inTransaction<T>(prepare: (client: PoolClient) => Promise<void>, run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await prepare(client);
      const result = await run(client);
      await client.query("COMMIT");
      return result;
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }

  const set = (provider: string, name: string, setting: unknown, principal: string = seed.owner, environment: string = seed.environment, operation = "action_approval") =>
    inTransaction((client) => interactive(client, principal, operation),
      (client) => client.query("SELECT app.set_trigger_setting($1, $2, $3, $4::jsonb)",
        [environment, provider, name, setting === null ? null : JSON.stringify(setting)]));
  const take = (provider: string, name: string, environment: string = seed.environment) =>
    runner.run(asAgent, (repositories) => repositories.channel.takeTriggerJudgement(environment, provider, name));
  type Judgement = { inCondition: boolean; value: string; at: string; fired?: boolean; id?: string; recent?: { id: string; fired: boolean }[] };
  const record = (provider: string, name: string, judgement: Judgement) =>
    runner.run(asAgent, (repositories) => repositories.channel.recordTriggerJudgement(seed.environment, provider, name, judgement));
  const stored = async (provider: string) => {
    const row = (await pool.query<{ trigger_settings: Record<string, unknown>; trigger_state: Record<string, unknown> }>(
      "SELECT trigger_settings, trigger_state FROM app.installed_device WHERE provider_id = $1", [provider])).rows[0]!;
    return { settings: row.trigger_settings, state: row.trigger_state };
  };
  const reset = (provider: string) =>
    pool.query("UPDATE app.installed_device SET trigger_settings = '{}', trigger_state = '{}' WHERE provider_id = $1", [provider]);
  const definitionsOf = async (slug: string, client: Pool | PoolClient = pool) =>
    (await client.query<{ definitions: Definition[] }>(
      "SELECT capability_definitions AS definitions FROM catalog.device_model WHERE slug = $1", [slug])).rows[0]!.definitions;

  /** Saves a definition list on the smoke alarm's model in a transaction that is rolled back; returns the refusal message, if any. */
  async function saveDefinitions(definitions: unknown[]): Promise<string | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb, connections = '[]'::jsonb WHERE slug = 'tuya-smoke-alarm'",
        [JSON.stringify(definitions)]);
      return null;
    } catch (error) {
      return (error as Error).message;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }
  const read = (trigger?: unknown, reports?: string) =>
    ({ name: "x.reading.thing", kind: "read", summary: "A thing.", ...(trigger === undefined ? {} : { trigger }), ...(reports === undefined ? {} : { reports }) });

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await addDevice(ids.alarm, "alarm");
    await addDevice(ids.other, "other alarm");
    await addDevice(ids.foreign, "foreign alarm", ids.otherWorld);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids.operator, `${NAME} operator`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  describe("the registry check for a trigger", () => {
    it("accepts a definition with no trigger and each well-formed trigger", async () => {
      expect(await saveDefinitions([read()])).toBeNull();
      expect(await saveDefinitions([read({ kind: "event", summary: "It happened." }, "event")])).toBeNull();
      // A state its device sends only when something happens may keep an event trigger, if it says so.
      expect(await saveDefinitions([read({ kind: "event", sent: "when-something-happens", summary: "It happened." }, "state")])).toBeNull();
      expect(await saveDefinitions([read({ kind: "event", sent: "when-something-happens" })])).toBeNull();
      expect(await saveDefinitions([read({ kind: "threshold", above: 0 })])).toBeNull();
      expect(await saveDefinitions([read({ kind: "threshold", below: 2, above: 30, summary: "Too cold or too warm." })])).toBeNull();
      expect(await saveDefinitions([read({ kind: "value" })])).toBeNull();
      expect(await saveDefinitions([read({ kind: "value", watch: [], options: ["on", "off"] })])).toBeNull();
      expect(await saveDefinitions([read({ kind: "value", watch: ["Low "], options: ["low", "high"], summary: "Low.", cleared: "Not low." })])).toBeNull();
    });

    it.each([
      ["a trigger that is not an object", "event", "the trigger of x.reading.thing must be an object"],
      ["a kind that is not known", { kind: "sometimes" }, "must be of kind event, threshold or value"],
      ["a kind that is not text", { kind: 3 }, "must be of kind event, threshold or value"],
      ["an event trigger on a state", { kind: "event", summary: "It changed." },
        'x.reading.thing has an event trigger but reports a state: mark it reports "event", or say "sent": "when-something-happens"'],
      ["a sent that is not when-something-happens", { kind: "event", sent: "always" }, 'the "sent" of the trigger of x.reading.thing can only be "when-something-happens"'],
      ["a sent that is not text", { kind: "event", sent: true }, 'can only be "when-something-happens"'],
      ["a sent on a threshold trigger", { kind: "threshold", above: 1, sent: "when-something-happens" }, 'the threshold trigger of x.reading.thing does not take "sent"'],
      ["a sent on a value trigger", { kind: "value", sent: "when-something-happens" }, 'the value trigger of x.reading.thing does not take "sent"'],
      ["a threshold with no limit", { kind: "threshold", summary: "x" }, "needs a below or an above limit"],
      ["a threshold limit that is not a number", { kind: "threshold", above: "70" }, "must be numbers"],
      ["a watch that is not a list", { kind: "value", watch: "alarm", summary: "a", cleared: "b" }, "the watch of the value trigger of x.reading.thing must be a list of text"],
      ["a watch that holds a number", { kind: "value", watch: [1], summary: "a", cleared: "b" }, "the watch of the value trigger of x.reading.thing must be a list of text"],
      ["options that are not a list", { kind: "value", options: "low" }, "the options of the value trigger of x.reading.thing must be a list of text"],
      ["options that hold a blank", { kind: "value", options: [" "] }, "the options of the value trigger of x.reading.thing must be a list of text"],
      ["a watched value that is not an option", { kind: "value", watch: ["fire"], options: ["alarm", "normal"], summary: "a", cleared: "b" }, "watches for a value that is not one of its options"],
      ["watched values with no summary", { kind: "value", watch: ["alarm"], cleared: "b" }, "needs a summary and a cleared sentence"],
      ["watched values with no cleared sentence", { kind: "value", watch: ["alarm"], summary: "a" }, "needs a summary and a cleared sentence"],
      ["watched values with a blank cleared sentence", { kind: "value", watch: ["alarm"], summary: "a", cleared: " " }, "needs a summary and a cleared sentence"],
      ["any change with a summary", { kind: "value", summary: "It changed." }, "watches for any change, so it takes no summary or cleared sentence"],
      ["any change with a cleared sentence", { kind: "value", watch: [], cleared: "b" }, "watches for any change, so it takes no summary or cleared sentence"],
    ])("refuses %s with its own message", async (_label, trigger, message) => {
      expect(await saveDefinitions([read(trigger)])).toContain(message);
    });

    it("refuses an event trigger that says it reports a state", async () => {
      expect(await saveDefinitions([read({ kind: "event" }, "state")])).toContain("has an event trigger but reports a state");
      expect(await saveDefinitions([read({ kind: "event", sent: "always" }, "event")])).toContain('can only be "when-something-happens"');
    });

    it("passes every curated model as it is now", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const saved = await client.query("UPDATE catalog.device_model SET capability_definitions = capability_definitions WHERE origin = 'curated'");
        expect(saved.rowCount).toBeGreaterThan(0);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  describe("the corrected entries", () => {
    const entry = async (slug: string, name: string) => (await definitionsOf(slug)).find((item) => item.name === name);

    it("gives the smoke alarm a trigger on its alarm state, smoke level, battery and battery percentage", async () => {
      expect((await entry("tuya-smoke-alarm", ALARM))?.trigger).toEqual({
        kind: "value", watch: ["alarm"], options: ["alarm", "normal"], summary: "The alarm is sounding.", cleared: "The alarm stopped.",
      });
      expect((await entry("tuya-smoke-alarm", SMOKE))?.trigger).toEqual({ kind: "threshold", above: 0 });
      expect((await entry("tuya-smoke-alarm", BATTERY))?.trigger).toEqual({
        kind: "value", watch: ["low"], options: ["low", "middle", "high"], summary: "The battery is low.", cleared: "The battery is no longer low.",
      });
      expect((await entry("tuya-smoke-alarm", PERCENT))?.trigger).toEqual({ kind: "threshold", below: 20 });
      // Order and every other key are kept.
      expect((await definitionsOf("tuya-smoke-alarm")).map((item) => item.name)).toEqual([ALARM, SMOKE, BATTERY, PERCENT, MUTE]);
      expect(await entry("tuya-smoke-alarm", ALARM)).toMatchObject({ kind: "read", verbs: ["alerts"], summary: "What the alarm reported: alarm or normal." });
    });

    it("gives the plug's and the light's power an any-change value trigger", async () => {
      for (const slug of ["tapo-p105", "tapo-l530e"]) {
        expect((await entry(slug, "tapo.reading.power"))?.trigger).toEqual({ kind: "value" });
        expect((await definitionsOf(slug))[0]!.name).toBe("tapo.reading.power");
      }
    });

    it("marks the board's motion, the cameras' motion and the voice board's hearing as events", async () => {
      for (const [slug, name, before] of BEFORE.slice(6, -1)) {
        const now = await entry(slug, name);
        expect(now?.trigger, `${slug} ${name}`).toEqual(before.trigger);
        expect(now?.reports, `${slug} ${name}`).toBe("event");
      }
    });

    it("keeps the Roomba's state a state, its event trigger saying it is sent only when something happens", async () => {
      const state = await entry("irobot-roomba-960", "local.telemetry.robot-state");
      expect(state?.reports).toBe("state");
      expect(state?.trigger).toEqual({ kind: "event", sent: "when-something-happens", summary: "Started, stuck, an error, bin full, or back on the dock." });
    });

    it("leaves the door lock's events and the threshold triggers as they were", async () => {
      for (const item of (await definitionsOf("tuya-door-lock")).filter((definition) => definition.trigger !== undefined)) {
        expect(item).toMatchObject({ trigger: { kind: "event" }, reports: "event" });
      }
      expect((await entry("dht22", "gpio.reading.temperature"))?.trigger).toEqual({ kind: "threshold", above: 30, below: 2, summary: "Too cold or too warm." });
      expect((await entry("raspberry-pi-zero-w", "pi.sound.level"))?.trigger).toEqual({ kind: "threshold", above: 70, summary: "A loud sound." });
    });

    it("leaves no event trigger on a definition that does not say it reports events", async () => {
      const left = await pool.query(`
        SELECT m.slug, d->>'name' AS name FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS d
        WHERE m.origin = 'curated' AND d->'trigger'->>'kind' = 'event' AND d->'reports' IS DISTINCT FROM '"event"'::jsonb
          AND d->'trigger'->'sent' IS DISTINCT FROM '"when-something-happens"'::jsonb`);
      expect(left.rows).toEqual([]);
    });
  });

  describe("the last judgement", () => {
    beforeAll(async () => {
      await reset(ids.alarm);
      await reset(ids.other);
    });

    it("is null at first and the recorded entry after", async () => {
      expect(await take(ids.alarm, ALARM)).toBeNull();
      await record(ids.alarm, ALARM, { inCondition: false, value: "normal", at: "2026-11-28T10:00:00.000Z" });
      expect(await take(ids.alarm, ALARM)).toEqual({ inCondition: false, value: "normal", at: "2026-11-28T10:00:00.000Z" });
    });

    it("belongs to one device and one capability", async () => {
      expect(await take(ids.other, ALARM)).toBeNull();
      expect(await take(ids.alarm, SMOKE)).toBeNull();
    });

    it("is replaced by a later reading and not by an earlier or equal one", async () => {
      await record(ids.alarm, ALARM, { inCondition: true, value: "alarm", at: "2026-11-28T10:05:00.000Z" });
      expect(await take(ids.alarm, ALARM)).toEqual({ inCondition: true, value: "alarm", at: "2026-11-28T10:05:00.000Z" });
      await record(ids.alarm, ALARM, { inCondition: false, value: "normal", at: "2026-11-28T10:01:00.000Z" });
      await record(ids.alarm, ALARM, { inCondition: false, value: "normal", at: "2026-11-28T10:05:00.000Z" });
      // The same moment written another way is not later either.
      await record(ids.alarm, ALARM, { inCondition: false, value: "normal", at: "2026-11-28T19:05:00+09:00" });
      expect(await take(ids.alarm, ALARM)).toEqual({ inCondition: true, value: "alarm", at: "2026-11-28T10:05:00.000Z" });
      expect((await stored(ids.alarm)).state).toEqual({ [ALARM]: { inCondition: true, value: "alarm", at: "2026-11-28T10:05:00.000Z" } });
    });

    it("refuses another World, a device outside the World, and anyone but the character agent", async () => {
      await expect(take(ids.foreign, ALARM)).rejects.toMatchObject({ code: "42501" });
      await expect(take(ids.alarm, ALARM, ids.otherWorld)).rejects.toThrow("outside the current principal scope");
      await expect(inTransaction((client) => agent(client), (client) =>
        client.query("SELECT app.take_trigger_judgement($1, $2, $3)", [ids.otherWorld, ids.foreign, ALARM]))).rejects.toMatchObject({ code: "42501" });
      await expect(inTransaction((client) => agent(client), (client) =>
        client.query("SELECT app.record_trigger_judgement($1, $2, $3, $4::jsonb)",
          [ids.otherWorld, ids.foreign, ALARM, JSON.stringify({ inCondition: true, value: "alarm", at: "2026-11-28T11:00:00Z" })]))).rejects.toMatchObject({ code: "42501" });
      await expect(inTransaction((client) => agent(client, "tenant_read"), (client) =>
        client.query("SELECT app.take_trigger_judgement($1, $2, $3)", [seed.environment, ids.alarm, ALARM]))).rejects.toMatchObject({ code: "42501" });
      await expect(inTransaction((client) => interactive(client, seed.owner, "character_write"), (client) =>
        client.query("SELECT app.take_trigger_judgement($1, $2, $3)", [seed.environment, ids.alarm, ALARM]))).rejects.toMatchObject({ code: "42501" });
      await expect(inTransaction((client) => interactive(client, seed.owner, "action_approval"), (client) =>
        client.query("SELECT app.record_trigger_judgement($1, $2, $3, $4::jsonb)",
          [seed.environment, ids.alarm, ALARM, JSON.stringify({ inCondition: false, value: "normal", at: "2026-11-28T12:00:00Z" })]))).rejects.toMatchObject({ code: "42501" });
      expect((await pool.query("SELECT trigger_state FROM app.installed_device WHERE provider_id = $1", [ids.foreign])).rows[0].trigger_state).toEqual({});
    });

    it("stores and returns whether the reading fired, true or false, and leaves it out when not said", async () => {
      await reset(ids.other);
      await record(ids.other, ALARM, { inCondition: true, value: "alarm", at: "2026-11-28T15:00:00.000Z", fired: true });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: true, value: "alarm", at: "2026-11-28T15:00:00.000Z", fired: true });
      await record(ids.other, ALARM, { inCondition: true, value: "alarm", at: "2026-11-28T15:01:00.000Z", fired: false });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: true, value: "alarm", at: "2026-11-28T15:01:00.000Z", fired: false });
      // A later judgement that does not say replaces the whole entry, so no fired is left over from the one before.
      await record(ids.other, ALARM, { inCondition: false, value: "normal", at: "2026-11-28T15:02:00.000Z" });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: false, value: "normal", at: "2026-11-28T15:02:00.000Z" });
      expect((await stored(ids.other)).state).toEqual({ [ALARM]: { inCondition: false, value: "normal", at: "2026-11-28T15:02:00.000Z" } });
      await reset(ids.other);
    });

    it("stores and returns which reading it was and the readings judged before it", async () => {
      await reset(ids.other);
      const recent = Array.from({ length: 20 }, (_, index) => ({ id: reading(index), fired: index % 3 === 0 }));
      const judgement = { inCondition: true, value: "alarm", at: "2026-11-28T16:00:00.000Z", fired: true, id: reading(99), recent };
      await record(ids.other, ALARM, judgement);
      expect(await take(ids.other, ALARM)).toEqual(judgement);
      expect((await stored(ids.other)).state).toEqual({ [ALARM]: judgement });
      // An empty list is kept as given.
      await record(ids.other, ALARM, { ...judgement, at: "2026-11-28T16:01:00.000Z", recent: [] });
      expect(await take(ids.other, ALARM)).toEqual({ ...judgement, at: "2026-11-28T16:01:00.000Z", recent: [] });
      await reset(ids.other);
    });

    it("replaces an entry at the same moment only for another reading", async () => {
      await reset(ids.other);
      const at = "2026-11-28T17:00:00.000Z";
      await record(ids.other, ALARM, { inCondition: false, value: "normal", at, id: reading(1) });
      // The same reading again, as a retried job sends it: kept as it was.
      await record(ids.other, ALARM, { inCondition: true, value: "alarm", at, id: reading(1) });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: false, value: "normal", at, id: reading(1) });
      // Another reading that reached Animates at the same moment: replaces it.
      await record(ids.other, ALARM, { inCondition: true, value: "alarm", at: "2026-11-28T18:00:00+01:00", id: reading(2) });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: true, value: "alarm", at: "2026-11-28T18:00:00+01:00", id: reading(2) });
      // One that does not say which reading it is differs from one that does.
      await record(ids.other, ALARM, { inCondition: false, value: "normal", at });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: false, value: "normal", at });
      // Neither says: the same, so kept (an earlier test shows this for a judgement with no id).
      await record(ids.other, ALARM, { inCondition: true, value: "alarm", at });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: false, value: "normal", at });
      // An earlier moment never replaces it, whatever its id.
      await record(ids.other, ALARM, { inCondition: true, value: "alarm", at: "2026-11-28T16:59:59.999Z", id: reading(3) });
      expect(await take(ids.other, ALARM)).toEqual({ inCondition: false, value: "normal", at });
      await reset(ids.other);
    });

    it("refuses a malformed id or list of recent readings, saving nothing", async () => {
      await reset(ids.other);
      const base = { inCondition: true, value: "a", at: "2026-11-28T12:00:00Z" };
      const tooMany = Array.from({ length: 21 }, (_, index) => ({ id: reading(index), fired: false }));
      for (const [judgement, message] of [
        [{ ...base, id: "observation-1" }, "a judgement's id is the id of the Observation judged"],
        [{ ...base, id: 7 }, "a judgement's id is the id of the Observation judged"],
        [{ ...base, recent: tooMany }, "a judgement's recent is a list of at most 20 readings"],
        [{ ...base, recent: { id: reading(1), fired: true } }, "a judgement's recent is a list of at most 20 readings"],
        [{ ...base, recent: [{ id: "x", fired: true }] }, "each of a judgement's recent readings is {id, fired}"],
        [{ ...base, recent: [{ id: reading(1), fired: "yes" }] }, "each of a judgement's recent readings is {id, fired}"],
        [{ ...base, recent: [{ id: reading(1) }] }, "each of a judgement's recent readings is {id, fired}"],
        [{ ...base, recent: [{ id: reading(1), fired: true, value: "alarm" }] }, "each of a judgement's recent readings is {id, fired}"],
        [{ ...base, recent: [reading(1)] }, "each of a judgement's recent readings is {id, fired}"],
      ] as const) {
        await expect(inTransaction((client) => agent(client), (client) =>
          client.query("SELECT app.record_trigger_judgement($1, $2, $3, $4::jsonb)", [seed.environment, ids.other, ALARM, JSON.stringify(judgement)])))
          .rejects.toMatchObject({ code: "22023", message: expect.stringContaining(message) });
      }
      expect((await stored(ids.other)).state).toEqual({});
    });

    it("refuses a malformed judgement", async () => {
      for (const judgement of [{ inCondition: true, value: "a", at: "2026-11-28T12:00:00Z", fired: "yes" },
        { inCondition: true, value: "a", at: "2026-11-28T12:00:00Z", fired: null },{ inCondition: "yes", value: "a", at: "2026-11-28T12:00:00Z" }, { inCondition: true, value: 1, at: "2026-11-28T12:00:00Z" },
        { inCondition: true, value: "a" }, { inCondition: true, value: "a", at: "soon" }]) {
        await expect(inTransaction((client) => agent(client), (client) =>
          client.query("SELECT app.record_trigger_judgement($1, $2, $3, $4::jsonb)", [seed.environment, ids.alarm, ALARM, JSON.stringify(judgement)])))
          .rejects.toMatchObject({ code: "22023" });
      }
    });

    it("makes a second transaction on the same device wait for the first", async () => {
      await reset(ids.alarm);
      const first = await pool.connect();
      const second = await pool.connect();
      try {
        await first.query("BEGIN");
        await agent(first);
        expect((await first.query("SELECT app.take_trigger_judgement($1, $2, $3) AS j", [seed.environment, ids.alarm, BATTERY])).rows[0].j).toBeNull();

        await second.query("BEGIN");
        await agent(second);
        let settled = false;
        const waiting = second.query("SELECT app.take_trigger_judgement($1, $2, $3) AS j", [seed.environment, ids.alarm, BATTERY])
          .then((result) => { settled = true; return result.rows[0].j as unknown; });
        await new Promise((resolve) => setTimeout(resolve, 300));
        expect(settled).toBe(false);

        await first.query("SELECT app.record_trigger_judgement($1, $2, $3, $4::jsonb)",
          [seed.environment, ids.alarm, BATTERY, JSON.stringify({ inCondition: true, value: "low", at: "2026-11-28T13:00:00.000Z" })]);
        await first.query("COMMIT");
        // The second takes the first's judgement, so the change is decided once.
        expect(await waiting).toEqual({ inCondition: true, value: "low", at: "2026-11-28T13:00:00.000Z" });
        await second.query("COMMIT");
      } finally {
        first.release();
        second.release();
      }
    });

    it("does not hold back a row that references the device while its judgement is taken", async () => {
      const first = await pool.connect();
      try {
        await first.query("BEGIN");
        await agent(first);
        await first.query("SELECT app.take_trigger_judgement($1, $2, $3)", [seed.environment, ids.alarm, BATTERY]);
        // A foreign-key insert takes a KEY SHARE lock on the device's row, which FOR NO KEY UPDATE does not block.
        const inserted = await Promise.race([
          pool.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'adxl345'))`, [seed.organization, seed.environment, ids.alarm])
            .then(() => "inserted"),
          new Promise((resolve) => setTimeout(() => resolve("waited"), 2_000)),
        ]);
        expect(inserted).toBe("inserted");
      } finally {
        await first.query("ROLLBACK");
        first.release();
        await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = $1", [ids.alarm]);
      }
    });

    it("does not lock another device's row", async () => {
      const first = await pool.connect();
      try {
        await first.query("BEGIN");
        await agent(first);
        await first.query("SELECT app.take_trigger_judgement($1, $2, $3)", [seed.environment, ids.alarm, BATTERY]);
        // Another device answers at once while the first is held.
        const other = await Promise.race([
          take(ids.other, BATTERY).then(() => "answered"),
          new Promise((resolve) => setTimeout(() => resolve("waited"), 2_000)),
        ]);
        expect(other).toBe("answered");
      } finally {
        await first.query("ROLLBACK");
        first.release();
      }
    });
  });

  describe("app.set_trigger_setting", () => {
    beforeAll(async () => {
      await reset(ids.alarm);
      await reset(ids.other);
    });
    const judged = { inCondition: false, value: "high", at: "2026-11-28T14:00:00.000Z" };

    it("lets the owner save and reset, and forgets the capability's judgement each time", async () => {
      await record(ids.alarm, BATTERY, judged);
      await record(ids.alarm, ALARM, { ...judged, value: "normal" });
      await set(ids.alarm, BATTERY, { values: ["high", "low"] });
      expect(await stored(ids.alarm)).toEqual({
        settings: { [BATTERY]: { values: ["high", "low"] } },
        state: { [ALARM]: { ...judged, value: "normal" } },
      });

      await record(ids.alarm, BATTERY, judged);
      await set(ids.alarm, SMOKE, { above: 5, enabled: true });
      await set(ids.alarm, PERCENT, { enabled: false });
      expect((await stored(ids.alarm)).state).toHaveProperty(BATTERY);
      expect((await stored(ids.alarm)).settings).toEqual({
        [BATTERY]: { values: ["high", "low"] }, [SMOKE]: { above: 5, enabled: true }, [PERCENT]: { enabled: false },
      });

      await set(ids.alarm, BATTERY, {});
      expect(await stored(ids.alarm)).toEqual({
        settings: { [SMOKE]: { above: 5, enabled: true }, [PERCENT]: { enabled: false } },
        state: { [ALARM]: { ...judged, value: "normal" } },
      });
      await record(ids.alarm, SMOKE, { inCondition: true, value: "12", at: judged.at });
      await set(ids.alarm, SMOKE, null);
      expect(await stored(ids.alarm)).toEqual({ settings: { [PERCENT]: { enabled: false } }, state: { [ALARM]: { ...judged, value: "normal" } } });
      // Saving the same setting again still forgets the judgement.
      await record(ids.alarm, PERCENT, { inCondition: false, value: "90", at: judged.at });
      await set(ids.alarm, PERCENT, { enabled: false });
      expect((await stored(ids.alarm)).state).not.toHaveProperty(PERCENT);
      expect((await stored(ids.other)).settings).toEqual({});
    });

    it("keeps the owner's limits on the smoke level and takes a value case and spaces aside", async () => {
      await set(ids.alarm, SMOKE, { below: -1, above: 10.5 });
      await set(ids.alarm, BATTERY, { values: [" Middle "] });
      expect((await stored(ids.alarm)).settings).toMatchObject({ [SMOKE]: { below: -1, above: 10.5 }, [BATTERY]: { values: [" Middle "] } });
      await set(ids.alarm, SMOKE, {});
      await set(ids.alarm, BATTERY, {});
    });

    it("refuses a member who is not the owner, the wrong operation, another World and a missing device", async () => {
      await expect(set(ids.alarm, BATTERY, { enabled: false }, ids.operator)).rejects.toMatchObject({ code: "42501" });
      await expect(set(ids.alarm, BATTERY, { enabled: false }, seed.owner, seed.environment, "tenant_read")).rejects.toMatchObject({ code: "42501" });
      await expect(set(ids.foreign, BATTERY, { enabled: false })).rejects.toMatchObject({ code: "42501" });
      await expect(set(ids.alarm, BATTERY, { enabled: false }, seed.owner, ids.otherWorld)).rejects.toMatchObject({ code: "42501" });
      await expect(set("7f000000-0000-4000-8000-0000000000aa", BATTERY, { enabled: false })).rejects.toMatchObject({ code: "42501" });
      await expect(set(ids.alarm, BATTERY, { enabled: false }, seed.owner, seed.environment, "action_approval").then(() =>
        inTransaction((client) => agent(client), (client) =>
          client.query("SELECT app.set_trigger_setting($1, $2, $3, '{}'::jsonb)", [seed.environment, ids.alarm, BATTERY])))).rejects.toMatchObject({ code: "42501" });
      expect((await stored(ids.alarm)).settings).toEqual({ [PERCENT]: { enabled: false }, [BATTERY]: { enabled: false } });
      await set(ids.alarm, BATTERY, {});
      expect((await stored(ids.foreign)).settings).toEqual({});
    });

    it.each([
      ["a capability the device does not have", "tuya.reading.nothing", { enabled: false }, "this device has no capability by that name"],
      ["a capability with no trigger", MUTE, { enabled: false }, "tuya.action.alarm-mute has no trigger to change"],
      ["a setting that is not an object", BATTERY, ["low"], "a trigger setting is an object"],
      ["a limit on a value trigger", BATTERY, { below: 3 }, "below does not fit a value trigger; it takes enabled, values"],
      ["values on a threshold trigger", SMOKE, { values: ["12"] }, "values does not fit a threshold trigger; it takes enabled, below, above"],
      ["a key no trigger takes", PERCENT, { every: 5 }, "every does not fit a threshold trigger"],
      ["an enabled that is not true or false", BATTERY, { enabled: "no" }, "a trigger is turned on or off"],
      ["a limit that is not a number", PERCENT, { below: "20" }, "a limit must be a number"],
      ["a below that is not under the above", SMOKE, { below: 5, above: 5 }, "the lower limit (5) must be under the upper one (5)"],
      ["a below over the registry's above", SMOKE, { below: 3 }, "the lower limit (3) must be under the upper one (0)"],
      ["empty values", BATTERY, { values: [] }, "choose at least one value to watch for"],
      ["values that are not a list", BATTERY, { values: "low" }, "choose at least one value to watch for"],
      ["a value that is not text", BATTERY, { values: [1] }, "each value to watch for is a word or number, as text"],
      ["a blank value", BATTERY, { values: [" "] }, "each value to watch for is a word or number, as text"],
      ["a value the device does not report", BATTERY, { values: ["empty"] }, "empty is not a value this device reports; choose from low, middle, high"],
    ])("refuses %s with its own message and saves nothing", async (_label, name, setting, message) => {
      await record(ids.other, BATTERY, judged);
      await expect(set(ids.other, name, setting)).rejects.toThrow(message);
      expect(await stored(ids.other)).toEqual({ settings: {}, state: { [BATTERY]: judged } });
    });
  });

  it("changes no row-level security policy and adds no table or grant on a table", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/\bCREATE TABLE\b/);
    expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
    expect(sql).not.toMatch(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO/i);
    // Each new function is revoked from PUBLIC; only the server's three are granted, to the runtime role.
    for (const fn of ["catalog.check_trigger_entries()", "app.take_trigger_judgement(uuid, uuid, text)",
      "app.record_trigger_judgement(uuid, uuid, text, jsonb)", "app.set_trigger_setting(uuid, uuid, text, jsonb)"]) {
      expect(sql).toContain(`REVOKE ALL ON FUNCTION ${fn} FROM PUBLIC;`);
    }
    expect(sql.match(/GRANT EXECUTE ON FUNCTION/g)).toHaveLength(3);
    expect(sql).not.toContain("GRANT EXECUTE ON FUNCTION catalog.check_trigger_entries");
  });

  it("gives PUBLIC no execute on the new functions", async () => {
    const result = await pool.query<{ name: string; public: boolean; runtime: boolean }>(`
      SELECT p.oid::regprocedure::text AS name,
             has_function_privilege('public', p.oid, 'EXECUTE') AS public,
             has_function_privilege('dead_reckoning_runtime', p.oid, 'EXECUTE') AS runtime
      FROM pg_proc AS p JOIN pg_namespace AS n ON n.oid = p.pronamespace
      WHERE (n.nspname, p.proname) IN (('catalog', 'check_trigger_entries'), ('app', 'take_trigger_judgement'),
                                       ('app', 'record_trigger_judgement'), ('app', 'set_trigger_setting'))
      ORDER BY 1`);
    expect(result.rows).toEqual([
      { name: "app.record_trigger_judgement(uuid,uuid,text,jsonb)", public: false, runtime: true },
      { name: "app.set_trigger_setting(uuid,uuid,text,jsonb)", public: false, runtime: true },
      { name: "app.take_trigger_judgement(uuid,uuid,text)", public: false, runtime: true },
      { name: "catalog.check_trigger_entries()", public: false, runtime: false },
    ]);
  });

  it("keeps trigger_state an object", async () => {
    await expect(pool.query("UPDATE app.installed_device SET trigger_state = '[]' WHERE provider_id = $1", [ids.alarm]))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("restores every changed definition and removes what it added in its Down Migration", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const up = sql.slice(0, sql.indexOf("-- Down Migration"));
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const changed = new Set(BEFORE.map(([slug, name]) => `${slug} ${name}`));
    const all = async (client: PoolClient) => (await client.query<{ slug: string; definitions: Definition[] }>(
      "SELECT slug, capability_definitions AS definitions FROM catalog.device_model WHERE origin = 'curated' ORDER BY slug")).rows;

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const before = await all(client);
      await client.query(down);
      const after = await all(client);
      expect(after.map((model) => model.slug)).toEqual(before.map((model) => model.slug));
      for (const [index, model] of after.entries()) {
        const was = before[index]!;
        expect(model.definitions.map((item) => item.name), model.slug).toEqual(was.definitions.map((item) => item.name));
        for (const [position, item] of model.definitions.entries()) {
          const now = was.definitions[position]!;
          if (!changed.has(`${model.slug} ${item.name}`)) {
            expect(item, `${model.slug} ${item.name}`).toEqual(now);
            continue;
          }
          const old = BEFORE.find(([slug, name]) => slug === model.slug && name === item.name)![2];
          const rest = Object.fromEntries(Object.entries(now).filter(([key]) => key !== "trigger" && key !== "reports"));
          expect(item, `${model.slug} ${item.name}`).toEqual({ ...rest, ...old });
        }
      }
      expect((await client.query("SELECT to_regprocedure('catalog.check_trigger_entries()') AS gone")).rows[0].gone).toBeNull();
      for (const fn of ["app.take_trigger_judgement(uuid, uuid, text)", "app.record_trigger_judgement(uuid, uuid, text, jsonb)",
        "app.set_trigger_setting(uuid, uuid, text, jsonb)"]) {
        expect((await client.query("SELECT to_regprocedure($1) AS gone", [fn])).rows[0].gone, fn).toBeNull();
      }
      const column = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'installed_device' AND column_name = 'trigger_state'");
      expect(column.rowCount).toBe(0);

      // And Up again gives what was there.
      await client.query(up);
      expect(await all(client)).toEqual(before);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    // Rolled back: the check is back.
    expect(await saveDefinitions([read({ kind: "event" })])).toContain("has an event trigger but reports a state");
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.alarm, ids.other, ids.foreign]];
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
}
