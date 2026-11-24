import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { clearKindsTheDownDoesNotKnow } from "./older-down.testing.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000074_board_voice_and_motion.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  robot: "7a100000-0000-4000-8000-000000000001",
  plain: "7a100000-0000-4000-8000-000000000002",
  foreign: "7a100000-0000-4000-8000-000000000003",
  mate: "7a100000-0000-4000-8000-0000000000a1",
  plainMate: "7a100000-0000-4000-8000-0000000000a2",
  otherWorld: "7a100000-0000-4000-8000-0000000000e1",
  operator: "7a100000-0000-4000-8000-0000000000f1",
});
const SPEAK = "respeaker.speaker.speak";
const HEARD = "respeaker.microphone.transcript";
const LIGHTS = "respeaker.leds.show";
const RUN = "local.action.bounded-start-stop";
const NAME = "Board voice test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, environment = seed.environment, principal = seed.owner,
  role: "administrator" | "operator" = "administrator"): VerifiedPrincipalContext => ({
  principalId: principal, principalType: "interactive_user", organizationRole: role,
  organizationId: seed.organization, environmentIds: [environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};
const asBoard = (principalId: string, operation: string): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});

describeDatabase("PostgreSQL: a board's voice and sense of motion (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let board: string;
  let lineId: string;

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return resolved.rows[0]!.principal_id;
  }

  /** A device made through the owner's own setup path, so its capability rows come from the registry as a real one's do. */
  async function addDevice(id: string, alias: string, parts: string[], environment = seed.environment): Promise<void> {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, environment, `${NAME} ${alias}`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [id, seed.organization, environment]);
    for (const part of parts) {
      await pool.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))`, [seed.organization, environment, id, part]);
    }
    const definitions = await pool.query<{ name: string; kind: string; sensitive: boolean }>(`
      SELECT DISTINCT item->>'name' AS name, item->>'kind' AS kind, coalesce((item->>'sensitive')::boolean, false) AS sensitive
      FROM catalog.device_model AS m, jsonb_array_elements(m.capability_definitions) AS item
      WHERE m.slug = ANY($1)`, [["irobot-roomba-960", ...parts]]);
    for (const definition of definitions.rows) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, owner_enabled)
                        VALUES ($1, $2, $3, $4, $5, $6)`, [seed.organization, environment, id, definition.name, definition.kind, !definition.sensitive]);
    }
  }

  const setStatus = (provider: string, name: string, status: string) =>
    pool.query("UPDATE app.provider_capability SET status = $3 WHERE provider_id = $1 AND name = $2", [provider, name, status]);
  const setUse = (provider: string, name: string, use: string) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.worldSetup.setCapabilityUse(seed.environment, provider, name, use as "in_use"));
  /** Each queued line is a different Channel line, as each is in the Channel; `line` repeats one. */
  const queue = (mate = ids.mate, bytes = 32_000, line: string = randomUUID()) =>
    runner.run(asAgent, (repositories) => repositories.voice.queueSpeech({
      environmentId: seed.environment, mateId: mate, audioId: randomUUID(), bytes, lineId: line,
    }));
  const propose = (capability: string, settings: Record<string, unknown> = {}) =>
    runner.run(asAgent, (repositories) => repositories.deviceActions.propose(seed.environment, ids.mate, capability, settings, "A test.", lineId));
  const tryIt = (capability: string, settings: Record<string, unknown> = {}) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, ids.robot, capability, settings));
  const claim = () => runner.run(asBoard(board, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
  const action = async (id: string) => (await pool.query(
    "SELECT approval_status, command_status, finished_at, expires_at - created_at AS lasts, mate_id, requested_by, command, blocked_reason FROM app.action_record WHERE id = $1",
    [id])).rows[0];
  const openOthers = async () => Number((await pool.query(
    "SELECT count(*) FROM app.action_record WHERE provider_id = $1 AND finished_at IS NULL AND approval_status IN ('pending', 'approved') AND coalesce(command->>'action', '') <> 'speak'",
    [ids.robot])).rows[0].count);
  const clearActions = () => pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [[ids.robot, ids.plain, ids.foreign]]);
  const setSettings = (settings: unknown, context = asOwner("action_approval"), provider: string = ids.robot) =>
    runner.run(context, (repositories) => repositories.voice.setSettings(context.environmentIds[0]!, provider, settings as Record<string, never>));

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await addDevice(ids.robot, "robot", ["raspberry-pi-zero-w", "respeaker-2mics-hat-v2", "adxl345"]);
    await addDevice(ids.plain, "plain robot", ["raspberry-pi-zero-w"]);
    await addDevice(ids.foreign, "foreign robot", ["respeaker-2mics-hat-v2"], ids.otherWorld);
    board = await pairBoard(ids.robot);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids.operator, `${NAME} operator`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
    for (const [mate, device] of [[ids.mate, ids.robot], [ids.plainMate, ids.plain]] as const) {
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [mate, seed.organization, seed.environment, `${NAME} ${mate.slice(-2)}`]);
      await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
        [seed.organization, seed.environment, mate, device]);
    }
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: `${NAME} Mate`,
      addresseeMateIds: [], wakeReason: "heartbeat", body: "Hello, cottage.", observationIds: [], mediaIds: [],
    }));
    lineId = message.id;
    await setStatus(ids.robot, SPEAK, "available");
    await setStatus(ids.robot, RUN, "available");
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("registers both parts with their capabilities, ways and checks, and the listen capability starts Off", async () => {
    const models = await pool.query("SELECT slug, device_type, capability_definitions, connections FROM catalog.device_model WHERE slug IN ('respeaker-2mics-hat-v2', 'adxl345') ORDER BY slug");
    expect(models.rows.map((row) => row.slug)).toEqual(["adxl345", "respeaker-2mics-hat-v2"]);
    const [motion, voice] = models.rows;
    expect(motion.connections).toEqual([expect.objectContaining({ via: "i2c", match: { i2cAddresses: [83, 29] } })]);
    expect(motion.capability_definitions.map((item: { name: string; trigger: { kind: string } }) => [item.name, item.trigger.kind])).toEqual([
      ["i2c.event.knocked", "event"], ["i2c.event.tipped", "event"], ["i2c.event.lifted", "event"], ["i2c.event.carried", "event"]]);
    expect(voice.connections).toEqual([expect.objectContaining({ via: "audio", match: { soundCard: "seeed2micvoicec" } })]);
    const byName = Object.fromEntries(voice.capability_definitions.map((item: { name: string }) => [item.name, item]));
    expect(byName[SPEAK]).toMatchObject({ kind: "physical_action", action: { do: "speak", mate: false, returns: "nothing" } });
    expect(byName[HEARD]).toMatchObject({ kind: "read", sensitive: true, heard: true, trigger: { kind: "event" } });
    expect(byName["respeaker.button.press"]).toMatchObject({ kind: "read" });
    expect(byName["respeaker.button.press"]).not.toHaveProperty("trigger");
    expect(byName[LIGHTS]).toMatchObject({ kind: "physical_action", action: { do: "show-light", mate: false } });
    // Nothing in either entry is a secret or one World's: no address, login, token or household word.
    expect(JSON.stringify(models.rows)).not.toMatch(/password|token|secret|cottage|moulder/iu);

    // The owner's own setup path makes the parts' rows, the listen capability Off and the rest On.
    const providerId = await runner.run(asOwner("tenant_admin"), (repositories) => repositories.worldSetup.addDevice(seed.environment, {
      alias: `${NAME} set up`, model: "irobot-roomba-960", parts: ["raspberry-pi-zero-w", "respeaker-2mics-hat-v2", "adxl345"],
    }));
    try {
      const rows = await pool.query<{ name: string; owner_enabled: boolean }>(
        "SELECT name, owner_enabled FROM app.provider_capability WHERE provider_id = $1 AND (name LIKE 'respeaker.%' OR name LIKE 'i2c.event.%') ORDER BY name", [providerId]);
      expect(rows.rows).toEqual([
        { name: "i2c.event.carried", owner_enabled: true }, { name: "i2c.event.knocked", owner_enabled: true },
        { name: "i2c.event.lifted", owner_enabled: true }, { name: "i2c.event.tipped", owner_enabled: true },
        { name: "respeaker.button.press", owner_enabled: true }, { name: LIGHTS, owner_enabled: true },
        { name: HEARD, owner_enabled: false }, { name: SPEAK, owner_enabled: true },
      ]);
      // Still one device: the parts are on it, not beside it.
      const devices = await pool.query("SELECT count(*)::int AS n FROM app.provider WHERE display_alias = $1", [`${NAME} set up`]);
      expect(devices.rows[0].n).toBe(1);
    } finally {
      await cleanupDevice(pool, providerId);
    }
  });

  it("refuses an action entry whose `mate` is not true or false", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const entry = (mate: unknown) => JSON.stringify([{ name: "test.action.mate", kind: "physical_action", summary: "A test.",
        action: { label: "a thing", do: "do-it", returns: "nothing", mate } }]);
      for (const bad of ["yes", 1, null, {}]) {
        await client.query("SAVEPOINT entry");
        const error = await client.query(`INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions)
                                          VALUES ('Test', $1, 'Test', 'test', $2::jsonb)`, [`mate ${JSON.stringify(bad)}`, entry(bad)]).catch((caught: unknown) => caught);
        expect(error, JSON.stringify(bad)).toMatchObject({ code: "23514", message: expect.stringContaining("must be true or false") });
        await client.query("ROLLBACK TO SAVEPOINT entry");
      }
      for (const good of [true, false]) {
        await client.query(`INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions)
                            VALUES ('Test', $1, 'Test', 'test', $2::jsonb)`, [`mate ${good}`, entry(good)]);
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("queues a Mate's line already approved, for ten minutes, and only when its speaker works and is In use", async () => {
    const queued = await queue();
    expect(await action(queued)).toMatchObject({
      approval_status: "approved", command_status: "not_claimed", finished_at: null, mate_id: ids.mate, requested_by: "mate",
      command: { action: "speak", bytes: 32_000 }, lasts: { minutes: 10 },
    });
    await clearActions();

    await setStatus(ids.robot, SPEAK, "unavailable");
    await expect(queue()).rejects.toMatchObject({ code: "invalid_input", message: "Its speaker is not working." });
    await setStatus(ids.robot, SPEAK, "available");
    await setUse(ids.robot, SPEAK, "not_using");
    await expect(queue()).rejects.toMatchObject({ code: "invalid_input", message: "Speaking is switched off." });
    await setUse(ids.robot, SPEAK, "in_use");
    // A Mate with no speaker is never spoken for, and only the character agent queues a line.
    await expect(queue(ids.plainMate)).rejects.toMatchObject({ code: "invalid_input", message: "Its body has no speaker." });
    await expect(runner.run(asOwner("action_approval"), (repositories) => repositories.voice.queueSpeech({
      environmentId: seed.environment, mateId: ids.mate, audioId: randomUUID(), bytes: 10, lineId,
    }))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(queue(ids.mate, 0)).rejects.toMatchObject({ code: "invalid_input" });
    await pool.query("UPDATE app.provider SET paused_at = now() WHERE id = $1", [ids.robot]);
    await expect(queue()).rejects.toMatchObject({ code: "invalid_input" });
    await pool.query("UPDATE app.provider SET paused_at = NULL WHERE id = $1", [ids.robot]);
    expect(Number((await pool.query("SELECT count(*) FROM app.action_record WHERE provider_id = $1", [ids.robot])).rows[0].count)).toBe(0);
  });

  it("never counts a waiting line as the device's one open action, and still allows only one run", async () => {
    const line = await queue();
    const second = await queue();
    // A run is proposed while two lines wait, and a line queues while the run waits.
    const run = await propose(RUN, { seconds: 30 });
    const third = await queue();
    await expect(propose(RUN, { seconds: 30 })).rejects.toMatchObject({ code: "busy" });
    // Going home does not replace a waiting line, and the run's ordinary rules are unchanged.
    for (const id of [line, second, third]) expect((await action(id)).finished_at).toBeNull();
    expect((await action(run)).approval_status).toBe("pending");
    // The latest action of the device is the run, never a line.
    const latest = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment));
    expect(latest.find((item) => item.providerId === ids.robot)?.id).toBe(run);
    await clearActions();

    // The owner's Try it neither replaces a waiting line nor waits for one.
    const waiting = await queue();
    const tried = await tryIt(RUN, { seconds: 20 });
    expect((await action(waiting)).finished_at).toBeNull();
    expect((await action(tried)).approval_status).toBe("approved");
    await expect(tryIt(RUN, { seconds: 20 })).resolves.toBeTypeOf("string");
    await clearActions();
  });

  it("property: whatever lines wait or run, at most one other action is open, and a line never changes whether one can be proposed", async () => {
    type Step = "line" | "propose" | "claim" | "finish";
    await fc.assert(fc.asyncProperty(fc.array(fc.constantFrom<Step>("line", "propose", "claim", "finish"), { minLength: 1, maxLength: 12 }), async (steps) => {
      await clearActions();
      for (const step of steps) {
        if (step === "line") {
          // Whether a run can be proposed is the same with or without the line.
          const before = await openOthers();
          await queue();
          expect(await openOthers()).toBe(before);
        } else if (step === "propose") {
          const open = await openOthers();
          const proposed = await propose(RUN, { seconds: 20 }).then(() => true, (error: { code?: string }) => {
            expect(error.code).toBe("busy");
            return false;
          });
          // A run is refused exactly when another non-speak action is open.
          expect(proposed).toBe(open === 0);
        } else if (step === "claim") {
          await pool.query("UPDATE app.action_record SET approval_status = 'approved' WHERE provider_id = $1 AND approval_status = 'pending'", [ids.robot]);
          await claim();
        } else {
          await pool.query("UPDATE app.action_record SET finished_at = now(), command_status = 'sent' WHERE provider_id = $1 AND command_status = 'claimed'", [ids.robot]);
        }
        expect(await openOthers()).toBeLessThanOrEqual(1);
      }
    }), { numRuns: 25 });
    await clearActions();
  });

  it("keeps the speaker and the lights from a Mate, offers the lights to Try it, and refuses a speak try", async () => {
    await expect(propose(SPEAK)).rejects.toMatchObject({ code: "invalid_input", message: "That action is not one a Mate asks for." });
    await expect(propose(LIGHTS, { colour: "speaking" })).rejects.toMatchObject({ code: "invalid_input", message: "That action is not one a Mate asks for." });
    await expect(tryIt(SPEAK)).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("only when its Mate says it") });
    const lights = await tryIt(LIGHTS, { colour: "speaking" });
    expect((await action(lights)).command).toEqual({ action: "show-light", colour: "speaking" });
    await clearActions();
  });

  it("cancels waiting lines when speaking is switched off, and leaves one the board already took", async () => {
    const taken = await queue();
    expect(await claim()).toMatchObject({ actionId: taken, command: { action: "speak" } });
    const waiting = await queue();
    await setUse(ids.robot, SPEAK, "not_using");
    expect(await action(waiting)).toMatchObject({ approval_status: "expired", blocked_reason: "the owner stopped using it" });
    expect(await action(taken)).toMatchObject({ command_status: "claimed", finished_at: null });
    await setUse(ids.robot, SPEAK, "in_use");
    // The same through the older capability switch.
    const another = await queue();
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.setSwitch(seed.environment, ids.robot, SPEAK, false));
    expect(await action(another)).toMatchObject({ approval_status: "expired", blocked_reason: "the owner switched it off" });
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.setSwitch(seed.environment, ids.robot, SPEAK, true));
    await clearActions();
  });

  it("gives the board its audio only for a line it has taken and not finished", async () => {
    const queued = await queue();
    const audio = (await action(queued)).command.audio as string;
    const fetch = (id: string) => runner.run(asBoard(board, "action_claim"), (repositories) => repositories.voice.claimedSpeech(id));
    expect(await fetch(queued)).toBeNull(); // not taken yet
    const claimed = await claim();
    expect(await fetch(queued)).toBe(audio);
    // Not for anyone but the board.
    await expect(runner.run(asAgent, (repositories) => repositories.voice.claimedSpeech(queued))).resolves.toBeNull();
    const state = await runner.run(asAgent, (repositories) => repositories.voice.speechState(seed.environment, queued));
    expect(state).toEqual({ audioId: audio, done: false });
    await runner.run(asBoard(board, "action_result"), (repositories) =>
      repositories.deviceActions.finish(queued, claimed!.claimId, { sent: "sent", outcome: "successful", response: { summary: "Played the line." } }));
    expect(await fetch(queued)).toBeNull();
    expect(await runner.run(asAgent, (repositories) => repositories.voice.speechState(seed.environment, queued))).toEqual({ audioId: audio, done: true });
    // A line nobody took is done once it has expired.
    const lapsed = await queue();
    await pool.query("UPDATE app.action_record SET expires_at = now() - interval '1 second' WHERE id = $1", [lapsed]);
    expect((await runner.run(asAgent, (repositories) => repositories.voice.speechState(seed.environment, lapsed)))?.done).toBe(true);
    await clearActions();
  });

  it("never serves a line more than ten minutes after it was queued, however late the board took it", async () => {
    const queued = await queue();
    await claim();
    const fetch = () => runner.run(asBoard(board, "action_claim"), (repositories) => repositories.voice.claimedSpeech(queued));
    expect(await fetch()).not.toBeNull();
    await pool.query("UPDATE app.action_record SET created_at = now() - interval '11 minutes' WHERE id = $1", [queued]);
    expect(await fetch()).toBeNull();
    await clearActions();
  });

  it("queues a line once: a retried job for the same line is refused", async () => {
    const line = randomUUID();
    await queue(ids.mate, 32_000, line);
    await expect(queue(ids.mate, 32_000, line)).rejects.toMatchObject({ code: "invalid_input", message: "That line is already queued to be said aloud." });
    // The index holds it even past the function's own check.
    await expect(pool.query(`INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, purpose, parameters,
        stopping_condition, intended_result, approval_status, command)
      SELECT organization_id, environment_id, provider_id, capability_id, purpose, parameters, stopping_condition, intended_result, 'rejected', command
      FROM app.action_record WHERE parameters->>'line' = $1`, [line])).rejects.toMatchObject({ code: "23505" });
    expect(Number((await pool.query("SELECT count(*) FROM app.action_record WHERE parameters->>'line' = $1", [line])).rows[0].count)).toBe(1);
    await clearActions();
  });

  it("lets only the owner set a device's voice settings, and only to allowed values", async () => {
    await setSettings({ quietFrom: "22:30", quietTo: "07:00", listening: "always", keepAudio: true });
    expect((await pool.query("SELECT voice_settings FROM app.installed_device WHERE provider_id = $1", [ids.robot])).rows[0].voice_settings)
      .toEqual({ quietFrom: "22:30", quietTo: "07:00", listening: "always", keepAudio: true });
    const read = await runner.run(asBoard(board, "controller_report"), (repositories) => repositories.voice.boardSettings());
    expect(read).toEqual({
      speak: { present: true, enabled: true, working: true }, listen: { present: true, enabled: false, capability: HEARD },
      listening: "always", keepAudio: true, quietFrom: "22:30", quietTo: "07:00", quietNow: expect.any(Boolean), embodied: true,
      mateName: `${NAME} ${ids.mate.slice(-2)}`,
    });
    await setSettings({});

    await expect(setSettings({ listening: "button" }, asOwner("action_approval", seed.environment, ids.operator, "operator"))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(setSettings({ listening: "button" }, asOwner("tenant_read"))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(setSettings({ listening: "button" }, asOwner("action_approval"), ids.foreign)).rejects.toMatchObject({ code: "not_allowed" });
    await expect(setSettings({ listening: "button" }, asOwner("action_approval", ids.otherWorld), ids.robot)).rejects.toMatchObject({ code: "not_allowed" });
    for (const bad of [{ volume: 3 }, { quietFrom: "22:00" }, { quietFrom: "25:00", quietTo: "07:00" }, { quietFrom: "7am", quietTo: "08:00" },
      { quietFrom: "07:00", quietTo: "07:00" }, { listening: "sometimes" }, { keepAudio: "yes" }, []]) {
      await expect(setSettings(bad), JSON.stringify(bad)).rejects.toMatchObject({ code: "invalid_input" });
    }
    // The column refuses the same, whoever writes it.
    await expect(pool.query("UPDATE app.installed_device SET voice_settings = '{\"listening\":\"loud\"}' WHERE provider_id = $1", [ids.robot]))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("reads the listen switch for the board as the owner sets it, and nothing for a device without the parts", async () => {
    const read = () => runner.run(asBoard(board, "controller_report"), (repositories) => repositories.voice.boardSettings());
    expect((await read()).listen.enabled).toBe(false);
    await setUse(ids.robot, HEARD, "in_use");
    expect((await read()).listen.enabled).toBe(true);
    await pool.query("UPDATE app.provider SET paused_at = now() WHERE id = $1", [ids.robot]);
    expect((await read()).listen.enabled).toBe(false);
    await pool.query("UPDATE app.provider SET paused_at = NULL WHERE id = $1", [ids.robot]);
    await setUse(ids.robot, HEARD, "not_using");
    // Quiet hours are read in the World's time zone: nearly all day is quiet now, whichever minute this runs in.
    expect((await read()).quietNow).toBe(false);
    await setSettings({ quietFrom: "00:00", quietTo: "23:59" });
    const first = (await read()).quietNow;
    await setSettings({ quietFrom: "23:59", quietTo: "23:58" });
    expect(first || (await read()).quietNow).toBe(true);
    await setSettings({});
    // Not for anyone but a board.
    await expect(runner.run(asOwner("tenant_read"), (repositories) => repositories.voice.boardSettings())).rejects.toMatchObject({ code: "not_allowed" });
  });

  it("allows an audio recording as media, and lists the speak work kind", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO app.media_object (organization_id, environment_id, object_key, media_kind, mime_type, status)
                          VALUES ($1, $2, $3, 'audio', 'audio/L16', 'available')`, [seed.organization, seed.environment, `voice-test/${randomUUID()}.pcm`]);
      await client.query(`INSERT INTO app.pending_work (organization_id, environment_id, kind, payload) VALUES ($1, $2, 'speak', '{}'::jsonb)`,
        [seed.organization, seed.environment]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("changes no row-level security policy and adds no grant on a table", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
    expect(sql).not.toMatch(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO/i);
  });

  it("restores each replaced function, the index and the checks exactly in its Down Migration", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const latest = (file: string, signature: string, from = 0) => {
      const text = migrations(file);
      const start = text.indexOf(signature, from);
      expect(start, signature).toBeGreaterThanOrEqual(0);
      return text.slice(start, start + text.slice(start).indexOf("\n$$;") + 4);
    };
    // Each latest form is its migration's Up form, which comes before that migration's Down section.
    const steer = migrations("1762100000072_steer_gateway_cameras.sql");
    expect(steer.indexOf("CREATE OR REPLACE FUNCTION catalog.check_action_entries()")).toBeLessThan(steer.indexOf("-- Down Migration"));
    expect(down).toContain(latest("1762100000072_steer_gateway_cameras.sql", "CREATE OR REPLACE FUNCTION catalog.check_action_entries()"));
    expect(down).toContain(latest("1762100000068_tapo_local_gateway.sql", "CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()"));
    expect(down).toContain(latest("1762100000057_tuya_cloud_gateway.sql", "CREATE OR REPLACE FUNCTION app.try_device_action("));
    expect(down).toContain(latest("1762100000057_tuya_cloud_gateway.sql", "CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,\n                                          requested jsonb, reason text, message_id uuid, asked_in uuid,\n                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text,\n                                          grounds jsonb, intended text, end_loop boolean)"));

    const definitions = async (client: PoolClient) => (await client.query(`
      SELECT p.oid::regprocedure::text AS name, p.prosrc FROM pg_proc AS p
      WHERE p.oid IN ('catalog.check_action_entries()'::regprocedure, 'catalog.check_gateway_ways()'::regprocedure,
                      'app.try_device_action(uuid, uuid, text, jsonb)'::regprocedure, 'app.agent_read_events(bigint, integer)'::regprocedure,
                      'app.agent_read_health(integer)'::regprocedure,
                      'app.propose_device_action(uuid, uuid, text, jsonb, text, uuid, uuid, uuid, uuid, text, text, jsonb, text, boolean)'::regprocedure)
      ORDER BY 1`)).rows;
    const shape = async (client: PoolClient) => (await client.query(`
      SELECT pg_get_indexdef('app.action_record_one_open_per_device_idx'::regclass) AS index,
             (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'pending_work_kind_check') AS kinds,
             (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'media_object_media_kind_check') AS media,
             (SELECT pg_get_constraintdef(oid) FROM pg_constraint WHERE conname = 'media_object_mime_type_check') AS mime`)).rows[0];

    await clearActions();
    await cleanupDevice(pool, ids.robot);
    await cleanupDevice(pool, ids.foreign);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const before = await definitions(client);
      // Jobs of kinds newer migrations added, which other test files leave behind, go first: this Down's check refuses them.
      await clearKindsTheDownDoesNotKnow(client, down);
      await client.query(down);
      const after = await definitions(client);
      // The bodies after Down are those of the migrations each came from.
      const body = (text: string) => text.slice(text.indexOf("AS $$") + 5, text.lastIndexOf("$$;")).trim();
      const original = {
        "app.propose_device_action": latest("1762100000057_tuya_cloud_gateway.sql", "CREATE OR REPLACE FUNCTION app.propose_device_action(target_environment_id uuid, proposing_mate_id uuid, capability_name text,\n                                          requested jsonb, reason text, message_id uuid, asked_in uuid,\n                                          proposal_id uuid, bounds_id uuid, approved_json text, approved_sha text,"),
        "app.try_device_action": latest("1762100000057_tuya_cloud_gateway.sql", "CREATE OR REPLACE FUNCTION app.try_device_action("),
        "catalog.check_action_entries": latest("1762100000072_steer_gateway_cameras.sql", "CREATE OR REPLACE FUNCTION catalog.check_action_entries()"),
        "catalog.check_gateway_ways": latest("1762100000068_tapo_local_gateway.sql", "CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()"),
        "app.agent_read_events": latest("1762100000039_agent_read_tools.sql", "CREATE FUNCTION app.agent_read_events("),
        "app.agent_read_health": latest("1762100000039_agent_read_tools.sql", "CREATE FUNCTION app.agent_read_health("),
      };
      for (const row of after) {
        const key = Object.keys(original).find((name) => row.name.startsWith(name))! as keyof typeof original;
        expect(row.prosrc.trim(), row.name).toBe(body(original[key]));
        expect(before.find((other) => other.name === row.name)!.prosrc, row.name).not.toBe(row.prosrc);
      }
      const restored = await shape(client);
      expect(restored.index).toContain("<> 'dock'::text))");
      expect(restored.index).not.toContain("speak");
      expect(restored.kinds).not.toContain("speak");
      expect(restored.media).not.toContain("audio");
      expect(restored.mime).not.toContain("audio");
      for (const gone of ["app.queue_speech(uuid, uuid, uuid, integer, uuid)", "app.set_voice_settings(uuid, uuid, jsonb)",
        "app.board_voice_settings()", "app.claimed_speech(uuid)", "app.voice_capability(uuid, text)"]) {
        expect((await client.query("SELECT to_regprocedure($1) AS gone", [gone])).rows[0].gone, gone).toBeNull();
      }
      const column = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'installed_device' AND column_name = 'voice_settings'");
      expect(column.rowCount).toBe(0);
      expect((await client.query("SELECT count(*)::int AS n FROM catalog.device_model WHERE slug IN ('respeaker-2mics-hat-v2', 'adxl345')")).rows[0].n).toBe(0);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});

async function cleanupDevice(pool: Pool, providerId: string): Promise<void> {
  await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = $1", [providerId]);
  const principals = await pool.query<{ service_principal_id: string }>("SELECT service_principal_id FROM app.controller WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.controller WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = $1", [providerId]);
  const principalIds = [principals.rows.map((row) => row.service_principal_id)];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [providerId]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [providerId]);
}

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = ANY($1)", [[ids.mate, ids.plainMate]]);
  for (const device of [ids.robot, ids.plain, ids.foreign]) await cleanupDevice(pool, device);
  const leftovers = await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE $1", [`${NAME}%`]);
  for (const row of leftovers.rows) await cleanupDevice(pool, row.id);
  await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [[ids.mate, ids.plainMate]]);
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
}
