import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { classifyOutcome, type Classification } from "@dead-reckoning/domain";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000071_classify_outcomes.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  robot: "7c100000-0000-4000-8000-000000000001",
  camera: "7c100000-0000-4000-8000-000000000002",
  otherWorld: "7c100000-0000-4000-8000-0000000000e1",
  foreign: "7c100000-0000-4000-8000-0000000000e2",
});
const FIND = "local.action.find";
const PICTURE = "pi.camera.take-picture";
const NAME = "Classify outcomes test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};
const asBoard = (principalId: string, operation: string): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});

const settled = (outcome: Classification["outcome"], reason: string, observationIds: readonly string[] = []): Classification => ({
  outcome, reason, missing: null,
  cited: observationIds.map((id) => ({ id, capability: "pi.camera.frame-observation", value: null, at: new Date().toISOString(), source: "observation" as const })),
});

describeDatabase("PostgreSQL: classify outcomes from post-action evidence (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const boards = new Map<string, string>();

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return resolved.rows[0]!.principal_id;
  }

  async function addDevice(id: string, alias: string, model: string, capabilities: string[], environment = seed.environment) {
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
    `, [id, seed.organization, environment, `${NAME} ${alias}`]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))
    `, [id, seed.organization, environment, model]);
    for (const name of capabilities) {
      await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
        VALUES ($1, $2, $3, $4, 'physical_action')
      `, [seed.organization, environment, id, name]);
    }
  }

  async function addObservation(providerId: string, key: string, environment = seed.environment): Promise<string> {
    const row = await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
                                   source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'classify-outcomes-test', 'unavailable', 'pi.camera.frame-observation',
              '{"summary":"A picture taken when asked."}'::jsonb, $4)
      RETURNING id
    `, [seed.organization, environment, providerId, key]);
    return row.rows[0]!.id;
  }

  const tryIt = (providerId: string, capability: string) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, providerId, capability, {}));
  const claim = (providerId: string) =>
    runner.run(asBoard(boards.get(providerId)!, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
  const finish = (providerId: string, actionId: string, claimId: string, result: Parameters<PgFinish>[2]) =>
    runner.run(asBoard(boards.get(providerId)!, "action_result"), (repositories) => repositories.deviceActions.finish(actionId, claimId, result));
  type PgFinish = (actionId: string, claimId: string, result: { sent: "sent" | "not_sent" | "uncertain"; outcome?: "successful" | "failed" | "inconclusive"; response: Record<string, unknown> }) => Promise<void>;
  const settle = (actionId: string, classification: Classification, context: VerifiedPrincipalContext = asAgent) =>
    runner.run(context, (repositories) => repositories.deviceActions.settleOutcome(actionId, classification));
  const row = async (actionId: string) =>
    (await pool.query("SELECT outcome, outcome_reason, post_observation_ids, device_response FROM app.action_record WHERE id = $1", [actionId])).rows[0];
  const clearActions = () => pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [[ids.robot, ids.camera]]);
  const clearJobs = () => pool.query("DELETE FROM app.pending_work WHERE dedupe_key LIKE 'outcome:%' AND payload->>'actionId' IN (SELECT id::text FROM app.action_record WHERE provider_id = ANY($1))", [[ids.robot, ids.camera]]);

  /** Tries an action, has its board claim and finish it as given, and returns its id. */
  async function finished(providerId: string, capability: string, result: Parameters<PgFinish>[2]): Promise<string> {
    const actionId = await tryIt(providerId, capability);
    const claimed = await claim(providerId);
    expect(claimed?.actionId).toBe(actionId);
    await finish(providerId, actionId, claimed!.claimId, result);
    return actionId;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await addDevice(ids.robot, "robot", "irobot-roomba-960", [FIND]);
    await addDevice(ids.camera, "camera", "raspberry-pi-camera", [PICTURE]);
    await addDevice(ids.foreign, "foreign", "raspberry-pi-camera", [], ids.otherWorld);
    boards.set(ids.robot, await pairBoard(ids.robot));
    boards.set(ids.camera, await pairBoard(ids.camera));
  });

  afterAll(async () => {
    await clearJobs();
    await cleanup(pool);
    await pool.end();
  });

  describe("the registry's expect", () => {
    it("accepts an entry with none, and each well-formed expect", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        for (const expectation of [undefined, { reading: "test.reading.state", becomes: "open" }, { reading: "test.reading.state", becomes: 3 },
          { reading: "test.reading.state", becomes: true }, { reading: "test.reading.state", changes: true },
          { reading: "test.reading.state", becomes: "{power}" }, { reading: "test.reading.state", becomes: "{power}", tolerance: 1 },
          { reading: "test.reading.state", matches: { pan: "{power}", tilt: 0 }, tolerance: 0.5 }]) {
          await client.query("SAVEPOINT attempt");
          await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb WHERE slug = 'smart-light-switch'",
            [definitions(expectation)]);
          await client.query("ROLLBACK TO SAVEPOINT attempt");
        }
        // An entry may name the reading that answers it.
        await client.query("SAVEPOINT attempt");
        await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb WHERE slug = 'smart-light-switch'",
          [definitions(undefined, { answeredBy: "test.reading.state" })]);
        await client.query("ROLLBACK TO SAVEPOINT attempt");
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    });

    it("refuses each malformed expect with its own sentence", async () => {
      const client = await pool.connect();
      const attemptEntry = async (entry: Record<string, unknown>) => {
        await client.query("SAVEPOINT attempt");
        try {
          await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb WHERE slug = 'smart-light-switch'", [definitions(undefined, entry)]);
          return null;
        } catch (error) {
          return error as { code: string; message: string };
        } finally {
          await client.query("ROLLBACK TO SAVEPOINT attempt");
        }
      };
      const attempt = async (expectation: unknown) => {
        await client.query("SAVEPOINT attempt");
        try {
          await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb WHERE slug = 'smart-light-switch'", [definitions(expectation)]);
          return null;
        } catch (error) {
          return error as { code: string; message: string };
        } finally {
          await client.query("ROLLBACK TO SAVEPOINT attempt");
        }
      };
      try {
        await client.query("BEGIN");
        const bad: [string, unknown, RegExp][] = [
          ["not an object", "open", /expects must be an object/],
          ["a list", [], /expects must be an object/],
          ["an unknown key", { reading: "test.reading.state", becomes: 1, within: 3 }, /may only name a reading/],
          ["a setting it does not have", { reading: "test.reading.state", becomes: "{speed}" }, /uses \{speed\}, which is not one of its settings/],
          ["a half placeholder", { reading: "test.reading.state", becomes: "{power" }, /which is not one of its settings/],
          ["a tolerance below zero", { reading: "test.reading.state", becomes: 1, tolerance: -1 }, /tolerance .* at least zero/],
          ["a tolerance beside changes", { reading: "test.reading.state", changes: true, tolerance: 1 }, /tolerance .* beside becomes or matches/],
          ["no fields to match", { reading: "test.reading.state", matches: {} }, /1 to 10 fields/],
          ["a field that is a list", { reading: "test.reading.state", matches: { pan: [1] } }, /text, a number, true or false, or a \{setting\}/],
          ["no reading", { becomes: 1 }, /must name a reading of the same model/],
          ["a reading of another model", { reading: "tapo.reading.power", becomes: true }, /must name a reading of the same model/],
          ["an action, not a reading", { reading: "test.action.door", becomes: true }, /must name a reading of the same model/],
          ["neither", { reading: "test.reading.state" }, /exactly one of what the reading becomes, what it matches, or that it changes/],
          ["both", { reading: "test.reading.state", becomes: 1, changes: true }, /exactly one of what the reading becomes, what it matches, or that it changes/],
          ["changes false", { reading: "test.reading.state", changes: false }, /changes: true/],
          ["becomes an object", { reading: "test.reading.state", becomes: { a: 1 } }, /text, a number, true or false, or a \{setting\}/],
          ["becomes null", { reading: "test.reading.state", becomes: null }, /text, a number, true or false, or a \{setting\}/],
        ];
        for (const [what, expectation, sentence] of bad) {
          const error = await attempt(expectation);
          expect(error, what).toMatchObject({ code: "23514", message: expect.stringMatching(sentence) });
        }
        // An entry with an expect needs its time, even when it returns nothing (review finding 5).
        expect(await attempt({ reading: "test.reading.state", becomes: 1, noWithin: true })).toMatchObject({ code: "23514" });
        expect(await attemptEntry({ returns: "nothing", within: undefined, expect: { reading: "test.reading.state", becomes: 1 } }))
          .toMatchObject({ code: "23514", message: expect.stringMatching(/needs the time it takes/) });
        // What answers an entry must be a reading of the same model.
        expect(await attemptEntry({ answeredBy: "tapo.reading.power" }))
          .toMatchObject({ code: "23514", message: expect.stringMatching(/what answers .* must be a reading of the same model/) });
        // Nor may an action that returns nothing name one (review finding E).
        expect(await attemptEntry({ returns: "nothing", within: undefined, answeredBy: "test.reading.state" }))
          .toMatchObject({ code: "23514", message: expect.stringMatching(/returns nothing, so no reading answers it/) });
        await client.query("ROLLBACK");
      } finally {
        client.release();
      }
    });
  });

  describe("finish stores the classifier's outcome, never the board's word", () => {
    it("stores failed for a command not sent, whatever the board said", async () => {
      await clearActions();
      const actionId = await finished(ids.robot, FIND, { sent: "not_sent", outcome: "successful", response: { summary: "Not off the dock." } });
      expect(await row(actionId)).toMatchObject({ outcome: "failed", outcome_reason: null, device_response: { summary: "Not off the dock." } });
    });

    it("stores inconclusive for an uncertain command", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.robot, FIND, { sent: "uncertain", outcome: "failed", response: { summary: "Lost the robot." } });
      expect((await row(actionId)).outcome).toBe("inconclusive");
    });

    it("stores inconclusive for a board that says successful with no evidence, and keeps its word in the Device_Answer (1.4)", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.robot, FIND, { sent: "sent", outcome: "successful", response: { summary: "Played its sound.", outcome: "successful" } });
      expect(await row(actionId)).toMatchObject({ outcome: "inconclusive", device_response: { summary: "Played its sound.", outcome: "successful" } });
    });

    it("accepts a result with no outcome word at all (5.7)", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.robot, FIND, { sent: "sent", response: { summary: "Played its sound." } });
      expect((await row(actionId)).outcome).toBe("inconclusive");
    });

    it("stores successful when the device's own before-and-after shows a change (5.6)", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.robot, FIND, { sent: "sent", outcome: "inconclusive", response: {
        summary: "Played its sound.", evidence: { capability: "local.telemetry.robot-state", before: false, value: true, wanted: true, at: new Date().toISOString() },
      } });
      expect((await row(actionId)).outcome).toBe("successful");
    });

    it("drops the device's own evidence for a capability its registry entry does not name (review finding 6)", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.robot, FIND, { sent: "sent", response: {
        summary: "Played its sound.", evidence: { capability: "tapo.reading.power", before: false, value: true, wanted: true, at: new Date().toISOString() },
      } });
      const stored = await row(actionId);
      expect(stored.outcome).toBe("inconclusive");
      expect(stored.device_response).toEqual({ summary: "Played its sound." });
    });

    it("gives each Tapo control an expect from its own setting, and the Roomba's run the reading that answers it", async () => {
      const rows = await pool.query(`
        SELECT d->>'name' AS name, d->'action'->'expect' AS expect, d->'action'->>'answeredBy' AS answered_by
        FROM catalog.device_model AS m CROSS JOIN LATERAL jsonb_array_elements(m.capability_definitions) AS d
        WHERE m.slug IN ('tapo-p105', 'irobot-roomba-960') AND d ? 'action' ORDER BY 1`);
      expect(rows.rows).toEqual([
        { name: "local.action.bounded-start-stop", expect: null, answered_by: "local.telemetry.robot-path" },
        { name: "local.action.dock", expect: null, answered_by: null },
        { name: "local.action.find", expect: null, answered_by: null },
        { name: "tapo.action.switch", expect: { reading: "tapo.reading.power", becomes: "{power}" }, answered_by: null },
      ]);
    });

    it("finishes as the same classifier would decide with what is known at finish", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.camera, PICTURE, { sent: "sent", outcome: "successful", response: { summary: "Took a picture." } });
      const expected = classifyOutcome({ commandStatus: "sent", claimedAt: new Date(0).toISOString(), now: new Date().toISOString(), within: 30,
        returns: "picture", evidence: [], deviceSaid: "successful" });
      expect((await row(actionId)).outcome).toBe(expected.outcome);
    });
  });

  describe("app.settle_action_outcome", () => {
    it("stores the outcome, the reason and the cited ids, once; the first settlement stays (4.4, 5.3, 5.4)", async () => {
      await clearJobs();
      await clearActions();
      const actionId = await finished(ids.camera, PICTURE, { sent: "sent", outcome: "successful", response: { summary: "Took a picture." } });
      const picture = await addObservation(ids.camera, `classify-outcomes-${actionId}`);
      expect(await settle(actionId, settled("successful", "Its picture came back after the command.", [picture]))).toBe(true);
      expect(await row(actionId)).toMatchObject({ outcome: "successful", outcome_reason: "Its picture came back after the command.", post_observation_ids: [picture] });
      // A second settlement, even a different one, changes nothing, and leaves the transaction usable (review finding 2).
      expect(await settle(actionId, settled("failed", "Something else."))).toBe(false);
      const sameTransaction = await runner.run(asAgent, async (repositories) => {
        const again = await repositories.deviceActions.settleOutcome(actionId, settled("failed", "Something else."));
        const read = await repositories.deviceActions.outcomeOf(seed.environment, actionId);
        return { again, outcome: read?.action.outcome };
      });
      expect(sameTransaction).toEqual({ again: false, outcome: "successful" });
      expect(await row(actionId)).toMatchObject({ outcome: "successful", outcome_reason: "Its picture came back after the command.", post_observation_ids: [picture] });
      // The owner's summary shows the reason and what it cites.
      const [latest] = (await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment)))
        .filter((action) => action.providerId === ids.camera);
      expect(latest).toMatchObject({ id: actionId, outcome: "successful", reason: "Its picture came back after the command.",
        cited: [{ id: picture, capability: "pi.camera.frame-observation", summary: "A picture taken when asked." }] });
      // The owner tried it, and what showed it tested it.
      const capability = await pool.query("SELECT status, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.camera, PICTURE]);
      expect(capability.rows[0]).toEqual({ status: "available", observed_result: "Its picture came back after the command." });
    });

    it("refuses another World, an unfinished action, another device's Observation, a made-up outcome and anyone but the character agent", async () => {
      await clearJobs();
      await clearActions();
      // Not finished yet.
      const waiting = await tryIt(ids.robot, FIND);
      await expect(settle(waiting, settled("inconclusive", "Nothing yet."))).rejects.toMatchObject({ code: "not_found", message: expect.stringMatching(/not finished/) });
      const claimed = await claim(ids.robot);
      await finish(ids.robot, waiting, claimed!.claimId, { sent: "sent", response: {} });
      // Another device's reading, and another World's.
      const cameraReading = await addObservation(ids.camera, `classify-outcomes-other-${waiting}`);
      await expect(settle(waiting, settled("successful", "Seen.", [cameraReading]))).rejects.toMatchObject({ code: "not_found" });
      const foreignReading = await addObservation(ids.foreign, `classify-outcomes-foreign-${waiting}`, ids.otherWorld);
      await expect(settle(waiting, settled("successful", "Seen.", [foreignReading]))).rejects.toMatchObject({ code: "not_found" });
      // A made-up outcome, and an empty reason.
      await expect(settle(waiting, { ...settled("inconclusive", "x"), outcome: "perhaps" as unknown as "failed" })).rejects.toMatchObject({ code: "invalid_input" });
      await expect(settle(waiting, settled("inconclusive", "  "))).rejects.toMatchObject({ code: "invalid_input" });
      // Only the character agent, in the action's own World.
      await expect(settle(waiting, settled("inconclusive", "x"), asOwner("tenant_admin"))).rejects.toMatchObject({ code: "not_allowed" });
      // An agent of another World is refused before it reaches the function.
      await expect(settle(waiting, settled("inconclusive", "x"), { ...asAgent, environmentIds: [ids.otherWorld] })).rejects.toThrow();
      // Nothing was changed by any of them.
      expect(await row(waiting)).toMatchObject({ outcome: "inconclusive", outcome_reason: null, post_observation_ids: [] });
      expect(await settle(waiting, settled("inconclusive", "Nothing the device can sense shows this."))).toBe(true);
    });
  });

  describe("the migration", () => {
    it("changes no row-level security policy and adds no grant on a table", () => {
      const sql = readFileSync(MIGRATION, "utf8");
      expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
      expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
      expect(sql).not.toMatch(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO/i);
      expect(sql).toMatch(/REVOKE ALL ON FUNCTION app\.settle_action_outcome\(uuid, text, text, uuid\[\]\) FROM PUBLIC;/);
    });

    it("restores catalog.check_action_entries exactly as 060 has it in its Down Migration", () => {
      const sql = readFileSync(MIGRATION, "utf8");
      const down = sql.slice(sql.indexOf("-- Down Migration"));
      const old = migrations("1762100000060_action_setting_step.sql");
      const oldUp = old.slice(0, old.indexOf("-- Down Migration"));
      const start = oldUp.indexOf("CREATE OR REPLACE FUNCTION catalog.check_action_entries()");
      const body = oldUp.slice(start, oldUp.indexOf("$$;", start) + 3);
      expect(down).toContain(body);
      expect(down).toMatch(/DROP FUNCTION app\.settle_action_outcome/);
      expect(down).toMatch(/DROP COLUMN outcome_reason/);
    });
  });
});

function definitions(expectation: unknown, entry: Record<string, unknown> = {}): string {
  const noWithin = typeof expectation === "object" && expectation !== null && "noWithin" in expectation;
  const expected = noWithin
    ? Object.fromEntries(Object.entries(expectation as Record<string, unknown>).filter(([key]) => key !== "noWithin"))
    : expectation;
  return JSON.stringify([
    { name: "test.reading.state", kind: "read", summary: "A test reading." },
    { name: "test.action.door", kind: "physical_action", summary: "A test action.",
      action: { label: "x", do: "open-door", settings: { power: { type: "choice", choices: ["on", "off"], default: "on" } },
                returns: "reading", ...(noWithin ? {} : { within: 10 }),
                ...(expected === undefined ? {} : { expect: expected }), ...entry } },
  ]);
}

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.robot, ids.camera, ids.foreign]];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
  const principals = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
}
