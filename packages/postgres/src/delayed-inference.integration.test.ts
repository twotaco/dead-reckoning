import {
  DeterministicCharacterModel,
  type CharacterModel,
} from "@dead-reckoning/application";
import type { CharacterInterpretation, CharacterTurnInput } from "@dead-reckoning/domain";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { InvestigationCheckpointService } from "./investigation-checkpoint.js";
import { PgSnapshotInferencePersistence } from "./snapshot-inference-persistence.js";
import {
  PgTenantTransactionRunner,
  type VerifiedPrincipalContext,
} from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
// This practical test requires an isolated database with every checked-in migration
// applied. The deterministic coordinator tests remain active when PostgreSQL is not
// configured; absence of infrastructure is represented as an explicit skipped suite.
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  provider: "65000000-0000-4000-8000-000000000001",
  observation: "65000000-0000-4000-8000-000000000002",
  investigation: "65000000-0000-4000-8000-000000000003",
  caseHistory: "65000000-0000-4000-8000-000000000004",
});

const agentContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.agent,
  principalType: "background_agent",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  operation: "investigation_advance",
});

class DeferredCharacterModel implements CharacterModel {
  readonly #delegate = new DeterministicCharacterModel();
  readonly #gate: Promise<void>;
  readonly #entered: Promise<void>;
  #openGate!: () => void;
  #signalEntered!: () => void;

  constructor() {
    this.#gate = new Promise((resolve) => {
      this.#openGate = resolve;
    });
    this.#entered = new Promise((resolve) => {
      this.#signalEntered = resolve;
    });
  }

  get entered(): Promise<void> {
    return this.#entered;
  }

  release(): void {
    this.#openGate();
  }

  async interpret(input: CharacterTurnInput): Promise<unknown> {
    const output = await this.#delegate.interpret(input);
    this.#signalEntered();
    await this.#gate;
    return output;
  }
}

async function cleanupFixture(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.processing_checkpoint WHERE investigation_id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.investigation WHERE id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.observation WHERE id = $1", [ids.observation]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
}

async function waitFor<T>(promise: Promise<T>, label: string): Promise<T> {
  let timeout: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), 2_000);
      }),
    ]);
  } finally {
    if (timeout !== undefined) clearTimeout(timeout);
  }
}

describePostgres("delayed inference PostgreSQL compare-and-swap", () => {
  const applicationPool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    connectionTimeoutMillis: 1_000,
  });
  const fixturePool = new Pool({ connectionString: databaseUrl, max: 2 });
  const runner = new PgTenantTransactionRunner(applicationPool);

  beforeEach(async () => {
    await cleanupFixture(fixturePool);
    await fixturePool.query(`
      INSERT INTO app.provider (
        id, organization_id, environment_id, kind, display_alias
      ) VALUES ($1, $2, $3, 'installed_device', 'Delayed inference test camera')
    `, [ids.provider, ids.organization, ids.environment]);
    await fixturePool.query(`
      INSERT INTO app.observation (
        id,
        organization_id,
        environment_id,
        provider_id,
        provider_kind,
        source_identity,
        source_time_status,
        received_at,
        observation_type,
        fact,
        idempotency_key
      ) VALUES (
        $1, $2, $3, $4, 'installed_device', 'delayed-inference-test',
        'unavailable', '2026-10-31T09:00:00.000Z', 'frame_change',
        $5::jsonb, 'delayed-inference-observation'
      )
    `, [
      ids.observation,
      ids.organization,
      ids.environment,
      ids.provider,
      JSON.stringify({
        summary: "A bright object appeared in the observed frame.",
        facts: [{ name: "changedPixels", value: 418 }],
      }),
    ]);
  });

  afterAll(async () => {
    await cleanupFixture(fixturePool).catch(() => undefined);
    await Promise.all([applicationPool.end(), fixturePool.end()]);
  });

  it("commits and unlocks the snapshot before inference, then rejects its stale result", async () => {
    // **Validates: Requirements 10.6-10.8, 18.13, 18.16, 18.20, 18.22**
    const checkpointService = new InvestigationCheckpointService(runner, {
      createId: (() => {
        const generated = [ids.investigation, ids.caseHistory];
        return () => generated.shift() ?? ids.caseHistory;
      })(),
      clock: () => new Date("2026-10-31T09:01:00.000Z"),
    });
    const created = await checkpointService.createFromObservation(agentContext, {
      observationId: ids.observation,
      question: "What caused the observed frame change?",
      participantMateIds: [ids.moulder],
    });
    const initialEffectId = created.investigation.pendingWork?.effectId;
    if (initialEffectId === undefined) {
      throw new Error("Created Investigation did not persist its initial effect identity");
    }
    const interpreting = await checkpointService.advance(agentContext, {
      investigationId: created.investigation.investigationId,
      expectedVersion: 1,
      transition: {
        kind: "continue",
        nextStatus: "interpreting",
        pendingStep: {
          kind: "interpret_mate",
          effectId: `interpret:${ids.investigation}:${ids.moulder}`,
        },
        completedEffectId: initialEffectId,
      },
    });
    expect(interpreting).toMatchObject({
      version: 2,
      status: "interpreting",
      pendingWork: { kind: "interpret_mate", expectedVersion: 2 },
    });

    const model = new DeferredCharacterModel();
    const persistence = new PgSnapshotInferencePersistence(runner, {
      clock: () => new Date("2026-10-31T09:03:00.000Z"),
    });
    const snapshot = await persistence.loadFrozenSnapshot(agentContext, ids.investigation, 2);
    if (snapshot === null) {
      throw new Error("Expected a frozen inference snapshot at checkpoint version 2");
    }
    const delayedModelCall = model.interpret(snapshot.input);

    try {
      await waitFor(model.entered, "the delayed CharacterModel call");

      // The application pool has one connection. Reusing it while the model is
      // blocked proves the snapshot transaction committed and returned its client.
      await expect(runner.run(agentContext, (repositories) =>
        repositories.investigations.findById(ids.investigation)))
        .resolves.toMatchObject({ version: 2, status: "interpreting" });

      // NOWAIT row-lock acquisition from an independent connection proves neither
      // authoritative row remains locked during external inference.
      const lockClient = await fixturePool.connect();
      try {
        await lockClient.query("BEGIN");
        await lockClient.query("SET LOCAL lock_timeout = '250ms'");
        const investigationLock = await lockClient.query<{ id: string }>(
          "SELECT id FROM app.investigation WHERE id = $1 FOR UPDATE NOWAIT",
          [ids.investigation],
        );
        const checkpointLock = await lockClient.query<{ investigation_id: string }>(
          "SELECT investigation_id FROM app.processing_checkpoint WHERE investigation_id = $1 FOR UPDATE NOWAIT",
          [ids.investigation],
        );
        expect(investigationLock.rows).toEqual([{ id: ids.investigation }]);
        expect(checkpointLock.rows).toEqual([{ investigation_id: ids.investigation }]);
        await lockClient.query("COMMIT");
      } finally {
        await lockClient.query("ROLLBACK").catch(() => undefined);
        lockClient.release();
      }

      const concurrentEffectId = `concurrent:${ids.investigation}:incomplete`;
      const newerState = await checkpointService.advance(agentContext, {
        investigationId: ids.investigation,
        expectedVersion: 2,
        transition: {
          kind: "mark_incomplete",
          reason: "A concurrent durable decision superseded the pending inference.",
          completedEffectId: concurrentEffectId,
        },
      });
      expect(newerState).toMatchObject({
        version: 3,
        status: "incomplete",
        outcomeState: "incomplete",
        pendingWork: null,
        completedEffectIds: [
          initialEffectId,
          concurrentEffectId,
        ],
        payload: { interpretations: [] },
      });

      model.release();
      const modelOutput = await delayedModelCall as CharacterInterpretation;
      await expect(persistence.applyInference(agentContext, snapshot, modelOutput)).resolves.toMatchObject({
        disposition: "stale",
        state: {
          version: 3,
          status: "incomplete",
          completedEffectIds: [
            initialEffectId,
            concurrentEffectId,
          ],
          payload: { interpretations: [] },
        },
      });

      const persisted = await checkpointService.load(agentContext, ids.investigation);
      expect(persisted).toMatchObject(newerState);
      expect(persisted.completedEffectIds.filter((id) => id === concurrentEffectId)).toHaveLength(1);
      expect(persisted.completedEffectIds).not.toContain(interpreting.pendingWork?.effectId);
      expect((persisted.payload as { interpretations: unknown[] }).interpretations).toEqual([]);
    } finally {
      model.release();
      await delayedModelCall.catch(() => undefined);
    }
  });
});
