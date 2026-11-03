import {
  BOUNDED_INVOCATION_POLICY,
  DeterministicCharacterModel,
  SnapshotInferenceCoordinator,
} from "@dead-reckoning/application";
import {
  DurableOutboundSpool,
  GATEWAY_BOUNDARY,
  OutboundCheckpointDriver,
  type CheckpointGatewayClient,
  type OutboundEnvelope,
} from "@dead-reckoning/environment-gateway";
import {
  InvestigationCheckpointService,
  ObservationIngestService,
  PgSnapshotInferencePersistence,
  PgTenantTransactionRunner,
  type InvestigationCheckpointRecord,
  type InvestigationTransition,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Pool } from "pg";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";

import { BoundedInvestigationCoordinator } from "./bounded-investigation.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
// This scenario intentionally crosses the local durable spool and the real
// checkpoint tables. Without an isolated database carrying every migration,
// Vitest reports an explicit infrastructure-gated skip rather than replacing
// PostgreSQL durability with an in-memory fake.
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  scullery: "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
  provider: "66000000-0000-4000-8000-000000000001",
  investigation: "66000000-0000-4000-8000-000000000003",
  caseHistory: "66000000-0000-4000-8000-000000000004",
});

const gatewayIngestContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.gateway,
  principalType: "environment_gateway",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "observation_ingest",
});

const gatewayPendingContext: VerifiedPrincipalContext = Object.freeze({
  ...gatewayIngestContext,
  operation: "pending_work",
});

const agentContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.agent,
  principalType: "background_agent",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "investigation_advance",
});

const temporaryDirectories: string[] = [];

async function createSpoolPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "dead-reckoning-gateway-restart-"));
  temporaryDirectories.push(directory);
  return join(directory, "outbox.json");
}

async function cleanupFixture(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.processing_checkpoint WHERE investigation_id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.investigation WHERE id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
}

function deterministicTransition(state: InvestigationCheckpointRecord): InvestigationTransition | null {
  if (state.pendingWork?.kind === "begin_interpretation") {
    return Object.freeze({
      kind: "continue" as const,
      nextStatus: "interpreting" as const,
      pendingStep: Object.freeze({
        kind: "interpret_mate" as const,
        effectId: `interpret:${state.investigationId}:${ids.moulder}`,
      }),
      completedEffectId: state.pendingWork.effectId,
    });
  }
  if (state.pendingWork?.kind === "make_decision") {
    return Object.freeze({
      kind: "wait_for_approval" as const,
      effectId: `approval:${state.investigationId}`,
      completedEffectId: state.pendingWork.effectId,
    });
  }
  return null;
}

describePostgres("gateway restart and duplicate-delivery PostgreSQL integration", () => {
  const applicationPool = new Pool({ connectionString: databaseUrl, max: 2 });
  const fixturePool = new Pool({ connectionString: databaseUrl, max: 2 });
  const runner = new PgTenantTransactionRunner(applicationPool);

  beforeEach(async () => {
    await cleanupFixture(fixturePool);
    await fixturePool.query(`
      INSERT INTO app.provider (
        id, organization_id, environment_id, kind, display_alias
      ) VALUES ($1, $2, $3, 'installed_device', 'Restart integration camera')
    `, [ids.provider, ids.organization, ids.environment]);
  });

  afterEach(async () => {
    await Promise.all(temporaryDirectories.splice(0).map(
      (directory) => rm(directory, { recursive: true, force: true }),
    ));
  });

  afterAll(async () => {
    await cleanupFixture(fixturePool).catch(() => undefined);
    await Promise.all([applicationPool.end(), fixturePool.end()]);
  });

  it("replays committed delivery and resumes the unduplicated checkpoint prefix after gateway restart", async () => {
    // **Validates: Requirements 10.5, 18.11-18.13, 18.18-18.20**
    const filePath = await createSpoolPath();
    const now = new Date("2026-10-31T09:00:00.000Z");
    const firstGatewayProcess = await DurableOutboundSpool.open({
      filePath,
      clock: () => now,
      baseBackoffMs: 1_000,
      maximumBackoffMs: 4_000,
    });
    const observationBody = Object.freeze({
      schemaVersion: 1,
      idempotencyKey: "restart-integration-observation",
      providerId: ids.provider,
      providerKind: "installed_device",
      sourceIdentity: "restart-integration-camera",
      sourceObservationId: "frame-event-42",
      sourceTimeStatus: "available",
      sourceTime: "2026-10-31T08:59:58.000Z",
      observationType: "frame_change",
      fact: Object.freeze({
        summary: "A bright object crossed the observed frame.",
        facts: Object.freeze([{ name: "changedPixels", value: 418 }]),
      }),
      mediaIds: Object.freeze([]),
    });
    await firstGatewayProcess.enqueue({
      idempotencyKey: "observation:restart-integration:frame-event-42",
      kind: "observation",
      body: observationBody,
    });

    const offlineResult = await firstGatewayProcess.deliverDue({
      async deliver() {
        throw Object.assign(new Error("local network unavailable"), { code: "offline" });
      },
    });
    expect(offlineResult).toEqual([{
      disposition: "deferred",
      idempotencyKey: "observation:restart-integration:frame-event-42",
      attemptCount: 1,
      nextAttemptAt: "2026-10-31T09:00:01.000Z",
    }]);

    const ingest = new ObservationIngestService(runner);
    const generatedIds = [ids.investigation, ids.caseHistory];
    const checkpoints = new InvestigationCheckpointService(runner, {
      createId: () => generatedIds.shift() ?? "66000000-0000-4000-8000-000000000099",
      clock: () => now,
    });
    const serverDeliveries: Array<Readonly<{
      observationDisposition: "created" | "existing";
      investigationDisposition: "created" | "existing";
    }>> = [];
    let persistedObservationId: string | undefined;
    let loseCommittedIngestResponse = true;
    const deliverToServer = async (envelope: OutboundEnvelope): Promise<void> => {
      const observation = await ingest.ingest(gatewayIngestContext, envelope.body);
      if (persistedObservationId === undefined) {
        persistedObservationId = observation.observation.id;
      }
      expect(observation.observation.id).toBe(persistedObservationId);
      const investigation = await checkpoints.createFromObservation(agentContext, {
        observationId: observation.observation.id,
        question: "What caused the observed frame change?",
        participantMateIds: [ids.moulder, ids.scullery],
      });
      expect(investigation.investigation.investigationId).toBe(ids.investigation);
      serverDeliveries.push({
        observationDisposition: observation.disposition,
        investigationDisposition: investigation.disposition,
      });
      if (loseCommittedIngestResponse) {
        loseCommittedIngestResponse = false;
        throw Object.assign(new Error("response lost after commit"), { code: "network_timeout" });
      }
    };

    now.setTime(Date.parse("2026-10-31T09:00:01.000Z"));
    const responseLost = await firstGatewayProcess.deliverDue({ deliver: deliverToServer });
    expect(responseLost[0]).toMatchObject({ disposition: "deferred", attemptCount: 2 });

    now.setTime(Date.parse("2026-10-31T09:00:03.000Z"));
    const restartedSpool = await DurableOutboundSpool.open({
      filePath,
      clock: () => now,
      baseBackoffMs: 1_000,
      maximumBackoffMs: 4_000,
    });
    await expect(restartedSpool.deliverDue({ deliver: deliverToServer })).resolves.toEqual([{
      disposition: "delivered",
      idempotencyKey: "observation:restart-integration:frame-event-42",
      attemptCount: 3,
    }]);
    expect(serverDeliveries).toEqual([
      { observationDisposition: "created", investigationDisposition: "created" },
      { observationDisposition: "existing", investigationDisposition: "existing" },
    ]);
    expect(restartedSpool.listPending()).toEqual([]);

    const persistence = new PgSnapshotInferencePersistence(runner, { clock: () => now });
    const inference = new SnapshotInferenceCoordinator(
      persistence,
      new DeterministicCharacterModel(),
    );
    const coordinator = new BoundedInvestigationCoordinator(
      checkpoints,
      inference,
      deterministicTransition,
    );

    let loseCommittedAdvanceResponse = true;
    const firstCheckpointClient: CheckpointGatewayClient = {
      queryPendingWork: () => checkpoints.listPendingForGateway(gatewayPendingContext),
      async advanceOne(request) {
        const result = await coordinator.advanceOne(agentContext, request);
        if (loseCommittedAdvanceResponse) {
          loseCommittedAdvanceResponse = false;
          throw Object.assign(new Error("advance response lost after commit"), {
            code: "network_timeout",
          });
        }
        return result;
      },
    };
    const firstDriver = new OutboundCheckpointDriver(firstCheckpointClient);
    const initialPending = await firstCheckpointClient.queryPendingWork();
    expect(initialPending).toEqual([{
      investigationId: ids.investigation,
      checkpointVersion: 1,
    }]);
    await expect(firstDriver.driveInvestigation(initialPending[0]!)).rejects.toMatchObject({
      code: "network_timeout",
    });

    const replayOfLostAdvance = await coordinator.advanceOne(agentContext, {
      investigationId: ids.investigation,
      expectedCheckpointVersion: 1,
    });
    expect(replayOfLostAdvance).toMatchObject({
      disposition: "already_committed",
      checkpointVersion: 2,
    });

    // A new driver has no inherited process state. It reconstructs version 2
    // from PostgreSQL, performs one request at a time, and stops only after the
    // Waiting For Approval checkpoint is durable.
    let activeAdvanceRequests = 0;
    let maximumActiveAdvanceRequests = 0;
    const restartedCheckpointClient: CheckpointGatewayClient = {
      queryPendingWork: () => checkpoints.listPendingForGateway(gatewayPendingContext),
      async advanceOne(request) {
        activeAdvanceRequests += 1;
        maximumActiveAdvanceRequests = Math.max(maximumActiveAdvanceRequests, activeAdvanceRequests);
        try {
          return await coordinator.advanceOne(agentContext, request);
        } finally {
          activeAdvanceRequests -= 1;
        }
      },
    };
    const restartedDriver = new OutboundCheckpointDriver(restartedCheckpointClient);
    await expect(restartedDriver.resumePendingAfterRestart()).resolves.toEqual([{
      investigationId: ids.investigation,
      checkpointVersion: 5,
      outcomeState: "waiting_for_approval",
      advanceRequestCount: 3,
      disposition: "durable_stop",
    }]);
    expect(maximumActiveAdvanceRequests).toBe(1);

    const persisted = await checkpoints.load(agentContext, ids.investigation);
    const payload = persisted.payload as {
      interpretations: Array<{ mateId: string }>;
    };
    expect(persisted).toMatchObject({
      version: 5,
      status: "waiting_for_approval",
      outcomeState: "waiting_for_approval",
      pendingWork: { kind: "await_approval", expectedVersion: 5 },
    });
    expect(persisted.completedEffectIds).toEqual([
      `investigation:${ids.investigation}:begin_interpretation`,
      `interpret:${ids.investigation}:${ids.moulder}`,
      `interpret:${ids.investigation}:${ids.scullery}`,
      `decision:${ids.investigation}`,
    ]);
    expect(new Set(persisted.completedEffectIds).size).toBe(persisted.completedEffectIds.length);
    expect(payload.interpretations.map(({ mateId }) => mateId).sort()).toEqual([
      ids.moulder,
      ids.scullery,
    ].sort());
    expect(await restartedDriver.resumePendingAfterRestart()).toEqual([]);

    const persistedCounts = await fixturePool.query<{
      observation_count: string;
      investigation_count: string;
      checkpoint_count: string;
    }>(`
      SELECT
        (SELECT count(*) FROM app.observation
          WHERE provider_id = $1 AND idempotency_key = 'restart-integration-observation')::text AS observation_count,
        (SELECT count(*) FROM app.investigation WHERE id = $2)::text AS investigation_count,
        (SELECT count(*) FROM app.processing_checkpoint WHERE investigation_id = $2)::text AS checkpoint_count
    `, [ids.provider, ids.investigation]);
    expect(persistedCounts.rows[0]).toEqual({
      observation_count: "1",
      investigation_count: "1",
      checkpoint_count: "1",
    });

    expect(GATEWAY_BOUNDARY).toEqual({
      direction: "outbound_only",
      ownsCharacterState: false,
      acceptsPublicControlConnections: false,
    });
    expect(BOUNDED_INVOCATION_POLICY).toEqual({
      modelCallsPerRequest: 1,
      transitionsPerRequest: 1,
      durableProgressStore: "postgresql",
      requiresBrowserSession: false,
      usesResidentWorker: false,
    });
  });
});
