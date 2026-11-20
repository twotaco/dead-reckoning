import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import * as fc from "fast-check";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { parseInventory } from "./controllers.js";

const via = fc.constantFrom("board", "camera", "usb", "i2c", "wifi");
const model = fc.constantFrom("irobot-roomba-960", "raspberry-pi-camera", "bme280", "raspberry-pi-zero-w");
const check = fc.record({ capability: fc.constantFrom("local.telemetry.robot-state", "local.video.still"), ok: fc.boolean(),
  result: fc.string({ maxLength: 40 }), reason: fc.constantFrom(undefined, "unreachable", "login", "other") });
const part = fc.record({ via, model, description: fc.constant("A part"), checks: fc.array(check, { maxLength: 4 }) });

describe("Property 2: the signature holds what is attached, never a check", () => {
  it("is the same for the same parts whatever their checks say", () => {
    fc.assert(fc.property(fc.array(part, { minLength: 1, maxLength: 4 }), fc.array(fc.array(check, { maxLength: 4 }), { maxLength: 4 }), (parts, other) => {
      const changed = parts.map((item, index) => ({ ...item, checks: other[index] ?? [] }));
      expect(parseInventory({ parts: changed }).signature).toBe(parseInventory({ parts }).signature);
    }));
  });

  it("differs when a part is added, removed, or another model", () => {
    fc.assert(fc.property(fc.array(part, { minLength: 1, maxLength: 3 }), part, (parts, extra) => {
      const base = parseInventory({ parts }).signature;
      expect(parseInventory({ parts: [...parts, extra] }).signature).not.toBe(base);
      expect(parseInventory({ parts: parts.slice(0, -1) }).signature).not.toBe(base);
      const first = parts[0]!;
      const swapped = { ...first, model: first.model === "bme280" ? "irobot-roomba-960" : "bme280" };
      expect(parseInventory({ parts: [swapped, ...parts.slice(1)] }).signature).not.toBe(base);
    }));
  });

  it("keeps only the reasons unreachable and login, and only on a failed check", () => {
    fc.assert(fc.property(check, (one) => {
      const [kept] = parseInventory({ parts: [{ via: "wifi", model: "bme280", description: "x", checks: [one] }] }).parts[0]!.checks;
      const allowed = !one.ok && (one.reason === "unreachable" || one.reason === "login");
      expect(kept?.reason).toBe(allowed ? one.reason : undefined);
    }));
  });
});

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const seed = { organization: "70adca9e-1562-4f58-bc85-d810278f33c1", environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc", agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b" };
const LOCK = "7e000000-0000-4000-8000-0000000000e1";
const MATE = "7e000000-0000-4000-8000-0000000000e2";
const SENSES = ["tuya.event.doorbell", "tuya.event.unlock-password", "tuya.event.hijack", "tuya.reading.battery-state"] as const;

describeDatabase("Property 3: no Mate is ever given a Hidden_Sense", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const owner: VerifiedPrincipalContext = { principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
    organizationId: seed.organization, environmentIds: [seed.environment], operation: "action_approval" };
  const agent: VerifiedPrincipalContext = { principalId: seed.agent, principalType: "background_agent",
    organizationId: seed.organization, environmentIds: [seed.environment], operation: "character_write" };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup();
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Tidy property lock')",
      [LOCK, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [LOCK, seed.organization, seed.environment]);
    for (const name of SENSES) {
      await pool.query("INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind) VALUES ($1, $2, $3, $4, 'read')",
        [seed.organization, seed.environment, LOCK, name]);
      await pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
          source_time_status, observation_type, fact, idempotency_key)
        VALUES ($1, $2, $3, 'installed_device', 'tidy-property', 'unavailable', $4, $5::jsonb, $6)`,
        [seed.organization, seed.environment, LOCK, name, JSON.stringify({ capability: name, summary: name, value: 1 }), `tidy-property-${name}`]);
    }
    await pool.query("INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES ($1, $2, $3, 'Tidy property Mate', '{}'::jsonb, '{}'::jsonb)",
      [MATE, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, MATE, LOCK]);
  });

  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  async function cleanup(): Promise<void> {
    const db = pool;
    await db.query("DELETE FROM app.embodiment WHERE mate_id = $1", [MATE]);
    await db.query("DELETE FROM app.mate WHERE id = $1", [MATE]);
    await db.query("DELETE FROM app.observation WHERE provider_id = $1", [LOCK]);
    await db.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [LOCK]);
    await db.query("DELETE FROM app.installed_device WHERE provider_id = $1", [LOCK]);
    await db.query("DELETE FROM app.provider WHERE id = $1", [LOCK]);
  }

  it("leaves exactly the hidden senses out of abilities, triggers, latest and unreported readings", async () => {
    await fc.assert(fc.asyncProperty(fc.subarray([...SENSES]), async (hidden) => {
      for (const name of SENSES) {
        await runner.run(owner, (repositories) => repositories.worldSetup.setCapabilityHidden(seed.environment, LOCK, name, hidden.includes(name)));
      }
      const seen = await runner.run(agent, async (repositories) => {
        const body = (await repositories.channel.crew(seed.environment)).find((mate) => mate.id === MATE)?.body;
        const routing = await repositories.channel.routing(seed.environment, LOCK);
        const between = await repositories.channel.readingsBetween(seed.environment, LOCK, null, new Date(Date.now() + 60_000).toISOString(), 50);
        return [body?.capabilities.map((item) => item.name) ?? [], body?.latest.map((item) => item.observationType) ?? [],
          routing?.capabilities.map((item) => item.name) ?? [], between.map((item) => item.observationType)];
      });
      const shown = SENSES.filter((name) => !hidden.includes(name)).sort();
      for (const list of seen) expect([...new Set(list)].sort()).toEqual(shown);
    }), { numRuns: 12 });
  });
});
