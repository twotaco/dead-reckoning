import { createHash, randomBytes } from "node:crypto";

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
  robot: "7d100000-0000-4000-8000-000000000001",
  mate: "7d100000-0000-4000-8000-000000000002",
});
const RUN = "local.action.bounded-start-stop";

const sha = (value: string) => createHash("sha256").update(value).digest();
const asOwner = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

type NumberSetting = { type: "number"; min: number; max: number; default: number };
type ChoiceSetting = { type: "choice"; choices: string[]; default: string };
type Setting = NumberSetting | ChoiceSetting;

const numberSetting: fc.Arbitrary<NumberSetting> = fc.record({ min: fc.integer({ min: -200, max: 200 }), span: fc.integer({ min: 0, max: 300 }), at: fc.integer({ min: 0, max: 100 }) })
  .map(({ min, span, at }) => ({ type: "number" as const, min, max: min + span, default: min + Math.round((span * at) / 100) }));
const choiceSetting: fc.Arbitrary<ChoiceSetting> = fc.record({
  choices: fc.uniqueArray(fc.stringMatching(/^[a-z]{1,8}$/), { minLength: 1, maxLength: 5 }), at: fc.nat(),
}).map(({ choices, at }) => ({ type: "choice" as const, choices, default: choices[at % choices.length]! }));
const settings: fc.Arbitrary<Record<string, Setting>> = fc.dictionary(fc.constantFrom("alpha", "beta", "gamma"), fc.oneof(numberSetting, choiceSetting), { maxKeys: 3 });
const unit = fc.integer({ min: 0, max: 1000 });

const valueIn = (setting: Setting, at: number): number | string =>
  setting.type === "number" ? setting.min + Math.round(((setting.max - setting.min) * at) / 1000) : setting.choices[at % setting.choices.length]!;

describeDatabase("PostgreSQL: general actions (properties)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let messageId: string;

  const command = async (definition: Record<string, Setting>, requested: unknown) =>
    (await pool.query("SELECT app.action_command($1::jsonb, $2::jsonb) AS command",
      [JSON.stringify({ label: "x", do: "sweep", settings: definition, returns: "nothing" }), JSON.stringify(requested)])).rows[0].command as Record<string, unknown>;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', 'General actions property robot', 'inactive')`, [ids.robot, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [ids.robot, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                      VALUES ($1, $2, $3, $4, 'physical_action')`, [seed.organization, seed.environment, ids.robot, RUN]);
    const code = randomBytes(18).toString("base64url");
    await runner.run(asOwner("tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.robot, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi Zero W Rev 1.1')", [sha(code), sha(randomBytes(32).toString("base64url"))]);
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'General actions property Mate', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.robot]);
    messageId = (await runner.run(asAgent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: ids.mate, senderLabel: "General actions property Mate",
      addresseeMateIds: [], wakeReason: "heartbeat", body: "A test.", observationIds: [], mediaIds: [],
    }))).id;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  // Property 1: A stored command's settings are within the entry's ranges and choices, and every setting is present.
  // Validates: Requirements 3.1, 3.2, 3.3, 3.5
  it("builds a command whose settings are all present and within the entry, whatever was left out", async () => {
    await fc.assert(fc.asyncProperty(
      settings,
      fc.dictionary(fc.constantFrom("alpha", "beta", "gamma"), fc.oneof(unit, fc.constant(null)), { maxKeys: 3 }),
      async (definition, picks) => {
        // For each setting, a valid value, or nothing (left out, or null).
        const requested: Record<string, unknown> = {};
        const given = new Map<string, number | string>();
        for (const [name, setting] of Object.entries(definition)) {
          const pick = picks[name];
          if (pick === undefined) continue;
          if (pick === null) { requested[name] = null; continue; }
          requested[name] = valueIn(setting, pick);
          given.set(name, valueIn(setting, pick));
        }
        const stored = await command(definition, requested);
        expect(stored.action).toBe("sweep");
        expect(Object.keys(stored).filter((key) => key !== "action").sort()).toEqual(Object.keys(definition).sort());
        for (const [name, setting] of Object.entries(definition)) {
          const value = stored[name];
          if (setting.type === "number") {
            expect(typeof value).toBe("number");
            expect(value as number).toBeGreaterThanOrEqual(setting.min);
            expect(value as number).toBeLessThanOrEqual(setting.max);
          } else {
            expect(setting.choices).toContain(value);
          }
          expect(value).toBe(given.has(name) ? given.get(name) : setting.default);
        }
      },
    ), { numRuns: 60 });
  });

  // Property 2: A proposal with a setting outside its entry is never stored.
  // Validates: Requirements 3.1, 3.3, 3.5
  it("refuses a setting outside its entry, and stores nothing for a proposal that carries one", async () => {
    // Against any entry.
    await fc.assert(fc.asyncProperty(
      settings.filter((definition) => Object.keys(definition).length > 0),
      fc.nat(), fc.nat(), unit,
      async (definition, which, how, at) => {
        const names = Object.keys(definition);
        const name = names[which % names.length]!;
        const setting = definition[name]!;
        const outside: unknown[] = setting.type === "number"
          ? [setting.min - 1 - (at % 50), setting.max + 1 + (at % 50), String(setting.default), true, [setting.default], { n: 1 }]
          : [`${setting.choices.join("")}x`, 7, false, [setting.default]];
        const bad = outside[how % outside.length];
        await expect(command(definition, { [name]: bad })).rejects.toMatchObject({ code: "22023" });
        await expect(command(definition, { notASetting: 1 })).rejects.toMatchObject({ code: "22023" });
      },
    ), { numRuns: 60 });

    // Through the real proposal: the Roomba's run, and nothing stored.
    const count = async () => Number((await pool.query("SELECT count(*) AS n FROM app.action_record WHERE provider_id = $1", [ids.robot])).rows[0].n);
    const before = await count();
    await fc.assert(fc.asyncProperty(
      fc.oneof(
        fc.integer({ min: -1000, max: 9 }), fc.integer({ min: 121, max: 100_000 }),
        fc.string(), fc.boolean(), fc.constant([45]),
      ),
      async (seconds) => {
        await expect(runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
          seed.environment, ids.mate, RUN, { seconds }, "A test.", messageId))).rejects.toMatchObject({ code: "invalid_input" });
        expect(await count()).toBe(before);
      },
    ), { numRuns: 30 });
  });

  it("proposes the Roomba's run for any seconds inside its range and stores exactly those seconds", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 10, max: 120 }), async (seconds) => {
      const id = await runner.run(asAgent, (repositories) => repositories.deviceActions.propose(
        seed.environment, ids.mate, RUN, { seconds }, "A test.", messageId));
      expect((await pool.query("SELECT command FROM app.action_record WHERE id = $1", [id])).rows[0].command).toEqual({ action: "bounded-run", seconds });
      await pool.query("DELETE FROM app.action_record WHERE id = $1", [id]);
    }), { numRuns: 20 });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const devices = [[ids.robot]];
  await pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", devices);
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
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
}
