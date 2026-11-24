import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgPendingWorkQueue } from "./pending-work.js";
import { PgTenantTransactionRunner } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  backgroundAgent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});

const agent = (operation: string) => ({
  principalId: seed.backgroundAgent,
  principalType: "background_agent" as const,
  organizationId: seed.organization,
  environmentIds: [seed.environment],
  operation,
});

describeDatabase("PostgreSQL pending work", () => {
  let pool: Pool;
  let runtime: PoolClient;
  let queue: PgPendingWorkQueue;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [seed.environment]);
    // The worker connects as the runtime role in production; claim and finish as it here too.
    runtime = await pool.connect();
    await runtime.query("SET ROLE dead_reckoning_runtime");
    queue = new PgPendingWorkQueue(runtime, 1);
  });

  afterAll(async () => {
    await runtime.query("RESET ROLE");
    runtime.release();
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [seed.environment]);
    await pool.end();
  });

  it("adds work in the principal's World, collapsing repeats of the same trigger", async () => {
    const runner = new PgTenantTransactionRunner(pool);
    const [first, repeat] = await runner.run(agent("character_write"), async (repositories) => [
      await repositories.pendingWork.enqueue({ environmentId: seed.environment, kind: "mate_turn", payload: { mateId: "m" }, dedupeKey: "turn:m" }),
      await repositories.pendingWork.enqueue({ environmentId: seed.environment, kind: "mate_turn", payload: { mateId: "m" }, dedupeKey: "turn:m" }),
    ]);
    expect(repeat).toBe(first);
    await expect(runner.run(agent("character_write"), (repositories) =>
      repositories.pendingWork.enqueue({ environmentId: "20000000-0000-4000-8000-000000000021", kind: "heartbeat" })))
      .rejects.toThrow();
  });

  it("claims each job once, with the World's character agent, and retries a failure", async () => {
    const claimed = await queue.claim("worker-a");
    expect(claimed).toMatchObject({
      organizationId: seed.organization, environmentId: seed.environment, kind: "mate_turn",
      payload: { mateId: "m" }, attempts: 1, agentPrincipalId: seed.backgroundAgent,
    });
    expect(await queue.claim("worker-b")).toBeNull();

    expect(await queue.finish(claimed!.id, "worker-b", { succeeded: true })).toBeNull();
    expect(await queue.finish(claimed!.id, "worker-a", { succeeded: false, error: "model timed out", retrySeconds: 0 }))
      .toBe("pending");
    const retried = await queue.claim("worker-b");
    expect(retried).toMatchObject({ id: claimed!.id, attempts: 2 });
    expect(await queue.finish(retried!.id, "worker-b", { succeeded: true })).toBe("done");
  });

  it("claims again a job whose worker died, and gives up after the last attempt", async () => {
    const runner = new PgTenantTransactionRunner(pool);
    const id = await runner.run(agent("character_write"), (repositories) =>
      repositories.pendingWork.enqueue({ environmentId: seed.environment, kind: "heartbeat" }));
    await pool.query("UPDATE app.pending_work SET max_attempts = 2 WHERE id = $1", [id]);

    expect((await queue.claim("dead-worker"))?.id).toBe(id);
    await new Promise((resolve) => setTimeout(resolve, 1_100));
    const reclaimed = await queue.claim("live-worker");
    expect(reclaimed).toMatchObject({ id, attempts: 2 });
    expect(await queue.finish(id, "live-worker", { succeeded: false, error: "still failing" })).toBe("failed");
    const row = await pool.query("SELECT status, last_error FROM app.pending_work WHERE id = $1", [id]);
    expect(row.rows[0]).toEqual({ status: "failed", last_error: "still failing" });
  });

  it("keeps a conversation's work and background work in their own lanes, conversation first for any worker (A quick Channel)", async () => {
    const runner = new PgTenantTransactionRunner(pool);
    // The wrap-up is queued first, so oldest-first alone would take it first.
    const [wrapUp, perceive] = await runner.run(agent("character_write"), async (repositories) => [
      await repositories.pendingWork.enqueue({ environmentId: seed.environment, kind: "wrap_up", dedupeKey: "lane:wrap" }),
      await repositories.pendingWork.enqueue({ environmentId: seed.environment, kind: "perceive", payload: { lane: "test" }, dedupeKey: "lane:perceive" }),
    ]);
    const first = await queue.claim("any-worker");
    expect(first).toMatchObject({ id: perceive, kind: "perceive" });
    expect(Date.parse(first!.readyAt!)).not.toBeNaN();
    expect(await queue.claim("conversation-worker", "conversation")).toBeNull();
    expect(await queue.claim("background-worker", "background")).toMatchObject({ id: wrapUp, kind: "wrap_up" });
    for (const id of [perceive, wrapUp]) await queue.finish(id, id === perceive ? "any-worker" : "background-worker", { succeeded: true });

    const heartbeat = await runner.run(agent("character_write"), (repositories) =>
      repositories.pendingWork.enqueue({ environmentId: seed.environment, kind: "heartbeat", dedupeKey: "lane:heartbeat" }));
    expect(await queue.claim("conversation-worker", "conversation")).toBeNull();
    expect((await queue.claim("background-worker", "background"))?.id).toBe(heartbeat);
    await queue.finish(heartbeat, "background-worker", { succeeded: true });
    await expect(runtime.query("SELECT * FROM app.claim_pending_work('w', 300, 'fast')")).rejects.toThrow(/unknown work lane/u);
  });
});

