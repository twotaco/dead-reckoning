import type { ClaimedWork, PendingWorkQueue, WorkOutcome } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { CONNECTION_RETRY_SECONDS, isConnectionWait, jobTimingLine, PendingWorkWorker, SLOW_JOB_MS } from "./worker.js";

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

describe("a quick Channel: the worker's lanes and timings", () => {
  it("claims from its own lane, and from every lane when none is given", async () => {
    const { queue } = queueOf([]);
    await new PendingWorkWorker(queue, {}, { lane: "conversation" }).runOnce();
    await new PendingWorkWorker(queue, {}).runOnce();
    expect(vi.mocked(queue.claim).mock.calls.map((call) => call[1])).toEqual(["conversation", "all"]);
  });

  it("tries a job again in moments when it failed only for want of a database connection", async () => {
    const { queue, finished } = queueOf([job({ attempts: 2 })]);
    const worker = new PendingWorkWorker(queue, {
      mate_turn: async () => { throw new Error("timeout exceeded when trying to connect"); },
    });
    await worker.runOnce();
    expect(finished[0]?.retrySeconds).toBe(CONNECTION_RETRY_SECONDS);
    expect(isConnectionWait("Connection terminated unexpectedly")).toBe(true);
    expect(isConnectionWait("Gemini answered 500")).toBe(false);
  });

  it("logs how long a Perception waited and ran, and any other job only when it was slow", async () => {
    let clock = Date.parse("2026-11-24T00:00:10.000Z");
    const logged: string[] = [];
    const { queue } = queueOf([
      job({ id: "p1", kind: "perceive", readyAt: "2026-11-24T00:00:08.500Z" }),
      job({ id: "m1" }),
      job({ id: "m2", readyAt: "2026-11-24T00:00:00.000Z" }),
    ]);
    const worker = new PendingWorkWorker(queue, {
      perceive: async () => { clock += 4_200; },
      mate_turn: async () => { clock += 10; },
    }, { now: () => clock, log: (line) => logged.push(line) });
    await worker.runOnce();
    await worker.runOnce();
    await worker.runOnce();
    expect(logged).toEqual([
      "job timing: perceive p1 waited 1500ms, ran 4200ms, done",
      // m1 was quick and waited for nothing known, so it is not logged; m2 waited long.
      `job timing: mate_turn m2 waited ${clock - 10 - Date.parse("2026-11-24T00:00:00.000Z")}ms, ran 10ms, done`,
    ]);
    expect(SLOW_JOB_MS).toBe(3_000);
    expect(jobTimingLine({ kind: "wrap_up", id: "w" }, null, 12, "failed")).toBe("job timing: wrap_up w waited ?, ran 12ms, failed");
  });
});
