import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { clearKindsTheDownDoesNotKnow } from "./older-down.testing.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const agent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "character_write",
};

describeDatabase("PostgreSQL consolidate work", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    runner = new PgTenantTransactionRunner(pool);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM app.pending_work WHERE kind = 'consolidate' AND environment_id = $1", [seed.environment]);
    await pool.end();
  });

  it("queues one Consolidation per Mate while one is waiting", async () => {
    const first = await runner.run(agent, (repositories) => repositories.pendingWork.enqueue({
      environmentId: seed.environment, kind: "consolidate", payload: { mateId: "m" }, dedupeKey: "consolidate:m" }));
    const second = await runner.run(agent, (repositories) => repositories.pendingWork.enqueue({
      environmentId: seed.environment, kind: "consolidate", payload: { mateId: "m" }, dedupeKey: "consolidate:m" }));
    expect(second).toBe(first);
  });

  it("has a down migration that deletes the work and restores the earlier kinds", async () => {
    const sql = readFileSync(new URL("../migrations/1762100000041_consolidate_work.sql", import.meta.url), "utf8");
    const down = sql.split("-- Down Migration")[1];
    expect(down).toBeDefined();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      // Jobs of kinds newer migrations added, which other test files leave behind, go first: this Down's check refuses them.
      await clearKindsTheDownDoesNotKnow(client, down!);
      await client.query(down!);
      expect((await client.query("SELECT count(*)::int AS n FROM app.pending_work WHERE kind = 'consolidate'")).rows[0].n).toBe(0);
      await expect(client.query(
        "INSERT INTO app.pending_work (organization_id, environment_id, kind, payload) VALUES ($1, $2, 'consolidate', '{}'::jsonb)",
        [seed.organization, seed.environment])).rejects.toThrow(/pending_work_kind_check/u);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
