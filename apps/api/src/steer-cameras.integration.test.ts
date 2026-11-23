/**
 * Steer gateway cameras (task 3.4), end to end against PostgreSQL: the Gateway's routes for a camera that turns,
 * the owner's routes for views and ranges, and what a Mate is given. Runs only when POSTGRES_TEST_DATABASE_URL
 * points at an isolated PostgreSQL with every migration applied. Only the Supabase token check is a fixture.
 */
import { createHash, randomBytes } from "node:crypto";

import { crewMember } from "./channel-work.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";
import { LocalMissionControlService } from "./mission-control.js";
import { PgWorldDirectory, UserWorldsService, type SessionVerifier } from "./user-worlds.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "7d000000-0000-4000-8000-000000000001",
  world: "7d000000-0000-4000-8000-000000000002",
  admin: "7d000000-0000-4000-8000-000000000011",
  operator: "7d000000-0000-4000-8000-000000000012",
  agent: "7d000000-0000-4000-8000-000000000013",
  mate: "7d000000-0000-4000-8000-000000000021",
});
const LOOK = "onvif.ptz-control";
const FREE = "onvif.ptz-free";
const POSITION = "onvif.ptz-position";
const STILL = "rtsp.frame-observation";
const subjects: Record<string, string> = { "token-admin": "steer-api-admin", "token-operator": "steer-api-operator" };
const verifier: SessionVerifier = {
  verify: async (token) => {
    const subject = subjects[token];
    if (subject === undefined) throw new Error("bad token");
    return { subject };
  },
};
const as = (who: string) => ({ authorization: `Bearer token-${who}` });
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner = (operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: ids.admin, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: ids.organization, environmentIds: [ids.world], operation,
});
const agent: VerifiedPrincipalContext = {
  principalId: ids.agent, principalType: "background_agent", organizationId: ids.organization,
  environmentIds: [ids.world], operation: "character_write",
};

describeDatabase("Steer gateway cameras: the API against PostgreSQL", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateways: GatewayService;
  let api: ReturnType<typeof createApi>;
  let token: string;
  const added = { camera: "", plug: "" };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Steer API Org')", [ids.organization]);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Steer API World')", [ids.world, ids.organization]);
    for (const [key, id, role] of [["admin", ids.admin, "administrator"], ["operator", ids.operator, "operator"]] as const) {
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [id, `steer-api-${key}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, $3)", [ids.organization, id, role]);
    }
    await pool.query(`INSERT INTO app.service_principal (id, organization_id, kind, token_subject)
                      VALUES ($1, $2, 'background_agent', 'steer-api-background-agent')`, [ids.agent, ids.organization]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)",
      [ids.organization, ids.agent, ids.world]);
    gateways = new GatewayService(pool, new ControllerService(pool, runner));
    const code = randomBytes(18).toString("base64url");
    const gatewayId = await runner.run(owner(), (repositories) =>
      repositories.gateways.add(ids.world, "Steer API home", sha(code), new Date(Date.now() + 60_000)));
    token = (await gateways.pair({ code, computer: "macOS 11", speaks: [{ protocol: "rtsp-onvif", version: 1 }] })).token;
    for (const [key, model] of [["camera", "tplink-tapo-c520ws"], ["plug", "tapo-p105"]] as const) {
      added[key] = await runner.run(owner(), (repositories) =>
        repositories.worldSetup.addDevice(ids.world, { alias: `Steer API ${key}`, model, gatewayId }));
    }
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'Steer API Mate', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, ids.organization, ids.world]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [ids.organization, ids.world, ids.mate, added.camera]);
    const users = new UserWorldsService(verifier, new PgWorldDirectory(pool), runner);
    api = createApi({
      missionControl: new LocalMissionControlService(), users, gateways,
      publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
      publicOrigin: "https://animates.test",
    });
  });

  afterAll(async () => {
    await api?.close();
    await cleanup(pool);
    await pool.end();
  });

  const capability = async (name: string) =>
    (await pool.query("SELECT status, owner_enabled, observed_result FROM app.provider_capability WHERE provider_id = $1 AND name = $2", [added.camera, name])).rows[0];
  const observe = (key: string, type: string, fact: Record<string, unknown>, mediaIds: string[] = []) =>
    gateways.observe(token, added.camera, { key, observationType: type, at: new Date().toISOString(), fact: { capability: type, ...fact }, mediaIds });
  const cameraOf = (body: { smallWorld: { devices: { id: string }[] } }) => body.smallWorld.devices.find((device) => device.id === added.camera) as
    unknown as { steering: { views: { id: string; name: string }[]; ranges: unknown[]; position: unknown } };

  it("lists the camera with its turning features, and stores a turning check without making it Available (1.4, 1.6)", async () => {
    const [listed] = (await gateways.devices(token, "rtsp-onvif@1")).filter((device) => device.id === added.camera);
    expect(listed).toMatchObject({ features: { "pan-tilt": LOOK, "free-pan-tilt": FREE, position: POSITION }, views: [], ranges: [] });
    await gateways.checks(token, added.camera, { agentVersion: "0.4.0", checks: [
      { capability: LOOK, ok: true, result: "The camera can make an absolute move in its generic pan and tilt space." },
      { capability: POSITION, ok: true, result: "pan 0.25, tilt -0.50" },
    ], presets: [{ token: "p1", name: "Drive", pan: -0.5, tilt: 0 }, { token: "p2", name: "Unset", pan: null, tilt: null }] });
    expect(await capability(LOOK)).toMatchObject({ status: "unverified", observed_result: expect.stringContaining("absolute move") });
    expect(await capability(POSITION)).toMatchObject({ status: "available" });
    const views = await pool.query("SELECT name, source, preset_token FROM app.device_view WHERE provider_id = $1", [added.camera]);
    expect(views.rows).toEqual([{ name: "Drive", source: "camera_preset", preset_token: "p1" }]);
  });

  it("refuses presets that are malformed, or from a device that does not turn (3.2)", async () => {
    await expect(gateways.checks(token, added.camera, { checks: [], presets: [{ token: "p9", name: "x", pan: 3, tilt: 0 }] }))
      .rejects.toMatchObject({ code: "invalid_input" });
    await expect(gateways.checks(token, added.plug, { checks: [], presets: [] })).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("lets the owner save a view from a still with a position, rename it, set a range; and no other member (3.1, 3.4, 3.6, 5.4, 5.8)", async () => {
    const still = await observe("still-1", STILL, { summary: "A routine still.", position: { pan: 0.25, tilt: -0.5 } });
    await observe("pos-1", POSITION, { summary: "Pointing at pan 0.25, tilt -0.50.", value: { pan: 0.25, tilt: -0.5 }, movedBy: "itself" });
    const base = `/api/worlds/${ids.world}/devices/${added.camera}`;
    const refused = await api.inject({ method: "POST", url: `${base}/views`, headers: as("operator"), payload: { name: "The gate", observationId: still.observation.id } });
    expect(refused.statusCode).toBe(403);
    const saved = await api.inject({ method: "POST", url: `${base}/views`, headers: as("admin"), payload: { name: "The gate", observationId: still.observation.id } });
    expect(saved.statusCode).toBe(200);
    const view = cameraOf(saved.json()).steering.views.find((item) => item.name === "The gate")!;
    expect(cameraOf(saved.json()).steering.position).toEqual({ pan: 0.25, tilt: -0.5 });
    const renamed = await api.inject({ method: "PATCH", url: `${base}/views/${view.id}`, headers: as("admin"), payload: { name: "Front gate" } });
    expect(cameraOf(renamed.json()).steering.views.map((item) => item.name)).toEqual(["Drive", "Front gate"]);
    const duplicate = await api.inject({ method: "PATCH", url: `${base}/views/${view.id}`, headers: as("admin"), payload: { name: "drive" } });
    expect(duplicate.statusCode).toBe(400);
    expect(duplicate.json()).toMatchObject({ message: "This device already has a view called drive." });
    const ranged = await api.inject({ method: "PUT", url: `${base}/ranges/${FREE}/pan`, headers: as("admin"), payload: { smallest: -0.5, largest: 0.5 } });
    expect(cameraOf(ranged.json()).steering.ranges).toEqual([{ capability: FREE, setting: "pan", smallest: -0.5, largest: 0.5 }]);
    expect((await api.inject({ method: "PUT", url: `${base}/ranges/${FREE}/pan`, headers: as("operator"), payload: { smallest: 0, largest: 0.1 } })).statusCode).toBe(403);
    expect((await api.inject({ method: "PUT", url: `${base}/ranges/${FREE}/pan`, headers: as("admin"), payload: { smallest: "a", largest: 0.1 } })).statusCode).toBe(400);
    const gone = await api.inject({ method: "DELETE", url: `${base}/views/${view.id}`, headers: as("admin") });
    expect(cameraOf(gone.json()).steering.views.map((item) => item.name)).toEqual(["Drive"]);
    expect((await api.inject({ method: "DELETE", url: `${base}/views/${view.id}`, headers: as("admin") })).statusCode).toBe(404);
    // The operator sees the views and when it last moved on its own.
    const seen = await api.inject({ method: "GET", url: `/api/worlds/${ids.world}`, headers: as("operator") });
    expect(cameraOf(seen.json()).steering).toMatchObject({ views: [{ name: "Drive" }], lastOwnMoveAt: expect.any(String), movesOnItsOwn: true });
  });

  it("gives the camera's Mate its view names, and a free look's whole range where none is saved (4.3, 4.5)", async () => {
    const crew = await runner.run(agent, (repositories) => repositories.channel.crew(ids.world));
    const member = crewMember(crew.find((mate) => mate.id === ids.mate)!);
    expect(member.actions.find((action) => action.id === LOOK)?.settings?.view).toEqual({ type: "view", label: "View", choices: ["Drive"] });
    expect(member.actions.find((action) => action.id === FREE)?.settings).toMatchObject({
      pan: { min: -0.5, max: 0.5 }, tilt: { min: -1, max: 1 },
    });
    expect(member.actions.find((action) => action.id === FREE)?.settings?.tilt).not.toHaveProperty("note");
  });

  it("claims a look for its camera, takes its result with the position evidence, and judges it from the position (6.1, 6.4, 8.4)", async () => {
    const actionId = await runner.run(owner("action_approval"), (repositories) =>
      repositories.deviceActions.tryAction(ids.world, added.camera, LOOK, { view: "drive", seconds: 10 }));
    expect(await gateways.claim(token, added.plug)).toBeNull();
    const claimed = await gateways.claim(token, added.camera);
    expect(claimed).toMatchObject({ actionId, command: { action: "camera-look", view: "Drive", seconds: 10, pan: -0.5, tilt: 0, preset: "p1" } });
    // The Gateway is told who asked, so it holds only a Mate's free look to the owner's range (Requirement 12.6).
    expect(claimed).toMatchObject({ requestedBy: "owner" });
    const still = await observe("look-still", STILL, { summary: "Looking at Drive.", position: { pan: -0.5, tilt: 0 }, answersAction: actionId });
    await observe("look-pos", POSITION, { summary: "Pointing at Drive.", value: { pan: -0.5, tilt: 0 }, forAction: actionId, movedBy: "gateway" });
    await gateways.finish(token, added.camera, actionId, { claimId: claimed!.claimId, sent: "sent", outcome: "inconclusive", response: {
      summary: "Turned to Drive and took a still.",
      evidence: { capability: POSITION, value: { pan: -0.5, tilt: 0 }, before: { pan: 0.25, tilt: -0.5 }, wanted: { pan: -0.5, tilt: 0 }, at: new Date().toISOString() },
    } });
    const stored = await pool.query("SELECT outcome, command_status, device_response FROM app.action_record WHERE id = $1", [actionId]);
    expect(stored.rows[0]).toMatchObject({ outcome: "successful", command_status: "sent",
      device_response: { evidence: { capability: POSITION, value: { pan: -0.5, tilt: 0 } } } });
    await runner.run(agent, (repositories) => repositories.deviceActions.recordActionResult(actionId, still.observation.id));
  });

  async function cleanup(db: Pool): Promise<void> {
    const found = await db.query<{ id: string; service_principal_id: string }>("SELECT id, service_principal_id FROM app.gateway WHERE organization_id = $1", [ids.organization]);
    const gatewayIds = [found.rows.map((row) => row.id)];
    const principalIds = [[...found.rows.map((row) => row.service_principal_id), ids.agent]];
    for (const table of ["action_record", "device_view", "action_setting_range", "embodiment", "channel_message", "mate_thought", "character_turn",
      "pending_work", "observation", "media_object", "device_inventory", "provider_capability"]) {
      await db.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
    }
    await db.query("DELETE FROM app.mate WHERE organization_id = $1", [ids.organization]);
    await db.query("UPDATE app.installed_device SET gateway_id = NULL WHERE organization_id = $1", [ids.organization]);
    await db.query("DELETE FROM app.gateway_status_event WHERE gateway_id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
    await db.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
    await db.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
    await db.query("DELETE FROM app.installed_device_part WHERE organization_id = $1", [ids.organization]);
    await db.query("DELETE FROM app.installed_device WHERE organization_id = $1", [ids.organization]);
    await db.query("DELETE FROM app.provider WHERE organization_id = $1", [ids.organization]);
    for (const table of ["membership", "world_event_sequence", "world_summary", "environment"]) {
      await db.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
    }
    await db.query("DELETE FROM app.app_user WHERE auth_subject LIKE 'steer-api-%'");
    await db.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
  }
});
