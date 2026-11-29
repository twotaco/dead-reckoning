import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { DeviceActionError } from "./device-action-repository.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000075_a_mate_knows_its_body.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  robot: "7b200000-0000-4000-8000-000000000001",
  plain: "7b200000-0000-4000-8000-000000000002",
  mate: "7b200000-0000-4000-8000-0000000000a1",
  plainMate: "7b200000-0000-4000-8000-0000000000a2",
});
const PICTURE = "pi.camera.take-picture";
const DOCK = "local.action.dock";
const RUN = "local.action.bounded-start-stop";
const SPEAK = "respeaker.speaker.speak";
const NAME = "Knows its body test";

const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

/** A test model's columns, around the capability definitions under test. */
const MODEL_SQL = `INSERT INTO catalog.device_model (slug, manufacturer, model, name, adapter_kind, category, connection_type,
  connection_detail, device_type, capability_definitions, connections, public_notes)
  VALUES ('knows-its-body-test', 'Test', 'Test', 'Test model', 'test', 'Test', 'direct', 'Test.', 'other', $1::jsonb, '[]'::jsonb, 'Test.')`;

describeDatabase("PostgreSQL: a Mate knows its Body (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let lineId: string;

  /** A device made as a real one is, its capability rows from the registry entries of its model and parts. */
  async function addDevice(id: string, alias: string, parts: string[]): Promise<void> {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, seed.environment, `${NAME} ${alias}`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [id, seed.organization, seed.environment]);
    for (const part of parts) {
      await pool.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))`, [seed.organization, seed.environment, id, part]);
    }
    const definitions = await pool.query<{ name: string; kind: string; sensitive: boolean }>(`
      SELECT DISTINCT item->>'name' AS name, item->>'kind' AS kind, coalesce((item->>'sensitive')::boolean, false) AS sensitive
      FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item
      WHERE m.slug = ANY($1)`, [["irobot-roomba-960", ...parts]]);
    for (const definition of definitions.rows) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, owner_enabled, status)
                        VALUES ($1, $2, $3, $4, $5, $6, 'available')`, [seed.organization, seed.environment, id, definition.name, definition.kind, !definition.sensitive]);
    }
  }

  const propose = (capability: string, forItself: boolean, mate: string = ids.mate, message: string | null = null) =>
    runner.run(asAgent, (repositories) => repositories.deviceActions.propose(seed.environment, mate, capability, {}, "A test.", message, null, { forItself }));
  const actionsOf = async (provider: string = ids.robot) => (await pool.query(
    "SELECT id, for_itself, approval_status, channel_message_id FROM app.action_record WHERE provider_id = $1 ORDER BY created_at", [provider])).rows;
  /** The action stops being open, as a finished look does, so the next proposal is not refused as busy. */
  const finishAll = () => pool.query("UPDATE app.action_record SET finished_at = now(), approval_status = 'expired' WHERE provider_id = ANY($1) AND finished_at IS NULL", [[ids.robot, ids.plain]]);
  const clearActions = () => pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [[ids.robot, ids.plain]]);
  const refusal = async (work: Promise<unknown>) => {
    try {
      await work;
    } catch (error) {
      return error;
    }
    throw new Error("it was not refused");
  };

  /** Stores one Observation of the robot, `secondsAgo` before now. */
  async function observe(type: string, fact: Record<string, unknown>, secondsAgo: number): Promise<void> {
    await pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
                        source_time_status, observation_type, fact, idempotency_key, received_at)
                      VALUES ($1, $2, $3, 'installed_device', 'knows-its-body-test', 'unavailable', $4, $5::jsonb, $6, now() - make_interval(secs => $7))`,
    [seed.organization, seed.environment, ids.robot, type, JSON.stringify(fact), `knows-${type}-${secondsAgo}-${Math.random()}`, secondsAgo]);
  }

  /** The character agent's context on a connection, without changing its role. */
  async function asAgentIn(client: PoolClient): Promise<void> {
    await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.agent]);
    await client.query("SELECT set_config('app.principal_type', 'background_agent', true)");
    await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
    await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
    await client.query("SELECT set_config('app.operation', 'character_write', true)");
  }

  /** Work under the character agent's context in one committed transaction, as the worker does it. */
  async function agentTransaction<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await asAgentIn(client);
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

  /** One statement under the runtime role with the character agent's context, in its own transaction. */
  async function asRuntime<T>(run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.agent]);
      await client.query("SELECT set_config('app.principal_type', 'background_agent', true)");
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
      await client.query("SELECT set_config('app.operation', 'character_write', true)");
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

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await addDevice(ids.robot, "robot", ["raspberry-pi-zero-w", "raspberry-pi-camera", "respeaker-2mics-hat-v2"]);
    await addDevice(ids.plain, "plain robot", ["raspberry-pi-zero-w"]);
    for (const [mate, device] of [[ids.mate, ids.robot], [ids.plainMate, ids.plain]] as const) {
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [mate, seed.organization, seed.environment, `${NAME} ${mate.slice(-2)}`]);
      await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
        [seed.organization, seed.environment, mate, device]);
    }
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: `${NAME} Mate`,
      addresseeMateIds: [], wakeReason: "heartbeat", body: "Let me look.", observationIds: [], mediaIds: [],
    }));
    lineId = message.id;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  describe("the registry checks", () => {
    const sense = (extra: Record<string, unknown>) => ({ name: "test.read.thing", kind: "read", summary: "A thing.", ...extra });
    const picture = (extra: Record<string, unknown> = {}, returns = "picture") => ({
      name: "test.action.look", kind: "physical_action", summary: "Look.",
      action: { label: "looking", do: "look", settings: {}, returns, ...(returns === "nothing" ? {} : { within: 30 }), ...extra },
    });

    it("takes a purpose and reachesAs of one short line, and a whole useInterval from 10 to 3600 on an action that returns something", async () => {
      expect(await modelError([sense({ purpose: "Notice the thing.", reachesAs: "A thing happened near your Body" }),
        picture({ useInterval: 10 }), { ...picture({ useInterval: 3600 }), name: "test.action.other", purpose: "Look around." }])).toBeNull();
    });

    it("refuses a purpose that is empty, too long, more than one line or not text", async () => {
      for (const purpose of ["", "   ", "x".repeat(201), "Two\nlines.", "A\rline.", 42]) {
        expect(await modelError([sense({ purpose })]), JSON.stringify(purpose)).toMatch(/is for must be one line of 1 to 200 characters/u);
      }
      expect(await modelError([sense({ purpose: "x".repeat(200) })])).toBeNull();
    });

    it("refuses reachesAs that is empty, too long, more than one line, or on anything but a read", async () => {
      for (const reachesAs of ["", "x".repeat(121), "Two\nlines", false]) {
        expect(await modelError([sense({ reachesAs })]), JSON.stringify(reachesAs)).toMatch(/only a read says how it reaches its Mate/u);
      }
      expect(await modelError([{ ...picture(), reachesAs: "Something" }])).toMatch(/only a read says how it reaches its Mate/u);
      expect(await modelError([sense({ reachesAs: "x".repeat(120) })])).toBeNull();
    });

    it("refuses a useInterval that is not a whole number from 10 to 3600, or on an action that returns nothing", async () => {
      for (const useInterval of [9, 3601, 30.5, "60", -60]) {
        expect(await modelError([picture({ useInterval })]), JSON.stringify(useInterval)).toMatch(/whole number of seconds from 10 to 3600/u);
      }
      expect(await modelError([picture({ useInterval: 60 }, "nothing")])).toMatch(/returns nothing, so a Mate never uses it for itself/u);
    });
  });

  describe("the shipped purposes", () => {
    it("gives the speaker, the microphones, the cameras, the movement actions and the motion readings a purpose", async () => {
      const rows = (await pool.query<{ name: string; purpose: string | null; reaches_as: string | null; use_interval: number | null }>(`
        SELECT DISTINCT item->>'name' AS name, item->>'purpose' AS purpose, item->>'reachesAs' AS reaches_as,
               (item->'action'->>'useInterval')::int AS use_interval
        FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item`)).rows;
      const of = (name: string) => rows.filter((row) => row.name === name);
      for (const name of [SPEAK, "respeaker.microphone.transcript", "pi.camera.frame-observation", "rtsp.frame-observation", PICTURE,
        "onvif.ptz-control", "onvif.ptz-free", "local.action.bounded-start-stop", DOCK, "local.action.find",
        "i2c.event.knocked", "i2c.event.tipped", "i2c.event.lifted", "i2c.event.carried"]) {
        expect(of(name).length, name).toBeGreaterThan(0);
        // A name in more than one model has the same words in each.
        expect(of(name).length, name).toBe(1);
        expect(of(name)[0]!.purpose, name).toMatch(/\S/u);
      }
      expect(of(SPEAK)[0]!.purpose).toContain("Your Channel lines are not heard in the room.");
      expect(of("respeaker.microphone.transcript")[0]!.reaches_as).toBe("A person near your Body spoke to you");
      expect(of(PICTURE)[0]!.use_interval).toBe(60);
      // The owner's decision: a camera that only turns to look counts as looking, so it may be used for itself.
      expect(of("onvif.ptz-control")[0]!.use_interval).toBe(60);
      expect(of("onvif.ptz-free")[0]!.purpose).toMatch(/use it for yourself to check/u);
    });

    it("names no World, Mate or household: no capitalised word but a sentence's first, Body, Channel and Try", async () => {
      const worlds = (await pool.query<{ name: string }>("SELECT name FROM app.environment")).rows.map((row) => row.name);
      const mates = (await pool.query<{ name: string }>("SELECT display_name AS name FROM app.mate")).rows.map((row) => row.name);
      const words = (await pool.query<{ text: string }>(`
        SELECT item->>'purpose' AS text FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item WHERE item ? 'purpose'
        UNION SELECT item->>'reachesAs' FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item WHERE item ? 'reachesAs'`)).rows;
      expect(words.length).toBeGreaterThan(10);
      for (const { text } of words) {
        const capitalised = text.split(/(?<=[.;:])\s+/u).flatMap((sentence) => sentence.split(/\s+/u).slice(1))
          .map((word) => word.replace(/[^\p{L}']/gu, "")).filter((word) => /^\p{Lu}/u.test(word));
        expect(capitalised.filter((word) => !["Body", "Channel", "Try"].includes(word)), text).toEqual([]);
        for (const name of [...worlds, ...mates, "Moulder", "Scullery", "Dead Reckoning"]) {
          if (name.trim().length > 2) expect(text.toLowerCase(), `${text} names ${name}`).not.toContain(name.toLowerCase());
        }
      }
    });
  });

  describe("For_Itself", () => {
    it("marks a Mate's own proposal For_Itself in the same transaction, with or without a Channel line", async () => {
      await clearActions();
      // With no line, only a use that needs nobody: here the World's own approval, as a live World gives it.
      const quiet = await agentTransaction(async (client) => {
        const made = (await client.query<{ id: string }>("SELECT app.propose_device_action($1, $2, $3, '{}'::jsonb, 'A test.', NULL, NULL) AS id",
          [seed.environment, ids.mate, PICTURE])).rows[0]!.id;
        await client.query("UPDATE app.action_record SET approval_status = 'approved', approval = '{\"how\":\"the World is live\"}'::jsonb WHERE id = $1", [made]);
        await client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.mate, made]);
        return made;
      });
      await finishAll();
      await pool.query("UPDATE app.action_record SET created_at = now() - interval '61 seconds' WHERE id = $1", [quiet]);
      const said = await propose(PICTURE, true, ids.mate, lineId);
      expect(await actionsOf()).toEqual([
        expect.objectContaining({ id: quiet, for_itself: true, channel_message_id: null }),
        expect.objectContaining({ id: said, for_itself: true, channel_message_id: lineId }),
      ]);
      const uses = await runner.run(asAgent, (repositories) => repositories.deviceActions.forItselfUses(seed.environment));
      expect(uses.filter((use) => use.providerId === ids.robot).map((use) => use.capability)).toEqual([PICTURE, PICTURE]);
      const latest = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment));
      expect(latest.find((action) => action.providerId === ids.robot)).toMatchObject({ id: said, forItself: true });
      // An ordinary proposal is never For_Itself.
      await finishAll();
      const plain = await propose(PICTURE, false, ids.mate, lineId);
      expect((await actionsOf()).find((row) => row.id === plain)!.for_itself).toBe(false);
      const plainLatest = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment));
      expect(plainLatest.find((action) => action.providerId === ids.robot)!.forItself).toBeUndefined();
    });

    it("refuses a second use within the entry's useInterval, and takes the proposal back with it", async () => {
      await clearActions();
      await knowsPicture();
      await propose(PICTURE, true, ids.mate, lineId);
      await finishAll();
      const error = await refusal(propose(PICTURE, true, ids.mate, lineId));
      expect(error).toBeInstanceOf(DeviceActionError);
      expect((error as DeviceActionError).code).toBe("invalid_input");
      expect((error as Error).message).toMatch(/^You used it for yourself less than 60 seconds ago; you can again in \d+ seconds\.$/u);
      expect(await actionsOf()).toHaveLength(1);
      // An ordinary proposal is not held back by it.
      await propose(PICTURE, false, ids.mate, lineId);
      expect(await actionsOf()).toHaveLength(2);
      // Once the interval has passed, it may look for itself again.
      await finishAll();
      await pool.query("UPDATE app.action_record SET created_at = now() - interval '61 seconds' WHERE provider_id = $1", [ids.robot]);
      await propose(PICTURE, true, ids.mate, lineId);
      expect((await actionsOf()).filter((row) => row.for_itself)).toHaveLength(2);
    });

    it("refuses a quiet use that would wait for a person with no line to approve it under, and takes it back (fixes after review)", async () => {
      await clearActions();
      const error = await refusal(propose(PICTURE, true));
      expect((error as Error).message).toBe("It needs a person's approval, so ask for it in the Channel.");
      expect(await actionsOf()).toHaveLength(0);
    });

    it("refuses an action that moves the Body, however it is asked (fixes after review)", async () => {
      await clearActions();
      const error = await refusal(propose(RUN, true, ids.mate, lineId));
      expect((error as Error).message).toMatch(/moves the Body/u);
      expect(await actionsOf()).toHaveLength(0);
    });

    it("marks only a proposal made in this same transaction (fixes after review)", async () => {
      await clearActions();
      const made = await propose(PICTURE, false, ids.mate, lineId);
      const late = await refusal(agentTransaction((client) => client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.mate, made])));
      expect((late as Error).message).toMatch(/made just now/u);
    });

    it("takes the longest interval when two models on the Body give the action, whatever their order (fixes after review)", async () => {
      // A second part giving the action every 120 seconds, last used 100 seconds ago; and one giving it every 10, last used 30
      // seconds ago. Either way the longer of the two intervals holds, whichever entry would be read first.
      for (const [interval, ago, longest] of [[120, 100, 120], [10, 30, 60]] as const) {
        await longestHolds(interval, ago, longest);
      }
    });

    /**
     * A Mate learns its own Body (Requirement 4.4): useInterval holds a use for itself once the Mate holds 3 Body_Facts
     * about the action; before that, its use is a Learning_Use, which the interval does not hold back.
     */
    async function knowsPicture(): Promise<void> {
      await pool.query(`INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids)
                        SELECT $1, $2, $3, $4, $5, 'Something it learned ' || n, ARRAY[gen_random_uuid()]
                        FROM generate_series(1, 3) AS n
                        WHERE (SELECT count(*) FROM app.body_fact WHERE mate_id = $3 AND provider_id = $4 AND capability_name = $5 AND retired_at IS NULL) < 3`,
      [seed.organization, seed.environment, ids.mate, ids.robot, PICTURE]);
    }

    async function longestHolds(interval: number, ago: number, longest: number): Promise<void> {
      await clearActions();
      await knowsPicture();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await asAgentIn(client);
        // A second part with the same action, every 120 seconds; its last use was 100 seconds ago, inside 120 but not 60.
        const definitions = [{ name: PICTURE, kind: "physical_action", summary: "Take a picture now.", verbs: ["sees"],
          action: { label: "taking a picture", does: "Takes one picture.", do: "take-picture", settings: {}, returns: "picture", within: 30, useInterval: interval } }];
        await client.query(MODEL_SQL, [JSON.stringify(definitions)]);
        await client.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                            VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'knows-its-body-test'))`, [seed.organization, seed.environment, ids.robot]);
        const first = (await client.query<{ id: string }>("SELECT app.propose_device_action($1, $2, $3, '{}'::jsonb, 'A test.', $4, NULL) AS id",
          [seed.environment, ids.mate, PICTURE, lineId])).rows[0]!.id;
        await client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.mate, first]);
        await client.query("UPDATE app.action_record SET created_at = now() - make_interval(secs => $2), finished_at = now(), approval_status = 'expired' WHERE id = $1", [first, ago]);
        const second = (await client.query<{ id: string }>("SELECT app.propose_device_action($1, $2, $3, '{}'::jsonb, 'A test.', $4, NULL) AS id",
          [seed.environment, ids.mate, PICTURE, lineId])).rows[0]!.id;
        await expect(client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.mate, second]))
          .rejects.toThrow(new RegExp(`less than ${longest} seconds ago`, "u"));
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    }

    it("refuses an action that gives nothing back, and takes the proposal back", async () => {
      await clearActions();
      const error = await refusal(propose(DOCK, true));
      expect((error as Error).message).toMatch(/gives nothing back/u);
      expect(await actionsOf()).toHaveLength(0);
    });

    it("marks only the Mate's own action, not yet claimed", async () => {
      await clearActions();
      const own = await propose(PICTURE, false, ids.mate, lineId);
      const other = await refusal(asRuntime((client) => client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.plainMate, own])));
      expect((other as { code?: string }).code).toBe("42501");
      await pool.query("UPDATE app.action_record SET command_status = 'claimed', claimed_at = now(), claim_id = gen_random_uuid() WHERE id = $1", [own]);
      const started = await refusal(asRuntime((client) => client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.mate, own])));
      expect((started as Error).message).toMatch(/already started/u);
      expect((await actionsOf())[0]!.for_itself).toBe(false);
    });
  });

  describe("the owner's decisions", () => {
    const sha = (value: string) => createHash("sha256").update(value).digest();
    async function pairBoard(providerId: string): Promise<string> {
      const code = randomBytes(18).toString("base64url");
      await runner.run(asOwner("tenant_admin"), (repositories) =>
        repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
      const token = randomBytes(32).toString("base64url");
      await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
      return (await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)])).rows[0]!.principal_id;
    }

    it("lets a board's speech loop claim only lines said aloud, and its main loop everything else (Q2)", async () => {
      await clearActions();
      const board = await pairBoard(ids.robot);
      const asBoard: VerifiedPrincipalContext = { principalId: board, principalType: "environment_gateway", organizationId: seed.organization,
        environmentIds: [seed.environment], operation: "action_claim" };
      const claim = (which?: "speak" | "other") => runner.run(asBoard, (repositories) => repositories.deviceActions.claimNext(which));
      const run = await propose(RUN, false, ids.mate, lineId);
      await pool.query("UPDATE app.action_record SET approval_status = 'approved' WHERE id = $1", [run]);
      const line = await runner.run(asAgent, (repositories) => repositories.voice.queueSpeech({
        environmentId: seed.environment, mateId: ids.mate, audioId: randomUUID(), bytes: 32_000, lineId: randomUUID() }));
      // The run is older, but the speech loop takes the line; the main loop then takes the run, and neither takes the other's.
      expect(await claim("speak")).toMatchObject({ actionId: line, command: { action: "speak" } });
      expect(await claim("speak")).toBeNull();
      expect(await claim("other")).toMatchObject({ actionId: run });
      expect(await claim("other")).toBeNull();
      // An older board's claim takes either, oldest first, as before.
      await clearActions();
      const again = await propose(RUN, false, ids.mate, lineId);
      await pool.query("UPDATE app.action_record SET approval_status = 'approved' WHERE id = $1", [again]);
      expect(await claim()).toMatchObject({ actionId: again });
      await clearActions();
      await unpair(pool, ids.robot);
    });

    it("uses a capability that turns to look for itself, but never one that moves the Body through space (Q3)", async () => {
      await clearActions();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await asAgentIn(client);
        const definitions = [{ name: "test.action.turn-and-look", kind: "physical_action", summary: "Turn and look.", verbs: ["moves", "sees"],
          action: { label: "turning to look", does: "Turns, takes a still and turns back.", do: "take-picture", settings: {}, returns: "picture", within: 30, useInterval: 60 } }];
        await client.query(MODEL_SQL, [JSON.stringify(definitions)]);
        await client.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                            VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'knows-its-body-test'))`, [seed.organization, seed.environment, ids.robot]);
        await client.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, owner_enabled, status)
                            VALUES ($1, $2, $3, 'test.action.turn-and-look', 'physical_action', true, 'available')`, [seed.organization, seed.environment, ids.robot]);
        const look = (await client.query<{ id: string }>("SELECT app.propose_device_action($1, $2, 'test.action.turn-and-look', '{}'::jsonb, 'A test.', $3, NULL) AS id",
          [seed.environment, ids.mate, lineId])).rows[0]!.id;
        await client.query("SELECT app.mark_for_itself($1, $2, $3)", [seed.environment, ids.mate, look]);
        expect((await client.query("SELECT for_itself FROM app.action_record WHERE id = $1", [look])).rows[0].for_itself).toBe(true);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      // A run, whose verbs say only that it moves, is refused.
      const error = await refusal(propose(RUN, true, ids.mate, lineId));
      expect((error as Error).message).toMatch(/moves the Body/u);
    });
  });

  describe("what limits a Mate's speaker now", () => {
    it("reads whether its speaker is present, In use, working, and whether it is quiet hours", async () => {
      const state = () => runner.run(asAgent, (repositories) => repositories.voice.mateSpeechState(seed.environment, ids.mate));
      expect(await state()).toEqual({ present: true, speakEnabled: true, speakWorking: true, quietNow: false, listening: "button" });
      await pool.query("UPDATE app.provider_capability SET status = 'unavailable' WHERE provider_id = $1 AND name = $2", [ids.robot, SPEAK]);
      await pool.query("UPDATE app.provider_capability SET owner_enabled = false WHERE provider_id = $1 AND name = $2", [ids.robot, SPEAK]);
      // Quiet all day but the minute before now: whatever the time, it is quiet now.
      await pool.query(`UPDATE app.installed_device SET voice_settings = jsonb_build_object(
          'quietFrom', to_char(now() AT TIME ZONE coalesce((SELECT nullif(time_zone, '') FROM app.environment WHERE id = $2), 'UTC'), 'HH24:MI'),
          'quietTo', to_char((now() - interval '1 minute') AT TIME ZONE coalesce((SELECT nullif(time_zone, '') FROM app.environment WHERE id = $2), 'UTC'), 'HH24:MI'),
          'listening', 'always') WHERE provider_id = $1`, [ids.robot, seed.environment]);
      expect(await state()).toEqual({ present: true, speakEnabled: false, speakWorking: false, quietNow: true, listening: "always" });
      expect(await runner.run(asAgent, (repositories) => repositories.voice.mateSpeechState(seed.environment, ids.plainMate)))
        .toEqual({ present: false, speakEnabled: false, speakWorking: false, quietNow: false, listening: "button" });
      await pool.query("UPDATE app.installed_device SET voice_settings = '{}'::jsonb WHERE provider_id = $1", [ids.robot]);
      await pool.query("UPDATE app.provider_capability SET status = 'available', owner_enabled = true WHERE provider_id = $1 AND name = $2", [ids.robot, SPEAK]);
    });

    it("gives a Mate's own Body its entries' purpose and reachesAs, and marks a sense and an action that are Off", async () => {
      const body = async () => (await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment)))
        .find((mate) => mate.id === ids.mate)!.body!;
      const capabilities = async () => (await body()).capabilities;
      // The owner's decision: the microphones start Off (sensitive), and are listed to their own Mate, marked off, with no
      // reading even when one is stored; routing still leaves them out.
      await observe("respeaker.microphone.transcript", { heard: true, words: "Hello there" }, 0);
      const off = await body();
      expect(off.capabilities.find((capability) => capability.name === "respeaker.microphone.transcript")).toMatchObject({ ownerEnabled: false });
      expect((off.senseReadings ?? []).map((reading) => reading.observationType)).not.toContain("respeaker.microphone.transcript");
      const routing = await runner.run(asAgent, (repositories) => repositories.channel.routing(seed.environment, ids.robot));
      expect(routing!.capabilities.map((capability) => capability.name)).not.toContain("respeaker.microphone.transcript");
      await pool.query("UPDATE app.provider_capability SET owner_enabled = true WHERE provider_id = $1 AND name = 'respeaker.microphone.transcript'", [ids.robot]);
      await pool.query("UPDATE app.provider_capability SET owner_enabled = false WHERE provider_id = $1 AND name = $2", [ids.robot, DOCK]);
      const listed = await capabilities();
      expect(listed.find((capability) => capability.name === "respeaker.microphone.transcript")).toMatchObject({
        purpose: "Hear the people near your Body when they speak to you.", reachesAs: "A person near your Body spoke to you",
      });
      expect(listed.find((capability) => capability.name === "respeaker.microphone.transcript")!.ownerEnabled).toBeUndefined();
      expect(listed.find((capability) => capability.name === PICTURE)).toMatchObject({ action: expect.objectContaining({ useInterval: 60 }) });
      expect(listed.find((capability) => capability.name === DOCK)).toMatchObject({ ownerEnabled: false, purpose: expect.stringContaining("dock"), travels: true });
      // A run and the dock move the Body through space; a picture is a look.
      expect(listed.find((capability) => capability.name === RUN)).toMatchObject({ travels: true });
      expect(listed.find((capability) => capability.name === PICTURE)).not.toHaveProperty("travels");
      expect(listed.find((capability) => capability.name === "local.telemetry.robot-state")).toMatchObject({ reports: "state" });
      await pool.query("UPDATE app.provider_capability SET owner_enabled = (name <> 'respeaker.microphone.transcript') WHERE provider_id = $1 AND name IN ($2, 'respeaker.microphone.transcript')", [ids.robot, DOCK]);
      await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [ids.robot]);
    });

    it("gives the newest reading of each sense, so a busy sense never pushes out a quiet one (Requirement 1.7)", async () => {
      await observe("local.telemetry.robot-state", { summary: "Battery 80%." }, 600);
      for (let i = 0; i < 8; i += 1) await observe("respeaker.button.press", { summary: `Press ${i}.` }, 60 - i);
      const body = (await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment))).find((mate) => mate.id === ids.mate)!.body!;
      // The five newest overall are all presses; the battery is still given, once, beside the newest press.
      expect(body.latest.map((reading) => reading.observationType)).not.toContain("local.telemetry.robot-state");
      const readings = body.senseReadings ?? [];
      expect(readings.filter((reading) => reading.observationType === "local.telemetry.robot-state")).toHaveLength(1);
      expect(readings.filter((reading) => reading.observationType === "respeaker.button.press").map((reading) => (reading.fact as { summary: string }).summary)).toEqual(["Press 7."]);
      await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [ids.robot]);
    });
  });

  describe("the migration", () => {
    it("adds no policy and no table grant", () => {
      const sql = readFileSync(MIGRATION, "utf8");
      expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/u);
      expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/iu);
      expect(sql).not.toMatch(/\bMoulder\b|\bScullery\b/u);
    });

    it("restores each replaced function and every shipped entry exactly in its Down Migration", async () => {
      const sql = readFileSync(MIGRATION, "utf8");
      const down = sql.slice(sql.indexOf("-- Down Migration"));
      const latest = (file: string, signature: string) => {
        const text = migrations(file);
        const start = text.indexOf(signature);
        expect(start, signature).toBeGreaterThanOrEqual(0);
        expect(start, signature).toBeLessThan(text.indexOf("-- Down Migration"));
        return text.slice(start, start + text.slice(start).indexOf("\n$$;") + 4);
      };
      const sources = {
        "catalog.check_action_entries": latest("1762100000074_board_voice_and_motion.sql", "CREATE OR REPLACE FUNCTION catalog.check_action_entries()"),
        "catalog.check_gateway_ways": latest("1762100000074_board_voice_and_motion.sql", "CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()"),
      };
      for (const source of Object.values(sources)) expect(down).toContain(source);
      // The claim for one kind of action is 072's claim, exactly, with its name and one condition changed.
      const claim072 = latest("1762100000072_steer_gateway_cameras.sql", "CREATE OR REPLACE FUNCTION app.claim_device_action()");
      const claimStart = sql.indexOf("CREATE FUNCTION app.claim_device_action(which text)");
      const claim075 = sql.slice(claimStart, claimStart + sql.slice(claimStart).indexOf("\n$$;") + 4);
      const expectedClaim = claim072.replace("CREATE OR REPLACE FUNCTION app.claim_device_action()", "CREATE FUNCTION app.claim_device_action(which text)")
        .replace("      AND candidate.command IS NOT NULL\n",
          "      AND candidate.command IS NOT NULL\n      AND (which IS NULL OR (which = 'speak') = (coalesce(candidate.command->>'action', '') = 'speak'))\n");
      expect(claim075).toBe(expectedClaim);
      // The Up forms are each that source with one block of lines added, and nothing else changed.
      const up = sql.slice(0, sql.indexOf("-- Down Migration"));
      for (const [name, source] of Object.entries(sources)) {
        const start = up.indexOf(`CREATE OR REPLACE FUNCTION ${name}()`);
        const replaced = up.slice(start, start + up.slice(start).indexOf("\n$$;") + 4).split("\n");
        const kept = source.split("\n");
        let head = 0;
        while (head < kept.length && replaced[head] === kept[head]) head += 1;
        let tail = 0;
        while (tail < kept.length - head && replaced[replaced.length - 1 - tail] === kept[kept.length - 1 - tail]) tail += 1;
        expect(head + tail, name).toBe(kept.length);
        expect(replaced.length, name).toBeGreaterThan(kept.length);
      }

      const definitions = async (client: PoolClient) => (await client.query(`
        SELECT p.oid::regprocedure::text AS name, p.prosrc FROM pg_proc AS p
        WHERE p.oid IN ('catalog.check_action_entries()'::regprocedure, 'catalog.check_gateway_ways()'::regprocedure) ORDER BY 1`)).rows;
      const registry = async (client: PoolClient) => (await client.query<{ slug: string; definitions: unknown[] }>(
        "SELECT slug, capability_definitions AS definitions FROM catalog.device_model ORDER BY slug")).rows;
      const strip = (value: unknown): unknown => {
        if (typeof value !== "object" || value === null || Array.isArray(value)) return value;
        const robotState = (value as { name?: unknown }).name === "local.telemetry.robot-state";
        const rest = Object.fromEntries(Object.entries(value).filter(([key]) => key !== "purpose" && key !== "reachesAs" && !(robotState && key === "reports")));
        if (typeof rest.action === "object" && rest.action !== null) {
          return { ...rest, action: Object.fromEntries(Object.entries(rest.action).filter(([key]) => key !== "useInterval")) };
        }
        return rest;
      };

      await clearActions();
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // 096 came later and refuses entries 075's Down puts back, so its Down runs first, as a real rollback would.
        const later = migrations("1762100000096_pass_on_readings_that_changed.sql");
        await client.query(later.slice(later.indexOf("-- Down Migration")));
        const before = await definitions(client);
        const shippedBefore = await registry(client);
        await client.query(down);
        const after = await definitions(client);
        const body = (text: string) => text.slice(text.indexOf("AS $$") + 5, text.lastIndexOf("$$;")).trim();
        for (const row of after) {
          const key = Object.keys(sources).find((name) => row.name.startsWith(name))! as keyof typeof sources;
          expect(row.prosrc.trim(), row.name).toBe(body(sources[key]));
          expect(before.find((other) => other.name === row.name)!.prosrc, row.name).not.toBe(row.prosrc);
        }
        // Every entry is as it was before 075: the same, less the three keys, which no entry had before.
        const shippedAfter = await registry(client);
        expect(shippedAfter).toEqual(shippedBefore.map((model) => ({ ...model, definitions: model.definitions.map(strip) })));
        // The two models 074 inserted are exactly 074's.
        const inserted = migrations("1762100000074_board_voice_and_motion.sql");
        const literal = (slug: string) => {
          const start = inserted.indexOf(`'${slug}'`);
          const from = inserted.indexOf("$$[", start) + 2;
          return JSON.parse(inserted.slice(from, inserted.indexOf("]$$", from) + 1)) as unknown[];
        };
        // A Mate learns its own Body (migration 80) gave each physical action a `risk`, which 074 did not have.
        const withoutRisk = (value: unknown) => typeof value === "object" && value !== null && !Array.isArray(value)
          ? Object.fromEntries(Object.entries(value).filter(([key]) => key !== "risk")) : value;
        for (const slug of ["respeaker-2mics-hat-v2", "adxl345"]) {
          expect(shippedAfter.find((model) => model.slug === slug)!.definitions.map(withoutRisk), slug).toEqual(literal(slug));
        }
        expect((await client.query("SELECT to_regprocedure('app.mark_for_itself(uuid, uuid, uuid)') AS gone")).rows[0].gone).toBeNull();
        expect((await client.query("SELECT to_regprocedure('app.claim_device_action(text)') AS gone")).rows[0].gone).toBeNull();
        expect((await client.query("SELECT to_regprocedure('app.claim_device_action()') AS kept")).rows[0].kept).not.toBeNull();
        const column = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'action_record' AND column_name = 'for_itself'");
        expect(column.rowCount).toBe(0);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });
});

/** Takes away a board paired for a test: its controller, pairing and service principal. */
async function unpair(pool: Pool, providerId: string): Promise<void> {
  const principals = (await pool.query<{ service_principal_id: string }>("SELECT service_principal_id FROM app.controller WHERE provider_id = $1", [providerId]))
    .rows.map((row) => row.service_principal_id);
  await pool.query("DELETE FROM app.controller WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principals]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principals]);
}

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [[ids.robot, ids.plain]]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", [[ids.robot, ids.plain]]);
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = ANY($1)", [[ids.mate, ids.plainMate]]);
  // What knowsPicture gave the Mate (A Mate learns its own Body).
  await pool.query("DELETE FROM app.body_fact WHERE mate_id = ANY($1)", [[ids.mate, ids.plainMate]]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", [[ids.robot, ids.plain]]);
  await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [[ids.mate, ids.plainMate]]);
  for (const id of [ids.robot, ids.plain]) {
    await unpair(pool, id);
    await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [id]);
    await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = $1", [id]);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [id]);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [id]);
  }
}
