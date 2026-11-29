import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000072_steer_gateway_cameras.sql", import.meta.url);
const LADDER_MIGRATION = new URL("../migrations/1762100000077_camera_test_ladder.sql", import.meta.url);
const LATER_TRIGGERS_MIGRATION = new URL("../migrations/1762100000097_pass_on_readings_that_changed.sql", import.meta.url);

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = {
  otherWorld: "7c000000-0000-4000-8000-0000000000e1",
  camera: "7c000000-0000-4000-8000-000000000001",
  plug: "7c000000-0000-4000-8000-000000000002",
  foreign: "7c000000-0000-4000-8000-000000000003",
  crowded: "7c000000-0000-4000-8000-000000000004",
  mate: "7c000000-0000-4000-8000-000000000009",
  operator: "7c000000-0000-4000-8000-00000000000a",
};
const NAME = "Steer cameras test";
const DOWN_CHECK_DATABASE = "dr_steer_down_check";
const LOOK = "onvif.ptz-control";
const FREE = "onvif.ptz-free";
const POSITION = "onvif.ptz-position";
const STILL = "rtsp.frame-observation";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string, environment = seed.environment, role: "administrator" | "operator" = "administrator"): VerifiedPrincipalContext => ({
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

describeDatabase("PostgreSQL: Steer gateway cameras (the database)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateway: { id: string; principalId: string; digest: Buffer };
  let still = 0;

  async function pairedGateway(name: string, environment = seed.environment) {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(asOwner("tenant_admin", environment), (repositories) =>
      repositories.gateways.add(environment, name, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_gateway($1)", [sha(token)]);
    return { id, principalId: resolved.rows[0]!.principal_id, digest: sha(token) };
  }

  /** Adds a device the way the owner does, so its capabilities start as the registry says. */
  async function addDevice(alias: string, model: string, environment = seed.environment, gatewayId?: string): Promise<string> {
    return runner.run(asOwner("tenant_admin", environment), (repositories) =>
      repositories.worldSetup.addDevice(environment, { alias: `${NAME} ${alias}`, model, ...(gatewayId === undefined ? {} : { gatewayId }) }));
  }

  /** A still Observation of the device, with the position it was taken at when one is given. */
  async function addStill(providerId: string, position?: { pan: number; tilt: number }, environment = seed.environment): Promise<string> {
    still += 1;
    const fact = { summary: "A routine still.", ...(position === undefined ? {} : { position }) };
    const media = randomUUID();
    const result = await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, media_ids, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'steer-test', 'unavailable', $4, $5::jsonb, $6::jsonb, $7) RETURNING id
    `, [seed.organization, environment, providerId, STILL, JSON.stringify(fact), JSON.stringify([media]), `steer-test-${still}-${Date.now()}`]);
    return result.rows[0]!.id;
  }

  const saveView = (providerId: string, name: string, observationId: string, context = asOwner("action_approval")) =>
    runner.run(context, (repositories) => repositories.deviceActions.saveView(context.environmentIds[0]!, providerId, name, observationId));
  const setRange = (providerId: string, setting: string, smallest: number | null, largest: number | null, context = asOwner("action_approval")) =>
    runner.run(context, (repositories) => repositories.deviceActions.setRange(context.environmentIds[0]!, providerId, FREE, setting, smallest, largest));
  const tryIt = (providerId: string, capability: string, settings: Record<string, unknown> = {}) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, providerId, capability, settings));
  /** A free look a Mate proposes: the Owner_Range and the switch limit these (Requirement 12.6). */
  const proposeFree = (settings: Record<string, unknown>) =>
    runner.run(asAgent, (repositories) =>
      repositories.deviceActions.propose(seed.environment, ids.mate, FREE, settings, "Looking over there.", null as never));
  /** An approved action that a Mate asked for: the claim checks the Owner_Range on these. */
  const asMates = (id: string) => pool.query("UPDATE app.action_record SET requested_by = 'mate', mate_id = $2 WHERE id = $1", [id, ids.mate]);
  const setSwitch = (providerId: string, capability: string, enabled: boolean) =>
    runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.setSwitch(seed.environment, providerId, capability, enabled));
  const recordPresets = (providerId: string, presets: unknown[], principalId = gateway.principalId) =>
    runner.run(asGateway(principalId, "controller_report", providerId), (repositories) =>
      repositories.deviceActions.recordPresets(providerId, presets as never));
  const action = async (id: string) =>
    (await pool.query("SELECT command, stopping_condition, approval_status, blocked_reason, finished_at FROM app.action_record WHERE id = $1", [id])).rows[0];
  const views = async (providerId: string) =>
    (await pool.query("SELECT name, pan::float AS pan, tilt::float AS tilt, source, preset_token, removed_at FROM app.device_view WHERE provider_id = $1 ORDER BY name", [providerId])).rows;
  const clearViews = (providerId: string) => pool.query("DELETE FROM app.device_view WHERE provider_id = $1", [providerId]);
  const clearActions = (providerId: string) => pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [providerId]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [ids.otherWorld, seed.organization, `${NAME} other world`]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'steer-cameras-test-operator')", [ids.operator]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'operator')", [seed.organization, ids.operator]);
    gateway = await pairedGateway(`${NAME} home`);
    const foreignGateway = await pairedGateway(`${NAME} foreign`, ids.otherWorld);
    const camera = await addDevice("camera", "tplink-tapo-c520ws", seed.environment, gateway.id);
    const plug = await addDevice("plug", "tapo-p105", seed.environment, gateway.id);
    const crowded = await addDevice("crowded", "tplink-tapo-c520ws", seed.environment, gateway.id);
    const foreign = await addDevice("foreign", "tplink-tapo-c520ws", ids.otherWorld, foreignGateway.id);
    Object.assign(ids, { camera, plug, crowded, foreign });
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'Steer test Mate', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, camera]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
    await dropThrowaway(databaseUrl, DOWN_CHECK_DATABASE);
  });

  describe("the registry's check", () => {
    const read = (name: string) => ({ name, kind: "read", summary: "A reading." });
    const look = (settings: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
      name: "test.look", kind: "physical_action", summary: "Look.",
      action: { label: "looking", do: "test-look", settings, returns: "picture", within: 40, ...extra },
    });
    const VIEW = { type: "view", label: "View" };
    const SECONDS = { type: "number", min: 5, max: 600, step: 1, default: 30 };

    /** Tries to add a model with these definitions; returns the database's refusal, or null. Nothing is kept. */
    async function refusal(definitions: unknown[], connections: unknown[] = []): Promise<string | null> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`
          INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions, connections)
          VALUES ('Steer test', $1, 'Steer test model', 'test', $2::jsonb, $3::jsonb)
        `, [randomBytes(6).toString("hex"), JSON.stringify(definitions), JSON.stringify(connections)]);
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

    it("accepts the C520WS entry as the migration left it", async () => {
      await expect(pool.query("UPDATE catalog.device_model SET capability_definitions = capability_definitions, connections = connections WHERE slug = 'tplink-tapo-c520ws'"))
        .resolves.toMatchObject({ rowCount: 1 });
      expect(await refusal([read("test.position"),
        look({ view: VIEW, seconds: SECONDS }, { expect: { reading: "test.position", matches: { pan: "{pan}", tilt: "{tilt}" }, tolerance: 0.03 } })])).toBeNull();
    });

    it.each([
      ["a view setting with a default", { view: { ...VIEW, default: "gate" } }, "takes only a label"],
      ["a view setting with choices", { view: { ...VIEW, choices: ["gate"] } }, "takes only a label"],
      ["two view settings", { view: VIEW, other: VIEW }, "only one view setting"],
      ["a view beside a pan setting", { view: VIEW, pan: { ...SECONDS, min: -1, max: 1, default: 0 } }, "cannot also have a setting"],
      ["ownerRange on a choice", { mode: { type: "choice", choices: ["a"], default: "a", ownerRange: true } }, "only a number setting can be limited"],
      ["ownerRange that is not true or false", { pan: { ...SECONDS, ownerRange: "yes" } }, "only a number setting can be limited"],
    ])("refuses %s", async (_label, settings, message) => {
      expect(await refusal([read("test.position"), look(settings as Record<string, unknown>)])).toContain(message);
    });

    it("refuses an expect placeholder that names nothing, and pan or tilt without a view", async () => {
      expect(await refusal([read("test.position"), look({ seconds: SECONDS }, { expect: { reading: "test.position", matches: { pan: "{pan}" } } })]))
        .toContain("{pan}, which is not one of its settings");
      expect(await refusal([read("test.position"), look({ view: VIEW }, { expect: { reading: "test.position", matches: { pan: "{nothing}" } } })]))
        .toContain("{nothing}, which is not one of its settings");
      expect(await refusal([read("test.position"), look({ view: VIEW }, { expect: { reading: "test.position", matches: { pan: "{pan}" }, tolerance: -1 } })]))
        .toContain("tolerance");
    });

    it("refuses a camera way that maps pan-tilt or free-pan-tilt without position (1.8)", async () => {
      const definitions = [read("test.still"), read("test.position"), look({ view: VIEW })];
      const way = (features: Record<string, string>) => [{ via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif", summary: "A camera.", features }];
      expect(await refusal(definitions, way({ still: "test.still", "pan-tilt": "test.look" }))).toContain("must also map position");
      expect(await refusal(definitions, way({ still: "test.still", "free-pan-tilt": "test.look" }))).toContain("must also map position");
      expect(await refusal(definitions, way({ still: "test.still", "pan-tilt": "test.look", position: "test.position" }))).toBeNull();
    });
  });

  describe("the Control_Switch", () => {
    it("starts a new camera's look On and its free look Off; both refused while Off (4.5, 5.2)", async () => {
      const state = async (name: string) =>
        (await pool.query("SELECT owner_enabled, status FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [ids.camera, name])).rows[0];
      expect(await state(LOOK)).toEqual({ owner_enabled: true, status: "unverified" });
      expect(await state(FREE)).toEqual({ owner_enabled: false, status: "unverified" });
      expect(await state(POSITION)).toMatchObject({ owner_enabled: true });
      await setRange(ids.camera, "pan", -0.5, 0.5);
      await setRange(ids.camera, "tilt", -1, 1);
      // A Mate's free look is refused while it is Off; the owner's own Try it is its own approval (Requirement 12.6).
      await expect(proposeFree({ pan: 0, tilt: 0 })).rejects.toMatchObject({ code: "invalid_input" });
      const owners = await tryIt(ids.camera, FREE, { pan: 0, tilt: 0 });
      expect(await action(owners)).toMatchObject({ approval_status: "approved" });
      await clearActions(ids.camera);
      await pool.query(`INSERT INTO app.device_view (organization_id, environment_id, provider_id, name, pan, tilt, source)
                        VALUES ($1, $2, $3, 'Switch gate', 0.1, 0, 'still')`, [seed.organization, seed.environment, ids.camera]);
      await setSwitch(ids.camera, LOOK, false);
      await expect(tryIt(ids.camera, LOOK, { view: "switch gate" })).rejects.toMatchObject({ message: "That action is switched off." });
      await setSwitch(ids.camera, LOOK, true);
      await setRange(ids.camera, "pan", null, null);
      await setRange(ids.camera, "tilt", null, null);
      await clearViews(ids.camera);
      await clearActions(ids.camera);
    });
  });

  describe("views", () => {
    it("are saved from a still that carries a position, and refused from one without (3.1)", async () => {
      const id = await saveView(ids.camera, "  The gate ", await addStill(ids.camera, { pan: 0.25, tilt: -0.5 }));
      expect(id).toMatch(/^[0-9a-f-]{36}$/u);
      expect(await views(ids.camera)).toEqual([{ name: "The gate", pan: 0.25, tilt: -0.5, source: "still", preset_token: null, removed_at: null }]);
      const media = await pool.query("SELECT still_media_id IS NOT NULL AS has FROM app.device_view WHERE id = $1", [id]);
      expect(media.rows[0]).toEqual({ has: true });
      // A member reads each device's views with their stills, as an earlier Channel page shows a look's view.
      const saved = await runner.run(asOwner("tenant_read"), (repositories) => repositories.deviceActions.savedViews(seed.environment));
      expect(saved).toContainEqual({ providerId: ids.camera, name: "The gate", stillMediaId: expect.stringMatching(/^[0-9a-f-]{36}$/u) });
      await expect(saveView(ids.camera, "Nowhere", await addStill(ids.camera))).rejects.toMatchObject({
        code: "invalid_input", message: "That still does not say where the camera pointed, so it cannot be a view." });
      await expect(saveView(ids.camera, "", await addStill(ids.camera, { pan: 0, tilt: 0 }))).rejects.toMatchObject({ code: "invalid_input" });
      await expect(saveView(ids.camera, "x".repeat(41), await addStill(ids.camera, { pan: 0, tilt: 0 }))).rejects.toMatchObject({ code: "invalid_input" });
      // A still of another device is not this device's.
      await expect(saveView(ids.camera, "Plug", await addStill(ids.plug, { pan: 0, tilt: 0 }))).rejects.toMatchObject({ code: "not_found" });
    });

    it("refuses a name already used regardless of case, and a 21st view (3.5)", async () => {
      await expect(saveView(ids.camera, "THE GATE", await addStill(ids.camera, { pan: 0.1, tilt: 0 }))).rejects.toMatchObject({
        code: "invalid_input", message: "This device already has a view called THE GATE." });
      const at = await addStill(ids.crowded, { pan: 0, tilt: 0 });
      for (let n = 1; n <= 20; n += 1) await saveView(ids.crowded, `View ${n}`, at);
      await expect(saveView(ids.crowded, "View 21", at)).rejects.toMatchObject({ message: "A device has at most 20 views; remove one first." });
      await clearViews(ids.crowded);
    });

    it("are renamed and removed by the owner, and by no other member (3.4, 3.6)", async () => {
      const id = await saveView(ids.camera, "The deck", await addStill(ids.camera, { pan: -0.3, tilt: -0.5 }));
      const rename = (name: string, context = asOwner("action_approval")) =>
        runner.run(context, (repositories) => repositories.deviceActions.renameView(seed.environment, id, name));
      const remove = (context = asOwner("action_approval")) =>
        runner.run(context, (repositories) => repositories.deviceActions.removeView(seed.environment, id));
      await expect(rename("the gate")).rejects.toMatchObject({ code: "invalid_input" });
      await expect(rename("Back deck", asOwner("action_approval", seed.environment, "operator"))).rejects.toMatchObject({ code: "not_allowed" });
      await expect(saveView(ids.camera, "Operator's", await addStill(ids.camera, { pan: 0, tilt: 0 }), asOwner("action_approval", seed.environment, "operator")))
        .rejects.toMatchObject({ code: "not_allowed" });
      await rename("Back deck");
      expect((await views(ids.camera)).map((view) => view.name)).toEqual(["Back deck", "The gate"]);
      await expect(remove(asOwner("action_approval", seed.environment, "operator"))).rejects.toMatchObject({ code: "not_allowed" });
      await remove();
      expect((await views(ids.camera)).map((view) => view.name)).toEqual(["The gate"]);
      await expect(remove()).rejects.toMatchObject({ code: "not_found" });
      // Every member reads them.
      const seen = await runner.run(asOwner("tenant_read", seed.environment, "operator"), async (repositories) =>
        (await repositories.world.loadWorkspace(seed.environment))?.devices.find((device) => device.providerId === ids.camera)?.steering?.views);
      expect(seen?.map((view) => view.name)).toEqual(["The gate"]);
    });

    it("stay in their World: another World's device is refused, and its members cannot read them (3.7)", async () => {
      await expect(saveView(ids.foreign, "Theirs", await addStill(ids.camera, { pan: 0, tilt: 0 }))).rejects.toMatchObject({ code: "not_allowed" });
      const foreignStill = await addStill(ids.foreign, { pan: 0, tilt: 0 }, ids.otherWorld);
      await saveView(ids.foreign, "Their gate", foreignStill, asOwner("action_approval", ids.otherWorld));
      const theirs = await pool.query<{ id: string }>("SELECT id FROM app.device_view WHERE provider_id = $1", [ids.foreign]);
      await expect(runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.renameView(seed.environment, theirs.rows[0]!.id, "Mine")))
        .rejects.toMatchObject({ code: "not_found" });
      const read = await pool.connect();
      try {
        await read.query("BEGIN");
        await read.query("SET LOCAL ROLE dead_reckoning_runtime");
        await read.query(`SELECT set_config('app.organization_id', $1, true), set_config('app.environment_ids', $2, true),
                                 set_config('app.principal_id', $3, true), set_config('app.principal_type', 'interactive_user', true),
                                 set_config('app.organization_role', 'administrator', true), set_config('app.operation', 'tenant_read', true)`,
        [seed.organization, JSON.stringify([seed.environment]), seed.owner]);
        const rows = await read.query("SELECT name FROM app.device_view WHERE provider_id = $1", [ids.foreign]);
        expect(rows.rowCount).toBe(0);
        await expect(read.query("INSERT INTO app.device_view (organization_id, environment_id, provider_id, name, pan, tilt, source) VALUES ($1, $2, $3, 'x', 0, 0, 'still')",
          [seed.organization, seed.environment, ids.camera])).rejects.toMatchObject({ code: "42501" });
      } finally {
        await read.query("ROLLBACK");
        read.release();
      }
      await clearViews(ids.foreign);
    });
  });

  describe("the camera's presets", () => {
    it("are added under the camera's names made unique, updated, never removed, and never brought back once removed (3.2 to 3.4)", async () => {
      expect(await recordPresets(ids.camera, [
        { token: "p1", name: "The gate", pan: 0.5, tilt: 0 },
        { token: "p2", name: "Drive", pan: -0.5, tilt: 0.25 },
        { token: "p3", name: "No position", pan: null, tilt: null },
      ])).toBe(1);
      expect((await views(ids.camera)).map((view) => [view.name, view.source, view.preset_token, view.pan])).toEqual([
        ["Drive", "camera_preset", "p2", -0.5], ["The gate", "still", null, 0.25], ["The gate 2", "camera_preset", "p1", 0.5],
      ]);
      // p1 moved on the camera; p2 is gone from it.
      expect(await recordPresets(ids.camera, [{ token: "p1", name: "The gate", pan: 0.6, tilt: 0 }])).toBe(0);
      expect((await views(ids.camera)).map((view) => [view.name, view.pan])).toEqual([["Drive", -0.5], ["The gate", 0.25], ["The gate 2", 0.6]]);
      const drive = await pool.query<{ id: string }>("SELECT id FROM app.device_view WHERE provider_id = $1 AND preset_token = 'p2'", [ids.camera]);
      await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.removeView(seed.environment, drive.rows[0]!.id));
      expect(await recordPresets(ids.camera, [{ token: "p2", name: "Drive", pan: -0.5, tilt: 0.25 }])).toBe(1);
      expect((await views(ids.camera)).filter((view) => view.removed_at === null).map((view) => view.name)).toEqual(["The gate", "The gate 2"]);
    });

    it("keep a name the camera cut at 40 characters free of a trailing space (review of #136)", async () => {
      const name = `${"x".repeat(39)} tail`;
      expect(await recordPresets(ids.crowded, [{ token: "long", name, pan: 0.1, tilt: 0 }, { token: "long2", name, pan: 0.2, tilt: 0 }])).toBe(0);
      const saved = (await views(ids.crowded)).map((view) => view.name);
      expect(saved.sort()).toEqual([`${"x".repeat(38)} 2`, "x".repeat(39)]);
      await clearViews(ids.crowded);
    });

    it("are reported only by the Gateway that reaches the camera", async () => {
      await expect(runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.recordPresets(ids.camera, [])))
        .rejects.toMatchObject({ code: "not_allowed" });
      await expect(recordPresets(ids.camera, [{ name: "no token", pan: 0, tilt: 0 }])).rejects.toMatchObject({ code: "invalid_input" });
    });
  });

  describe("storing a look", () => {
    it("stores the view's pan, tilt and preset in the command and the stopping condition (4.4)", async () => {
      const id = await tryIt(ids.camera, LOOK, { view: "the GATE 2", seconds: 20 });
      const stored = await action(id);
      expect(stored.command).toEqual({ action: "camera-look", view: "The gate 2", seconds: 20, pan: 0.6, tilt: 0, preset: "p1" });
      expect(stored.stopping_condition).toEqual(stored.command);
      const plain = await tryIt(ids.camera, LOOK, { view: "the gate" });
      expect((await action(plain)).command).toEqual({ action: "camera-look", view: "The gate", seconds: 30, pan: 0.25, tilt: -0.5 });
      await clearActions(ids.camera);
    });

    it("refuses a view the device does not have, with the names it could have used (4.2, 4.4)", async () => {
      await expect(tryIt(ids.camera, LOOK, { view: "The pond" })).rejects.toMatchObject({
        code: "invalid_input", message: "There is no view called The pond on this device; its views are: The gate, The gate 2." });
      await expect(tryIt(ids.camera, LOOK, {})).rejects.toMatchObject({ code: "invalid_input", message: "Say which view view is." });
      await expect(tryIt(ids.crowded, LOOK, { view: "Anything" })).rejects.toMatchObject({
        message: "No views are saved on this device yet; the owner saves them on its page, and its Mate can name one from a picture it took." });
    });

    it("runs the look a renamed or removed view stored, not the view as it is now (4.7)", async () => {
      const id = await tryIt(ids.camera, LOOK, { view: "The gate" });
      await pool.query("UPDATE app.device_view SET name = 'Old gate', pan = 0.9 WHERE provider_id = $1 AND name = 'The gate'", [ids.camera]);
      expect((await action(id)).command).toMatchObject({ view: "The gate", pan: 0.25 });
      await pool.query("UPDATE app.device_view SET name = 'The gate', pan = 0.25 WHERE provider_id = $1 AND name = 'Old gate'", [ids.camera]);
      await clearActions(ids.camera);
    });

    it("lets a Mate propose a look by view name through the existing path (4.5)", async () => {
      const id = await runner.run(asAgent, (repositories) =>
        repositories.deviceActions.propose(seed.environment, ids.mate, LOOK, { view: "the gate", seconds: 10 }, "Checking the gate.", null as never));
      expect(await action(id)).toMatchObject({ approval_status: "pending", command: { view: "The gate", pan: 0.25, tilt: -0.5 } });
      await clearActions(ids.camera);
      await expect(runner.run(asAgent, (repositories) =>
        repositories.deviceActions.propose(seed.environment, ids.mate, LOOK, { view: "the shed" }, "Checking.", null as never)))
        .rejects.toMatchObject({ code: "invalid_input" });
      await clearActions(ids.camera);
    });
  });

  describe("storing a free look", () => {
    it("takes the whole range with no range saved, is refused outside a saved range, and stored inside it (4.5, 5.6)", async () => {
      await setSwitch(ids.camera, FREE, true);
      const anywhere = await proposeFree({ pan: 0.9, tilt: 0.9 });
      expect((await action(anywhere)).command).toMatchObject({ pan: 0.9, tilt: 0.9 });
      await clearActions(ids.camera);
      await expect(proposeFree({ pan: 1.5, tilt: 0 })).rejects.toMatchObject({ code: "invalid_input" });
      await setRange(ids.camera, "pan", -0.5, 0.5);
      const tiltAnywhere = await proposeFree({ pan: 0.1, tilt: 0.9 });
      await clearActions(ids.camera);
      expect(tiltAnywhere).toEqual(expect.any(String));
      await setRange(ids.camera, "tilt", -1, 0);
      await expect(proposeFree({ pan: 0.6, tilt: 0 })).rejects.toMatchObject({
        message: "Pan must be from -0.5 to 0.5 here, the range the owner allows (it was 0.6)." });
      const id = await proposeFree({ pan: 0.4, tilt: -0.2, seconds: 15 });
      expect((await action(id)).command).toEqual({ action: "camera-free-look", pan: 0.4, tilt: -0.2, seconds: 15 });
    });

    it("lapses a waiting free look the narrowed range no longer allows (5.7)", async () => {
      const waiting = (await pool.query<{ id: string }>("SELECT id FROM app.action_record WHERE provider_id = $1 AND finished_at IS NULL", [ids.camera])).rows[0]!.id;
      await setRange(ids.camera, "pan", -0.5, 0.5);
      expect(await action(waiting)).toMatchObject({ finished_at: null });
      await setRange(ids.camera, "pan", -0.2, 0.2);
      expect(await action(waiting)).toMatchObject({ approval_status: "expired", blocked_reason: "the owner changed where it may look" });
    });

    it("fills a setting left out with the default moved inside the owner's range and onto its step, as a Mate is told", async () => {
      await setRange(ids.camera, "pan", 0.23, 0.5);
      const id = await proposeFree({ tilt: -0.5 });
      expect((await action(id)).command).toMatchObject({ pan: 0.23, tilt: -0.5 });
      expect((await action(id)).stopping_condition).toMatchObject({ pan: 0.23 });
      await clearActions(ids.camera);
      await setRange(ids.camera, "pan", -0.5, 0.5);
    });

    it("closes a waiting free look unsent at the claim when the range no longer allows it, and checks a changed command (5.7)", async () => {
      const id = await tryIt(ids.camera, FREE, { pan: 0.4, tilt: -0.2 });
      await asMates(id);
      // Narrowed behind the function's back, as a range could be by a direct write: the claim still refuses it.
      await pool.query("UPDATE app.action_setting_range SET smallest = -0.1, largest = 0.1 WHERE provider_id = $1 AND setting = 'pan'", [ids.camera]);
      expect(await runner.run(asGateway(gateway.principalId, "action_claim", ids.camera), (repositories) => repositories.deviceActions.claimNext())).toBeNull();
      expect(await pool.query("SELECT command_status, blocked_reason, finished_at IS NOT NULL AS done FROM app.action_record WHERE id = $1", [id]))
        .toMatchObject({ rows: [{ command_status: "not_sent", blocked_reason: "it is outside where the owner allows it to look now", done: true }] });
      await pool.query("UPDATE app.action_setting_range SET smallest = -0.5, largest = 0.5 WHERE provider_id = $1 AND setting = 'pan'", [ids.camera]);
      const inside = await tryIt(ids.camera, FREE, { pan: 0.4, tilt: -0.2 });
      await asMates(inside);
      await expect(pool.query("UPDATE app.action_record SET command = command || '{\"pan\": 0.9}'::jsonb WHERE id = $1", [inside]))
        .rejects.toMatchObject({ code: "22023" });
      expect(await runner.run(asGateway(gateway.principalId, "action_claim", ids.camera), (repositories) => repositories.deviceActions.claimNext()))
        .toMatchObject({ actionId: inside });
      await clearActions(ids.camera);
    });

    it("takes a range only inside the entry's, for an ownerRange setting, from the owner (5.3, 5.8)", async () => {
      await expect(setRange(ids.camera, "pan", -2, 0)).rejects.toMatchObject({ code: "invalid_input" });
      await expect(setRange(ids.camera, "pan", 0.5, 0)).rejects.toMatchObject({ code: "invalid_input" });
      await expect(setRange(ids.camera, "pan", 0, null)).rejects.toMatchObject({ code: "invalid_input" });
      await expect(setRange(ids.camera, "seconds", 5, 10)).rejects.toMatchObject({ message: "That setting is not one the owner limits on this device." });
      await expect(setRange(ids.camera, "pan", 0, 0.1, asOwner("action_approval", seed.environment, "operator"))).rejects.toMatchObject({ code: "not_allowed" });
      await expect(setRange(ids.foreign, "pan", 0, 0.1)).rejects.toMatchObject({ code: "not_allowed" });
      await setRange(ids.camera, "pan", null, null);
      // Cleared: the whole range again (4.5).
      const cleared = await proposeFree({ pan: 0.9, tilt: 0 });
      expect((await action(cleared)).command).toMatchObject({ pan: 0.9 });
      await clearActions(ids.camera);
      await setRange(ids.camera, "pan", -0.5, 0.5);
    });

    it("lets the owner's own Try it look anywhere the registry allows, with or without a range or the switch (12.6)", async () => {
      await setSwitch(ids.camera, FREE, false);
      await setRange(ids.camera, "pan", null, null);
      const anywhere = await tryIt(ids.camera, FREE, { pan: 0.9, tilt: 0.3 });
      expect(await action(anywhere)).toMatchObject({ approval_status: "approved", command: { pan: 0.9, tilt: 0.3 } });
      await clearActions(ids.camera);
      // Left out, a limited setting takes the registry default in the entry's own range, not the owner's.
      await setRange(ids.camera, "pan", 0.23, 0.5);
      const defaulted = await tryIt(ids.camera, FREE, { tilt: -0.5 });
      expect((await action(defaulted)).command).toMatchObject({ pan: 0, tilt: -0.5 });
      // The claim does not close the owner's try for being outside the owner's range.
      expect(await runner.run(asGateway(gateway.principalId, "action_claim", ids.camera), (repositories) => repositories.deviceActions.claimNext()))
        .toMatchObject({ actionId: defaulted, requestedBy: "owner" });
      await clearActions(ids.camera);
      // The registry's own range still holds.
      await expect(tryIt(ids.camera, FREE, { pan: 1.5, tilt: 0 })).rejects.toMatchObject({ code: "invalid_input" });
      await setRange(ids.camera, "pan", -0.5, 0.5);
      await setSwitch(ids.camera, FREE, true);
    });

    it("keeps the switch for an action the owner does not limit by range: Try it on a switched-off look is refused (12.6)", async () => {
      await setSwitch(ids.camera, LOOK, false);
      await expect(tryIt(ids.camera, LOOK, { view: "the gate" })).rejects.toMatchObject({ message: "That action is switched off." });
      await setSwitch(ids.plug, "tapo.action.switch", false);
      await expect(tryIt(ids.plug, "tapo.action.switch", { power: "on" })).rejects.toMatchObject({ message: "That action is switched off." });
      await setSwitch(ids.camera, LOOK, true);
    });

    it("leaves every other action's command exactly as it was (10.2)", async () => {
      await setSwitch(ids.plug, "tapo.action.switch", true);
      const id = await tryIt(ids.plug, "tapo.action.switch", { power: "on" });
      const stored = await action(id);
      const expected = await pool.query("SELECT app.bounded_command('tapo.action.switch', '{\"power\":\"on\"}'::jsonb) AS command");
      expect(stored.command).toEqual(expected.rows[0]!.command);
      expect(stored.stopping_condition).toEqual(expected.rows[0]!.command);
      await clearActions(ids.plug);
    });
  });

  it("gives the Gateway the camera's views and ranges in its device list, and no secret", async () => {
    const listed = await pool.query("SELECT provider_id, views, ranges, way FROM app.list_gateway_devices($1)", [gateway.digest]);
    const camera = listed.rows.find((row) => row.provider_id === ids.camera);
    expect(camera.views).toEqual([
      { name: "The gate", pan: 0.25, tilt: -0.5 },
      { name: "The gate 2", pan: 0.6, tilt: 0, preset: "p1" },
    ]);
    expect(camera.ranges).toEqual([
      { capability: FREE, setting: "pan", smallest: -0.5, largest: 0.5 },
      { capability: FREE, setting: "tilt", smallest: -1, largest: 0 },
    ]);
    expect(camera.way.features).toMatchObject({ "pan-tilt": LOOK, "free-pan-tilt": FREE, position: POSITION });
    expect(listed.rows.find((row) => row.provider_id === ids.plug)).toMatchObject({ views: [], ranges: [] });
    expect(JSON.stringify(listed.rows)).not.toMatch(/password|secret"/iu);
  });

  it("shows when the camera last moved on its own on the World's snapshot (9.2)", async () => {
    await pool.query(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'steer-test', 'unavailable', $4,
        '{"summary":"Moved on its own.","movedBy":"itself","value":{"pan":0.1,"tilt":0}}'::jsonb, $5)
    `, [seed.organization, seed.environment, ids.camera, POSITION, `steer-test-own-${Date.now()}`]);
    const steering = await runner.run(asOwner("tenant_read"), async (repositories) =>
      (await repositories.world.loadWorkspace(seed.environment))?.devices.find((device) => device.providerId === ids.camera)?.steering);
    expect(steering?.lastOwnMoveAt).not.toBeNull();
    expect(steering?.ranges).toHaveLength(2);
    // Its recent stills that carry a position, newest first, at most six: what the owner saves a view from.
    expect(steering?.recentStills?.length).toBeGreaterThan(0);
    expect(steering?.recentStills?.length).toBeLessThanOrEqual(6);
    expect(steering?.recentStills?.[0]).toMatchObject({ pan: expect.any(Number), tilt: expect.any(Number), mediaId: expect.any(String) });
  });

  // A throwaway database of its own, so the shared test database is never touched. It is made once and kept
  // (migrating is a no-op the next time); the Down section runs inside a transaction that is rolled back.
  it("applies to a fresh database, and its Down Migration puts the earlier state back", async () => {
    const admin = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      const found = await admin.query("SELECT 1 FROM pg_database WHERE datname = $1", [DOWN_CHECK_DATABASE]);
      if (found.rowCount === 0) await admin.query(`CREATE DATABASE ${DOWN_CHECK_DATABASE}`);
    } finally {
      await admin.end();
    }
    const url = new URL(databaseUrl!);
    url.pathname = `/${DOWN_CHECK_DATABASE}`;
    execFileSync("npx", ["node-pg-migrate", "up", "--migrations-dir", "migrations", "--database-url-var", "STEER_DOWN_CHECK_URL"], {
      cwd: fileURLToPath(new URL("..", import.meta.url)), env: { ...process.env, STEER_DOWN_CHECK_URL: url.toString() }, stdio: "pipe",
      // Every migration prints its SQL; together they are more than the default 1 MB.
      maxBuffer: 64 * 1024 * 1024,
    });
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const check = new Pool({ connectionString: url.toString(), max: 1 });
    const client = await check.connect();
    const snapshot = async () => ({
      tables: (await client.query("SELECT 1 FROM pg_class WHERE oid IN (to_regclass('app.device_view'), to_regclass('app.action_setting_range'))")).rowCount,
      trigger: (await client.query("SELECT 1 FROM pg_trigger WHERE tgname = 'action_record_resolve_device_settings'")).rowCount,
      features: (await client.query<{ keys: string[] }>(
        "SELECT array(SELECT jsonb_object_keys(features) ORDER BY 1) AS keys FROM catalog.connection_protocol WHERE slug = 'rtsp-onvif'")).rows[0]!.keys,
      capabilities: (await client.query<{ n: number }>(
        "SELECT jsonb_array_length(capability_definitions) AS n FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'")).rows[0]!.n,
      listColumns: (await client.query("SELECT 1 FROM pg_proc WHERE proname = 'list_gateway_devices' AND 'views' = ANY(proargnames)")).rowCount,
      claimChecksRange: (await client.query<{ source: string }>(
        "SELECT pg_get_functiondef('app.claim_device_action()'::regprocedure) AS source")).rows[0]!.source.includes("owner_range_refusal"),
      indexes: (await client.query("SELECT 1 FROM pg_class WHERE relname IN ('observation_position_still_idx', 'observation_own_move_idx')")).rowCount,
    });
    try {
      const before = await snapshot();
      // Migration 077 (the test ladder) adds take-picture after 072, so it is in both snapshots: 072's Down leaves it.
      expect(before).toEqual({ tables: 2, trigger: 1, features: ["free-pan-tilt", "motion", "pan-tilt", "position", "still", "take-picture"], capabilities: 6, listColumns: 1,
        claimChecksRange: true, indexes: 2 });
      await client.query("BEGIN");
      // 097 came later and refuses 072's event trigger with no reports, so its Down runs first, as a real rollback would.
      await client.query(laterTriggersDown());
      await client.query(down);
      const after = await snapshot();
      await client.query("ROLLBACK");
      expect(after).toEqual({ tables: 0, trigger: 0, features: ["motion", "pan-tilt", "still", "take-picture"], capabilities: 3, listColumns: 0,
        claimChecksRange: false, indexes: 0 });
      expect(await snapshot()).toEqual(before);
      // 077's own Down takes the picture action back out and leaves 072's state as it was.
      const ladder = readFileSync(LADDER_MIGRATION, "utf8");
      await client.query("BEGIN");
      await client.query(ladder.slice(ladder.indexOf("-- Down Migration")));
      const withoutLadder = await snapshot();
      const tryChecksSwitch = (await client.query<{ source: string }>(
        "SELECT pg_get_functiondef(p.oid) AS source FROM pg_proc AS p WHERE p.proname = 'try_device_action'")).rows[0]!.source;
      await client.query("ROLLBACK");
      expect(withoutLadder).toEqual({ ...before, features: ["free-pan-tilt", "motion", "pan-tilt", "position", "still"], capabilities: 5 });
      expect(tryChecksSwitch).toContain("IF NOT capability.owner_enabled THEN");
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
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Steer cameras test%'");
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const principalIds = gateways.rows.map((row) => row.service_principal_id);
  const providers = await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Steer cameras test%'");
  const providerIds = [providers.rows.map((row) => row.id)];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.device_view WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.action_setting_range WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.channel_message WHERE sender_label = 'Steer test Mate'");
  await pool.query("DELETE FROM app.mate WHERE display_name = 'Steer test Mate'");
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", providerIds);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.environment WHERE name LIKE 'Steer cameras test%'");
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.operator]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.operator]);
}

/** The Down section of 1762100000097 (Pass on readings that changed), whose trigger check refuses older entries. */
function laterTriggersDown(): string {
  const sql = readFileSync(LATER_TRIGGERS_MIGRATION, "utf8");
  return sql.slice(sql.indexOf("-- Down Migration"));
}
