import { randomBytes, createHash } from "node:crypto";

import * as fc from "fast-check";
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
const ids = Object.freeze({
  mine: "7d200000-0000-4000-8000-000000000001",
  other: "7d200000-0000-4000-8000-000000000002",
  otherWorld: "7d200000-0000-4000-8000-0000000000e1",
  foreign: "7d200000-0000-4000-8000-000000000003",
});
const FIND = "local.action.find";
const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("PostgreSQL: linking a result to an action (property)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let action: string;
  let foreignAction: string;
  const observations = new Map<string, string>();

  async function device(id: string, alias: string, environment: string) {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, environment, alias]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [id, seed.organization, environment]);
    return (await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                              VALUES ($1, $2, $3, $4, 'physical_action') RETURNING id`, [seed.organization, environment, id, FIND])).rows[0].id as string;
  }
  async function observe(providerId: string, environment: string, key: string) {
    const row = await pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'result-property', 'unavailable', 'test', '{}'::jsonb, $4) RETURNING id`, [seed.organization, environment, providerId, key]);
    observations.set(key, row.rows[0].id);
    return row.rows[0].id as string;
  }
  const cleanup = async () => {
    const devices = [[ids.mine, ids.other, ids.foreign]];
    await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
    await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1)", devices);
    const principals = await pool.query("SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
    await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
    await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
    const principalIds = [principals.rows.map((row) => row.service_principal_id)];
    await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principalIds);
    await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principalIds);
    await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
    await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup();
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Result property other world')", [ids.otherWorld, seed.organization]);
    await device(ids.mine, "Result property mine", seed.environment);
    await device(ids.other, "Result property other", seed.environment);
    const capability = await device(ids.foreign, "Result property foreign", ids.otherWorld);
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.mine, sha(code), new Date(Date.now() + 60_000)));
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(token)]);
    action = await runner.run(asOwner("action_approval"), (repositories) => repositories.deviceActions.tryAction(seed.environment, ids.mine, FIND, {}));
    await pool.query("UPDATE app.action_record SET command_status = 'sent', finished_at = now(), outcome = 'successful' WHERE id = $1", [action]);
    foreignAction = (await pool.query(`INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, requested_by, purpose,
        parameters, stopping_condition, intended_result, approval_status, approval, command, expires_at, command_status)
      VALUES ($1, $2, $3, $4, 'owner', 'test', '{}', '{}', '{}', 'approved', '{}', '{"action":"find"}', now() + interval '10 minutes', 'sent') RETURNING id`,
      [seed.organization, ids.otherWorld, ids.foreign, capability])).rows[0].id;
  });
  afterAll(async () => { await cleanup(); await pool.end(); });

  // Property 4: An Observation links to an action only when it names that device's own action in that World.
  // Validates: Requirements 5.3, 5.9
  it("links only an Observation of the action's own device, and only to that device's own action in the World", async () => {
    let run = 0;
    await fc.assert(fc.asyncProperty(
      fc.constantFrom("mine", "other", "foreign"), fc.constantFrom("mine", "foreign", "unknown"),
      async (from, names) => {
        run += 1;
        const source = { mine: ids.mine, other: ids.other, foreign: ids.foreign }[from];
        const observation = await observe(source, from === "foreign" ? ids.otherWorld : seed.environment, `r${run}`);
        const target = { mine: action, foreign: foreignAction, unknown: "7d200000-0000-4000-8000-0000000000ff" }[names];
        await pool.query("UPDATE app.action_record SET result_observation_id = NULL WHERE id = ANY($1)", [[action, foreignAction]]);
        const client = await pool.connect();
        let linked = true;
        try {
          await client.query("BEGIN");
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          await client.query("SELECT set_config('app.principal_id', $1, true)", [seed.agent]);
          await client.query("SELECT set_config('app.principal_type', 'background_agent', true)");
          await client.query("SELECT set_config('app.organization_id', $1, true)", [seed.organization]);
          await client.query("SELECT set_config('app.environment_ids', $1, true)", [JSON.stringify([seed.environment])]);
          await client.query("SELECT set_config('app.operation', 'character_write', true)");
          try { await client.query("SELECT app.record_action_result($1, $2)", [target, observation]); } catch (error) {
            expect((error as { code: string }).code).toBe("P0002");
            linked = false;
          }
          await client.query(linked ? "COMMIT" : "ROLLBACK");
        } finally { client.release(); }
        expect(linked).toBe(from === "mine" && names === "mine");
        const stored = (await pool.query("SELECT result_observation_id FROM app.action_record WHERE id = $1", [action])).rows[0].result_observation_id;
        expect(stored).toBe(linked ? observation : null);
      },
    ), { numRuns: 30 });
  });
});
