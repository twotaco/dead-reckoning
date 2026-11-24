import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import type { Classification } from "@dead-reckoning/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000080_a_mate_learns_its_own_body.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  robot: "7d800000-0000-4000-8000-000000000001",
  mate: "7d800000-0000-4000-8000-0000000000a1",
  // Group 2: another device in the same World, and another World with its own Mate and device.
  other: "7d800000-0000-4000-8000-000000000002",
  otherWorld: "7d800000-0000-4000-8000-0000000000e1",
  foreign: "7d800000-0000-4000-8000-000000000003",
  foreignMate: "7d800000-0000-4000-8000-0000000000a3",
  // Group 5: a Mate for a device set up while the test runs.
  lampMate: "7d800000-0000-4000-8000-0000000000a5",
});
const PICTURE = "pi.camera.take-picture";
const FIND = "local.action.find";
const RUN = "local.action.bounded-start-stop";
const SPEAK = "respeaker.speaker.speak";
const NAME = "Learns its body test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, environmentId: string = seed.environment): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [environmentId], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};
const asBoard = (principalId: string, operation: string): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});

/** A test model's columns, around the capability definitions under test. */
const MODEL_SQL = `INSERT INTO catalog.device_model (slug, manufacturer, model, name, adapter_kind, category, connection_type,
  connection_detail, device_type, capability_definitions, connections, public_notes)
  VALUES ('learns-its-body-test', 'Test', 'Test', 'Test model', 'test', 'Test', 'direct', 'Test.', 'other', $1::jsonb, '[]'::jsonb, 'Test.')`;

const classified = (outcome: Classification["outcome"], reason: string): Classification => ({ outcome, reason, missing: null, cited: [] });

describeDatabase("PostgreSQL: a Mate learns its own Body, group 1 (every run is a test, and Risk)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let board: string;
  let director: unknown;

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    return (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)])).rows[0]!.principal_id;
  }

  /** Inserts a test model with these definitions in a transaction that is always rolled back; returns its error, or null. */
  async function modelError(definitions: unknown[]): Promise<string | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(MODEL_SQL, [JSON.stringify(definitions)]);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  const setDirector = (value: unknown) => pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(value)]);
  const setStatus = (capability: string, status: string) =>
    pool.query("UPDATE app.provider_capability SET status = $3, behavior_checked = NULL, observed_result = NULL WHERE provider_id = $1 AND name = $2",
      [ids.robot, capability, status]);
  const capabilityOf = async (capability: string) => (await pool.query(
    "SELECT status, behavior_checked, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.robot, capability])).rows[0];
  const approvalOf = async (actionId: string) =>
    (await pool.query("SELECT approval_status, approval->>'how' AS how FROM app.action_record WHERE id = $1", [actionId])).rows[0];
  const propose = (capability: string, requested: Record<string, unknown> = {}) =>
    runner.run(asAgent, (repositories) => repositories.deviceActions.propose(seed.environment, ids.mate, capability, requested, "A test.", null));
  const tryIt = (capability: string) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, ids.robot, capability, {}));
  const claim = () => runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
  const finish = (actionId: string, claimId: string, sent: "sent" | "not_sent") =>
    runner.run(asBoard(board, "action_result"), (repositories) => repositories.deviceActions.finish(actionId, claimId, { sent, response: {} }));
  const settle = (actionId: string, classification: Classification) =>
    runner.run(asAgent, (repositories) => repositories.deviceActions.settleOutcome(actionId, classification));
  const closeAll = () => pool.query("UPDATE app.action_record SET finished_at = now(), approval_status = 'expired' WHERE provider_id = $1 AND finished_at IS NULL", [ids.robot]);
  const clearActions = async () => {
    await pool.query("DELETE FROM app.pending_work WHERE dedupe_key LIKE 'outcome:%' AND payload->>'actionId' IN (SELECT id::text FROM app.action_record WHERE provider_id = $1)", [ids.robot]);
    await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [ids.robot]);
  };

  /** A Mate's proposal, approved and run by the board, finished as `sent`; returns its id. */
  async function mateRun(capability: string, sent: "sent" | "not_sent" = "sent", requested: Record<string, unknown> = {}): Promise<string> {
    const actionId = await propose(capability, requested);
    await pool.query("UPDATE app.action_record SET approval_status = 'approved' WHERE id = $1", [actionId]);
    const claimed = await claim();
    expect(claimed?.actionId).toBe(actionId);
    await finish(actionId, claimed!.claimId, sent);
    return actionId;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    director = (await pool.query("SELECT director FROM app.environment WHERE id = $1", [seed.environment])).rows[0]?.director ?? {};
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [ids.robot, seed.organization, seed.environment, `${NAME} robot`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [ids.robot, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'raspberry-pi-camera'))`, [seed.organization, seed.environment, ids.robot]);
    await pool.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'respeaker-2mics-hat-v2'))`, [seed.organization, seed.environment, ids.robot]);
    for (const capability of [PICTURE, FIND, RUN, SPEAK]) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, 'physical_action')`, [seed.organization, seed.environment, ids.robot, capability]);
    }
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [ids.mate, seed.organization, seed.environment, `${NAME} Mate`]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.robot]);
    board = await pairBoard(ids.robot);
  });

  afterAll(async () => {
    await setDirector(director);
    await cleanup(pool);
    await pool.end();
  });

  describe("Risk in the registry (Requirements 2.1, 2.2)", () => {
    const action = (extra: Record<string, unknown>) => ({ name: "test.action.look", kind: "physical_action", summary: "Look.", ...extra });

    it("takes none, low or high on a physical action, and an entry with none", async () => {
      for (const risk of ["none", "low", "high"]) expect(await modelError([action({ risk })]), risk).toBeNull();
      expect(await modelError([action({})])).toBeNull();
    });

    it("refuses any other value, and a Risk on anything but a physical action", async () => {
      for (const risk of ["medium", "", "None", 1, true, null, ["low"]]) {
        expect(await modelError([action({ risk })]), JSON.stringify(risk)).toMatch(/only a physical action has a risk, and it is none, low or high/u);
      }
      expect(await modelError([{ name: "test.read.thing", kind: "read", summary: "A thing.", risk: "none" }]))
        .toMatch(/only a physical action has a risk/u);
    });

    it("gives every physical action already in the registry a Risk, by what it does", async () => {
      const rows = (await pool.query<{ slug: string; name: string; risk: string | null }>(`
        SELECT m.slug, item->>'name' AS name, item->>'risk' AS risk
        FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item
        WHERE item->>'kind' = 'physical_action' AND m.slug <> 'learns-its-body-test'`)).rows;
      expect(rows.length).toBeGreaterThan(10);
      for (const row of rows) expect(row.risk, `${row.slug} ${row.name}`).toMatch(/^(none|low|high)$/u);
      const riskOf = (slug: string, name: string) => rows.find((row) => row.slug === slug && row.name === name)?.risk;
      expect(riskOf("raspberry-pi-camera", PICTURE)).toBe("none");
      expect(riskOf("tplink-tapo-c520ws", "rtsp.take-picture")).toBe("none");
      expect(riskOf("tplink-tapo-c520ws", "onvif.ptz-control")).toBe("low");
      expect(riskOf("tplink-tapo-c520ws", "onvif.ptz-free")).toBe("low");
      expect(riskOf("irobot-roomba-960", FIND)).toBe("low");
      expect(riskOf("irobot-roomba-960", RUN)).toBe("high");
      expect(riskOf("irobot-roomba-960", "local.action.dock")).toBe("high");
      // The same capability name: a light's switch is low, a plug's switch high.
      expect(riskOf("tapo-l530e", "tapo.action.switch")).toBe("low");
      expect(riskOf("tapo-l530e", "tapo.action.set-colour")).toBe("low");
      expect(riskOf("tapo-p105", "tapo.action.switch")).toBe("high");
      expect(riskOf("tuya-door-lock", "tuya.action.remote-unlock")).toBe("high");
    });

    it("gives a model the backfill has not seen its Risk by the same rule, high unless it only sees, turns back, is found or is a light", async () => {
      const sql = readFileSync(MIGRATION, "utf8");
      const start = sql.indexOf("UPDATE catalog.device_model AS model", sql.indexOf("Risk for every model already in the registry"));
      const backfill = sql.slice(start, sql.indexOf(";\n", start) + 1);
      const entry = (name: string, verbs: string[], returns: string, extra: Record<string, unknown> = {}) => ({
        name, kind: "physical_action", summary: "A test.", verbs,
        action: { label: "a test", do: "test-thing", settings: {}, returns, ...(returns === "nothing" ? {} : { within: 10 }) }, ...extra });
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const insert = (slug: string, deviceType: string, definitions: unknown[]) => client.query(`INSERT INTO catalog.device_model
          (slug, manufacturer, model, name, adapter_kind, category, connection_type, connection_detail, device_type, capability_definitions, connections, public_notes)
          VALUES ($1, 'Test', $1, 'Test model', 'test', 'Test', 'direct', 'Test.', $2, $3::jsonb, '[]'::jsonb, 'Test.')`, [slug, deviceType, JSON.stringify(definitions)]);
        await insert("learns-risk-lock", "lock", [entry("test.lock.unlock", ["unlocks"], "reading"), entry("test.lock.alert", ["alerts"], "reading")]);
        await insert("learns-risk-sensor", "other", [entry("test.sensor.look", ["sees"], "reading"), entry("test.sensor.bare", [], "reading"),
          entry("test.sensor.kept", ["sees"], "picture", { risk: "high" })]);
        await insert("learns-risk-light", "light", [entry("test.light.switch", ["switches"], "reading")]);
        await insert("learns-risk-socket", "switch", [entry("test.socket.switch", ["switches"], "reading")]);
        await client.query(backfill);
        const risks = Object.fromEntries((await client.query<{ name: string; risk: string }>(`
          SELECT item->>'name' AS name, item->>'risk' AS risk FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item
          WHERE m.slug LIKE 'learns-risk-%'`)).rows.map((row) => [row.name, row.risk]));
        expect(risks).toEqual({
          "test.lock.unlock": "high", "test.lock.alert": "high", "test.sensor.look": "none", "test.sensor.bare": "high",
          // A Risk already given is kept.
          "test.sensor.kept": "high", "test.light.switch": "low", "test.socket.switch": "high",
        });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  describe("every run is a test (Requirement 1)", () => {
    it("marks a Mate's successful run Available and a failed one it sent Not working, as Used by its Mate; one it didn't send changes nothing", async () => {
      await clearActions();
      await setStatus(PICTURE, "unverified");
      const looked = await mateRun(PICTURE);
      expect(await settle(looked, classified("successful", "Its picture came back after the command."))).toBe(true);
      expect(await capabilityOf(PICTURE)).toEqual({ status: "available", behavior_checked: "Used by its Mate", observed_result: "Its picture came back after the command." });
      // A run the board sent that failed tests it: Not working.
      await setStatus(FIND, "unverified");
      const tried = await mateRun(FIND);
      expect(await settle(tried, classified("failed", "Nothing showed it ran."))).toBe(true);
      expect(await capabilityOf(FIND)).toMatchObject({ status: "unavailable", behavior_checked: "Used by its Mate" });
      await clearActions();
      // A run that never reached the device (low battery, out of date, already docked) fails, but says nothing about the
      // action: its status stays as it was (migration 083).
      await setStatus(FIND, "available");
      const failed = await mateRun(FIND, "not_sent");
      expect((await pool.query("SELECT outcome FROM app.action_record WHERE id = $1", [failed])).rows[0].outcome).toBe("failed");
      expect(await capabilityOf(FIND)).toMatchObject({ status: "available" });
    });

    it("changes nothing for an inconclusive outcome", async () => {
      await clearActions();
      await setStatus(PICTURE, "unverified");
      const looked = await mateRun(PICTURE);
      expect(await settle(looked, classified("inconclusive", "Nothing the device can sense shows this."))).toBe(true);
      expect(await capabilityOf(PICTURE)).toEqual({ status: "unverified", behavior_checked: null, observed_result: null });
    });

    it("leaves an action only the owner tests (mate: false) as it is when anything else runs it, as a line said aloud (Requirement 1.5)", async () => {
      await clearActions();
      await setStatus(SPEAK, "available");
      const line = await runner.run(asAgent, (repositories) => repositories.voice.queueSpeech({
        environmentId: seed.environment, mateId: ids.mate, audioId: randomUUID(), bytes: 32_000, lineId: randomUUID() }));
      const claimed = await runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext("speak"));
      expect(claimed?.actionId).toBe(line);
      await finish(line, claimed!.claimId, "not_sent");
      expect((await pool.query("SELECT outcome, requested_by FROM app.action_record WHERE id = $1", [line])).rows[0]).toEqual({ outcome: "failed", requested_by: "mate" });
      expect(await capabilityOf(SPEAK)).toEqual({ status: "available", behavior_checked: null, observed_result: null });
      // Nor when its outcome is settled later.
      const next = await runner.run(asAgent, (repositories) => repositories.voice.queueSpeech({
        environmentId: seed.environment, mateId: ids.mate, audioId: randomUUID(), bytes: 32_000, lineId: randomUUID() }));
      const again = await runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext("speak"));
      await finish(next, again!.claimId, "sent");
      expect(await settle(next, classified("failed", "No one heard it."))).toBe(true);
      expect(await capabilityOf(SPEAK)).toEqual({ status: "available", behavior_checked: null, observed_result: null });
    });

    it("tests a spoken line's action only by the owner's Try it even when its entry does not say mate: false (Requirement 1.5)", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // The speaker's entry without `mate`: a spoken line is still never a test.
        await client.query(`UPDATE catalog.device_model SET capability_definitions = (
            SELECT jsonb_agg(CASE WHEN item->>'name' = $1 THEN jsonb_set(item, '{action}', (item->'action') - 'mate') ELSE item END ORDER BY n)
            FROM jsonb_array_elements(capability_definitions) WITH ORDINALITY AS t(item, n))
          WHERE slug = 'respeaker-2mics-hat-v2'`, [SPEAK]);
        const entry = (await client.query("SELECT item->'action' AS action FROM catalog.device_model, jsonb_array_elements(capability_definitions) AS item WHERE slug = 'respeaker-2mics-hat-v2' AND item->>'name' = $1", [SPEAK])).rows[0].action;
        expect(entry).not.toHaveProperty("mate");
        expect(entry.do).toBe("speak");
        const ownerOnly = async (capability: string) => (await client.query<{ only: boolean }>(
          "SELECT app.owner_tests_only(id) AS only FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.robot, capability])).rows[0]!.only;
        expect(await ownerOnly(SPEAK)).toBe(true);
        expect(await ownerOnly(PICTURE)).toBe(false);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("still says Tried from the device card for the owner's Try it", async () => {
      await clearActions();
      await setStatus(PICTURE, "unverified");
      const tried = await tryIt(PICTURE);
      const claimed = await claim();
      await finish(tried, claimed!.claimId, "sent");
      expect(await settle(tried, classified("failed", "No picture came back."))).toBe(true);
      expect(await capabilityOf(PICTURE)).toEqual({ status: "unavailable", behavior_checked: "Tried from the device card", observed_result: "No picture came back." });
    });
  });

  describe("Risk decides what runs on its own (Requirement 2.3, 2.5)", () => {
    const live = { scenario: "Rounds.", mode: "live" };

    it("in a live World, runs a none or low action without a person, tested, untried or Not working", async () => {
      await setDirector(live);
      for (const capability of [PICTURE, FIND]) {
        for (const status of ["unverified", "unavailable", "available"]) {
          await clearActions();
          await setStatus(capability, status);
          const proposed = await propose(capability);
          expect(await approvalOf(proposed), `${capability} ${status}`).toEqual({ approval_status: "approved", how: "the World is live" });
        }
      }
    });

    it("keeps today's rule for a high action: tested runs on its own, untried or Not working waits for a person", async () => {
      await setDirector(live);
      for (const [status, expected] of [["available", "approved"], ["unverified", "pending"], ["unavailable", "pending"]] as const) {
        await clearActions();
        await setStatus(RUN, status);
        expect((await approvalOf(await propose(RUN, { seconds: 20 }))).approval_status, status).toBe(expected);
      }
    });

    it("keeps today's rules for every Risk in a World that is not live or is outside its hours", async () => {
      for (const world of [{ scenario: "Rounds.", mode: "setup" }, { ...live, hours: { from: "00:00", to: "00:01" } }]) {
        await setDirector(world);
        for (const capability of [PICTURE, FIND]) {
          await clearActions();
          await setStatus(capability, "unverified");
          expect((await approvalOf(await propose(capability))).approval_status, `${JSON.stringify(world)} ${capability}`).toBe("pending");
        }
      }
      await setDirector(live);
    });

    it("takes the riskiest entry when two models on the Body give the action, and high when none gives a Risk", async () => {
      await setDirector(live);
      await clearActions();
      await setStatus(PICTURE, "unverified");
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // A second part giving the picture with no Risk at all: that is high, so the untried picture waits.
        await client.query(MODEL_SQL, [JSON.stringify([{ name: PICTURE, kind: "physical_action", summary: "Take a picture now.", verbs: ["sees"],
          action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture", within: 30 } }])]);
        await client.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                            VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'learns-its-body-test'))`,
        [seed.organization, seed.environment, ids.robot]);
        expect((await client.query("SELECT app.action_risk($1, $2) AS risk", [ids.robot, PICTURE])).rows[0].risk).toBe("high");
        expect((await client.query("SELECT app.action_risk($1, $2) AS risk", [ids.robot, FIND])).rows[0].risk).toBe("low");
        expect((await client.query("SELECT app.action_risk($1, 'no.such.capability') AS risk", [ids.robot])).rows[0].risk).toBe("high");
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      expect((await pool.query("SELECT app.action_risk($1, $2) AS risk", [ids.robot, PICTURE])).rows[0].risk).toBe("none");
      await closeAll();
    });

    it("gives each action of a Mate's own Body its Risk in the Channel", async () => {
      const crew = await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment));
      const body = crew.find((mate) => mate.id === ids.mate)?.body;
      const riskOf = (name: string) => body?.capabilities.find((capability) => capability.name === name)?.risk;
      expect(riskOf(PICTURE)).toBe("none");
      expect(riskOf(FIND)).toBe("low");
      expect(riskOf(RUN)).toBe("high");
    });
  });

  describe("Body_Knowledge (group 2, Requirements 3.1-3.5, 3.7)", () => {
    let seen = 0;
    /** An Observation from a device, received `hoursAgo` hours ago; returns its id. */
    async function observe(providerId: string = ids.robot, hoursAgo = 0, environmentId: string = seed.environment): Promise<string> {
      seen += 1;
      const result = await pool.query<{ id: string }>(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
          source_identity, source_time_status, observation_type, fact, media_ids, idempotency_key, received_at)
        VALUES ($1, $2, $3, 'installed_device', 'learns-its-body', 'unavailable', $4, '{"summary": "A picture."}'::jsonb,
          '["7d800000-0000-4000-8000-00000000f00d"]'::jsonb, $5, now() - make_interval(hours => $6)) RETURNING id`,
        [seed.organization, environmentId, providerId, PICTURE, `learns-its-body-${seen}-${randomUUID()}`, hoursAgo]);
      return result.rows[0]!.id;
    }
    const learn = (capability: string, fact: string, observationIds: readonly string[], replaces: string | null = null) =>
      runner.run(asAgent, (repositories) => repositories.deviceActions.learnBodyFact(seed.environment, { mateId: ids.mate, capability, fact, observationIds, replaces }));
    const factOf = async (id: string) =>
      (await pool.query("SELECT retired_at IS NOT NULL AS retired, retired_reason, replaces, fact, observation_ids FROM app.body_fact WHERE id = $1", [id])).rows[0];
    const knowledge = async () => (await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment)))
      .find((mate) => mate.id === ids.mate)?.body?.knowledge ?? [];
    const clearFacts = () => pool.query("DELETE FROM app.body_fact WHERE provider_id = ANY($1)", [[ids.robot, ids.other, ids.foreign]]);

    beforeAll(async () => {
      await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [ids.other, seed.organization, seed.environment, `${NAME} other`]);
      await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
      await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [ids.foreign, seed.organization, ids.otherWorld, `${NAME} foreign`]);
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [ids.foreignMate, seed.organization, ids.otherWorld, `${NAME} foreign Mate`]);
    });

    it("keeps a fact citing its own Body's recent Observations, and gives it to the Mate in its turn (3.1, 3.2, 3.4)", async () => {
      await clearFacts();
      const picture = await observe();
      const id = await learn(PICTURE, "  My pictures face the hall.  ", [picture, picture]);
      expect(await factOf(id)).toMatchObject({ retired: false, fact: "My pictures face the hall.", observation_ids: [picture] });
      expect(await knowledge()).toEqual([{ id, capability: PICTURE, fact: "My pictures face the hall.", at: expect.any(String) }]);
      const listed = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.bodyFacts(seed.environment, ids.robot));
      expect(listed).toEqual([{
        id, mateId: ids.mate, mateName: `${NAME} Mate`, capability: PICTURE, fact: "My pictures face the hall.", observationIds: [picture],
        pictureMediaId: "7d800000-0000-4000-8000-00000000f00d", createdAt: expect.any(String),
      }]);
    });

    it("refuses another device's Observation, one over 24 hours old, a capability its Body lacks, and empty words, with the reason (3.2)", async () => {
      await clearFacts();
      await expect(learn(PICTURE, "It faces the hall.", [await observe(ids.other)]))
        .rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/is not an Observation from your own Body\.$/u) });
      await expect(learn(PICTURE, "It faces the hall.", [await observe(ids.robot, 25)]))
        .rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/is more than 24 hours old/u) });
      expect(await learn(PICTURE, "Still fresh.", [await observe(ids.robot, 23)])).toEqual(expect.any(String));
      await expect(learn("no.such.capability", "It faces the hall.", [await observe()]))
        .rejects.toMatchObject({ code: "invalid_input", message: "Your Body has no no.such.capability." });
      await expect(learn(PICTURE, "   ", [await observe()])).rejects.toMatchObject({ code: "invalid_input", message: "What you learned is 1 to 300 characters." });
      await expect(learn(PICTURE, "x".repeat(301), [await observe()]))
        .rejects.toMatchObject({ code: "invalid_input", message: "What you learned is 301 characters; say it in at most 300." });
      await expect(learn(PICTURE, "It faces the hall.", [])).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/^Cite at least one/u) });
      await expect(learn(PICTURE, "It faces the hall.", ["not-an-id"])).rejects.toMatchObject({ code: "invalid_input" });
      // Only the character agent records one, for a Mate with a Body.
      await expect(runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.learnBodyFact(seed.environment,
        { mateId: ids.mate, capability: PICTURE, fact: "Mine.", observationIds: [] }))).rejects.toMatchObject({ code: "not_allowed" });
      await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.learnBodyFact(seed.environment,
        { mateId: ids.foreignMate, capability: PICTURE, fact: "Mine.", observationIds: [] }))).rejects.toMatchObject({ code: "not_allowed" });
      expect(await knowledge()).toHaveLength(1);
    });

    it("replaces a fact it names, only its own about the same capability (3.3)", async () => {
      await clearFacts();
      const first = await learn(FIND, "It chirps twice.", [await observe()]);
      const other = await learn(PICTURE, "It faces the hall.", [await observe()]);
      await expect(learn(FIND, "It chirps three times.", [await observe()], other))
        .rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/not one you still hold/u) });
      expect(await factOf(other)).toMatchObject({ retired: false });
      const second = await learn(FIND, "It chirps three times.", [await observe()], first);
      expect(await factOf(first)).toMatchObject({ retired: true, retired_reason: "replaced" });
      expect(await factOf(second)).toMatchObject({ retired: false, replaces: first });
      // A retired fact cannot be replaced again.
      await expect(learn(FIND, "It chirps once.", [await observe()], first)).rejects.toMatchObject({ code: "invalid_input" });
      expect((await knowledge()).map((fact) => fact.id)).toEqual([second, other]);
    });

    it("keeps at most 8 active facts per capability, retiring the oldest, and gives a Mate its newest 24 (3.3, 3.4)", async () => {
      await clearFacts();
      const picture = await observe();
      const learnedIds: string[] = [];
      for (let n = 1; n <= 9; n += 1) learnedIds.push(await learn(PICTURE, `Picture fact ${n}.`, [picture]));
      expect(await factOf(learnedIds[0]!)).toMatchObject({ retired: true, retired_reason: "limit" });
      for (const id of learnedIds.slice(1)) expect(await factOf(id)).toMatchObject({ retired: false });
      for (const capability of [FIND, RUN, SPEAK]) {
        for (let n = 1; n <= 8; n += 1) await learn(capability, `${capability} fact ${n}.`, [picture]);
      }
      const given = await knowledge();
      expect(given).toHaveLength(24);
      expect(given[0]).toMatchObject({ capability: SPEAK, fact: `${SPEAK} fact 8.` });
      expect([...given].sort((a, b) => b.at.localeCompare(a.at)).map((fact) => fact.id)).toEqual(given.map((fact) => fact.id));
      expect(given.some((fact) => fact.capability === PICTURE)).toBe(false);
    });

    it("lets only the owner remove a fact, once (3.6's removal)", async () => {
      await clearFacts();
      const id = await learn(PICTURE, "It faces the hall.", [await observe()]);
      await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.removeBodyFact(seed.environment, id)))
        .rejects.toMatchObject({ code: "not_allowed" });
      await expect(runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.removeBodyFact(seed.environment, id)))
        .rejects.toMatchObject({ code: "not_allowed" });
      await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.removeBodyFact(seed.environment, id));
      expect(await factOf(id)).toMatchObject({ retired: true, retired_reason: "removed" });
      expect(await knowledge()).toEqual([]);
      await expect(runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.removeBodyFact(seed.environment, id)))
        .rejects.toMatchObject({ code: "not_found" });
    });

    it("comes with the device page's load: its Mate's active facts, newest first, with the picture each cites (group 6, 3.6)", async () => {
      await clearFacts();
      const former = randomUUID();
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [former, seed.organization, seed.environment, `${NAME} former Mate`]);
      try {
        const picture = await observe();
        const older = await learn(FIND, "It chirps twice.", [picture]);
        const removed = await learn(PICTURE, "It faces the hall.", [picture]);
        const newer = await learn(PICTURE, "It faces the garden.", [picture]);
        await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.removeBodyFact(seed.environment, removed));
        // A Mate that wore this Body before keeps its facts, but they are not shown as the present Mate's.
        await pool.query(`INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids)
          VALUES ($1, $2, $3, $4, $5, 'Not mine.', ARRAY[$6]::uuid[])`, [seed.organization, seed.environment, former, ids.robot, PICTURE, picture]);
        const snapshot = await runner.run(asOwner("tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
        const robot = snapshot?.devices.find((device) => device.providerId === ids.robot);
        expect(robot?.bodyFacts).toEqual([
          { id: newer, capability: PICTURE, fact: "It faces the garden.", pictureMediaId: "7d800000-0000-4000-8000-00000000f00d", createdAt: expect.any(String) },
          { id: older, capability: FIND, fact: "It chirps twice.", pictureMediaId: "7d800000-0000-4000-8000-00000000f00d", createdAt: expect.any(String) },
        ]);
      } finally {
        await clearFacts();
        await pool.query("DELETE FROM app.mate WHERE id = $1", [former]);
      }
    });

    it("is read under its World's row-level security and never written directly (3.7)", async () => {
      await clearFacts();
      const foreignFact = (await pool.query<{ id: string }>(`INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id,
          capability_name, fact, observation_ids) VALUES ($1, $2, $3, $4, $5, 'Theirs.', ARRAY[$6]::uuid[]) RETURNING id`,
      [seed.organization, ids.otherWorld, ids.foreignMate, ids.foreign, PICTURE, await observe(ids.foreign, 0, ids.otherWorld)])).rows[0]!.id;
      const mine = await learn(PICTURE, "Mine.", [await observe()]);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        await client.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.environment_ids', $2, true),
                                   set_config('app.principal_id', $3, true), set_config('app.principal_type', 'interactive_user', true),
                                   set_config('app.organization_role', 'administrator', true), set_config('app.operation', 'tenant_read', true)`,
        [seed.organization, JSON.stringify([seed.environment]), seed.owner]);
        const rows = await client.query<{ id: string }>("SELECT id FROM app.body_fact WHERE id = ANY($1)", [[foreignFact, mine]]);
        expect(rows.rows.map((row) => row.id)).toEqual([mine]);
        await expect(client.query(`INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids)
          VALUES ($1, $2, $3, $4, $5, 'x', ARRAY[$4]::uuid[])`, [seed.organization, seed.environment, ids.mate, ids.robot, PICTURE]))
          .rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      // Another World's owner cannot remove this World's fact.
      await expect(runner.run(asOwner("action_approval", ids.otherWorld), (repositories) => repositories.deviceActions.removeBodyFact(ids.otherWorld, mine)))
        .rejects.toMatchObject({ code: "not_found" });
      await clearFacts();
    });
  });

  describe("Explore (group 3, Requirement 4)", () => {
    const live = { scenario: "Rounds.", mode: "live" };
    const forItself = () => runner.run(asAgent, (repositories) =>
      repositories.deviceActions.propose(seed.environment, ids.mate, PICTURE, {}, "Used for itself.", null, null, { forItself: true }));
    const uses = async () => (await pool.query<{ n: number }>(
      "SELECT count(*)::int AS n FROM app.action_record WHERE provider_id = $1 AND for_itself", [ids.robot])).rows[0]!.n;
    const clearFacts = () => pool.query("DELETE FROM app.body_fact WHERE provider_id = $1", [ids.robot]);
    const facts = (count: number) => pool.query(`INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids)
      SELECT $1, $2, $3, $4, $5, 'Picture fact ' || n, ARRAY[gen_random_uuid()] FROM generate_series(1, $6::int) AS n`,
    [seed.organization, seed.environment, ids.mate, ids.robot, PICTURE, count]);
    const crewPicture = async () => (await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment)))
      .find((mate) => mate.id === ids.mate)?.body?.capabilities.find((capability) => capability.name === PICTURE);

    it("lets a Learning_Use skip useInterval, and refuses the 11th use for itself of one action in an hour (4.4)", async () => {
      await setDirector(live);
      await clearActions();
      await clearFacts();
      await setStatus(PICTURE, "available");
      for (let n = 1; n <= 10; n += 1) {
        await forItself();
        await closeAll();
      }
      expect(await uses()).toBe(10);
      await expect(forItself()).rejects.toMatchObject({ code: "invalid_input", message: "You have explored it 10 times this hour; record what you learned." });
      expect(await uses()).toBe(10);
      // An hour on, it may explore again.
      await pool.query("UPDATE app.action_record SET created_at = now() - interval '61 minutes' WHERE provider_id = $1", [ids.robot]);
      await forItself();
      await closeAll();
      expect(await uses()).toBe(11);
    });

    it("lets the character agent claim one Explore invitation for a Mate in 6 hours, and nobody else (4.3)", async () => {
      const claim = (context = asAgent) => runner.run(context, (repositories) => repositories.deviceActions.claimExploreInvitation(seed.environment, ids.mate));
      await pool.query("UPDATE app.embodiment SET explore_invited_at = NULL WHERE mate_id = $1", [ids.mate]);
      expect(await claim()).toBe(true);
      expect(await claim()).toBe(false);
      await pool.query("UPDATE app.embodiment SET explore_invited_at = now() - interval '5 hours 59 minutes' WHERE mate_id = $1", [ids.mate]);
      expect(await claim()).toBe(false);
      await pool.query("UPDATE app.embodiment SET explore_invited_at = now() - interval '6 hours 1 minute' WHERE mate_id = $1", [ids.mate]);
      expect(await claim()).toBe(true);
      await expect(claim(asOwner("action_approval"))).rejects.toMatchObject({ code: "not_allowed" });
      // The runtime role cannot set it itself.
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        await expect(client.query("UPDATE app.embodiment SET explore_invited_at = NULL WHERE mate_id = $1", [ids.mate])).rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });

    it("holds useInterval for a high Risk action, however little the Mate has learned about it (4.4)", async () => {
      const setRisk = (risk: string) => pool.query(`UPDATE catalog.device_model SET capability_definitions = (
          SELECT jsonb_agg(CASE WHEN item->>'name' = $1 THEN jsonb_set(item, '{risk}', to_jsonb($2::text)) ELSE item END ORDER BY n)
          FROM jsonb_array_elements(capability_definitions) WITH ORDINALITY AS t(item, n))
        WHERE slug = 'raspberry-pi-camera'`, [PICTURE, risk]);
      await setDirector(live);
      await clearActions();
      await clearFacts();
      await setStatus(PICTURE, "available");
      await setRisk("high");
      try {
        await forItself();
        await closeAll();
        await expect(forItself()).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/^You used it for yourself less than 60 seconds ago/u) });
      } finally {
        await setRisk("none");
      }
    });

    it("holds useInterval again once the Mate holds 3 Body_Facts about the action, and not at 2 (4.4)", async () => {
      await setDirector(live);
      await clearActions();
      await clearFacts();
      await facts(2);
      await forItself();
      await closeAll();
      await forItself();
      await closeAll();
      await facts(1);
      await expect(forItself()).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(/^You used it for yourself less than 60 seconds ago/u) });
      await clearFacts();
    });

    it("counts every active Body_Fact of the Mate per capability for the Channel, beyond the 24 it is given (4.1)", async () => {
      await clearFacts();
      expect(await crewPicture()).not.toHaveProperty("bodyFacts");
      await facts(2);
      expect(await crewPicture()).toMatchObject({ bodyFacts: 2 });
      await pool.query("UPDATE app.body_fact SET retired_at = now(), retired_reason = 'removed' WHERE provider_id = $1 AND fact = 'Picture fact 1'", [ids.robot]);
      expect(await crewPicture()).toMatchObject({ bodyFacts: 1 });
      await clearFacts();
    });

    it("keeps the same words about the same capability once, returning the fact already held (task 3.6)", async () => {
      await clearFacts();
      const seen = (await pool.query<{ id: string }>(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
          source_identity, source_time_status, observation_type, fact, idempotency_key)
        VALUES ($1, $2, $3, 'installed_device', 'learns-its-body', 'unavailable', $4, '{"summary": "A picture."}'::jsonb, $5) RETURNING id`,
      [seed.organization, seed.environment, ids.robot, PICTURE, `learns-its-body-explore-${randomUUID()}`])).rows[0]!.id;
      const learn = (fact: string) => runner.run(asAgent, (repositories) =>
        repositories.deviceActions.learnBodyFact(seed.environment, { mateId: ids.mate, capability: PICTURE, fact, observationIds: [seen], replaces: null }));
      const first = await learn("Left is negative pan.");
      expect(await learn("  Left is negative pan. ")).toBe(first);
      expect(await learn("Right is positive pan.")).not.toBe(first);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.body_fact WHERE provider_id = $1", [ids.robot])).rows[0].n).toBe(2);
      await clearFacts();
    });
  });

  describe("Body changes (group 5, Requirement 6)", () => {
    const bodyJobs = async (providerId: string) => (await pool.query<{ payload: Record<string, unknown> }>(
      "SELECT payload FROM app.pending_work WHERE kind = 'body_change' AND payload->>'providerId' = $1 ORDER BY created_at, id", [providerId])).rows.map((row) => row.payload);
    const clearBodyJobs = (providerId: string) => pool.query("DELETE FROM app.pending_work WHERE kind = 'body_change' AND payload->>'providerId' = $1", [providerId]);
    const set = (capability: string, columns: string) =>
      pool.query(`UPDATE app.provider_capability SET ${columns} WHERE provider_id = $1 AND name = $2`, [ids.robot, capability]);

    it("queues one job for a status change, with what changed, and none for a change to nothing (6.1)", async () => {
      await setStatus(PICTURE, "unverified");
      await clearBodyJobs(ids.robot);
      await setStatus(PICTURE, "available");
      expect(await bodyJobs(ids.robot)).toEqual([{ providerId: ids.robot, changes: [{ capability: PICTURE, change: "works" }] }]);
      await setStatus(PICTURE, "available");
      await set(PICTURE, "updated_at = now(), observed_result = 'again'");
      expect(await bodyJobs(ids.robot)).toHaveLength(1);
    });

    it("says stopped with its reason, untried, off and on, and puts every change of one transaction in one job", async () => {
      await setStatus(PICTURE, "available");
      await setStatus(FIND, "available");
      await clearBodyJobs(ids.robot);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE app.provider_capability SET status = 'unavailable', observed_result = '  No picture came back.  ' WHERE provider_id = $1 AND name = $2", [ids.robot, PICTURE]);
        await client.query("UPDATE app.provider_capability SET owner_enabled = false, status = 'unverified' WHERE provider_id = $1 AND name = $2", [ids.robot, FIND]);
        await client.query("COMMIT");
      } finally {
        client.release();
      }
      expect(await bodyJobs(ids.robot)).toEqual([{ providerId: ids.robot, changes: [
        { capability: PICTURE, change: "stopped", reason: "No picture came back." },
        { capability: FIND, change: "off" },
        { capability: FIND, change: "untried" },
      ] }]);
      await set(FIND, "owner_enabled = true");
      expect((await bodyJobs(ids.robot))[1]).toEqual({ providerId: ids.robot, changes: [{ capability: FIND, change: "on" }] });
    });

    it("tells a Mate what its own run changed (6.3)", async () => {
      await clearActions();
      await setStatus(PICTURE, "unverified");
      await clearBodyJobs(ids.robot);
      const looked = await mateRun(PICTURE);
      expect(await settle(looked, classified("successful", "Its picture came back after the command."))).toBe(true);
      expect(await bodyJobs(ids.robot)).toEqual([{ providerId: ids.robot, changes: [{ capability: PICTURE, change: "works" }] }]);
      // A failed run says why, from the outcome's own reason.
      await clearActions();
      await clearBodyJobs(ids.robot);
      const again = await mateRun(PICTURE);
      expect(await settle(again, classified("failed", "No picture came back."))).toBe(true);
      expect(await bodyJobs(ids.robot)).toEqual([{ providerId: ids.robot, changes: [{ capability: PICTURE, change: "stopped", reason: "No picture came back." }] }]);
    });

    it("says only removed or added when a capability goes or comes back, and nothing for one the owner hid", async () => {
      await clearBodyJobs(ids.robot);
      await set(FIND, "removed_at = now(), status = 'unavailable'");
      await set(FIND, "status = 'available'");
      await set(FIND, "removed_at = NULL, status = 'unverified', owner_enabled = true");
      expect((await bodyJobs(ids.robot)).map((job) => job.changes)).toEqual([[{ capability: FIND, change: "removed" }], [{ capability: FIND, change: "added" }]]);
      await clearBodyJobs(ids.robot);
      await set(FIND, "hidden_by_owner = true");
      await set(FIND, "status = 'available', owner_enabled = false");
      await set(FIND, "hidden_by_owner = false");
      expect(await bodyJobs(ids.robot)).toEqual([]);
      await set(FIND, "owner_enabled = true");
      await clearBodyJobs(ids.robot);
    });

    it("tells no one about a device being set up before it has a Mate, and one job for an owner's change through the runtime role", async () => {
      const lamp = await runner.run(asOwner("tenant_admin"), (repositories) =>
        repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} lamp`, placement: "", model: "tapo-l530e", parts: [] }));
      await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1", [lamp]);
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [ids.lampMate, seed.organization, seed.environment, `${NAME} lamp Mate`]);
      await runner.run(asOwner("tenant_admin"), (repositories) => repositories.worldSetup.setMateBody(seed.environment, ids.lampMate, lamp));
      expect(await bodyJobs(lamp)).toEqual([]);
      // The same model again changes nothing; another model takes the light's own actions away, in one job.
      const update = (model: string) => runner.run(asOwner("tenant_admin"), (repositories) =>
        repositories.worldSetup.updateDevice(seed.environment, lamp, { alias: `${NAME} lamp`, placement: "", model, parts: [] }));
      await update("tapo-l530e");
      expect(await bodyJobs(lamp)).toEqual([]);
      await update("tapo-p105");
      const jobs = await bodyJobs(lamp);
      expect(jobs).toHaveLength(1);
      const changes = jobs[0]!.changes as { capability: string; change: string }[];
      expect(changes.map((change) => change.capability)).toEqual(expect.arrayContaining(["tapo.action.set-brightness", "tapo.action.set-colour"]));
      expect(changes.every((change) => change.change === "removed")).toBe(true);
      // What was removed is still named by the registry, as its brief named it.
      const definitions = await runner.run(asAgent, (repositories) =>
        repositories.channel.capabilityDefinitions(seed.environment, lamp, ["tapo.action.set-colour", "tapo.action.switch", "no.such.capability"]));
      expect(definitions.map((definition) => definition.name).sort()).toEqual(["tapo.action.set-colour", "tapo.action.switch"]);
      expect(definitions.find((definition) => definition.name === "tapo.action.set-colour")?.action?.label).toEqual(expect.any(String));
    });
  });

  describe("the migration", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const up = sql.slice(0, sql.indexOf("-- Down Migration"));
    const down = sql.slice(sql.indexOf("-- Down Migration"));

    /** One function's text, from its CREATE line to the end of its body. */
    const fn = (text: string, head: string) => {
      const start = text.indexOf(head);
      expect(start, head).toBeGreaterThanOrEqual(0);
      return text.slice(start, text.indexOf("$$;", text.indexOf("AS $$", start)) + 3);
    };
    const upOf = (name: string) => migrations(name).slice(0, migrations(name).indexOf("-- Down Migration"));
    const sources: readonly (readonly [string, string, string])[] = [
      ["CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()", "1762100000075_a_mate_knows_its_body.sql", "CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()"],
      ["CREATE OR REPLACE FUNCTION app.finish_device_action(", "1762100000019_device_actions.sql", "CREATE FUNCTION app.finish_device_action("],
      ["CREATE OR REPLACE FUNCTION app.settle_action_outcome(", "1762100000071_classify_outcomes.sql", "CREATE FUNCTION app.settle_action_outcome("],
      ["CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,\n                                          requested jsonb, reason text, message_id uuid, asked_in uuid,",
        "1762100000074_board_voice_and_motion.sql", "CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,\n                                          requested jsonb, reason text, message_id uuid, asked_in uuid,"],
      // Group 3: a Learning_Use.
      ["CREATE OR REPLACE FUNCTION app.mark_for_itself(", "1762100000075_a_mate_knows_its_body.sql", "CREATE FUNCTION app.mark_for_itself("],
      // Group 5: a view a Mate asks for that the device does not have (task 5.4).
      ["CREATE OR REPLACE FUNCTION app.resolve_device_settings()", "1762100000079_free_look_full_range.sql", "CREATE OR REPLACE FUNCTION app.resolve_device_settings()"],
    ];

    it("replaces each function with a copy of its latest form where only the lines marked changed differ", () => {
      for (const [head, file, oldHead] of sources) {
        const original = fn(upOf(file), oldHead).replace(oldHead, head).split("\n");
        const copy = fn(up, head).split("\n");
        const unmarked = copy.filter((line) => !line.includes("-- changed"));
        const kept = original.filter((line) => unmarked.includes(line));
        expect(unmarked, file).toEqual(kept);
        expect(copy.some((line) => line.includes("-- changed")), file).toBe(true);
      }
    });

    it("restores each function exactly in its Down Migration", () => {
      for (const [head, file, oldHead] of sources) {
        expect(down, file).toContain(fn(upOf(file), oldHead).replace(oldHead, head));
      }
      expect(down).toMatch(/DROP FUNCTION app\.action_risk\(uuid, text\);/u);
      expect(down).toMatch(/DROP FUNCTION app\.owner_tests_only\(uuid\);/u);
      expect(down).toMatch(/t\.item - 'risk'/u);
    });

    it("changes no existing row-level security policy, grants only select on app.body_fact, and grants group 1's functions to nobody", () => {
      // Group 2 adds app.body_fact with its one select policy and a select grant; nothing else.
      expect(sql.match(/\b(CREATE|ALTER|DROP) POLICY\b[^;]*/gu)).toEqual(["CREATE POLICY body_fact_select ON app.body_fact\n  FOR SELECT TO dead_reckoning_runtime\n  USING (app.principal_has_environment_scope(organization_id, environment_id))"]);
      expect(sql.match(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO[^;]*/giu)).toEqual(["GRANT SELECT ON app.body_fact TO dead_reckoning_runtime"]);
      expect(up).toMatch(/ALTER TABLE app\.body_fact FORCE ROW LEVEL SECURITY;/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.learn_body_fact\(uuid, uuid, text, text, uuid\[\], uuid\) FROM PUBLIC;/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.remove_body_fact\(uuid, uuid\) FROM PUBLIC;/u);
      expect(down).toMatch(/DROP TABLE app\.body_fact;/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.action_risk\(uuid, text\) FROM PUBLIC;/u);
      expect(up).not.toMatch(/GRANT EXECUTE ON FUNCTION app\.action_risk/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.owner_tests_only\(uuid\) FROM PUBLIC;/u);
      expect(up).not.toMatch(/GRANT EXECUTE ON FUNCTION app\.owner_tests_only/u);
      // Group 3's Explore invitation time: one column, written only by its definer function.
      expect(up).toMatch(/ALTER TABLE app\.embodiment ADD COLUMN explore_invited_at timestamptz;/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.claim_explore_invitation\(uuid, uuid\) FROM PUBLIC;\nGRANT EXECUTE ON FUNCTION app\.claim_explore_invitation\(uuid, uuid\) TO dead_reckoning_runtime;/u);
      expect(down).toMatch(/DROP FUNCTION app\.claim_explore_invitation\(uuid, uuid\);\nALTER TABLE app\.embodiment DROP COLUMN explore_invited_at;/u);
    });

    it("queues Body changes from a definer trigger granted to nobody, created last so the migration itself tells no one (group 5)", () => {
      expect(up).toMatch(/CREATE FUNCTION app\.queue_body_change\(\)\nRETURNS trigger\nLANGUAGE plpgsql\nSECURITY DEFINER/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.queue_body_change\(\) FROM PUBLIC;/u);
      expect(up).not.toMatch(/GRANT EXECUTE ON FUNCTION app\.queue_body_change/u);
      expect(up.trimEnd().endsWith("FOR EACH ROW EXECUTE FUNCTION app.queue_body_change();")).toBe(true);
      expect(up).toMatch(/'speak', 'body_change'\)\);/u);
      expect(down).toMatch(/DROP TRIGGER provider_capability_body_change ON app\.provider_capability;\nDROP FUNCTION app\.queue_body_change\(\);\nDELETE FROM app\.pending_work WHERE kind = 'body_change';/u);
    });
  });

  describe("migration 084 (Search)", () => {
    const MIGRATION_082 = new URL("../migrations/1762100000084_a_mate_learns_its_own_body_search.sql", import.meta.url);
    const sql082 = readFileSync(MIGRATION_082, "utf8");
    const up082 = sql082.slice(0, sql082.indexOf("-- Down Migration"));
    const down082 = sql082.slice(sql082.indexOf("-- Down Migration"));

    it("creates app.body_search with RLS enabled and forced, a select policy, and a select grant to the runtime role", () => {
      expect(up082).toMatch(/CREATE TABLE app\.body_search/u);
      expect(up082).toMatch(/ALTER TABLE app\.body_search ENABLE ROW LEVEL SECURITY;/u);
      expect(up082).toMatch(/ALTER TABLE app\.body_search FORCE ROW LEVEL SECURITY;/u);
      expect(up082).toMatch(/CREATE POLICY body_search_select ON app\.body_search/u);
      expect(up082).toMatch(/GRANT SELECT ON app\.body_search TO dead_reckoning_runtime/u);
      expect(down082).toMatch(/DROP TABLE app\.body_search/u);
    });

    it("creates the four Search functions with REVOKE ALL FROM PUBLIC and runtime grants, and no other grants", () => {
      for (const fn of ["start_body_search", "advance_body_search_use", "record_search_step", "end_body_search"]) {
        expect(up082).toMatch(new RegExp(`REVOKE ALL ON FUNCTION app\\.${fn}\\(`, "u"));
        expect(up082).toMatch(new RegExp(`GRANT EXECUTE ON FUNCTION app\\.${fn}\\([^)]*\\) TO dead_reckoning_runtime`, "u"));
      }
    });

    it("adds the search_step kind to the pending_work CHECK constraint and removes it in the Down Migration", () => {
      expect(up082).toMatch(/'search_step'/u);
      expect(down082).toMatch(/DELETE FROM app\.pending_work WHERE kind = 'search_step'/u);
    });

    it("copies mark_for_itself exactly except the search branch lines marked changed", () => {
      const src = migrations("1762100000080_a_mate_learns_its_own_body.sql");
      const srcUp = src.slice(0, src.indexOf("-- Down Migration"));
      const head = "CREATE OR REPLACE FUNCTION app.mark_for_itself(";
      const fnOf = (text: string) => { const i = text.indexOf(head); return text.slice(i, text.indexOf("$$;", text.indexOf("AS $$", i)) + 3); };
      const original = fnOf(srcUp).split("\n");
      const copy = fnOf(up082).split("\n");
      const unmarked = copy.filter((line) => !line.includes("-- changed"));
      const kept = original.filter((line) => unmarked.includes(line));
      expect(unmarked).toEqual(kept);
      expect(copy.some((line) => line.includes("-- changed"))).toBe(true);
    });

    it("restores 080's mark_for_itself exactly in its Down Migration", () => {
      const src = migrations("1762100000080_a_mate_learns_its_own_body.sql");
      const srcUp = src.slice(0, src.indexOf("-- Down Migration"));
      const head = "CREATE OR REPLACE FUNCTION app.mark_for_itself(";
      const fnOf = (text: string) => { const i = text.indexOf(head); return text.slice(i, text.indexOf("$$;", text.indexOf("AS $$", i)) + 3); };
      expect(down082).toContain(fnOf(srcUp));
    });
  });

  describe("Search (group 6, Requirement 8)", () => {
    const live = { scenario: "Rounds.", mode: "live" };
    const setDirector = (value: unknown) => pool.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(value)]);
    const setStatus = (capability: string, status: string) =>
      pool.query("UPDATE app.provider_capability SET status = $3 WHERE provider_id = $1 AND name = $2", [ids.robot, capability, status]);
    const closeAll = () => pool.query("UPDATE app.action_record SET finished_at = now(), approval_status = 'expired' WHERE provider_id = $1 AND finished_at IS NULL", [ids.robot]);
    const clearActions = async () => {
      await pool.query("DELETE FROM app.pending_work WHERE dedupe_key LIKE 'outcome:%' AND payload->>'actionId' IN (SELECT id::text FROM app.action_record WHERE provider_id = $1)", [ids.robot]);
      await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [ids.robot]);
    };
    const clearSearches = () => pool.query("DELETE FROM app.body_search WHERE provider_id = $1", [ids.robot]);
    const searches = async () => (await pool.query<{ id: string; status: string; uses: number; steps: unknown }>(
      "SELECT id, status, uses, steps FROM app.body_search WHERE provider_id = $1 ORDER BY started_at", [ids.robot])).rows;
    const startSearch = (goal = "Find the chair", first: unknown[] = [{}]) =>
      runner.run(asAgent, (repositories) => repositories.deviceActions.startBodySearch(seed.environment, ids.mate, PICTURE, goal, first as readonly Readonly<Record<string, unknown>>[]));
    const forItself = (capability = PICTURE) => runner.run(asAgent, (repositories) =>
      repositories.deviceActions.propose(seed.environment, ids.mate, capability, {}, "Used for itself.", null, null, { forItself: true }));
    const advance = (searchId: string, saw: string) =>
      runner.run(asAgent, (repositories) => repositories.deviceActions.advanceBodySearchUse(searchId, null, saw));

    beforeAll(async () => {
      await setDirector(live);
      await setStatus(PICTURE, "available");
      await clearSearches();
      await clearActions();
    });
    afterAll(async () => {
      await clearSearches();
      await clearActions();
    });

    it("starts a Search, stores it as running, and proposes the first use as for_itself", async () => {
      await clearSearches();
      await clearActions();
      const searchId = await startSearch("Find the chair", [{}, {}]);
      const rows = await searches();
      expect(rows).toHaveLength(1);
      expect(rows[0]!.status).toBe("running");
      expect(rows[0]!.id).toBe(searchId);
      const action = (await pool.query<{ for_itself: boolean; approval_status: string }>(
        "SELECT for_itself, approval_status FROM app.action_record WHERE provider_id = $1 ORDER BY created_at DESC LIMIT 1", [ids.robot])).rows[0];
      expect(action?.for_itself).toBe(true);
      await clearActions();
    });

    it("refuses a second running Search on the same provider", async () => {
      await clearSearches();
      await clearActions();
      await startSearch("Find the first");
      await expect(startSearch("Find the second")).rejects.toMatchObject({ code: "invalid_input" });
      await clearSearches();
      await clearActions();
    });

    it("refuses more than 3 Searches in an hour", async () => {
      await clearSearches();
      await clearActions();
      for (let n = 0; n < 3; n += 1) {
        const id = await startSearch(`Search ${n}`);
        await pool.query("UPDATE app.body_search SET status = 'gave_up', ended_at = now() WHERE id = $1", [id]);
        await closeAll(); // each Search's first use is still open; the device would otherwise refuse the next as busy
      }
      await expect(startSearch("Fourth")).rejects.toMatchObject({ code: "invalid_input" });
      await clearSearches();
    });

    it("advance returns continue when the step has more pending uses, and complete when the step is done", async () => {
      await clearSearches();
      await clearActions();
      const searchId = await startSearch("Test step", [{}, {}]);
      const first = await advance(searchId, "saw the floor");
      expect("continue" in first && first.continue).toBe(true);
      const second = await advance(searchId, "saw the wall");
      expect("complete" in second && second.complete).toBe(true);
      if ("complete" in second) expect(second.results).toHaveLength(2);
      await clearSearches();
      await clearActions();
    });

    it("record_search_step appends the step and sets up the next pending uses", async () => {
      await clearSearches();
      await clearActions();
      const searchId = await startSearch("Test record", [{}]);
      await advance(searchId, "saw something");
      await runner.run(asAgent, (repositories) => repositories.deviceActions.recordSearchStep(
        searchId, { outcome: "next", saw: ["saw something"], note: "try more" }, [{}],
      ));
      const rows = await searches();
      expect(rows[0]?.steps).toHaveLength(1);
      await clearSearches();
      await clearActions();
    });

    it("end_body_search closes the Search with the given status and reason", async () => {
      await clearSearches();
      const searchId = await startSearch("Test end", [{}]);
      await runner.run(asAgent, (repositories) => repositories.deviceActions.endBodySearch(searchId, "found", "Found the chair.", null));
      const rows = await searches();
      expect(rows[0]?.status).toBe("found");
      await clearSearches();
      await clearActions();
    });

    it("mark_for_itself with a running Search marks the use for_itself immediately (skips useInterval), and refuses at 12 uses", async () => {
      await clearSearches();
      await clearActions();
      const searchId = await startSearch("Test limit", Array.from({ length: 6 }, () => ({})));
      // The first 6 uses go ahead (pending: 5 more after first[0] was proposed at start)
      const first = await pool.query<{ for_itself: boolean }>(
        "SELECT for_itself FROM app.action_record WHERE provider_id = $1 ORDER BY created_at LIMIT 1", [ids.robot]);
      expect(first.rows[0]?.for_itself).toBe(true);
      // Advance all 6 uses to complete step 1
      for (let n = 0; n < 5; n += 1) {
        await closeAll();
        await forItself();
      }
      await closeAll();
      // Set uses to 12 (all 12 allowed uses done; next propose is refused)
      await pool.query("UPDATE app.body_search SET uses = 12 WHERE id = $1", [searchId]);
      // The 13th use: refused at limit — mark_for_itself raises but does NOT update the Search status
      // (the TypeScript catch ends it in a separate transaction; SQL no longer updates to avoid rollback).
      await expect(forItself()).rejects.toMatchObject({ message: "The Search has reached its limit." });
      const { rows: [limitRow] } = await pool.query<{ status: string }>(
        "SELECT status FROM app.body_search WHERE id = $1", [searchId]);
      expect(limitRow?.status).toBe("running"); // SQL raised without updating; TS catch must end it
      await clearSearches();
      await clearActions();
    });

    it("a person's ask starts a Search outside the World's hours and covers each of its uses; without one it is refused", async () => {
      await clearSearches();
      await clearActions();
      await setDirector({ ...live, hours: { from: "00:00", to: "00:01" } });
      try {
        await expect(startSearch("Find the bbq")).rejects.toMatchObject({ code: "invalid_input" });
        const asked = await pool.query<{ id: string }>(`
          INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_user_id, sender_label, body)
          VALUES ($1, $2, 'member', $3, 'Owner', 'Search for the bbq.') RETURNING id
        `, [seed.organization, seed.environment, seed.owner]);
        const askedIn = asked.rows[0]!.id;
        const askFor = (goal: string) => runner.run(asAgent, (repositories) =>
          repositories.deviceActions.startBodySearch(seed.environment, ids.mate, PICTURE, goal, [{}, {}], askedIn));
        const searchId = await askFor("Find the bbq");
        const row = (await pool.query<{ asked_in_message_id: string | null }>(
          "SELECT asked_in_message_id FROM app.body_search WHERE id = $1", [searchId])).rows[0];
        expect(row?.asked_in_message_id).toBe(askedIn);
        const uses = async () => (await pool.query<{ approval_status: string; how: string | null }>(
          "SELECT approval_status, approval->>'how' AS how FROM app.action_record WHERE provider_id = $1 ORDER BY created_at", [ids.robot])).rows;
        expect(await uses()).toEqual([{ approval_status: "approved", how: "covered by its Search, asked in the Channel" }]);
        // The next use, outside the hours, is covered by the same ask.
        await closeAll();
        await forItself();
        expect((await uses()).at(-1)).toEqual({ approval_status: "approved", how: "covered by its Search, asked in the Channel" });
        // One ask starts one Search.
        await runner.run(asAgent, (repositories) => repositories.deviceActions.endBodySearch(searchId, "gave_up", "Not here.", null));
        await closeAll();
        await expect(askFor("Find it again")).rejects.toMatchObject({ code: "invalid_input" });
      } finally {
        await setDirector(live);
        await clearSearches();
        await clearActions();
      }
    });

    it("a use for itself with no Search still needs a live World inside its hours", async () => {
      await clearSearches();
      await clearActions();
      await setDirector({ ...live, hours: { from: "00:00", to: "00:01" } });
      try {
        await expect(forItself()).rejects.toMatchObject({ code: "invalid_input" });
      } finally {
        await setDirector(live);
        await clearActions();
      }
    });

    it("counts each action as one use once, however often it is reported", async () => {
      await clearSearches();
      await clearActions();
      const searchId = await startSearch("Count once", [{}, {}]);
      const [use] = (await pool.query<{ id: string }>("SELECT id FROM app.action_record WHERE provider_id = $1", [ids.robot])).rows;
      const report = (saw: string) => runner.run(asAgent, (repositories) =>
        repositories.deviceActions.advanceBodySearchUse(searchId, null, saw, use!.id));
      expect(await report("the reading")).toEqual(expect.objectContaining({ continue: true }));
      expect(await report("the view")).toEqual({ duplicate: true });
      const row = (await pool.query<{ uses: number; current_step: { pending: unknown[]; results: unknown[] } }>(
        "SELECT uses, current_step FROM app.body_search WHERE id = $1", [searchId])).rows[0];
      expect(row?.uses).toBe(1);
      expect(row?.current_step.pending).toHaveLength(0);
      expect(row?.current_step.results).toHaveLength(1);
      await clearSearches();
      await clearActions();
    });

    it("body_search entries appear in the device page's world snapshot for a device with a Mate", async () => {
      await clearSearches();
      const searchId = await startSearch("Find the lamp", [{}]);
      await runner.run(asAgent, (repositories) => repositories.deviceActions.endBodySearch(searchId, "found", "Found it.", null));
      const snapshot = await runner.run(asOwner("tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
      const device = snapshot?.devices.find((d) => d.providerId === ids.robot);
      expect(device?.bodySearches).toEqual([
        expect.objectContaining({ id: searchId, goal: "Find the lamp", status: "found", endedReason: "Found it." }),
      ]);
      await clearSearches();
      await clearActions();
    });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  // Group 5: the lamp set up while the test runs, and every device's Body changes.
  const lamps = (await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias = $1", [`${NAME} lamp`])).rows.map((row) => row.id);
  await pool.query("DELETE FROM app.pending_work WHERE kind = 'body_change' AND payload->>'providerId' = ANY($1)", [[ids.robot, ids.other, ids.foreign, ...lamps]]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", [lamps]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.lampMate]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", [lamps]);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", [lamps]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", [lamps]);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [lamps]);
  const devices = [ids.robot, ids.other, ids.foreign];
  await pool.query("DELETE FROM app.body_search WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.body_fact WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1) AND source_identity = 'learns-its-body'", [devices]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.foreignMate]);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [[ids.other, ids.foreign]]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
  await pool.query("DELETE FROM app.pending_work WHERE dedupe_key LIKE 'outcome:%' AND payload->>'actionId' IN (SELECT id::text FROM app.action_record WHERE provider_id = $1)", [ids.robot]);
  await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]);
  const principals = (await pool.query<{ service_principal_id: string }>("SELECT service_principal_id FROM app.controller WHERE provider_id = $1", [ids.robot]))
    .rows.map((row) => row.service_principal_id);
  await pool.query("DELETE FROM app.controller WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principals]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principals]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [ids.robot]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.robot]);
}
