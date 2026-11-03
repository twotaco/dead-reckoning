import { describe, expect, it } from "vitest";

import {
  OutboundCheckpointDriver,
  type CheckpointGatewayClient,
} from "./index.js";

const investigationOne = "1269393c-faa4-4ff8-8cff-8cc403cf53c3";
const investigationTwo = "55495ed5-4c0a-44c2-aad4-ccd16860a98b";

describe("outbound checkpoint driver", () => {
  it("queries persisted pending work after restart and drives one request at a time", async () => {
    const versions = new Map([
      [investigationOne, 4],
      [investigationTwo, 9],
    ]);
    const calls: string[] = [];
    let activeRequests = 0;
    let maximumActiveRequests = 0;
    const client: CheckpointGatewayClient = {
      async queryPendingWork() {
        calls.push("query-pending");
        return [
          { investigationId: investigationOne, checkpointVersion: 4 },
          { investigationId: investigationTwo, checkpointVersion: 9 },
        ];
      },
      async advanceOne(request) {
        activeRequests += 1;
        maximumActiveRequests = Math.max(maximumActiveRequests, activeRequests);
        calls.push(`${request.investigationId}:${request.expectedCheckpointVersion}`);
        await Promise.resolve();
        const nextVersion = (versions.get(request.investigationId) ?? 0) + 1;
        versions.set(request.investigationId, nextVersion);
        activeRequests -= 1;
        const requestCount = calls.filter((call) => call.startsWith(request.investigationId)).length;
        return {
          investigationId: request.investigationId,
          checkpointVersion: nextVersion,
          outcomeState: request.investigationId === investigationOne && requestCount === 2
            ? "waiting_for_approval"
            : request.investigationId === investigationTwo
              ? "completed"
              : null,
          hasPendingWork: request.investigationId === investigationOne && requestCount < 2,
        };
      },
    };

    const restartedDriver = new OutboundCheckpointDriver(client);
    await expect(restartedDriver.resumePendingAfterRestart()).resolves.toEqual([
      {
        investigationId: investigationOne,
        checkpointVersion: 6,
        outcomeState: "waiting_for_approval",
        advanceRequestCount: 2,
        disposition: "durable_stop",
      },
      {
        investigationId: investigationTwo,
        checkpointVersion: 10,
        outcomeState: "completed",
        advanceRequestCount: 1,
        disposition: "durable_stop",
      },
    ]);
    expect(maximumActiveRequests).toBe(1);
    expect(calls).toEqual([
      "query-pending",
      `${investigationOne}:4`,
      `${investigationOne}:5`,
      `${investigationTwo}:9`,
    ]);
  });

  it.each(["waiting_for_approval", "completed", "incomplete"] as const)(
    "stops only after the API reports the durable %s state",
    async (outcomeState) => {
      let calls = 0;
      const driver = new OutboundCheckpointDriver({
        async queryPendingWork() { return []; },
        async advanceOne(request) {
          calls += 1;
          return {
            investigationId: request.investigationId,
            checkpointVersion: request.expectedCheckpointVersion + 1,
            outcomeState,
            hasPendingWork: false,
          };
        },
      });

      await expect(driver.driveInvestigation({
        investigationId: investigationOne,
        checkpointVersion: 1,
      })).resolves.toMatchObject({
        outcomeState,
        disposition: "durable_stop",
        advanceRequestCount: 1,
      });
      expect(calls).toBe(1);
    },
  );

  it("pauses at the configured request bound instead of starting a resident loop", async () => {
    const requestedVersions: number[] = [];
    const driver = new OutboundCheckpointDriver({
      async queryPendingWork() { return []; },
      async advanceOne(request) {
        requestedVersions.push(request.expectedCheckpointVersion);
        return {
          investigationId: request.investigationId,
          checkpointVersion: request.expectedCheckpointVersion + 1,
          outcomeState: null,
          hasPendingWork: true,
        };
      },
    }, { maximumAdvanceRequests: 3 });

    await expect(driver.driveInvestigation({
      investigationId: investigationOne,
      checkpointVersion: 20,
    })).resolves.toEqual({
      investigationId: investigationOne,
      checkpointVersion: 23,
      outcomeState: null,
      advanceRequestCount: 3,
      disposition: "bounded_pause",
    });
    expect(requestedVersions).toEqual([20, 21, 22]);
  });

  it("fails closed on a response that is not a newly committed checkpoint", async () => {
    const driver = new OutboundCheckpointDriver({
      async queryPendingWork() { return []; },
      async advanceOne(request) {
        return {
          investigationId: request.investigationId,
          checkpointVersion: request.expectedCheckpointVersion,
          outcomeState: null,
          hasPendingWork: true,
        };
      },
    });

    await expect(driver.driveInvestigation({
      investigationId: investigationOne,
      checkpointVersion: 1,
    })).rejects.toMatchObject({ code: "invalid_response" });
  });

  it("rejects duplicate pending-work entries rather than advancing one Investigation twice", async () => {
    let advanceCalls = 0;
    const driver = new OutboundCheckpointDriver({
      async queryPendingWork() {
        return [
          { investigationId: investigationOne, checkpointVersion: 1 },
          { investigationId: investigationOne, checkpointVersion: 1 },
        ];
      },
      async advanceOne(request) {
        advanceCalls += 1;
        return {
          investigationId: request.investigationId,
          checkpointVersion: request.expectedCheckpointVersion + 1,
          outcomeState: "completed",
          hasPendingWork: false,
        };
      },
    });

    await expect(driver.resumePendingAfterRestart()).rejects.toMatchObject({
      code: "duplicate_pending_work",
    });
    expect(advanceCalls).toBe(0);
  });
});
