import { createHash, randomBytes } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000057_tuya_cloud_gateway.sql", import.meta.url);
const LATER_TRIGGERS_MIGRATION = new URL("../migrations/1762100000097_pass_on_readings_that_changed.sql", import.meta.url);
const migrations = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  otherWorld: "7e000000-0000-4000-8000-0000000000e1",
  lock: "7e000000-0000-4000-8000-000000000001",
  alarm: "7e000000-0000-4000-8000-000000000002",
  spare: "7e000000-0000-4000-8000-000000000003",
  moved: "7e000000-0000-4000-8000-000000000004",
  removed: "7e000000-0000-4000-8000-000000000005",
  foreign: "7e000000-0000-4000-8000-000000000006",
  robot: "7e000000-0000-4000-8000-000000000007",
  legacy: "7e000000-0000-4000-8000-000000000008",
  mate: "7e000000-0000-4000-8000-000000000009",
  operator: "7e000000-0000-4000-8000-00000000000a",
});
const NAME = "Tuya gateway test";
const DOWN_CHECK_DATABASE = "dr_tuya_down_check";
const UNLOCK = "tuya.action.remote-unlock";
const MUTE = "tuya.action.alarm-mute";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, role: "administrator" | "operator" = "administrator", environment = seed.environment): VerifiedPrincipalContext => ({
  principalId: role === "operator" ? ids.operator : seed.owner, principalType: "interactive_user", organizationRole: role,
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

describeDatabase("PostgreSQL: Tuya devices through the Gateway (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateway: { id: string; principalId: string };
  let other: { id: string; principalId: string };
  let board: string;

  async function pairedGateway(name: string, environment = seed.environment) {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(asOwner("tenant_admin", "administrator", environment), (repositories) =>
      repositories.gateways.add(environment, name, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_gateway($1)", [sha(token)]);
    return { id, principalId: resolved.rows[0]!.principal_id };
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

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_controller($1)", [sha(token)]);
    return resolved.rows[0]!.principal_id;
  }

  const tryIt = (providerId: string, capability: string) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, providerId, capability, {}));
  const setSwitch = (providerId: string, capability: string, enabled: boolean, context = asOwner("action_approval")) =>
    runner.run(context, (repositories) => repositories.deviceActions.setSwitch(seed.environment, providerId, capability, enabled));
  const claimAs = (principalId: string, providerId: string) =>
    runner.run(asGateway(principalId, "action_claim", providerId), (repositories) => repositories.deviceActions.claimNext());
  const finishAs = (principalId: string, providerId: string, actionId: string, claimId: string) =>
    runner.run(asGateway(principalId, "action_result", providerId), (repositories) =>
      repositories.deviceActions.finish(actionId, claimId, { sent: "sent", outcome: "successful", response: {
        summary: "Unlocked.",
        // The Gateway's own before-and-after: what makes it successful, not the word (Classify outcomes, Requirement 5.6).
        evidence: { capability: "tuya.event.unlock-app", before: false, value: true, wanted: true, at: new Date().toISOString() },
      } }));
  const status = async (providerId: string, name: string) =>
    (await pool.query("SELECT status, owner_enabled, removed_at FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [providerId, name])).rows[0];

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'tuya-gateway-test-operator')", [ids.operator]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
    await addDevice(ids.lock, "lock", "tuya-door-lock", [[UNLOCK, "physical_action", false]]);
    await addDevice(ids.alarm, "alarm", "tuya-smoke-alarm", [[MUTE, "physical_action"]]);
    await addDevice(ids.spare, "spare", "tuya-smoke-alarm", [[MUTE, "physical_action"]]);
    await addDevice(ids.moved, "moved", "tuya-smoke-alarm", [[MUTE, "physical_action"]]);
    await addDevice(ids.removed, "removed", "tuya-smoke-alarm", [[MUTE, "physical_action"]]);
    await addDevice(ids.foreign, "foreign", "tuya-smoke-alarm", [[MUTE, "physical_action"]], ids.otherWorld);
    await addDevice(ids.robot, "robot", "irobot-roomba-960", [["local.action.bounded-start-stop", "physical_action"]]);
    gateway = await pairedGateway(`${NAME} home`);
    other = await pairedGateway(`${NAME} other`);
    const foreignGateway = await pairedGateway(`${NAME} foreign`, ids.otherWorld);
    for (const id of [ids.lock, ids.alarm, ids.moved, ids.removed]) {
      await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, id, gateway.id));
    }
    await runner.run(asOwner("tenant_admin", "administrator", ids.otherWorld), (repositories) =>
      repositories.gateways.assignDevice(ids.otherWorld, ids.foreign, foreignGateway.id));
    board = await pairBoard(ids.robot);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
    await dropThrowaway(databaseUrl, DOWN_CHECK_DATABASE);
  });

  it("lets a Gateway claim and finish an action for an assigned device, once", async () => {
    // A Sensitive_Control starts Off, so the owner turns it on first.
    await expect(tryIt(ids.lock, UNLOCK)).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });
    await setSwitch(ids.lock, UNLOCK, true);
    const actionId = await tryIt(ids.lock, UNLOCK);

    const claimed = await claimAs(gateway.principalId, ids.lock);
    expect(claimed).toMatchObject({ actionId, command: { action: "tuya-operation", operation: "door-lock-remote-unlock" }, requestedBy: "owner" });
    expect(await claimAs(gateway.principalId, ids.lock)).toBeNull();

    await expect(finishAs(gateway.principalId, ids.lock, actionId, "7e000000-0000-4000-8000-0000000000ff")).rejects.toMatchObject({ code: "not_found" });
    await finishAs(gateway.principalId, ids.lock, actionId, claimed!.claimId);
    await expect(finishAs(gateway.principalId, ids.lock, actionId, claimed!.claimId)).rejects.toMatchObject({ code: "not_found" });

    const [latest] = (await runner.run(asOwner("tenant_read"), (repositories) =>
      repositories.deviceActions.latest(seed.environment))).filter((action) => action.providerId === ids.lock);
    expect(latest).toMatchObject({ id: actionId, commandStatus: "sent", outcome: "successful" });
    // Trying it tested it, as for any physical capability.
    expect((await status(ids.lock, UNLOCK)).status).toBe("available");
  });

  it("runs a Tuya command as the one the registry gives its capability", async () => {
    const actionId = await tryIt(ids.alarm, MUTE);
    const claimed = await claimAs(gateway.principalId, ids.alarm);
    expect(claimed).toMatchObject({ actionId, command: { action: "tuya-command", code: "muffling", value: true } });
    await finishAs(gateway.principalId, ids.alarm, actionId, claimed!.claimId);
  });

  it("refuses a Gateway an unassigned device, another World's, a reassigned one, and a removed one", async () => {
    const refused = (principalId: string, providerId: string, operation: string, environment = seed.environment) =>
      runner.run(asGateway(principalId, operation, providerId, environment), (repositories) => repositories.deviceActions.claimNext());
    for (const operation of ["action_claim", "action_result"]) {
      await expect(refused(gateway.principalId, ids.spare, operation)).rejects.toMatchObject({ code: "42501" });
      await expect(refused(gateway.principalId, ids.foreign, operation)).rejects.toMatchObject({ code: "42501" });
      await expect(refused(gateway.principalId, ids.foreign, operation, ids.otherWorld)).rejects.toMatchObject({ code: "42501" });
    }
    // Reassigned to another Gateway: the first one can no longer claim for it.
    const waiting = await tryIt(ids.moved, MUTE);
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.gateways.assignDevice(seed.environment, ids.moved, other.id));
    await expect(refused(gateway.principalId, ids.moved, "action_claim")).rejects.toMatchObject({ code: "42501" });
    expect(await claimAs(other.principalId, ids.moved)).toMatchObject({ actionId: waiting });
    // Removed: nothing can be claimed for it.
    await tryIt(ids.removed, MUTE);
    await runner.run(asOwner("tenant_admin"), (repositories) => repositories.worldSetup.removeDevice(seed.environment, ids.removed));
    await expect(refused(gateway.principalId, ids.removed, "action_claim")).rejects.toMatchObject({ code: "42501" });
    // A request that names no device speaks for none.
    await expect(runner.run(asGateway(gateway.principalId, "action_claim"), async () => undefined)).rejects.toMatchObject({ code: "42501" });
  });

  it("keeps a board and a Gateway out of each other's devices", async () => {
    // A Gateway cannot claim for a board's device: it is not assigned to it.
    await expect(runner.run(asGateway(gateway.principalId, "action_claim", ids.robot), (repositories) =>
      repositories.deviceActions.claimNext())).rejects.toMatchObject({ code: "42501" });
    // A board claims only for its own device, so it never sees a Gateway device's action.
    const waiting = await tryIt(ids.alarm, MUTE);
    expect(waiting).toBeTruthy();
    expect(await runner.run({ ...asGateway(board, "action_claim") }, (repositories) => repositories.deviceActions.claimNext())).toBeNull();
    // The Gateway's own device still has it.
    const taken = await claimAs(gateway.principalId, ids.alarm);
    expect(taken).toMatchObject({ actionId: waiting });
    await finishAs(gateway.principalId, ids.alarm, waiting, taken!.claimId);
  });

  it("refuses a proposal and Try it for a capability switched off, and lets them through once it is on", async () => {
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'Tuya test Mate', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.lock]);
    const message = await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "Tuya test Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "Someone is at the door.", observationIds: [], mediaIds: [],
    }));
    const propose = () => runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
      seed.environment, ids.mate, UNLOCK, {}, "Let the owner's friend in.", message.id));

    await setSwitch(ids.lock, UNLOCK, false);
    await expect(propose()).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });
    await expect(tryIt(ids.lock, UNLOCK)).rejects.toMatchObject({ code: "invalid_input", message: expect.stringContaining("switched off") });

    await setSwitch(ids.lock, UNLOCK, true);
    // On, it follows today's rules: a Mate's proposal waits for a person.
    const proposed = await propose();
    const row = await pool.query("SELECT approval_status, command FROM app.action_record WHERE id = $1", [proposed]);
    expect(row.rows[0]).toMatchObject({ approval_status: "pending", command: { action: "tuya-operation", operation: "door-lock-remote-unlock" } });
  });

  it("lets only an administrator switch a capability, and expires the waiting actions when it goes Off", async () => {
    await expect(setSwitch(ids.alarm, MUTE, false, asOwner("action_approval", "operator"))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(setSwitch(ids.alarm, MUTE, false, asOwner("read", "administrator"))).rejects.toMatchObject({ code: "not_allowed" });
    await expect(setSwitch(ids.alarm, "tuya.action.nothing", false)).rejects.toMatchObject({ code: "not_found" });
    expect((await status(ids.alarm, MUTE)).owner_enabled).toBe(true);

    const waiting = await tryIt(ids.alarm, MUTE);
    await setSwitch(ids.alarm, MUTE, false);
    const expired = await pool.query("SELECT approval_status, finished_at, blocked_reason FROM app.action_record WHERE id = $1", [waiting]);
    expect(expired.rows[0]).toMatchObject({ approval_status: "expired", blocked_reason: "the owner switched it off" });
    expect(expired.rows[0].finished_at).not.toBeNull();
    expect((await status(ids.alarm, MUTE)).owner_enabled).toBe(false);
    await setSwitch(ids.alarm, MUTE, true);
  });

  it("gives a capability its command from the registry, and every other name what it had", async () => {
    const command = async (name: string, requested = '{"seconds": 500}') =>
      (await pool.query("SELECT app.bounded_command($1, $2::jsonb) AS command", [name, requested])).rows[0].command;
    expect(await command(MUTE)).toEqual({ action: "tuya-command", code: "muffling", value: true });
    // This model has no test command (Tuya follow-up, migration 061): the old name gives nothing.
    expect(await command("tuya.action.alarm-test")).toBeNull();
    expect(await command(UNLOCK)).toEqual({ action: "tuya-operation", operation: "door-lock-remote-unlock" });
    // The run's entry refuses 500 seconds instead of shortening it, and find and dock take no settings (V2 Mates choose to move, Requirement 3.3).
    expect(await command("local.action.bounded-start-stop", '{"seconds": 120}')).toEqual({ action: "bounded-run", seconds: 120 });
    expect(await command("local.action.find", "{}")).toEqual({ action: "find" });
    expect(await command("local.action.dock", "{}")).toEqual({ action: "dock" });
    expect(await command("tuya.reading.temperature")).toBeNull();
    expect(await command("no.such.action")).toBeNull();
    const volatility = await pool.query("SELECT provolatile FROM pg_proc WHERE proname = 'bounded_command'");
    expect(volatility.rows).toEqual([{ provolatile: "s" }]);
  });

  describe("the registry's entries for Tuya", () => {
    const read = (name: string) => ({ name, kind: "read", summary: "A reading." });
    const control = (name: string, command?: unknown) => ({ name, kind: "physical_action", summary: "A control.", ...(command === undefined ? {} : { command }) });
    const way = (features: Record<string, string>) => ({ via: "cloud", reachedBy: ["gateway"], protocol: "tuya-cloud", summary: "Through Tuya.", features });

    async function refusal(connections: unknown[], capabilities: unknown[]): Promise<string | null> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`
          INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions, connections)
          VALUES ('Tuya gateway test', $1, 'Tuya gateway test model', 'test', $2::jsonb, $3::jsonb)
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

    it("accepts the three Tuya models, with pattern features, and checks them again as they are stored", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        // Saving the columns again runs the registry's check on what is stored.
        const result = await client.query(`
          UPDATE catalog.device_model SET connections = connections, capability_definitions = capability_definitions
          WHERE slug IN ('tuya-temperature-humidity', 'tuya-door-lock', 'tuya-smoke-alarm')`);
        expect(result.rowCount).toBe(3);
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      const models = await pool.query("SELECT slug, connections FROM catalog.device_model WHERE slug LIKE 'tuya-%' ORDER BY slug");
      for (const model of models.rows) {
        expect(model.connections, model.slug).toMatchObject([{ protocol: "tuya-cloud", reachedBy: ["gateway"] }]);
        expect(JSON.stringify(model.connections)).not.toContain('"match"');
      }
      expect(await refusal([way({ "status:one": "a.read" })], [read("a.read")])).toBeNull();
      expect(await refusal([way({ "status:one": "a.read", "command:go": "a.go" })], [read("a.read"), control("a.go", { code: "go", value: 1 })])).toBeNull();
    });

    it.each([
      ["a read mapped to a command", [way({ "command:go": "a.read" })], [read("a.read")], "different kind"],
      ["a command mapped to a read", [way({ "status:go": "a.go" })], [control("a.go", { code: "go", value: true })], "different kind"],
      ["a Control with no value", [way({ "command:go": "a.go" })], [control("a.go", { code: "go" })], "one code and one fixed value"],
      ["a Control with no command at all", [way({ "command:go": "a.go" })], [control("a.go")], "needs a capability with its command"],
      ["a command with an object for a value", [way({ "command:go": "a.go" })], [control("a.go", { code: "go", value: { a: 1 } })], "one code and one fixed value"],
      ["a command on a read", [way({ "status:go": "a.read" })], [{ ...read("a.read"), command: { code: "go", value: true } }], "only a physical action can carry a command"],
      ["an unknown pattern", [way({ "weird:go": "a.read" })], [read("a.read")], "has no feature weird:go"],
      ["a pattern with nothing after its prefix", [way({ "status:*": "a.read" })], [read("a.read")], "has no feature status:*"],
      ["an operation the protocol does not declare", [way({ "operation:open-the-gate": "a.go" })], [control("a.go")], "has no feature operation:open-the-gate"],
      ["an operation that also carries a command", [way({ "operation:door-lock-remote-unlock": "a.go" })], [control("a.go", { code: "go", value: true })], "takes no command"],
      ["a command no way maps", [way({ "status:one": "a.read" })], [read("a.read"), control("a.go", { code: "go", value: true })], "not mapped by any way"],
      // A board's voice and sense of motion, Requirement 1.5: a read may now start Off, so only a flag that is not true or false is refused.
      ["a sensitive flag that is not true or false", [way({ "status:one": "a.read" })], [{ ...read("a.read"), sensitive: "yes" }], "can be marked sensitive, with true or false"],
      ["a read that reports something else", [way({ "status:one": "a.read" })], [{ ...read("a.read"), reports: "sometimes" }], "state or an event"],
    ])("refuses %s", async (_name, connections, capabilities, words) => {
      expect(await refusal(connections, capabilities)).toContain(words);
    });

    it("refuses two commands for one capability name, and accepts the same command twice", async () => {
      const same = [way({ "command:test": MUTE })];
      expect(await refusal(same, [control(MUTE, { code: "muffling", value: true })])).toBeNull();
      expect(await refusal(same, [control(MUTE, { code: "muffling", value: false })])).toContain("already means a different command");
      expect(await refusal(same, [control(MUTE, { code: "something_else", value: true })])).toContain("already means a different command");
      // The lock's remote unlock is a fixed operation: a command under its name is a different one.
      expect(await refusal([way({ "command:unlock": UNLOCK })], [control(UNLOCK, { code: "lock_motor_state", value: false })]))
        .toContain("already means a different command");
    });
  });

  it("gives the lock events and a battery word, no lock state, and a remote unlock that starts Off", async () => {
    const model = await pool.query("SELECT capability_definitions, connections FROM catalog.device_model WHERE slug = 'tuya-door-lock'");
    const definitions = model.rows[0].capability_definitions as { name: string; kind: string; sensitive?: boolean; reports?: string; trigger?: unknown }[];
    const names = definitions.map((definition) => definition.name);
    expect(names).not.toContain("tuya.reading.lock-state");
    expect(names).toEqual(expect.arrayContaining([
      "tuya.event.unlock-fingerprint", "tuya.event.unlock-password", "tuya.event.unlock-temporary", "tuya.event.unlock-card",
      "tuya.event.unlock-app", "tuya.event.lock-alarm", "tuya.event.doorbell", "tuya.event.hijack", "tuya.event.unlock-request",
      "tuya.reading.battery-state", UNLOCK]));
    expect(JSON.stringify(model.rows[0].connections)).not.toContain("residual_electricity");
    for (const definition of definitions.filter((item) => item.name.startsWith("tuya.event."))) {
      expect(definition, definition.name).toMatchObject({ kind: "read", reports: "event", trigger: { kind: "event" } });
    }
    expect(definitions.find((item) => item.name === UNLOCK)).toMatchObject({ kind: "physical_action", sensitive: true });
    expect((model.rows[0].connections as { features: Record<string, string> }[])[0]!.features)
      .toMatchObject({ "operation:door-lock-remote-unlock": UNLOCK, "status:battery_state": "tuya.reading.battery-state" });
    // The sensor keeps its thresholds and gains no Control.
    const sensor = await pool.query("SELECT capability_definitions FROM catalog.device_model WHERE slug = 'tuya-temperature-humidity'");
    expect(sensor.rows[0].capability_definitions).toEqual([
      expect.objectContaining({ name: "tuya.reading.temperature", trigger: expect.objectContaining({ kind: "threshold", below: 2, above: 30 }) }),
      expect.objectContaining({ name: "tuya.reading.humidity", trigger: expect.objectContaining({ kind: "threshold", below: 20, above: 80 }) }),
    ]);
  });

  it("moves an existing lock device to the corrected entry: lock-state goes, the new capabilities start unverified, the remote unlock Off", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const backfill = sql.slice(sql.indexOf("-- backfill: begin"), sql.indexOf("-- backfill: end"));
    expect(backfill).toContain("tuya.reading.lock-state");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // A lock as the World had it before this migration: lock-state, and a verified one at that.
      await client.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                          VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [ids.legacy, seed.organization, seed.environment, `${NAME} front door`]);
      await client.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                          VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [ids.legacy, seed.organization, seed.environment]);
      await client.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status)
                          VALUES ($1, $2, $3, 'tuya.reading.lock-state', 'read', 'available')`, [seed.organization, seed.environment, ids.legacy]);
      await client.query(backfill);
      const rows = await client.query("SELECT name, status, owner_enabled, removed_at FROM app.provider_capability WHERE provider_id = $1 ORDER BY name", [ids.legacy]);
      const byName = new Map(rows.rows.map((row) => [row.name as string, row]));
      expect(byName.get("tuya.reading.lock-state")?.removed_at).not.toBeNull();
      for (const name of ["tuya.event.unlock-temporary", "tuya.event.doorbell", "tuya.reading.battery-state", UNLOCK]) {
        expect(byName.get(name), name).toMatchObject({ status: "unverified", removed_at: null });
      }
      expect(byName.get(UNLOCK)?.owner_enabled).toBe(false);
      expect(byName.get("tuya.event.unlock-temporary")?.owner_enabled).toBe(true);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("moves an existing smoke alarm to the corrected entry: the test goes, the mute is Off, the two readings are added", async () => {
    const backfill = (() => {
      const sql = readFileSync(fileURLToPath(new URL("../migrations/1762100000061_tuya_smoke_alarm_correction.sql", import.meta.url)), "utf8");
      return sql.slice(sql.indexOf("-- backfill: begin"), sql.indexOf("-- backfill: end"));
    })();
    expect(backfill).toContain("tuya.action.alarm-test");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                          VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [ids.legacy, seed.organization, seed.environment, `${NAME} old alarm`]);
      await client.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                          VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-smoke-alarm'))`, [ids.legacy, seed.organization, seed.environment]);
      await client.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, status, owner_enabled)
                          VALUES ($1, $2, $3, 'tuya.action.alarm-test', 'physical_action', 'available', true),
                                 ($1, $2, $3, 'tuya.action.alarm-mute', 'physical_action', 'available', true),
                                 ($1, $2, $3, 'tuya.reading.battery', 'read', 'available', true)`, [seed.organization, seed.environment, ids.legacy]);
      await client.query(backfill);
      const rows = await client.query("SELECT name, status, owner_enabled, removed_at FROM app.provider_capability WHERE provider_id = $1", [ids.legacy]);
      const byName = new Map(rows.rows.map((row) => [row.name as string, row]));
      expect(byName.get("tuya.action.alarm-test")?.removed_at).not.toBeNull();
      expect(byName.get(MUTE)).toMatchObject({ status: "available", owner_enabled: false, removed_at: null });
      expect(byName.get("tuya.reading.battery")).toMatchObject({ status: "available", owner_enabled: true });
      for (const name of ["tuya.reading.smoke-level", "tuya.reading.battery-percentage"]) {
        expect(byName.get(name), name).toMatchObject({ status: "unverified", owner_enabled: true, removed_at: null });
      }
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("creates a capability Off when it is first made from a sensitive definition, and leaves an existing row alone", async () => {
    const created = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} new lock`, placement: "", model: "tuya-door-lock", parts: [] }));
    const providerId = created;
    try {
      expect((await status(providerId, UNLOCK)).owner_enabled).toBe(false);
      expect((await status(providerId, "tuya.event.doorbell")).owner_enabled).toBe(true);
      // The owner turns it on, and editing the device does not turn it off again.
      await setSwitch(providerId, UNLOCK, true);
      await runner.run(asOwner("tenant_admin"), (repositories) =>
        repositories.worldSetup.updateDevice(seed.environment, providerId, { alias: `${NAME} new lock`, placement: "Hall", model: "tuya-door-lock", parts: [] }));
      expect((await status(providerId, UNLOCK)).owner_enabled).toBe(true);
    } finally {
      await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [providerId]);
      await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [providerId]);
      await pool.query("DELETE FROM app.provider WHERE id = $1", [providerId]);
    }
  });

  it("still marks a board device's passing Control check Available when its owner confirms what the board found", async () => {
    const control = "local.action.bounded-start-stop";
    await pool.query(`
      INSERT INTO app.device_inventory (organization_id, environment_id, provider_id, inventory, reported_at)
      VALUES ($1, $2, $3, $4::jsonb, now())
      ON CONFLICT (provider_id) DO UPDATE SET inventory = EXCLUDED.inventory, reported_at = now()
    `, [seed.organization, seed.environment, ids.robot, JSON.stringify({
      parts: [{ model: "irobot-roomba-960", via: "board", checks: [{ capability: control, ok: true, result: "Started and stopped." }] }],
    })]);
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.confirmFound(seed.environment, ids.robot, ["irobot-roomba-960"]));
    expect((await status(ids.robot, control)).status).toBe("available");
  });

  it("lists the smoke alarm as the real unit does: no test command, a sensitive mute, and two more readings", async () => {
    const model = await pool.query("SELECT capability_definitions, connections FROM catalog.device_model WHERE slug = 'tuya-smoke-alarm'");
    const definitions = model.rows[0].capability_definitions as { name: string; kind: string; sensitive?: boolean }[];
    const names = definitions.map((item) => item.name);
    expect(names).not.toContain("tuya.action.alarm-test");
    expect(names).toEqual(expect.arrayContaining(["tuya.reading.alarm-state", "tuya.reading.smoke-level", "tuya.reading.battery", "tuya.reading.battery-percentage", MUTE]));
    expect(definitions.find((item) => item.name === MUTE)).toMatchObject({ kind: "physical_action", sensitive: true });
    const features = (model.rows[0].connections as { features: Record<string, string> }[])[0]!.features;
    expect(Object.keys(features)).not.toContain("command:self_checking");
    expect(features).toMatchObject({ "status:smoke_sensor_value": "tuya.reading.smoke-level", "status:battery_percentage": "tuya.reading.battery-percentage", "command:muffling": MUTE });
    // A new smoke alarm starts with the mute Off.
    const created = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} new alarm`, placement: "", model: "tuya-smoke-alarm", parts: [] }));
    try {
      expect((await status(created, MUTE)).owner_enabled).toBe(false);
      expect((await status(created, "tuya.reading.smoke-level")).owner_enabled).toBe(true);
    } finally {
      await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [created]);
      await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [created]);
      await pool.query("DELETE FROM app.provider WHERE id = $1", [created]);
    }
  });

  it("changes no row-level security policy", async () => {
    const policies = await pool.query("SELECT policyname FROM pg_policies WHERE tablename = 'action_record' AND policyname = 'action_record_update_home_gateway'");
    expect(policies.rows).toHaveLength(1);
    expect(readFileSync(MIGRATION, "utf8")).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
  });

  it("restores every function it replaces, exactly, in its Down Migration", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    expect(down).toContain("-- Down Migration");
    const body = (file: string, header: string, after = 0) => {
      const text = migrations(file);
      const start = text.indexOf(header, after);
      expect(start, header).toBeGreaterThanOrEqual(0);
      return text.slice(start, text.slice(start).search(/\n\$\$;?\n/) + start + 3).replace(/\s+$/, "");
    };
    const originals = [
      body("1762100000022_roomba_find_and_home.sql", "CREATE OR REPLACE FUNCTION app.bounded_command("),
      body("1762100000022_roomba_find_and_home.sql", "CREATE OR REPLACE FUNCTION app.try_device_action("),
      body("1762100000032_gateway_device_scope.sql", "CREATE OR REPLACE FUNCTION app.validate_runtime_context()"),
      body("1762100000033_gateway_device_list.sql", "CREATE OR REPLACE FUNCTION app.list_gateway_devices("),
      body("1762100000031_gateways.sql", "CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()"),
      body("1762100000042_movement_loops.sql", "CREATE FUNCTION app.propose_device_action(", migrations("1762100000042_movement_loops.sql").indexOf("end_loop boolean") - 700)
        .replace("CREATE FUNCTION", "CREATE OR REPLACE FUNCTION"),
    ];
    for (const original of originals) expect(down, original.split("\n")[0]).toContain(original);
  });

  // A throwaway database of its own, so the shared test database is never touched. It is made once and kept
  // (migrating is a no-op the next time); the Down section runs inside a transaction that is rolled back.
  it("puts the old state back when its Down Migration runs", async () => {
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
    execFileSync("npx", ["node-pg-migrate", "up", "--migrations-dir", "migrations", "--database-url-var", "TUYA_DOWN_CHECK_URL"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, TUYA_DOWN_CHECK_URL: url.toString() }, stdio: "pipe",
      // Every migration prints its SQL; together they are more than the default 1 MB.
      maxBuffer: 64 * 1024 * 1024,
    });

    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const check = new Pool({ connectionString: url.toString(), max: 1 });
    const client = await check.connect();
    const state = async () => ({
      protocol: (await client.query("SELECT 1 FROM catalog.connection_protocol WHERE slug = 'tuya-cloud'")).rowCount,
      alarm: (await client.query("SELECT 1 FROM catalog.device_model WHERE slug = 'tuya-smoke-alarm'")).rowCount,
      lock: (await client.query<{ names: string[] }>(
        "SELECT array(SELECT d->>'name' FROM jsonb_array_elements(capability_definitions) d) AS names FROM catalog.device_model WHERE slug = 'tuya-door-lock'")).rows[0]?.names,
      listColumns: (await client.query<{ result: string }>(
        "SELECT pg_get_function_result('app.list_gateway_devices(bytea)'::regprocedure) AS result")).rows[0]?.result,
    });
    try {
      const before = await state();
      expect(before.protocol).toBe(1);
      expect(before.alarm).toBe(1);
      expect(before.lock).toContain(UNLOCK);

      await client.query("BEGIN");
      // 097 came later and refuses 057's event trigger on the lock's state, so its Down runs first, as a real rollback would.
      await client.query(laterTriggersDown());
      await client.query(down);
      const after = await state();
      await client.query("ROLLBACK");

      expect(after.protocol).toBe(0);
      expect(after.alarm).toBe(0);
      expect(after.lock).toEqual(["tuya.reading.lock-state"]);
      expect(after.listColumns).toBe("TABLE(provider_id uuid, device_name text, model_slug text, way jsonb, protocol jsonb)");
      expect(await state()).toEqual(before);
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
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Tuya gateway test%'");
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const principalIds = [gateways.rows.map((row) => row.service_principal_id)];
  const providers = await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Tuya gateway test%'");
  const providerIds = [providers.rows.map((row) => row.id)];
  const controllers = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.controller WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.channel_message WHERE sender_label = 'Tuya test Mate'");
  await pool.query("DELETE FROM app.mate WHERE display_name = 'Tuya test Mate'");
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", providerIds);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)",
    [[...principalIds[0]!, ...controllers.rows.map((row) => row.service_principal_id)]]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [[...principalIds[0]!, ...controllers.rows.map((row) => row.service_principal_id)]]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.environment WHERE name LIKE 'Tuya gateway test%'");
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
}

/** The Down section of 1762100000097 (Pass on readings that changed), whose trigger check refuses older entries. */
function laterTriggersDown(): string {
  const sql = readFileSync(LATER_TRIGGERS_MIGRATION, "utf8");
  return sql.slice(sql.indexOf("-- Down Migration"));
}
