import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type ModelUsageInput = Readonly<{
  actorId: string;
  actorKind: "mate" | "director";
  modelIdentifier: string;
  inputTokens: number | null;
  outputTokens: number | null;
  elapsedMs: number;
  calledAt: Date;
}>;

export type TurnInputRecordInput = Readonly<{
  channelEntryId: string;
  mateId: string;
  inputsJson: unknown;
}>;

export interface EventInfrastructureRepository {
  nextWorldEventSeq(environmentId: string): Promise<number>;
  insertTurnInputRecord(environmentId: string, input: TurnInputRecordInput): Promise<void>;
  insertModelUsageRecord(environmentId: string, input: ModelUsageInput): Promise<void>;
  insertGatewayStatusEvent(environmentId: string, gatewayId: string, status: "online" | "offline", seq: number): Promise<void>;
  assignChannelMessageSeq(messageId: string, environmentId: string, seq: number): Promise<void>;
  assignObservationSeq(observationId: string, environmentId: string, seq: number): Promise<void>;
  assignProviderCapabilitySeq(providerId: string, capabilityName: string, environmentId: string, seq: number): Promise<void>;
  softDeleteExpiredTurnInputRecords(retentionDays: number): Promise<number>;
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
      INSERT INTO app.turn_input_record (organization_id, environment_id, channel_entry_id, mate_id, inputs_json)
      VALUES ($1, $2, $3, $4, $5::jsonb)
    `, [
      this.context.organizationId,
      environmentId,
      input.channelEntryId,
      input.mateId,
      input.inputsJson !== undefined ? JSON.stringify(input.inputsJson) : null,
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

  async insertGatewayStatusEvent(
    environmentId: string,
    gatewayId: string,
    status: "online" | "offline",
    seq: number,
  ): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      INSERT INTO app.gateway_status_event (organization_id, environment_id, gateway_id, status, world_event_seq)
      VALUES ($1, $2, $3, $4, $5)
    `, [this.context.organizationId, environmentId, gatewayId, status, seq]);
  }

  async assignChannelMessageSeq(messageId: string, environmentId: string, seq: number): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      UPDATE app.channel_message SET world_event_seq = $3
      WHERE id = $1 AND organization_id = $2
    `, [messageId, this.context.organizationId, seq]);
  }

  async assignObservationSeq(observationId: string, environmentId: string, seq: number): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      UPDATE app.observation SET world_event_seq = $3
      WHERE id = $1 AND organization_id = $2
    `, [observationId, this.context.organizationId, seq]);
  }

  async assignProviderCapabilitySeq(
    providerId: string,
    capabilityName: string,
    environmentId: string,
    seq: number,
  ): Promise<void> {
    this.#assertScope(environmentId);
    await this.client.query(`
      UPDATE app.provider_capability SET world_event_seq = $4
      WHERE provider_id = $1 AND name = $2 AND organization_id = $3
    `, [providerId, capabilityName, this.context.organizationId, seq]);
  }

  async softDeleteExpiredTurnInputRecords(retentionDays: number): Promise<number> {
    const result = await this.client.query(`
      UPDATE app.turn_input_record
      SET deleted_at = now(), inputs_json = NULL
      WHERE created_at < now() - $1 * interval '1 day' AND deleted_at IS NULL
    `, [retentionDays]);
    return result.rowCount ?? 0;
  }

  #assertScope(environmentId: string): void {
    if (!this.context.environmentIds.includes(environmentId)) {
      throw new Error("That World is outside the current principal scope.");
    }
  }
}
