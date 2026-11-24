import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

/**
 * A Mate learns its own Body, Requirements 3.3 and 3.4, as a property over any sequence of learning, replacing and
 * removing. The 8 per capability and the 24 given live only in `app.learn_body_fact` and `ChannelRepository`, so this
 * runs only with POSTGRES_TEST_DATABASE_URL.
 */

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const ids = Object.freeze({
  body: "7d900000-0000-4000-8000-000000000001",
  oldBody: "7d900000-0000-4000-8000-000000000002",
  mate: "7d900000-0000-4000-8000-0000000000a1",
  formerMate: "7d900000-0000-4000-8000-0000000000a2",
});
const CAPABILITIES = ["pi.camera.take-picture", "local.action.find", "local.action.bounded-start-stop", "respeaker.speaker.speak"];
const NAME = "Learns its body property test";
const PER_CAPABILITY = 8;
const GIVEN = 24;

const asOwner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "action_approval",
};
const asAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

/** One step: learn a fact about a capability (replacing one it holds about it, or not), or the owner removes one. */
const step = fc.oneof(
  { weight: 4, arbitrary: fc.record({ kind: fc.constant("learn" as const), capability: fc.integer({ min: 0, max: CAPABILITIES.length - 1 }), replaces: fc.option(fc.nat(), { nil: null }) }) },
  { weight: 1, arbitrary: fc.record({ kind: fc.constant("remove" as const), pick: fc.nat() }) },
);

describeDatabase("PostgreSQL: a Mate learns its own Body, Body_Knowledge as a property", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let picture: string;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    for (const [id, alias] of [[ids.body, `${NAME} body`], [ids.oldBody, `${NAME} old body`]] as const) {
      await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')`, [id, seed.organization, seed.environment, alias]);
    }
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'irobot-roomba-960'))`, [ids.body, seed.organization, seed.environment]);
    for (const part of ["raspberry-pi-camera", "respeaker-2mics-hat-v2"]) {
      await pool.query(`INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
                        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))`, [seed.organization, seed.environment, ids.body, part]);
    }
    for (const capability of CAPABILITIES) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, 'physical_action')`, [seed.organization, seed.environment, ids.body, capability]);
    }
    for (const [id, name] of [[ids.mate, `${NAME} Mate`], [ids.formerMate, `${NAME} former Mate`]] as const) {
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [id, seed.organization, seed.environment, name]);
    }
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.mate, ids.body]);
    picture = (await pool.query<{ id: string }>(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
        source_identity, source_time_status, observation_type, fact, media_ids, idempotency_key, received_at)
      VALUES ($1, $2, $3, 'installed_device', 'learns-its-body-property', 'unavailable', $4, '{"summary": "A picture."}'::jsonb,
        '[]'::jsonb, $5, now()) RETURNING id`,
    [seed.organization, seed.environment, ids.body, CAPABILITIES[0], `learns-its-body-property-${Date.now()}`])).rows[0]!.id;
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  const learn = (capability: string, fact: string, replaces: string | null) =>
    runner.run(asAgent, (repositories) => repositories.deviceActions.learnBodyFact(seed.environment, { mateId: ids.mate, capability, fact, observationIds: [picture], replaces }));
  const remove = (factId: string) => runner.run(asOwner, (repositories) => repositories.deviceActions.removeBodyFact(seed.environment, factId));
  const knowledge = async () => (await runner.run(asAgent, (repositories) => repositories.channel.crew(seed.environment)))
    .find((mate) => mate.id === ids.mate)?.body?.knowledge ?? [];

  // Feature: a-mate-learns-its-own-body, Property 6: A Mate is given only its own active Body_Facts about the Body it has now, newest first, at most 24, with at most 8 active per capability, whatever it learned, replaced or had removed
  it("gives a Mate its own newest active facts, at most 24 and at most 8 per capability, after any learning, replacing and removing", async () => {
    let words = 0;
    await fc.assert(fc.asyncProperty(fc.array(step, { maxLength: 40 }), async (steps) => {
      await pool.query("DELETE FROM app.body_fact WHERE provider_id = ANY($1)", [[ids.body, ids.oldBody]]);
      // The model: each capability's active facts, oldest first, and every fact retired by replacing, the limit or the owner.
      const active = new Map<string, string[]>(CAPABILITIES.map((capability) => [capability, []]));
      const order: string[] = [];
      const retired = new Set<string>();
      for (const next of steps) {
        if (next.kind === "learn") {
          const capability = CAPABILITIES[next.capability]!;
          const held = active.get(capability)!;
          const replaces = next.replaces === null || held.length === 0 ? null : held[next.replaces % held.length]!;
          words += 1;
          const id = await learn(capability, `Fact ${words} about ${capability}.`, replaces);
          if (replaces !== null) { held.splice(held.indexOf(replaces), 1); retired.add(replaces); }
          held.push(id);
          order.push(id);
          while (held.length > PER_CAPABILITY) retired.add(held.shift()!);
        } else {
          const all = [...active.values()].flat();
          if (all.length === 0) continue;
          const id = all[next.pick % all.length]!;
          await remove(id);
          for (const held of active.values()) if (held.includes(id)) held.splice(held.indexOf(id), 1);
          retired.add(id);
        }
      }
      // Newest of all, but not this Mate's on this Body: a Mate that wore it before, and this Mate on a Body it had before.
      await pool.query(`INSERT INTO app.body_fact (organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids)
                        VALUES ($1, $2, $3, $4, $5, 'A former Mate''s fact.', ARRAY[$6::uuid]), ($1, $2, $7, $8, $5, 'An old Body''s fact.', ARRAY[$6::uuid])`,
      [seed.organization, seed.environment, ids.formerMate, ids.body, CAPABILITIES[0], picture, ids.mate, ids.oldBody]);

      const given = await knowledge();
      const stillHeld = new Set([...active.values()].flat());
      const expected = order.filter((id) => stillHeld.has(id)).reverse().slice(0, GIVEN);
      expect(given.map((fact) => fact.id)).toEqual(expected);
      expect(given.length).toBeLessThanOrEqual(GIVEN);
      for (let n = 1; n < given.length; n += 1) expect(given[n - 1]!.at >= given[n]!.at).toBe(true);
      for (const fact of given) expect(retired.has(fact.id)).toBe(false);
      const perCapability = await pool.query<{ capability_name: string; n: number }>(`SELECT capability_name, count(*)::int AS n FROM app.body_fact
        WHERE mate_id = $1 AND provider_id = $2 AND retired_at IS NULL GROUP BY capability_name`, [ids.mate, ids.body]);
      for (const row of perCapability.rows) expect(row.n).toBeLessThanOrEqual(PER_CAPABILITY);
    }), { numRuns: 12 });
  }, 300_000);
});

async function cleanup(pool: Pool): Promise<void> {
  const bodies = [ids.body, ids.oldBody];
  await pool.query("DELETE FROM app.pending_work WHERE kind = 'body_change' AND payload->>'providerId' = ANY($1)", [bodies]);
  await pool.query("DELETE FROM app.body_fact WHERE provider_id = ANY($1)", [bodies]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = ANY($1) AND source_identity = 'learns-its-body-property'", [bodies]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = ANY($1)", [bodies]);
  await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [[ids.mate, ids.formerMate]]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", [bodies]);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", [bodies]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", [bodies]);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [bodies]);
}
