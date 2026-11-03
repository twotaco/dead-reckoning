import { describe, expect, it, vi } from "vitest";
import {
  InvestigationCheckpointError,
  type InvestigationCheckpointRecord,
  type InvestigationTransition,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import {
  BoundedInvestigationCoordinator,
  type InvestigationCheckpointBoundary,
  type InvestigationInferenceBoundary,
} from "./bounded-investigation.js";

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
  investigation: "60000000-0000-4000-8000-000000000004",
  observation: "60000000-0000-4000-8000-000000000002",
  caseHistory: "60000000-0000-4000-8000-000000000005",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  scullery: "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
});

const agentContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.agent,
  principalType: "background_agent",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "investigation_advance",
});

const gatewayContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.gateway,
  principalType: "environment_gateway",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "pending_work",
});

function record(overrides: Partial<InvestigationCheckpointRecord> = {}): InvestigationCheckpointRecord {
  const version = overrides.version ?? 1;
  return {
    investigationId: ids.investigation,
    organizationId: ids.organization,
    environmentId: ids.environment,
    version,
    status: "gathering",
    question: "What caused the movement?",
    initiatingObservationId: ids.observation,
    payload: { participantMateIds: [ids.moulder, ids.scullery] },
    caseHistory: {
      schemaVersion: 1,
      id: ids.caseHistory,
      investigationId: ids.investigation,
      status: "open",
      initiatingObservationId: ids.observation,
      participantMateIds: [ids.moulder, ids.scullery],
      evidenceItemIds: [ids.observation],
      decisions: [],
      memoryDecisions: [],
      continuityEffects: [],
      preservedStateReasons: [],
      unresolvedQuestions: [],
      createdAt: "2026-10-31T09:00:00.000Z",
      updatedAt: "2026-10-31T09:00:00.000Z",
    },
    pendingWork: {
      kind: "begin_interpretation",
      effectId: `investigation:${ids.investigation}:begin_interpretation`,
      expectedVersion: version,
    },
    completedEffectIds: [],
    retryState: {},
    outcomeState: null,
    startedAt: "2026-10-31T09:00:00.000Z",
    endedAt: null,
    updatedAt: "2026-10-31T09:00:00.000Z",
    ...overrides,
  };
}

function dependencies(initial: InvestigationCheckpointRecord) {
  let state = initial;
  let committedTransitions = 0;
  const checkpoints: InvestigationCheckpointBoundary = {
    load: vi.fn(async () => state),
    listPendingForGateway: vi.fn(async (context) => {
      expect(context).toBe(gatewayContext);
      return [{ investigationId: state.investigationId, checkpointVersion: state.version }];
    }),
    advance: vi.fn(async (_context, request) => {
      if (state.version !== request.expectedVersion) {
        throw new InvestigationCheckpointError("version_conflict", "Checkpoint changed");
      }
      committedTransitions += 1;
      const nextVersion = state.version + 1;
      state = request.transition.kind === "wait_for_approval"
        ? record({
            version: nextVersion,
            status: "waiting_for_approval",
            outcomeState: "waiting_for_approval",
            pendingWork: {
              kind: "await_approval",
              effectId: request.transition.effectId,
              expectedVersion: nextVersion,
            },
          })
        : record({
            version: nextVersion,
            status: request.transition.kind === "continue"
              ? request.transition.nextStatus
              : request.transition.kind === "complete"
                ? "completed"
                : "incomplete",
            outcomeState: request.transition.kind === "complete"
              ? "completed"
              : request.transition.kind === "mark_incomplete"
                ? "incomplete"
                : null,
            pendingWork: request.transition.kind === "continue"
              ? {
                  ...request.transition.pendingStep,
                  expectedVersion: nextVersion,
                }
              : null,
          });
      return state;
    }),
  };
  const inference: InvestigationInferenceBoundary = {
    inferOne: vi.fn(async () => ({ disposition: "no_pending_inference" as const })),
  };
  return {
    checkpoints,
    inference,
    state: () => state,
    committedTransitions: () => committedTransitions,
  };
}

describe("bounded Investigation coordinator", () => {
  it("executes one checkpoint-defined deterministic transition and exposes pending work", async () => {
    const deps = dependencies(record());
    const coordinator = new BoundedInvestigationCoordinator(deps.checkpoints, deps.inference);

    await expect(coordinator.advanceOne(agentContext, {
      investigationId: ids.investigation,
      expectedCheckpointVersion: 1,
    })).resolves.toEqual({
      disposition: "advanced",
      investigationId: ids.investigation,
      checkpointVersion: 2,
      outcomeState: null,
      hasPendingWork: true,
    });
    expect(deps.committedTransitions()).toBe(1);
    expect(deps.inference.inferOne).not.toHaveBeenCalled();
    expect(deps.state().pendingWork).toMatchObject({
      kind: "interpret_mate",
      effectId: `interpret:${ids.investigation}:${ids.moulder}`,
      expectedVersion: 2,
    });
    await expect(coordinator.listPending(gatewayContext)).resolves.toEqual([{
      investigationId: ids.investigation,
      checkpointVersion: 2,
    }]);
  });

  it("performs at most one model call and returns only the state supplied by the completed apply", async () => {
    const interpreting = record({
      version: 2,
      status: "interpreting",
      pendingWork: {
        kind: "interpret_mate",
        effectId: `interpret:${ids.investigation}:${ids.moulder}`,
        expectedVersion: 2,
      },
    });
    const deps = dependencies(interpreting);
    const committed = record({
      version: 3,
      status: "interpreting",
      pendingWork: {
        kind: "interpret_mate",
        effectId: `interpret:${ids.investigation}:${ids.scullery}`,
        expectedVersion: 3,
      },
    });
    const inferOne = vi.fn(async () => ({
      disposition: "applied" as const,
      state: committed,
    }));
    const coordinator = new BoundedInvestigationCoordinator(
      deps.checkpoints,
      { inferOne },
    );

    await expect(coordinator.advanceOne(agentContext, {
      investigationId: ids.investigation,
      expectedCheckpointVersion: 2,
    })).resolves.toMatchObject({
      disposition: "advanced",
      checkpointVersion: 3,
      hasPendingWork: true,
    });
    expect(inferOne).toHaveBeenCalledTimes(1);
    expect(deps.checkpoints.advance).not.toHaveBeenCalled();
  });

  it("makes duplicate and concurrent requests for one expected version idempotent", async () => {
    const deps = dependencies(record());
    const coordinator = new BoundedInvestigationCoordinator(deps.checkpoints, deps.inference);
    const request = {
      investigationId: ids.investigation,
      expectedCheckpointVersion: 1,
    };

    const results = await Promise.all([
      coordinator.advanceOne(agentContext, request),
      coordinator.advanceOne(agentContext, request),
    ]);
    const replay = await coordinator.advanceOne(agentContext, request);

    expect(results.map((result) => result.disposition).sort()).toEqual([
      "advanced",
      "already_committed",
    ]);
    expect(replay).toMatchObject({
      disposition: "already_committed",
      checkpointVersion: 2,
    });
    expect(deps.committedTransitions()).toBe(1);
  });

  it.each([
    ["waiting_for_approval", "waiting_for_approval"],
    ["completed", "completed"],
    ["incomplete", "incomplete"],
  ] as const)("reports %s only from the committed checkpoint state", async (status, outcome) => {
    const deps = dependencies(record({
      version: 4,
      status: "deciding",
      pendingWork: {
        kind: "make_decision",
        effectId: "decision:one",
        expectedVersion: 4,
      },
    }));
    const transition: InvestigationTransition = status === "waiting_for_approval"
      ? { kind: "wait_for_approval", effectId: "approval:one" }
      : status === "completed"
        ? { kind: "complete", reason: "Case complete." }
        : { kind: "mark_incomplete", reason: "Evidence unavailable." };
    const coordinator = new BoundedInvestigationCoordinator(
      deps.checkpoints,
      deps.inference,
      () => transition,
    );

    const result = await coordinator.advanceOne(agentContext, {
      investigationId: ids.investigation,
      expectedCheckpointVersion: 4,
    });

    expect(result).toMatchObject({
      disposition: "advanced",
      checkpointVersion: 5,
      outcomeState: outcome,
      hasPendingWork: false,
    });
    expect(deps.state().outcomeState).toBe(outcome);
  });
});
