import type { QueryResultRow } from "pg";
import { mateId, organizationId, type Mate } from "@dead-reckoning/domain";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type CharacterTurnInputKind = "genuine_physical" | "manual";

export type PersistCharacterTurnInput = Readonly<{
  environmentId: string;
  /** The Observation id inside the record; also the turn id. */
  observationId: string;
  inputKind: CharacterTurnInputKind;
  /** Mate versions read before the model calls; the write fails if either moved. */
  expectedVersions: readonly Readonly<{ mateId: string; version: number }>[];
  mates: readonly Mate[];
  record: unknown;
}>;

export interface CharacterTurnRepository {
  /** The requested Mates in the requested order; missing Mates are omitted. */
  loadMates(mateIds: readonly string[]): Promise<readonly Mate[]>;
  persistTurn(input: PersistCharacterTurnInput): Promise<void>;
  /** The most recent turn record in the Environment, or null if there is none. */
  latestTurn(environmentId: string): Promise<unknown>;
}

export class CharacterTurnConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "CharacterTurnConflictError";
  }
}

type MateRow = QueryResultRow & {
  id: string;
  organization_id: string;
  profile: unknown;
  continuity: unknown;
  version: number;
};

export class PgCharacterTurnRepository implements CharacterTurnRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async loadMates(mateIds: readonly string[]): Promise<readonly Mate[]> {
    const result = await this.client.query<MateRow>(`
      SELECT id, organization_id, profile, continuity, version
      FROM app.mate
      WHERE organization_id = $1 AND id = ANY($2::uuid[])
    `, [this.context.organizationId, [...mateIds]]);
    const byId = new Map(result.rows.map((row) => [row.id, toMate(row)]));
    return mateIds.flatMap((id) => {
      const mate = byId.get(id);
      return mate === undefined ? [] : [mate];
    });
  }

  async persistTurn(input: PersistCharacterTurnInput): Promise<void> {
    if (!this.context.environmentIds.includes(input.environmentId)) {
      throw new CharacterTurnConflictError("The turn's Environment is outside the authorized scope");
    }
    for (const mate of input.mates) {
      const expected = input.expectedVersions.find((item) => item.mateId === mate.id);
      if (expected === undefined) {
        throw new CharacterTurnConflictError("A persisted Mate has no expected version");
      }
      const updated = await this.client.query(`
        UPDATE app.mate
        SET continuity = $3::jsonb, version = $4, updated_at = now()
        WHERE organization_id = $1 AND id = $2 AND version = $5
      `, [
        this.context.organizationId,
        mate.id,
        JSON.stringify(mate.continuity),
        mate.version,
        expected.version,
      ]);
      if (updated.rowCount !== 1) {
        throw new CharacterTurnConflictError("Mate continuity changed before the character turn could persist");
      }
    }

    const inserted = await this.client.query(`
      INSERT INTO app.character_turn (
        id, organization_id, environment_id, input_kind, observation_id, record
      ) VALUES ($1, $2, $3, $4, $5, $6::jsonb)
      ON CONFLICT (id) DO NOTHING
    `, [
      input.observationId,
      this.context.organizationId,
      input.environmentId,
      input.inputKind,
      input.inputKind === "genuine_physical" ? input.observationId : null,
      JSON.stringify(input.record),
    ]);
    if (inserted.rowCount !== 1) {
      throw new CharacterTurnConflictError("The Observation already has a persisted character turn");
    }
  }

  async latestTurn(environmentId: string): Promise<unknown> {
    if (!this.context.environmentIds.includes(environmentId)) return null;
    const result = await this.client.query<QueryResultRow & { record: unknown }>(`
      SELECT record
      FROM app.character_turn
      WHERE organization_id = $1 AND environment_id = $2
      ORDER BY created_at DESC, id DESC
      LIMIT 1
    `, [this.context.organizationId, environmentId]);
    return result.rows[0]?.record ?? null;
  }
}

function toMate(row: MateRow): Mate {
  const profile = row.profile as Mate["profile"];
  const continuity = row.continuity as Mate["continuity"];
  if (
    profile === null || typeof profile !== "object" || profile.mateId !== row.id
    || continuity === null || typeof continuity !== "object" || !Array.isArray(continuity.memories)
  ) {
    throw new CharacterTurnConflictError("Persisted Mate profile or continuity is invalid");
  }
  return {
    id: mateId(row.id),
    organizationId: organizationId(row.organization_id),
    profile,
    continuity,
    version: row.version,
  };
}
