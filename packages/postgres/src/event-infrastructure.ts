import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type ModelUsageInput = Readonly<{
  /** The Mate who made the call, or null for the Director. */
  actorId: string | null;
  actorKind: "mate" | "director";
  modelIdentifier: string;
  inputTokens: number | null;
  outputTokens: number | null;
  elapsedMs: number;
  calledAt: Date;
}>;

/** What one Mate turn's model call cost: its model, tokens and time. */
export type TurnTiming = Readonly<{
  model: string;
  inputTokens: number | null;
  outputTokens: number | null;
  elapsedMs: number;
}>;

export type TurnInputRecordInput = Readonly<{
  channelEntryId: string;
  mateId: string;
  inputsJson: unknown;
  timing?: TurnTiming | null;
}>;

export interface EventInfrastructureRepository {
  nextWorldEventSeq(environmentId: string): Promise<number>;
  insertTurnInputRecord(environmentId: string, input: TurnInputRecordInput): Promise<void>;
  insertModelUsageRecord(environmentId: string, input: ModelUsageInput): Promise<void>;
}

export class PgEventInfrastructureRepository implements EventInfrastructureRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async nextWorldEventSeq(environmentId: string): Promise<number> {
    this.#assertScope(environmentId);
    const result = await this.client.query<{ next_world_event_seq: string }>(
      "SELECT app.next_world_event_seq($1) AS next_world_event_seq",
      [environmentId],
    );
    return Number(result.rows[0]!.next_world_event_seq);
  }

  async insertTurnInputRecord(environmentId: string, input: TurnInputRecordInput): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      INSERT INTO app.turn_input_record (organization_id, environment_id, channel_entry_id, mate_id, inputs_json, turn_timing)
      VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
    `, [
      this.context.organizationId,
      environmentId,
      input.channelEntryId,
      input.mateId,
      input.inputsJson !== undefined ? JSON.stringify(input.inputsJson) : null,
      input.timing ? JSON.stringify(input.timing) : null,
    ]);
  }

  async insertModelUsageRecord(environmentId: string, input: ModelUsageInput): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      INSERT INTO app.model_usage_record (
        organization_id, environment_id, actor_id, actor_kind, model_identifier,
        input_tokens, output_tokens, elapsed_ms, called_at
      ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
    `, [
      this.context.organizationId,
      environmentId,
      input.actorId,
      input.actorKind,
      input.modelIdentifier,
      input.inputTokens,
      input.outputTokens,
      input.elapsedMs,
      input.calledAt,
    ]);
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new Error("That World is outside the current principal scope.");
    }
  }
}
