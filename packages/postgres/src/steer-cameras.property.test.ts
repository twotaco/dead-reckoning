import { createHash, randomBytes } from "node:crypto";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const MATE = "7c000000-0000-4000-8000-0000000000f9";
const NAME = "Steer property test";
const LOOK = "onvif.ptz-control";
const FREE = "onvif.ptz-free";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

const HUNDREDTH = fc.integer({ min: -100, max: 100 }).map((n) => n / 100);
const VIEW_NAMES = ["the gate", "Drive", "deck", "Pond", "shed"] as const;

describeDatabase("PostgreSQL: Steer gateway cameras, Property 2 (database half)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let camera: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    const code = randomBytes(18).toString("base64url");
    const token = randomBytes(32).toString("base64url");
    const gatewayId = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} home`, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, 'test', '[]'::jsonb)", [sha(code), sha(token)]);
    camera = await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, { alias: `${NAME} camera`, model: "tplink-tapo-c520ws", gatewayId }));
    await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.setSwitch(seed.environment, camera, FREE, true));
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'Steer property Mate', '{}'::jsonb, '{}'::jsonb)`, [MATE, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, MATE, camera]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  // Feature: steer-gateway-cameras, Property 2 (database half): nothing outside the owner's range or the saved views is ever stored
  // Steer gateway cameras, Requirement 12.6: the Owner_Range limits a Mate's free look; the owner's own Try it is held only
  // to the registry's range (all of HUNDREDTH lies inside it).
  it("stores an action only when its view is one of the device's and, for a Mate, every ownerRange value is inside the range, with the view's position (4.4, 5.5, 5.6, 12.6)", async () => {
    const saved = fc.uniqueArray(fc.record({ name: fc.constantFrom(...VIEW_NAMES), pan: HUNDREDTH, tilt: HUNDREDTH, preset: fc.option(fc.constantFrom("p1", "p2", "p3"), { nil: null }) }),
      { selector: (view) => view.name.toLowerCase(), maxLength: 4 })
      .map((views) => views.filter((view, index) => view.preset === null || views.findIndex((other) => other.preset === view.preset) === index));
    const range = fc.option(fc.tuple(HUNDREDTH, HUNDREDTH).map(([a, b]) => [Math.min(a, b), Math.max(a, b)] as const), { nil: null });
    const who = fc.constantFrom("owner" as const, "mate" as const);
    const request = fc.oneof(
      fc.record({ kind: fc.constant("look" as const), view: fc.constantFrom(...VIEW_NAMES, "THE GATE", "nowhere"), who }),
      fc.record({ kind: fc.constant("free" as const), pan: HUNDREDTH, tilt: HUNDREDTH, who }),
    );
    await fc.assert(fc.asyncProperty(saved, range, range, request, async (views, panRange, tiltRange, asked) => {
      await pool.query("DELETE FROM app.action_record WHERE provider_id = $1", [camera]);
      await pool.query("DELETE FROM app.device_view WHERE provider_id = $1", [camera]);
      await pool.query("DELETE FROM app.action_setting_range WHERE provider_id = $1", [camera]);
      for (const view of views) {
        await pool.query(`INSERT INTO app.device_view (organization_id, environment_id, provider_id, name, pan, tilt, source, preset_token)
                          VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
        [seed.organization, seed.environment, camera, view.name, view.pan, view.tilt, view.preset === null ? "still" : "camera_preset", view.preset]);
      }
      for (const [setting, bounds] of [["pan", panRange], ["tilt", tiltRange]] as const) {
        if (bounds === null) continue;
        await pool.query(`INSERT INTO app.action_setting_range (organization_id, environment_id, provider_id, capability_name, setting, smallest, largest)
                          VALUES ($1, $2, $3, $4, $5, $6, $7)`, [seed.organization, seed.environment, camera, FREE, setting, bounds[0], bounds[1]]);
      }
      const settings = asked.kind === "look" ? { view: asked.view } : { pan: asked.pan, tilt: asked.tilt };
      let stored: string | null = null;
      try {
        const capability = asked.kind === "look" ? LOOK : FREE;
        stored = asked.who === "owner"
          ? await runner.run(asOwner("action_approval"), (repositories) =>
            repositories.deviceActions.tryAction(seed.environment, camera, capability, settings))
          : await runner.run(asAgent, (repositories) =>
            repositories.deviceActions.propose(seed.environment, MATE, capability, settings, "Looking.", null as never));
      } catch (error) {
        expect((error as { code?: string }).code).toBe("invalid_input");
      }
      const count = await pool.query("SELECT count(*)::int AS n FROM app.action_record WHERE provider_id = $1", [camera]);
      if (asked.kind === "look") {
        const view = views.find((item) => item.name.toLowerCase() === asked.view.toLowerCase());
        expect(stored !== null).toBe(view !== undefined);
        expect(count.rows[0]!.n).toBe(view === undefined ? 0 : 1);
        if (view !== undefined) {
          const command = (await pool.query("SELECT command FROM app.action_record WHERE id = $1", [stored])).rows[0]!.command;
          expect(command).toMatchObject({ view: view.name, pan: view.pan, tilt: view.tilt });
          expect(command.preset).toBe(view.preset ?? undefined);
        }
      } else {
        // No range saved is the entry's whole range (4.5), which all of HUNDREDTH lies inside.
        const inside = (value: number, bounds: readonly [number, number] | null) => bounds === null || (value >= bounds[0] && value <= bounds[1]);
        const allowed = asked.who === "owner" || (inside(asked.pan, panRange) && inside(asked.tilt, tiltRange));
        expect(stored !== null).toBe(allowed);
        expect(count.rows[0]!.n).toBe(allowed ? 1 : 0);
      }
    }), { numRuns: 40 });
  }, 120_000);
});

async function cleanup(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Steer property test%'");
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const principalIds = gateways.rows.map((row) => row.service_principal_id);
  const providers = await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE 'Steer property test%'");
  const providerIds = [providers.rows.map((row) => row.id)];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1) OR mate_id = $2", [providerIds[0], MATE]);
  await pool.query("DELETE FROM app.embodiment WHERE mate_id = $1", [MATE]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [MATE]);
  await pool.query("DELETE FROM app.device_view WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.action_setting_range WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", providerIds);
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principalIds]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", providerIds);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", providerIds);
}
