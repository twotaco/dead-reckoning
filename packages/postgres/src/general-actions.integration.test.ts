import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { clearKindsTheDownDoesNotKnow } from "./older-down.testing.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000059_general_actions.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  robot: "7d000000-0000-4000-8000-000000000001",
  other: "7d000000-0000-4000-8000-000000000002",
  withCamera: "7d000000-0000-4000-8000-000000000003",
  plain: "7d000000-0000-4000-8000-000000000004",
  mate: "7d000000-0000-4000-8000-000000000005",
  otherWorld: "7d000000-0000-4000-8000-0000000000e1",
  foreignAction: "7d000000-0000-4000-8000-0000000000a1",
});
const RUN = "local.action.bounded-start-stop";
const FIND = "local.action.find";
const DOCK = "local.action.dock";
const PICTURE = "pi.camera.take-picture";
const NAME = "General actions test";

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

describeDatabase("PostgreSQL: general actions (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const boards = new Map<string, string>();
  let messageId: string;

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

  async function addObservation(providerId: string, key: string): Promise<string> {
    const row = await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
                                   source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'general-actions-test', 'unavailable', 'pi.camera.frame-observation',
              '{"summary":"A picture taken when asked."}'::jsonb, $4)
      RETURNING id
    `, [seed.organization, seed.environment, providerId, key]);
    return row.rows[0]!.id;
  }

  const propose = (capability: string, settings: Record<string, unknown> = {}) =>
    runner.run(asAgent, (repositories) => repositories.deviceActions.propose(seed.environment, ids.mate, capability, settings, "A test.", messageId));
  const tryIt = (providerId: string, capability: string, settings: Record<string, unknown> = {}) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, providerId, capability, settings));
  const claim = (providerId: string) =>
    runner.run(asBoard(boards.get(providerId)!, "action_claim"), (repositories) => repositories.deviceActions.claimNext());
  const storedCommand = async (actionId: string) =>
    (await pool.query("SELECT command FROM app.action_record WHERE id = $1", [actionId])).rows[0]?.command;
  const actionCount = async () =>
    Number((await pool.query("SELECT count(*) AS n FROM app.action_record WHERE provider_id = ANY($1)", [[ids.robot, ids.other]])).rows[0].n);
  const clearActions = () => pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [[ids.robot, ids.other]]);

  /** Run SQL as the runtime role with a verified context, in one transaction. */
  async function asRuntime<T>(context: { type: "background_agent" | "interactive_user"; operation: string; environments?: string[] },
                              run: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query("SELECT set_config('app.principal_id', $1, true)", [context.type === "background_agent" ? seed.agent : seed.owner]);
      await client.query("SELECT set_config('app.principal_type', $1, true)", [context.type]);
      await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
      await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify(context.environments ?? [seed.environment])]);
      await client.query("SELECT set_config('app.operation', $1, true)", [context.operation]);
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
  const link = (actionId: string, observationId: string, context: { type: "background_agent" | "interactive_user"; operation: string; environments?: string[] } =
    { type: "background_agent", operation: "character_write" }) =>
    asRuntime(context, (client) => client.query("SELECT app.record_action_result($1, $2)", [actionId, observationId]));
  const linked = async (actionId: string) =>
    (await pool.query("SELECT result_observation_id FROM app.action_record WHERE id = $1", [actionId])).rows[0]?.result_observation_id as string | null;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await addDevice(ids.robot, "robot", "irobot-roomba-960", [RUN, FIND, DOCK]);
    await addDevice(ids.other, "other robot", "irobot-roomba-960", [RUN]);
    boards.set(ids.robot, await pairBoard(ids.robot));
    boards.set(ids.other, await pairBoard(ids.other));
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'General actions Mate', '{}'::jsonb, '{}'::jsonb)
    `, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.robot]);
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "General actions Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "A test.", observationIds: [], mediaIds: [],
    }));
    messageId = message.id;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("stores the same commands for the Roomba's run, dock and find as before the migration", async () => {
    const run = await propose(RUN, { seconds: 45 });
    expect(await storedCommand(run)).toEqual({ action: "bounded-run", seconds: 45 });
    await clearActions();
    const find = await propose(FIND);
    expect(await storedCommand(find)).toEqual({ action: "find" });
    await clearActions();
    const dock = await propose(DOCK);
    expect(await storedCommand(dock)).toEqual({ action: "dock" });
    await clearActions();
    // The owner's Try it stores the same thing, and the board claims it as it always did.
    const tried = await tryIt(ids.other, RUN, { seconds: 30 });
    expect(await claim(ids.other)).toMatchObject({ actionId: tried, command: { action: "bounded-run", seconds: 30 } });
    await clearActions();
  });

  it("hands the Channel each action's entry, and names an action by its label with its settings filled in", async () => {
    const crew = await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment));
    const body = crew.find((mate) => mate.id === ids.mate)?.body;
    const capability = (name: string) => body?.capabilities.find((item) => item.name === name);
    expect(capability(RUN)?.action).toMatchObject({ label: "a {seconds}-second run, then back to the dock", do: "bounded-run", returns: "path", within: 240 });
    expect(capability(FIND)?.action).toMatchObject({ label: "playing its sound", returns: "nothing" });
    const action = await propose(RUN, { seconds: 30 });
    const latest = (await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.latest(seed.environment)))
      .find((item) => item.id === action);
    expect(latest?.label).toBe("a 30-second run, then back to the dock");
    const proposals = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.proposals(seed.environment));
    expect(proposals.find((item) => item.id === action)?.label).toBe("a 30-second run, then back to the dock");
    await clearActions();
  });

  it("takes a missing setting's default, from nothing at all or from null", async () => {
    for (const settings of [{}, { seconds: null }]) {
      const action = await propose(RUN, settings);
      expect(await storedCommand(action)).toEqual({ action: "bounded-run", seconds: 45 });
      await clearActions();
    }
  });

  it("refuses a setting out of range, of the wrong type, or unknown, in a proposal and in Try it, and stores nothing", async () => {
    const before = await actionCount();
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ seconds: 500 }, /Seconds must be a number from 10 to 120 \(it was 500\)/],
      [{ seconds: 5 }, /Seconds must be a number from 10 to 120 \(it was 5\)/],
      [{ seconds: "45" }, /Seconds must be a number from 10 to 120 \(it was 45\)/],
      [{ seconds: true }, /Seconds must be a number from 10 to 120/],
      [{ seconds: [45] }, /Seconds must be a number from 10 to 120/],
      [{ speed: 3 }, /This action has no setting called speed/],
      [{ seconds: 45, action: "dock" }, /This action has no setting called action/],
    ];
    for (const [settings, sentence] of cases) {
      await expect(propose(RUN, settings), JSON.stringify(settings)).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(sentence) });
      await expect(tryIt(ids.other, RUN, settings), JSON.stringify(settings)).rejects.toMatchObject({ code: "invalid_input", message: expect.stringMatching(sentence) });
    }
    // A setting the action does not take, given to an action with none.
    await expect(propose(DOCK, { seconds: 10 })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("no setting called seconds") });
    expect(await actionCount()).toBe(before);
    // The edges of the range are allowed.
    for (const seconds of [10, 120]) {
      expect(await storedCommand(await propose(RUN, { seconds }))).toEqual({ action: "bounded-run", seconds });
      await clearActions();
    }
  });

  it("checks a choice setting against its choices, and never lets a setting replace the verb", async () => {
    const entry = (settings: unknown) => JSON.stringify({ label: "x", do: "sweep", settings, returns: "nothing" });
    const call = async (settings: unknown, requested: unknown) =>
      (await pool.query("SELECT app.action_command($1::jsonb, $2::jsonb) AS command", [entry(settings), JSON.stringify(requested)])).rows[0].command;
    const mode = { mode: { type: "choice", choices: ["fast", "slow"], default: "slow" } };
    expect(await call(mode, {})).toEqual({ action: "sweep", mode: "slow" });
    expect(await call(mode, { mode: "fast" })).toEqual({ action: "sweep", mode: "fast" });
    await expect(call(mode, { mode: "medium" })).rejects.toMatchObject({ code: "22023", message: "mode isn't one of: fast, slow" });
    await expect(call(mode, { mode: 3 })).rejects.toMatchObject({ code: "22023" });
    await expect(call({}, "nope")).rejects.toMatchObject({ code: "22023" });
  });

  it("refuses a malformed entry in the registry, and accepts a definition with none", async () => {
    const good = { label: "a thing", does: "Does it.", do: "do-it", settings: { n: { type: "number", min: 1, max: 5, default: 2 } }, returns: "reading", within: 20 };
    const definition = (action: unknown, kind = "physical_action") =>
      JSON.stringify([{ name: "test.action.entry", kind, summary: "A test.", ...(action === undefined ? {} : { action }) }]);
    const client = await pool.connect();
    const tryDefinition = async (json: string) => {
      await client.query("SAVEPOINT attempt");
      try {
        await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb WHERE slug = 'smart-light-switch'", [json]);
        return null;
      } catch (error) {
        return error as { code: string; message: string };
      } finally {
        await client.query("ROLLBACK TO SAVEPOINT attempt");
      }
    };
    try {
      await client.query("BEGIN");
      expect(await tryDefinition(definition(undefined))).toBeNull();
      expect(await tryDefinition(definition(good))).toBeNull();
      expect(await tryDefinition(definition({ ...good, settings: { n: { type: "choice", choices: ["a", "b"], default: "b" } } }))).toBeNull();
      expect(await tryDefinition(definition({ label: "nothing back", do: "stop", returns: "nothing" }))).toBeNull();
      const bad: [string, unknown, RegExp, string?][] = [
        ["no label", { ...good, label: undefined }, /needs a label/],
        ["an empty label", { ...good, label: " " }, /needs a label/],
        ["a verb that is not a short lowercase name", { ...good, do: "Do It" }, /short lowercase name/],
        ["no verb", { ...good, do: undefined }, /short lowercase name/],
        ["a setting with no type", { ...good, settings: { n: { min: 1, max: 5, default: 2 } } }, /needs a type/],
        ["a default above the range", { ...good, settings: { n: { type: "number", min: 1, max: 5, default: 6 } } }, /outside its range/],
        ["a smallest value above the largest", { ...good, settings: { n: { type: "number", min: 9, max: 5, default: 6 } } }, /above its largest/],
        ["a number setting with no range", { ...good, settings: { n: { type: "number", default: 2 } } }, /needs a min, a max and a default/],
        ["a choice default that is not a choice", { ...good, settings: { n: { type: "choice", choices: ["a"], default: "b" } } }, /not one of its choices/],
        ["choices that are not a list", { ...good, settings: { n: { type: "choice", choices: "a", default: "a" } } }, /short text choices/],
        ["a setting named action", { ...good, settings: { action: { type: "number", min: 1, max: 5, default: 2 } } }, /not allowed/],
        ["a label naming a setting it does not have", { ...good, label: "{missing} things" }, /uses \{missing\}/],
        ["a returns value that is not one of the four", { ...good, returns: "sometimes" }, /picture, reading, path or nothing/],
        ["a picture with no time", { ...good, returns: "picture", within: undefined }, /needs the time it takes/],
        ["a time of nothing at all", { ...good, within: 0 }, /from 1 to 3600/],
        ["settings that are not an object", { ...good, settings: [] }, /must be an object/],
      ];
      for (const [what, action, sentence] of bad) {
        const error = await tryDefinition(definition(action));
        expect(error, what).not.toBeNull();
        expect(error, what).toMatchObject({ code: "23514", message: expect.stringMatching(sentence) });
      }
      const notAction = await tryDefinition(definition(good, "read"));
      expect(notAction).toMatchObject({ code: "23514", message: expect.stringContaining("not a physical action") });
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("gives a device that already has the camera as a part the take-a-picture action, untested, and nothing to one that has not", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const backfill = sql.slice(sql.indexOf("-- backfill: begin"), sql.indexOf("-- backfill: end"));
    expect(backfill).toContain(PICTURE);
    const definitions = await pool.query("SELECT capability_definitions FROM catalog.device_model WHERE slug = 'raspberry-pi-camera'");
    expect(definitions.rows[0].capability_definitions).toContainEqual(expect.objectContaining({
      name: PICTURE, kind: "physical_action",
      action: expect.objectContaining({ do: "take-picture", returns: "picture", within: 30 }),
    }));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      for (const [id, alias] of [[ids.withCamera, "robot with a camera"], [ids.plain, "plain robot"]] as const) {
        await client.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                            VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, seed.environment, `${NAME} ${alias}`]);
        await client.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                            VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [id, seed.organization, seed.environment]);
      }
      await client.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                          VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'raspberry-pi-camera'))`, [seed.organization, seed.environment, ids.withCamera]);
      await client.query(backfill);
      await client.query(backfill);
      const rows = await client.query("SELECT provider_id, status, owner_enabled FROM app.provider_capability WHERE name = $1 AND provider_id = ANY($2)", [PICTURE, [ids.withCamera, ids.plain]]);
      expect(rows.rows).toEqual([{ provider_id: ids.withCamera, status: "unverified", owner_enabled: true }]);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  describe("linking a result to its action", () => {
    let action: string;
    let observation: string;

    beforeAll(async () => {
      await clearActions();
      action = await tryIt(ids.robot, RUN, { seconds: 20 });
      observation = await addObservation(ids.robot, "general-actions-answer");
    });

    it("refuses an action nobody has picked up yet, then links the right Observation once it is claimed", async () => {
      await expect(link(action, observation)).rejects.toMatchObject({ code: "P0002" });
      expect(await linked(action)).toBeNull();
      const claimed = await claim(ids.robot);
      expect(claimed?.actionId).toBe(action);
      await link(action, observation);
      expect(await linked(action)).toBe(observation);
    });

    it("links an action once: a second link, even to another Observation, changes nothing", async () => {
      const later = await addObservation(ids.robot, "general-actions-later");
      await link(action, later);
      await link(action, observation);
      expect(await linked(action)).toBe(observation);
    });

    it("refuses another device's Observation, an unknown action, another World's action, and anyone but the character agent", async () => {
      const foreign = await addObservation(ids.other, "general-actions-foreign");
      const second = await tryIt(ids.other, RUN, { seconds: 20 });
      await claim(ids.other);
      await expect(link(second, foreign)).resolves.toBeDefined();
      await expect(link(second, observation)).rejects.toMatchObject({ code: "P0002" });
      expect(await linked(second)).toBe(foreign);
      await expect(link("7d000000-0000-4000-8000-0000000000ff", observation)).rejects.toMatchObject({ code: "P0002" });
      // An action in another World: a context for the first World cannot see it.
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [ids.foreignAction, seed.organization, ids.otherWorld, `${NAME} other world robot`]);
      const result = await pool.query(`
        INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
        VALUES ($1, $2, $3, $4, 'physical_action') RETURNING id`, [seed.organization, ids.otherWorld, ids.foreignAction, RUN]);
      const abroad = await pool.query(`
        INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, requested_by, purpose, parameters,
                                       stopping_condition, intended_result, approval_status, approval, command, expires_at, command_status)
        VALUES ($1, $2, $3, $4, 'owner', 'test', '{}', '{}', '{}', 'approved', '{}', '{"action":"find"}', now() + interval '10 minutes', 'sent')
        RETURNING id`, [seed.organization, ids.otherWorld, ids.foreignAction, result.rows[0].id]);
      await expect(link(abroad.rows[0].id, observation)).rejects.toMatchObject({ code: "P0002" });
      await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [ids.foreignAction]);
      // Not the character agent, or not for character writes.
      await expect(link(action, observation, { type: "interactive_user", operation: "action_approval" })).rejects.toMatchObject({ code: "42501" });
      await expect(link(action, observation, { type: "background_agent", operation: "tenant_read" })).rejects.toMatchObject({ code: "42501" });
    });
  });

  it("queues one action_outcome job when the board finishes an action, and gives the worker what it needs to report it", async () => {
    await clearActions();
    const action = await tryIt(ids.robot, FIND);
    const claimed = await claim(ids.robot);
    expect(claimed?.actionId).toBe(action);
    const finish = () => runner.run(asBoard(boards.get(ids.robot)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(action, claimed!.claimId, { sent: "sent", outcome: "successful", response: { summary: "Played its sound." } }));
    await finish();
    await expect(finish()).rejects.toMatchObject({ code: "not_found" });
    const jobs = await pool.query("SELECT kind, payload, dedupe_key FROM app.pending_work WHERE dedupe_key = $1", [`outcome:${action}`]);
    expect(jobs.rows).toEqual([{ kind: "action_outcome", payload: { actionId: action }, dedupe_key: `outcome:${action}` }]);
    const out = await runner.run(asAgent, (repositories) => repositories.deviceActions.outcomeOf(seed.environment, action));
    expect(out).toMatchObject({
      mateId: null, movement: false, lineExists: false, resultObservationId: null, deviceAlias: `${NAME} robot`,
      // The board's "successful" is ignored: nothing the robot senses shows a sound (Classify outcomes, Requirement 1.4).
      action: { label: "playing its sound", commandStatus: "sent", outcome: "inconclusive" }, entry: { returns: "nothing" },
    });
    // Once its line is in the Channel, the worker is told so.
    await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "card", senderLabel: "robot", addresseeMateIds: [], wakeReason: "trigger",
      body: "Playing its sound: Played its sound.", observationIds: [], mediaIds: [], request: { outcomeOf: action },
    }));
    expect((await runner.run(asAgent, (repositories) => repositories.deviceActions.outcomeOf(seed.environment, action)))?.lineExists).toBe(true);
    expect(await runner.run(asAgent, (repositories) => repositories.deviceActions.outcomeOf(seed.environment, "7d000000-0000-4000-8000-0000000000fe"))).toBeNull();
    await pool.query("DELETE FROM app.pending_work WHERE dedupe_key = $1", [`outcome:${action}`]);
    await clearActions();
  });

  it("marks the camera's take-a-picture action Available when the owner tries it and its picture settles the outcome", async () => {
    await clearActions();
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                      VALUES ($1, $2, $3, $4, 'physical_action') ON CONFLICT DO NOTHING`, [seed.organization, seed.environment, ids.other, PICTURE]);
    await expect(tryIt(ids.other, PICTURE, { seconds: 5 })).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("no setting called seconds") });
    const action = await tryIt(ids.other, PICTURE);
    const claimed = await claim(ids.other);
    expect(claimed).toMatchObject({ actionId: action, command: { action: "take-picture" } });
    await runner.run(asBoard(boards.get(ids.other)!, "action_result"), (repositories) =>
      repositories.deviceActions.finish(action, claimed!.claimId, { sent: "sent", outcome: "successful", response: { summary: "Took a picture and sent it." } }));
    // The board's word tests nothing (Classify outcomes, Requirement 1.4): the picture has not been seen yet.
    const before = await pool.query("SELECT status FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.other, PICTURE]);
    expect(before.rows[0]?.status).not.toBe("available");
    // Its picture arrives and the outcome is settled from it: that tests it.
    const picture = await addObservation(ids.other, "general-actions-taken-picture");
    await runner.run(asAgent, (repositories) => repositories.deviceActions.settleOutcome(action, {
      outcome: "successful", reason: "Its picture came back after the command.", missing: null,
      cited: [{ id: picture, capability: "pi.camera.frame-observation", value: null, at: new Date().toISOString(), source: "observation", answersAction: true }],
    }));
    const row = await pool.query("SELECT status, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.other, PICTURE]);
    expect(row.rows[0]).toEqual({ status: "available", observed_result: "Its picture came back after the command." });
    await pool.query("DELETE FROM app.pending_work WHERE dedupe_key = $1", [`outcome:${action}`]);
    await clearActions();
  });

  it("shows the picture a result carried, through the repository, once it is linked", async () => {
    await clearActions();
    const action = await tryIt(ids.robot, FIND);
    await claim(ids.robot);
    const picture = await addObservation(ids.robot, "general-actions-picture");
    await pool.query("UPDATE app.observation SET media_ids = $2::jsonb WHERE id = $1", [picture, JSON.stringify(["7d000000-0000-4000-8000-0000000000b1"])]);
    await link(action, picture);
    const out = await runner.run(asAgent, (repositories) => repositories.deviceActions.outcomeOf(seed.environment, action));
    expect(out?.resultObservationId).toBe(picture);
    expect(out?.action.resultMediaIds).toEqual(["7d000000-0000-4000-8000-0000000000b1"]);
    await clearActions();
  });

  it("changes no row-level security policy and adds no grant on a table", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/GRANT\s+(SELECT|INSERT|UPDATE|DELETE|ALL)\b/i);
    expect(sql).not.toMatch(/GRANT\s+\w+\s+ON\s+(TABLE\s+)?(app|catalog)\.\w+\s+TO/i);
  });

  it("restores the replaced function and removes what it added in its Down Migration", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const old = migrations("1762100000057_tuya_cloud_gateway.sql");
    const start = old.indexOf("CREATE OR REPLACE FUNCTION app.bounded_command(");
    const original = old.slice(start, start + old.slice(start).indexOf("\n$$;") + 4);
    expect(down).toContain(original);

    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Jobs of kinds newer migrations added, which other test files leave behind, go first: this Down's check refuses them.
      await clearKindsTheDownDoesNotKnow(client, down);
      await client.query(down);
      // 057's function: the run is shortened, not refused, and the camera has no action.
      const shortened = await client.query("SELECT app.bounded_command($1, '{\"seconds\": 500}'::jsonb) AS command", [RUN]);
      expect(shortened.rows[0].command).toEqual({ action: "bounded-run", seconds: 120 });
      expect((await client.query("SELECT app.bounded_command($1, '{}'::jsonb) AS command", [PICTURE])).rows[0].command).toBeNull();
      const definitions = await client.query("SELECT slug, capability_definitions::text AS text FROM catalog.device_model WHERE slug IN ('irobot-roomba-960', 'raspberry-pi-camera')");
      for (const row of definitions.rows) {
        expect(row.text, row.slug).not.toContain('"action": {');
        expect(row.text, row.slug).not.toContain(PICTURE);
      }
      expect((await client.query("SELECT to_regprocedure('app.action_command(jsonb, jsonb)') AS gone")).rows[0].gone).toBeNull();
      expect((await client.query("SELECT to_regprocedure('app.record_action_result(uuid, uuid)') AS gone")).rows[0].gone).toBeNull();
      expect((await client.query("SELECT to_regprocedure('catalog.check_action_entries()') AS gone")).rows[0].gone).toBeNull();
      const column = await client.query("SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'action_record' AND column_name = 'result_observation_id'");
      expect(column.rowCount).toBe(0);
      const kinds = await client.query("SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'pending_work_kind_check'");
      expect(kinds.rows[0].def).not.toContain("action_outcome");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    // Rolled back: the new behaviour is back.
    await expect(pool.query("SELECT app.bounded_command($1, '{\"seconds\": 500}'::jsonb)", [RUN])).rejects.toMatchObject({ code: "22023" });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.robot, ids.other, ids.withCamera, ids.plain, ids.foreignAction]];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [ids.mate]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]);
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
