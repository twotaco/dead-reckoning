/**
 * Consolidation and a wrap-up saving the same Mate at the same time. Runs only when
 * POSTGRES_TEST_DATABASE_URL is set (a throwaway database with the migrations applied).
 */
import type { ChannelModel, Consolidation } from "@dead-reckoning/application";
import { PgTenantTransactionRunner, type ClaimedWork, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { channelWorkHandlers } from "./channel-work.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
});

const as = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

const memory = (id: string, createdAt: string) => ({
  id, title: id, createdAt, recollection: [{ text: `Visit ${id}`, label: "fact", citations: [] }],
  sources: [{ kind: "sensed", observationId: `obs-${id}` }], importance: 3, about: ["shelf"], from: createdAt, to: createdAt,
});

describeDatabase("Consolidation racing a wrap-up", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let original: { continuity: unknown; version: number };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    const row = await pool.query("SELECT continuity, version FROM app.mate WHERE id = $1", [seed.moulder]);
    original = { continuity: row.rows[0].continuity, version: Number(row.rows[0].version) };
  });

  afterAll(async () => {
    await pool.query("UPDATE app.mate SET continuity = $2::jsonb WHERE id = $1", [seed.moulder, JSON.stringify(original.continuity)]);
    await pool.end();
  });

  it("applies its answer to what the wrap-up saved meanwhile, losing neither", async () => {
    const old = new Date(Date.now() - 5 * 3_600_000).toISOString();
    await pool.query("UPDATE app.mate SET continuity = $2::jsonb WHERE id = $1",
      [seed.moulder, JSON.stringify({ memories: [memory("a", old), memory("b", old)], beliefs: [] })]);

    // While the model is thinking, a wrap-up saves a new memory for the same Mate.
    const consolidate = vi.fn(async (): Promise<Consolidation> => {
      await runner.run(as("character_write"), async (repositories) => {
        const [mate] = (await repositories.channel.crew(seed.environment)).filter((member) => member.id === seed.moulder);
        const saved = await repositories.channel.saveContinuity(seed.environment, seed.moulder,
          { ...mate!.continuity, memories: [...(mate!.continuity.memories as unknown[]), memory("from-wrap-up", new Date().toISOString())] }, mate!.version);
        expect(saved).toBe(true);
      });
      return { beliefs: [], mergeBeliefs: [], merge: [{ keep: "a", retire: ["b"] }], lower: [], contradicted: [] };
    });
    const model = { consolidate } as unknown as ChannelModel;
    const handlers = channelWorkHandlers({ runner, model });
    const job: ClaimedWork = {
      id: "job", organizationId: seed.organization, environmentId: seed.environment, kind: "consolidate",
      payload: { mateId: seed.moulder }, attempts: 1, agentPrincipalId: seed.agent,
    };
    await handlers.consolidate!(job, as);

    expect(consolidate).toHaveBeenCalledTimes(1);
    const row = await pool.query("SELECT continuity, version FROM app.mate WHERE id = $1", [seed.moulder]);
    const memories = row.rows[0].continuity.memories as { id: string; retired?: { reason: string; into: string } }[];
    expect(memories.map((m) => m.id).sort()).toEqual(["a", "b", "from-wrap-up"]);
    expect(memories.find((m) => m.id === "b")?.retired).toMatchObject({ reason: "merged", into: "a" });
    expect(memories.find((m) => m.id === "from-wrap-up")?.retired).toBeUndefined();
    // The Memory it never saw stays unconsolidated for the next time.
    expect(row.rows[0].continuity.consolidatedThrough).toBe(old);
    expect(Number(row.rows[0].version)).toBeGreaterThanOrEqual(original.version + 2);
  });
});
