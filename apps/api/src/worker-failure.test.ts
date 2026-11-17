import type { ClaimedWork, PendingWorkQueue, WorkOutcome } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { PendingWorkWorker } from "./worker.js";

const job = (overrides: Partial<ClaimedWork> = {}): ClaimedWork => ({
  id: "job-1", organizationId: "org", environmentId: "env", kind: "mate_turn", payload: {}, attempts: 1, agentPrincipalId: "agent", ...overrides,
});

function queueOf(jobs: ClaimedWork[], outcomes: WorkOutcome[]) {
  const queue: PendingWorkQueue = {
    claim: vi.fn(async () => jobs.shift() ?? null),
    finish: vi.fn(async (_id, _worker, result): Promise<WorkOutcome> => (result.succeeded ? "done" : outcomes.shift() ?? "pending")),
  };
  return queue;
}

describe("the worker's failure hook", () => {
  it("runs once after each failed attempt, with the error and what the queue made of it", async () => {
    const queue = queueOf([job({ attempts: 1 }), job({ attempts: 3 })], ["pending", "failed"]);
    const onFailure = vi.fn(async () => undefined);
    const worker = new PendingWorkWorker(queue, { mate_turn: async () => { throw new Error("timed out"); } }, { onFailure });
    await worker.runOnce();
    await worker.runOnce();
    expect(onFailure).toHaveBeenCalledTimes(2);
    expect(onFailure.mock.calls.map((call) => call.slice(2))).toEqual([["timed out", "pending"], ["timed out", "failed"]]);
    expect(onFailure.mock.calls[1]![0]).toMatchObject({ id: "job-1", attempts: 3 });
    // The hook is given the job's own principal, as the handler is.
    expect((onFailure.mock.calls[0]![1] as (operation: string) => unknown)("character_write")).toMatchObject({ principalId: "agent", environmentIds: ["env"] });
  });

  it("is not called when a job succeeds, or when there is no handler", async () => {
    const onFailure = vi.fn(async () => undefined);
    const worker = new PendingWorkWorker(queueOf([job(), job({ kind: "wrap_up" })], []), { mate_turn: async () => undefined }, { onFailure });
    await worker.runOnce();
    await worker.runOnce();
    expect(onFailure).not.toHaveBeenCalled();
  });

  it("goes on with the next job when the hook itself throws, and says so in the log", async () => {
    const log = vi.fn();
    const handled = vi.fn(async () => undefined);
    const worker = new PendingWorkWorker(
      queueOf([job(), job({ id: "job-2" })], ["pending"]),
      { mate_turn: async (claimed) => { if (claimed.id === "job-1") throw new Error("boom"); await handled(); } },
      { onFailure: async () => { throw new Error("the hook broke"); }, log },
    );
    await expect(worker.runOnce()).resolves.toBe(true);
    await expect(worker.runOnce()).resolves.toBe(true);
    expect(handled).toHaveBeenCalledOnce();
    expect(log).toHaveBeenCalledWith(expect.stringContaining("failure hook for mate_turn job-1 failed: the hook broke"));
  });

  it("works without a hook, as before", async () => {
    const worker = new PendingWorkWorker(queueOf([job()], ["failed"]), { mate_turn: async () => { throw new Error("x"); } });
    await expect(worker.runOnce()).resolves.toBe(true);
  });
});
