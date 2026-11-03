import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { Pool } from "pg";

import { InvestigationCheckpointService } from "./investigation-checkpoint.js";
import {
  InvestigationCheckpointError,
  planInvestigationTransition,
  type InvestigationCheckpointRecord,
} from "./investigation-state.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  scullery: "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
  provider: "60000000-0000-4000-8000-000000000001",
  observation: "60000000-0000-4000-8000-000000000002",
  incompleteObservation: "60000000-0000-4000-8000-000000000003",
  investigation: "60000000-0000-4000-8000-000000000004",
  caseHistory: "60000000-0000-4000-8000-000000000005",
  incompleteInvestigation: "60000000-0000-4000-8000-000000000006",
  incompleteCaseHistory: "60000000-0000-4000-8000-000000000007",
});

const agentContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.agent,
  principalType: "background_agent",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "investigation_advance",
});

const initialRecord: InvestigationCheckpointRecord = {
  investigationId: ids.investigation,
  organizationId: ids.organization,
  environmentId: ids.environment,
  version: 1,
  status: "gathering",
  question: "What caused the observed movement?",
  initiatingObservationId: ids.observation,
  payload: {
    schemaVersion: 1,
    participantMateIds: [ids.moulder, ids.scullery],
  },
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
    expectedVersion: 1,
  },
  completedEffectIds: [],
  retryState: {},
  outcomeState: null,
  startedAt: "2026-10-31T09:00:00.000Z",
  endedAt: null,
  updatedAt: "2026-10-31T09:00:00.000Z",
};

function applyPlan(
  current: InvestigationCheckpointRecord,
  plan: ReturnType<typeof planInvestigationTransition>,
): InvestigationCheckpointRecord {
  return Object.freeze({
    ...current,
    version: plan.nextVersion,
    status: plan.status,
    pendingWork: plan.pendingWork,
    completedEffectIds: plan.completedEffectIds,
    outcomeState: plan.outcomeState,
    caseHistory: plan.caseHistory,
    endedAt: plan.endedAt,
    updatedAt: plan.updatedAt,
  });
}

describe("deterministic Investigation checkpoint transitions", () => {
  it("advances one version-bound pending step at a time", () => {
    const plan = planInvestigationTransition(initialRecord, 1, {
      kind: "continue",
      nextStatus: "interpreting",
      pendingStep: { kind: "interpret_mate", effectId: "interpret:moulder:1" },
      completedEffectId: "begin:1",
    }, "2026-10-31T09:01:00.000Z");

    expect(plan).toMatchObject({
      expectedVersion: 1,
      nextVersion: 2,
      status: "interpreting",
      pendingWork: {
        kind: "interpret_mate",
        effectId: "interpret:moulder:1",
        expectedVersion: 2,
      },
      completedEffectIds: ["begin:1"],
      outcomeState: null,
      endedAt: null,
    });
    expect(plan.caseHistory.status).toBe("open");
  });

  it("persists Waiting For Approval and resumes only through an allowed next step", () => {
    const deciding = {
      ...initialRecord,
      version: 4,
      status: "deciding" as const,
      pendingWork: {
        kind: "make_decision" as const,
        effectId: "decision:1",
        expectedVersion: 4,
      },
    };
    const waitingPlan = planInvestigationTransition(deciding, 4, {
      kind: "wait_for_approval",
      effectId: "approval:1",
      completedEffectId: "decision:1",
    }, "2026-10-31T09:04:00.000Z");
    const waiting = applyPlan(deciding, waitingPlan);

    expect(waiting).toMatchObject({
      version: 5,
      status: "waiting_for_approval",
      pendingWork: {
        kind: "await_approval",
        expectedVersion: 5,
      },
      outcomeState: "waiting_for_approval",
    });

    const resumed = planInvestigationTransition(waiting, 5, {
      kind: "continue",
      nextStatus: "command_ready",
      pendingStep: { kind: "prepare_command", effectId: "command:1" },
    }, "2026-10-31T09:05:00.000Z");
    expect(resumed.outcomeState).toBeNull();
    expect(resumed.pendingWork).toMatchObject({ expectedVersion: 6 });
  });

  it("finalizes Completed and Incomplete outcomes with no pending work", () => {
    const memoryDecisions: InvestigationCheckpointRecord = {
      ...initialRecord,
      version: 9,
      status: "memory_decisions",
      pendingWork: {
        kind: "decide_memory",
        effectId: "memory:scullery:1",
        expectedVersion: 9,
      },
    };
    const completed = planInvestigationTransition(memoryDecisions, 9, {
      kind: "complete",
      reason: "Case History and character decisions are durable.",
      completedEffectId: "memory:scullery:1",
    }, "2026-10-31T09:09:00.000Z");
    const incomplete = planInvestigationTransition(initialRecord, 1, {
      kind: "mark_incomplete",
      reason: "The required observation path became unavailable.",
    }, "2026-10-31T09:02:00.000Z");

    expect(completed).toMatchObject({
      status: "completed",
      pendingWork: null,
      outcomeState: "completed",
      endedAt: "2026-10-31T09:09:00.000Z",
      caseHistory: {
        status: "completed",
        completion: { kind: "completed" },
      },
    });
    expect(incomplete).toMatchObject({
      status: "incomplete",
      pendingWork: null,
      outcomeState: "incomplete",
      caseHistory: {
        status: "incomplete",
        completion: {
          kind: "incomplete",
          failedStep: "begin_interpretation",
        },
      },
    });
  });

  it("rejects stale versions, skipped states, mismatched pending steps, and terminal replay", () => {
    expect(() => planInvestigationTransition(initialRecord, 2, {
      kind: "mark_incomplete",
      reason: "stale",
    }, "2026-10-31T09:01:00.000Z")).toThrowError(
      expect.objectContaining({ code: "version_conflict" }),
    );
    expect(() => planInvestigationTransition(initialRecord, 1, {
      kind: "complete",
      reason: "skip",
    }, "2026-10-31T09:01:00.000Z")).toThrowError(
      expect.objectContaining({ code: "invalid_transition" }),
    );
    expect(() => planInvestigationTransition(initialRecord, 1, {
      kind: "continue",
      nextStatus: "interpreting",
      pendingStep: { kind: "make_decision", effectId: "wrong:1" },
    }, "2026-10-31T09:01:00.000Z")).toThrowError(
      expect.objectContaining({ code: "invalid_transition" }),
    );

    const terminal = applyPlan(initialRecord, planInvestigationTransition(initialRecord, 1, {
      kind: "mark_incomplete",
      reason: "Stopped honestly.",
    }, "2026-10-31T09:01:00.000Z"));
    expect(() => planInvestigationTransition(terminal, 2, {
      kind: "mark_incomplete",
      reason: "replay",
    }, "2026-10-31T09:02:00.000Z")).toThrowError(
      expect.objectContaining({ code: "invalid_transition" }),
    );
  });
});

describe("InvestigationCheckpointService boundaries", () => {
  it("uses one contextual transaction per operation and returns only repository-persisted state", async () => {
    const startFromObservation = vi.fn(async () => ({
      disposition: "created" as const,
      investigation: initialRecord,
    }));
    const findById = vi.fn(async () => initialRecord);
    const advance = vi.fn(async () => ({ ...initialRecord, version: 2 }));
    const listPending = vi.fn(async () => [{
      investigationId: ids.investigation,
      checkpointVersion: 1,
    }]);
    const run = vi.fn(async (
      context: VerifiedPrincipalContext,
      callback: (repositories: {
        investigations: {
          startFromObservation: typeof startFromObservation;
          findById: typeof findById;
          listPending: typeof listPending;
          advance: typeof advance;
        };
      }) => Promise<unknown>,
    ) => {
      return callback({ investigations: { startFromObservation, findById, listPending, advance } });
    });
    const generatedIds = [ids.investigation, ids.caseHistory];
    const service = new InvestigationCheckpointService({ run } as never, {
      clock: () => new Date("2026-10-31T09:00:00.000Z"),
      createId: () => generatedIds.shift() ?? ids.caseHistory,
    });

    await expect(service.createFromObservation(agentContext, {
      observationId: ids.observation,
      question: " What caused the observed movement? ",
      participantMateIds: [ids.moulder, ids.scullery],
    })).resolves.toMatchObject({ disposition: "created" });
    await expect(service.load(agentContext, ids.investigation)).resolves.toBe(initialRecord);
    await expect(service.advance(agentContext, {
      investigationId: ids.investigation,
      expectedVersion: 1,
      transition: {
        kind: "continue",
        nextStatus: "interpreting",
        pendingStep: { kind: "interpret_mate", effectId: "interpret:moulder:1" },
      },
    })).resolves.toMatchObject({ version: 2 });
    const gatewayContext: VerifiedPrincipalContext = {
      principalId: "55e478d4-d028-454c-9507-15770978545d",
      principalType: "environment_gateway",
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      operation: "pending_work",
    };
    await expect(service.listPendingForGateway(gatewayContext)).resolves.toEqual([{
      investigationId: ids.investigation,
      checkpointVersion: 1,
    }]);

    expect(startFromObservation).toHaveBeenCalledWith(expect.objectContaining({
      investigationId: ids.investigation,
      caseHistoryId: ids.caseHistory,
      question: "What caused the observed movement?",
    }));
    expect(run).toHaveBeenCalledTimes(4);
    expect(run.mock.calls.slice(0, 3).every(([context]) => context === agentContext)).toBe(true);
    expect(run.mock.calls[3]?.[0]).toBe(gatewayContext);
    expect(listPending).toHaveBeenCalledTimes(1);
  });

  it("rejects a gateway or invalid request before opening a transaction", async () => {
    const run = vi.fn();
    const service = new InvestigationCheckpointService({ run } as never);

    await expect(service.createFromObservation({
      ...agentContext,
      principalType: "environment_gateway",
    }, {
      observationId: ids.observation,
      question: "What happened?",
      participantMateIds: [ids.moulder],
    })).rejects.toMatchObject({ code: "principal_not_authorized" });
    await expect(service.createFromObservation(agentContext, {
      observationId: "not-a-uuid",
      question: "What happened?",
      participantMateIds: [ids.moulder],
    })).rejects.toBeInstanceOf(InvestigationCheckpointError);
    expect(run).not.toHaveBeenCalled();
  });
});

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

describePostgres("PostgreSQL Investigation checkpoint persistence", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const runner = new PgTenantTransactionRunner(pool);

  beforeEach(async () => {
    await pool.query("DELETE FROM app.processing_checkpoint WHERE investigation_id = ANY($1::uuid[])", [
      [ids.investigation, ids.incompleteInvestigation],
    ]);
    await pool.query("DELETE FROM app.investigation WHERE id = ANY($1::uuid[])", [
      [ids.investigation, ids.incompleteInvestigation],
    ]);
    await pool.query("DELETE FROM app.observation WHERE id = ANY($1::uuid[])", [
      [ids.observation, ids.incompleteObservation],
    ]);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
      VALUES ($1, $2, $3, 'installed_device', 'Checkpoint test provider')
    `, [ids.provider, ids.organization, ids.environment]);
    await pool.query(`
      INSERT INTO app.observation (
        id, organization_id, environment_id, provider_id, provider_kind,
        source_identity, source_time_status, observation_type, fact, idempotency_key
      ) VALUES
        ($1, $2, $3, $4, 'installed_device', 'checkpoint-test', 'unavailable', 'movement', '{"moving":true}', 'checkpoint-observation'),
        ($5, $2, $3, $4, 'installed_device', 'checkpoint-test', 'unavailable', 'movement', '{"moving":false}', 'checkpoint-incomplete')
    `, [
      ids.observation,
      ids.organization,
      ids.environment,
      ids.provider,
      ids.incompleteObservation,
    ]);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM app.processing_checkpoint WHERE investigation_id = ANY($1::uuid[])", [
      [ids.investigation, ids.incompleteInvestigation],
    ]).catch(() => undefined);
    await pool.query("DELETE FROM app.investigation WHERE id = ANY($1::uuid[])", [
      [ids.investigation, ids.incompleteInvestigation],
    ]).catch(() => undefined);
    await pool.query("DELETE FROM app.observation WHERE id = ANY($1::uuid[])", [
      [ids.observation, ids.incompleteObservation],
    ]).catch(() => undefined);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]).catch(() => undefined);
    await pool.end();
  });

  it("restores Waiting For Approval, Completed, and Incomplete state from PostgreSQL", async () => {
    const generatedIds = [ids.investigation, ids.caseHistory];
    let minute = 0;
    const service = new InvestigationCheckpointService(runner, {
      createId: () => generatedIds.shift() ?? ids.caseHistory,
      clock: () => new Date(`2026-10-31T09:${String(minute++).padStart(2, "0")}:00.000Z`),
    });
    const created = await service.createFromObservation(agentContext, {
      observationId: ids.observation,
      question: "What caused the observed movement?",
      participantMateIds: [ids.moulder, ids.scullery],
    });
    expect(created.investigation).toMatchObject({
      version: 1,
      status: "gathering",
      pendingWork: { kind: "begin_interpretation", expectedVersion: 1 },
      caseHistory: { status: "open" },
    });

    let state = created.investigation;
    const advance = async (transition: Parameters<typeof service.advance>[1]["transition"]) => {
      state = await service.advance(agentContext, {
        investigationId: state.investigationId,
        expectedVersion: state.version,
        transition,
      });
    };
    await advance({
      kind: "continue",
      nextStatus: "interpreting",
      pendingStep: { kind: "interpret_mate", effectId: "interpret:moulder:1" },
    });
    await advance({
      kind: "continue",
      nextStatus: "interpreting",
      pendingStep: { kind: "interpret_mate", effectId: "interpret:scullery:1" },
    });
    await advance({
      kind: "continue",
      nextStatus: "deciding",
      pendingStep: { kind: "make_decision", effectId: "decision:1" },
    });
    await advance({ kind: "wait_for_approval", effectId: "approval:1" });

    const restartedService = new InvestigationCheckpointService(runner);
    await expect(restartedService.load(agentContext, ids.investigation)).resolves.toMatchObject({
      version: 5,
      status: "waiting_for_approval",
      outcomeState: "waiting_for_approval",
      pendingWork: { kind: "await_approval", expectedVersion: 5 },
    });

    await advance({
      kind: "continue",
      nextStatus: "command_ready",
      pendingStep: { kind: "prepare_command", effectId: "command:1" },
    });
    await advance({
      kind: "continue",
      nextStatus: "observing",
      pendingStep: { kind: "collect_post_action_observation", effectId: "observe:1" },
    });
    await advance({
      kind: "continue",
      nextStatus: "concluding",
      pendingStep: { kind: "finalize_case_history", effectId: "conclude:1" },
    });
    await advance({
      kind: "continue",
      nextStatus: "memory_decisions",
      pendingStep: { kind: "decide_memory", effectId: "memory:1" },
    });
    await advance({ kind: "complete", reason: "Persisted test case completed." });

    await expect(restartedService.load(agentContext, ids.investigation)).resolves.toMatchObject({
      version: 10,
      status: "completed",
      outcomeState: "completed",
      pendingWork: null,
      caseHistory: { status: "completed" },
    });

    const incompleteIds = [ids.incompleteInvestigation, ids.incompleteCaseHistory];
    const incompleteService = new InvestigationCheckpointService(runner, {
      createId: () => incompleteIds.shift() ?? ids.incompleteCaseHistory,
      clock: () => new Date("2026-10-31T10:00:00.000Z"),
    });
    const incomplete = await incompleteService.createFromObservation(agentContext, {
      observationId: ids.incompleteObservation,
      question: "Can this second case proceed?",
      participantMateIds: [ids.moulder, ids.scullery],
    });
    await incompleteService.advance(agentContext, {
      investigationId: incomplete.investigation.investigationId,
      expectedVersion: 1,
      transition: {
        kind: "mark_incomplete",
        reason: "Required evidence source unavailable.",
      },
    });
    await expect(restartedService.load(agentContext, ids.incompleteInvestigation)).resolves.toMatchObject({
      version: 2,
      status: "incomplete",
      outcomeState: "incomplete",
      pendingWork: null,
      caseHistory: { status: "incomplete" },
    });
  });
});
