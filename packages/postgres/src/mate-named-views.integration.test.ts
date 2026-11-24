import { createHash, randomBytes, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

// A Mate learns its own Body, group 4: a Mate names its own views (Requirement 5).
const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000080_a_mate_learns_its_own_body.sql", import.meta.url);

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = {
  mate: "7d840000-0000-4000-8000-0000000000a1",
  plugMate: "7d840000-0000-4000-8000-0000000000a2",
  camera: "",
  other: "",
  plug: "",
};
const NAME = "Mate names views test";
const LOOK = "onvif.ptz-control";
const STILL = "rtsp.frame-observation";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

describeDatabase("PostgreSQL: a Mate learns its own Body, group 4 (a Mate names its own views)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateway: { id: string; digest: Buffer };
  let stills = 0;

  async function pairedGateway(name: string) {
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const id = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.gateways.add(seed.environment, name, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    return { id, digest: sha(token) };
  }

  const addDevice = (alias: string, model: string) => runner.run(asOwner("tenant_admin"), (repositories) =>
    repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} ${alias}`, model, gatewayId: gateway.id }));

  /** A still Observation of the device, with the position it was taken at when one is given. */
  async function addStill(providerId: string, position?: { pan: number; tilt: number }): Promise<string> {
    stills += 1;
    const fact = { summary: "A still.", ...(position === undefined ? {} : { position }) };
    return (await pool.query<{ id: string }>(`
      INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, media_ids, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'mate-names-views', 'unavailable', $4, $5::jsonb, $6::jsonb, $7) RETURNING id
    `, [seed.organization, seed.environment, providerId, STILL, JSON.stringify(fact), JSON.stringify([randomUUID()]), `mate-names-views-${stills}-${randomUUID()}`])).rows[0]!.id;
  }

  const name = (view: string, observationId: string, mateId = ids.mate, context = asAgent) =>
    runner.run(context, (repositories) => repositories.deviceActions.mateSaveView(seed.environment, { mateId, name: view, observationId }));
  const viewOf = async (id: string) => (await pool.query(
    "SELECT name, pan::float AS pan, tilt::float AS tilt, source, saved_by, saved_by_mate_id, still_observation_id, still_media_id FROM app.device_view WHERE id = $1",
    [id])).rows[0];
  const clearViews = () => pool.query("DELETE FROM app.device_view WHERE provider_id = ANY($1)", [[ids.camera, ids.other]]);

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    gateway = await pairedGateway(`${NAME} home`);
    ids.camera = await addDevice("camera", "tplink-tapo-c520ws");
    ids.other = await addDevice("other camera", "tplink-tapo-c520ws");
    ids.plug = await addDevice("plug", "tapo-p105");
    for (const [mateId, providerId] of [[ids.mate, ids.camera], [ids.plugMate, ids.plug]] as const) {
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [mateId, seed.organization, seed.environment, `${NAME} Mate ${mateId.slice(-2)}`]);
      await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
        [seed.organization, seed.environment, mateId, providerId]);
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("saves a view from a still of its own Body with a position, recording the Mate and no person (5.1, 5.2)", async () => {
    await clearViews();
    const still = await addStill(ids.camera, { pan: -0.4, tilt: 0.2 });
    const id = await name("  The hill  ", still);
    expect(await viewOf(id)).toMatchObject({
      name: "The hill", pan: -0.4, tilt: 0.2, source: "still", saved_by: null, saved_by_mate_id: ids.mate,
      still_observation_id: still, still_media_id: expect.any(String),
    });
    // The device page names the Mate; an owner's view names nobody.
    await runner.run(asOwner("action_approval"), (repositories) =>
      repositories.deviceActions.saveView(seed.environment, ids.camera, "The gate", still));
    const views = await runner.run(asOwner("tenant_read"), async (repositories) =>
      (await repositories.world.loadWorkspace(seed.environment))?.devices.find((device) => device.providerId === ids.camera)?.steering?.views);
    expect(views?.map((view) => [view.name, view.namedBy])).toEqual([["The gate", undefined], ["The hill", `${NAME} Mate a1`]]);
  });

  it("offers the view as one of its look's choices from the next turn, and gives it to the Gateway like any other (5.5)", async () => {
    await clearViews();
    await name("The woods", await addStill(ids.camera, { pan: 0.7, tilt: 0 }));
    const crew = await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment));
    const look = crew.find((mate) => mate.id === ids.mate)?.body?.capabilities.find((capability) => capability.name === LOOK);
    expect(look?.action?.settings?.view).toMatchObject({ type: "view", choices: ["The woods"] });
    const listed = await pool.query("SELECT provider_id, views FROM app.list_gateway_devices($1)", [gateway.digest]);
    expect(listed.rows.find((row) => row.provider_id === ids.camera)?.views).toEqual([{ name: "The woods", pan: 0.7, tilt: 0 }]);
  });

  it("refuses with the reason: a taken name in any case, a name too long, no position, another device's still, 20 views (5.3)", async () => {
    await clearViews();
    const still = await addStill(ids.camera, { pan: 0, tilt: 0 });
    await name("The hill", still);
    await expect(name("THE HILL", await addStill(ids.camera, { pan: 0.1, tilt: 0 })))
      .rejects.toMatchObject({ code: "invalid_input", message: "This device already has a view called THE HILL." });
    await expect(name("x".repeat(41), still)).rejects.toMatchObject({ code: "invalid_input", message: "A view's name is 1 to 40 characters." });
    await expect(name("   ", still)).rejects.toMatchObject({ code: "invalid_input" });
    await expect(name("Nowhere", await addStill(ids.camera)))
      .rejects.toMatchObject({ code: "invalid_input", message: "That picture does not say where you pointed, so it cannot be a view." });
    await expect(name("Elsewhere", await addStill(ids.other, { pan: 0, tilt: 0 })))
      .rejects.toMatchObject({ code: "not_found", message: "That picture is not one your own Body took." });
    await expect(name("Bad id", "not-an-id")).rejects.toMatchObject({ code: "not_found" });
    for (let n = 2; n <= 20; n += 1) await name(`View ${n}`, still);
    await expect(name("One more", still)).rejects.toMatchObject({ code: "invalid_input", message: "A device has at most 20 views; the owner removes one first." });
  });

  it("refuses a still outside a range the owner saved, so a view never looks past the Owner_Range; with none saved, any (review fix)", async () => {
    await clearViews();
    const range = (setting: string, smallest: number | null, largest: number | null) => runner.run(asOwner("action_approval"), (repositories) =>
      repositories.deviceActions.setRange(seed.environment, ids.camera, "onvif.ptz-free", setting, smallest, largest));
    await range("pan", -0.5, 0.5);
    await range("tilt", -0.2, 0.2);
    try {
      for (const position of [{ pan: 0.7, tilt: 0 }, { pan: 0, tilt: -0.3 }]) {
        await expect(name("Too far", await addStill(ids.camera, position)), JSON.stringify(position))
          .rejects.toMatchObject({ code: "invalid_input", message: "That picture is outside where the owner allows it to look." });
      }
      await name("Inside", await addStill(ids.camera, { pan: 0.5, tilt: -0.2 }));
      await range("pan", null, null);
      await range("tilt", null, null);
      await name("Far side", await addStill(ids.camera, { pan: 0.7, tilt: -0.3 }));
    } finally {
      await range("pan", null, null);
      await range("tilt", null, null);
    }
  });

  it("returns the view it already named from the same still on a retry, and changes nothing", async () => {
    await clearViews();
    const still = await addStill(ids.camera, { pan: 0.3, tilt: -0.1 });
    const first = await name("The pond", still);
    expect(await name("the pond", still)).toBe(first);
    expect((await pool.query("SELECT count(*)::int AS n FROM app.device_view WHERE provider_id = $1", [ids.camera])).rows[0].n).toBe(1);
  });

  it("refuses a Mate whose Body has no action that looks at a view, and anyone but the character agent (5.1)", async () => {
    await clearViews();
    const still = await addStill(ids.plug, { pan: 0, tilt: 0 });
    await expect(name("The hall", still, ids.plugMate))
      .rejects.toMatchObject({ code: "invalid_input", message: "Your Body has no action that looks at a view, so it has no views to name." });
    await expect(name("The hill", await addStill(ids.camera, { pan: 0, tilt: 0 }), ids.mate, asOwner("action_approval")))
      .rejects.toMatchObject({ code: "not_allowed" });
  });

  it("leaves renaming and removing a Mate's view to the owner, as any other (5.4)", async () => {
    await clearViews();
    const id = await name("The hill", await addStill(ids.camera, { pan: 0, tilt: 0.5 }));
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.renameView(seed.environment, id, "Mine")))
      .rejects.toMatchObject({ code: "not_allowed" });
    await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.removeView(seed.environment, id)))
      .rejects.toMatchObject({ code: "not_allowed" });
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.renameView(seed.environment, id, "The far hill"));
    expect(await viewOf(id)).toMatchObject({ name: "The far hill", saved_by_mate_id: ids.mate });
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.removeView(seed.environment, id));
    expect(await viewOf(id)).toBeUndefined();
  });

  it("tells a Mate that asks for a view its device does not have the views it has, and that it can name one itself (task 5.4)", async () => {
    await clearViews();
    const ask = (view: string) => runner.run(asAgent, (repositories) =>
      repositories.deviceActions.propose(seed.environment, ids.mate, LOOK, { view }, "A test.", null));
    await expect(ask("The pond")).rejects.toMatchObject({ code: "invalid_input",
      message: "No views are saved on this device yet; the owner saves them on its page, and you can name one from a picture you took that says where you pointed." });
    await name("The hill", await addStill(ids.camera, { pan: 0, tilt: 0 }));
    await expect(ask("The pond")).rejects.toMatchObject({ code: "invalid_input",
      message: "There is no view called The pond on this device; its views are: The hill; you can also name one from a picture you took that says where you pointed." });
    await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [ids.camera]);
  });

  describe("the migration", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const up = sql.slice(0, sql.indexOf("-- Down Migration"));
    const down = sql.slice(sql.indexOf("-- Down Migration"));

    it("adds the column and one definer function for the runtime role, and replaces none of the owner's view functions", () => {
      expect(up).toMatch(/ALTER TABLE app\.device_view ADD COLUMN saved_by_mate_id uuid;/u);
      expect(up).toMatch(/CREATE FUNCTION app\.mate_save_device_view\(target_environment_id uuid, saving_mate_id uuid, view_name text, from_observation_id uuid\)\nRETURNS uuid\nLANGUAGE plpgsql\nVOLATILE\nSECURITY DEFINER/u);
      expect(up).toMatch(/REVOKE ALL ON FUNCTION app\.mate_save_device_view\(uuid, uuid, text, uuid\) FROM PUBLIC;/u);
      expect(up).toMatch(/GRANT EXECUTE ON FUNCTION app\.mate_save_device_view\(uuid, uuid, text, uuid\) TO dead_reckoning_runtime;/u);
      expect(sql).not.toMatch(/FUNCTION app\.(save|rename|remove)_device_view\(/u);
      expect(sql).not.toMatch(/FUNCTION app\.list_gateway_devices\(/u);
      expect(down).toMatch(/DROP FUNCTION app\.mate_save_device_view\(uuid, uuid, text, uuid\);/u);
      expect(down).toMatch(/ALTER TABLE app\.device_view DROP COLUMN saved_by_mate_id;/u);
    });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>("SELECT id, service_principal_id FROM app.gateway WHERE name LIKE $1", [`${NAME}%`]);
  const gatewayIds = gateways.rows.map((row) => row.id);
  const principalIds = gateways.rows.map((row) => row.service_principal_id);
  const providerIds = (await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE $1", [`${NAME}%`])).rows.map((row) => row.id);
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.device_view WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [[ids.mate, ids.plugMate]]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", [gatewayIds]);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", [gatewayIds]);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", [providerIds]);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [providerIds]);
}
