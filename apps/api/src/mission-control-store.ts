import type { PersistedObservationCharacterTurn } from "@dead-reckoning/application";
import { SEED_MATE_IDS, type Mate, type OrganizationId } from "@dead-reckoning/domain";
import type { TenantTransactionRunner, VerifiedPrincipalContext } from "@dead-reckoning/postgres";

import { isManualObservation, type DurableMissionControlRepository } from "./mission-control.js";

export type CharacterAgent = Readonly<{
  principalId: string;
  organizationId: string;
  environmentId: string;
}>;

/**
 * Mission Control state in PostgreSQL. Reads and writes run as the workspace's
 * character agent (a background_agent service principal) under RLS, so the
 * agent can update Mate continuity and record turns only in its Environment.
 */
export class PgMissionControlRepository implements DurableMissionControlRepository {
  constructor(
    private readonly runner: TenantTransactionRunner,
    private readonly agent: CharacterAgent,
  ) {}

  async loadSeededMates(organizationId: OrganizationId): Promise<readonly [Mate, Mate]> {
    if (organizationId !== this.agent.organizationId) {
      throw new Error("Mission Control requested Mates outside the character agent's Organization");
    }
    const mates = await this.runner.run(this.#context("character_read"), (repositories) =>
      repositories.characterTurns.loadMates([SEED_MATE_IDS.moulder, SEED_MATE_IDS.scullery]));
    const [moulder, scullery] = mates;
    if (moulder === undefined || scullery === undefined) {
      throw new Error("Moulder and Scullery are not in the workspace database");
    }
    return [moulder, scullery];
  }

  async persistTurn(
    expectedMateVersions: Readonly<{ moulder: number; scullery: number }>,
    record: PersistedObservationCharacterTurn,
    mates: readonly [Mate, Mate],
  ): Promise<void> {
    await this.runner.run(this.#context("character_write"), (repositories) =>
      repositories.characterTurns.persistTurn({
        environmentId: this.agent.environmentId,
        observationId: record.observation.id,
        inputKind: isManualObservation(record.observation) ? "manual" : "genuine_physical",
        expectedVersions: [
          { mateId: SEED_MATE_IDS.moulder, version: expectedMateVersions.moulder },
          { mateId: SEED_MATE_IDS.scullery, version: expectedMateVersions.scullery },
        ],
        mates,
        record,
      }));
  }

  async loadLatestTurn(): Promise<PersistedObservationCharacterTurn | undefined> {
    const record = await this.runner.run(this.#context("character_read"), (repositories) =>
      repositories.characterTurns.latestTurn(this.agent.environmentId));
    if (record === null || record === undefined) return undefined;
    if (!isTurnRecord(record)) throw new Error("The stored character turn has an unknown shape");
    return record;
  }

  #context(operation: "character_read" | "character_write"): VerifiedPrincipalContext {
    return {
      principalId: this.agent.principalId,
      principalType: "background_agent",
      organizationId: this.agent.organizationId,
      environmentIds: [this.agent.environmentId],
      operation,
    };
  }
}

/** Reads the character agent from the same workspace settings as the public viewer. */
export function characterAgentFromEnvironment(env: NodeJS.ProcessEnv): CharacterAgent | undefined {
  const principalId = env.ANIMATES_CHARACTER_AGENT_ID;
  const organizationId = env.ANIMATES_ORGANIZATION_ID;
  const environmentId = env.ANIMATES_ENVIRONMENT_ID;
  if (!principalId || !organizationId || !environmentId) return undefined;
  return { principalId, organizationId, environmentId };
}

function isTurnRecord(value: unknown): value is PersistedObservationCharacterTurn {
  if (value === null || typeof value !== "object") return false;
  const record = value as Record<string, unknown>;
  return record.schemaVersion === 1
    && record.observation !== null && typeof record.observation === "object"
    && Array.isArray(record.interpretations) && record.interpretations.length === 2
    && Array.isArray(record.continuityDecisions) && record.continuityDecisions.length === 2;
}
