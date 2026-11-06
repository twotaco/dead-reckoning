import type { ClaimedWork, PendingWorkQueue, WorkOutcome } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { PendingWorkWorker } from "./worker.js";

const ORG = "6f1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d";
const ENV = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";
const AGENT = "2a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c40";

function job(overrides: Partial<ClaimedWork> = {}): ClaimedWork {
  return {
    id: "job-1", organizationId: ORG, environmentId: ENV, kind: "mate_turn",
    payload: { mateId: "m1" }, attempts: 1, agentPrincipalId: AGENT, ...overrides,
  };
}

function queueOf(jobs: ClaimedWork[]) {
  const finished: { id: string; succeeded: boolean; error?: string; retrySeconds?: number }[] = [];
  const queue: PendingWorkQueue = {
    claim: vi.fn(async () => jobs.shift() ?? null),
    finish: vi.fn(async (id, _worker, result): Promise<WorkOutcome> => {
      finished.push({ id, ...result });
      return result.succeeded ? "done" : "pending";
    }),
  };
  return { queue, finished };
}

describe("pending work worker", () => {
  it("runs a job as the World's character agent and records it done", async () => {
    const { queue, finished } = queueOf([job()]);
    const handler = vi.fn(async (_job: ClaimedWork, as: (operation: string) => unknown) => {
      expect(as("character_write")).toEqual({
        principalId: AGENT, principalType: "background_agent", organizationId: ORG,
        environmentIds: [ENV], operation: "character_write",
      });
    });
    const worker = new PendingWorkWorker(queue, { mate_turn: handler }, { workerId: "w1" });
    expect(await worker.runOnce()).toBe(true);
    expect(handler).toHaveBeenCalledOnce();
    expect(finished).toEqual([{ id: "job-1", succeeded: true }]);
    expect(await worker.runOnce()).toBe(false);
  });

  it("records a failure with backoff so the job is retried", async () => {
    const { queue, finished } = queueOf([job({ attempts: 2 })]);
    const worker = new PendingWorkWorker(queue, {
      mate_turn: async () => { throw new Error("Bedrock timed out"); },
    });
    await worker.runOnce();
    expect(finished).toEqual([{ id: "job-1", succeeded: false, error: "Bedrock timed out", retrySeconds: 60 }]);
  });

  it("fails work it has no handler or agent for, without running anything", async () => {
    const { queue, finished } = queueOf([job({ kind: "diary" }), job({ id: "job-2", agentPrincipalId: null })]);
    const handler = vi.fn(async () => undefined);
    const worker = new PendingWorkWorker(queue, { mate_turn: handler });
    await worker.runOnce();
    await worker.runOnce();
    expect(handler).not.toHaveBeenCalled();
    expect(finished.map((item) => [item.id, item.succeeded, item.error])).toEqual([
      ["job-1", false, "No handler for diary work."],
      ["job-2", false, "This World has no character agent to run its work."],
    ]);
  });

  it("keeps working through a queue on its own and stops cleanly", async () => {
    const { queue, finished } = queueOf([job(), job({ id: "job-2" }), job({ id: "job-3" })]);
    const worker = new PendingWorkWorker(queue, { mate_turn: async () => undefined }, { idleMs: 5 });
    worker.start();
    await vi.waitFor(() => expect(finished).toHaveLength(3));
    await worker.stop();
    expect(finished.every((item) => item.succeeded)).toBe(true);
  });
});
