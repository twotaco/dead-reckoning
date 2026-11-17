import type { RepositoryTransactionClient } from "./repositories.js";

/**
 * What the Animates MCP read tools read, inside an Agent transaction the runner
 * has already authorized. Each method calls one database function that checks
 * the Agent Client, its operation and its current grants itself, and takes the
 * World from the transaction, never from an argument.
 */

/** One event in a World's stream, oldest first. Detail fields depend on the kind. */
export type WorldEventRow = Readonly<{
  kind: "channel_entry" | "observation" | "check_result" | "gateway_status";
  seq: number;
  at: Date;
  detail: Readonly<Record<string, unknown>>;
}>;

export type SpendRow = Readonly<{
  day: string;
  actorKind: "mate" | "director";
  mateId: string | null;
  mate: string | null;
  model: string;
  calls: number;
  failedCalls: number;
  inputTokens: number | null;
  outputTokens: number | null;
  elapsedMs: number;
}>;

/** What app.agent_draft_lookup says about a draft's model, parts, Gateway and device, in this World. */
export type DraftLookup = Readonly<{
  /** The model's registry slug, or null when it is not in the registry. */
  model: string | null;
  /** One slug per part asked for, in order; null where the part is not in the registry. */
  parts: readonly (string | null)[];
  reachedByGateway: boolean;
  gatewayInWorld: boolean | null;
  deviceInWorld: boolean | null;
  deviceHasMate: boolean | null;
}>;

export type SubmittedReviewRequest = Readonly<{ id: string; revision: number; status: string }>;

export interface AgentReadRepository {
  /** Events after a position, at most max, as the connection's grants allow. */
  events(afterSeq: number, max: number): Promise<readonly WorldEventRow[]>;
  /** What a Mate was shown for one of its Channel messages; null when it isn't one in this World. */
  turnFacts(entryId: string): Promise<Readonly<Record<string, unknown>> | null>;
  /** Each device's capabilities and recent observations, and each Gateway's contact. */
  health(observationsPerDevice: number): Promise<Readonly<{ devices: readonly Record<string, unknown>[]; gateways: readonly Record<string, unknown>[] }>>;
  /** Model usage per UTC day, actor and model, between two days inclusive. */
  spend(fromDay: string, toDay: string): Promise<readonly SpendRow[]>;
  /** The World's setup as the database function returns it: raw, for the API to project. */
  inspectWorld(): Promise<Readonly<Record<string, unknown>>>;
  /** Registry models matching a search text, at most max (1 to 50), as the database function returns them. */
  inspectRegistry(search: string | null, max: number): Promise<Readonly<Record<string, unknown>>>;
  /** What a draft names, checked against the registry and this World. */
  draftLookup(modelKey: string | null, partKeys: readonly string[], gatewayId: string | null, deviceId: string | null): Promise<DraftLookup>;
  /** Stores one Review Request for this connection's World, through the one function allowed to; may replace an open one of its own. */
  submitReviewRequest(input: Readonly<{
    operation: "draft_device_setup" | "draft_mate_onboarding";
    targets: readonly unknown[];
    currentValues: unknown;
    proposedValues: unknown;
    digest: string;
    replacesId: string | null;
  }>): Promise<SubmittedReviewRequest>;
}

const nullableNumber = (value: unknown): number | null => (value === null || value === undefined ? null : Number(value));

export class PgAgentReadRepository implements AgentReadRepository {
  constructor(private readonly client: RepositoryTransactionClient) {}

  async events(afterSeq: number, max: number): Promise<readonly WorldEventRow[]> {
    const result = await this.client.query<{ kind: WorldEventRow["kind"]; seq: string; at: Date; detail: Record<string, unknown> }>(
      "SELECT kind, seq, at, detail FROM app.agent_read_events($1, $2)", [afterSeq, max]);
    return result.rows.map((row) => Object.freeze({ kind: row.kind, seq: Number(row.seq), at: row.at, detail: row.detail }));
  }

  async turnFacts(entryId: string): Promise<Readonly<Record<string, unknown>> | null> {
    const result = await this.client.query<{ facts: Record<string, unknown> | null }>(
      "SELECT app.agent_read_turn_facts($1) AS facts", [entryId]);
    return result.rows[0]?.facts ?? null;
  }

  async health(observationsPerDevice: number) {
    const result = await this.client.query<{ health: { devices: Record<string, unknown>[]; gateways: Record<string, unknown>[] } }>(
      "SELECT app.agent_read_health($1) AS health", [observationsPerDevice]);
    const health = result.rows[0]?.health;
    return { devices: health?.devices ?? [], gateways: health?.gateways ?? [] };
  }

  async inspectWorld(): Promise<Readonly<Record<string, unknown>>> {
    const result = await this.client.query<{ setup: Record<string, unknown> }>("SELECT app.agent_inspect_world() AS setup");
    return result.rows[0]?.setup ?? {};
  }

  async inspectRegistry(search: string | null, max: number): Promise<Readonly<Record<string, unknown>>> {
    const result = await this.client.query<{ registry: Record<string, unknown> }>(
      "SELECT app.agent_inspect_registry($1, $2) AS registry", [search, max]);
    return result.rows[0]?.registry ?? {};
  }

  async draftLookup(modelKey: string | null, partKeys: readonly string[], gatewayId: string | null, deviceId: string | null): Promise<DraftLookup> {
    const result = await this.client.query<{ lookup: DraftLookup }>(
      "SELECT app.agent_draft_lookup($1, $2::text[], $3::uuid, $4::uuid) AS lookup", [modelKey, [...partKeys], gatewayId, deviceId]);
    return result.rows[0]!.lookup;
  }

  async submitReviewRequest(input: Parameters<AgentReadRepository["submitReviewRequest"]>[0]): Promise<SubmittedReviewRequest> {
    const result = await this.client.query<{ id: string; revision: number; status: string }>(
      "SELECT id, revision, status FROM app.submit_review_request($1, $2::jsonb, $3::jsonb, $4::jsonb, $5, $6::uuid)",
      [input.operation, JSON.stringify(input.targets), JSON.stringify(input.currentValues), JSON.stringify(input.proposedValues), input.digest, input.replacesId]);
    const row = result.rows[0]!;
    return Object.freeze({ id: row.id, revision: Number(row.revision), status: row.status });
  }

  async spend(fromDay: string, toDay: string): Promise<readonly SpendRow[]> {
    const result = await this.client.query<Record<string, unknown>>(
      "SELECT to_char(day, 'YYYY-MM-DD') AS day, actor_kind, mate_id, mate, model, calls, failed_calls, input_tokens, output_tokens, elapsed_ms FROM app.agent_read_spend($1::date, $2::date)",
      [fromDay, toDay]);
    return result.rows.map((row) => Object.freeze({
      day: String(row.day),
      actorKind: row.actor_kind as SpendRow["actorKind"],
      mateId: (row.mate_id as string | null) ?? null,
      mate: (row.mate as string | null) ?? null,
      model: String(row.model),
      calls: Number(row.calls),
      failedCalls: Number(row.failed_calls),
      inputTokens: nullableNumber(row.input_tokens),
      outputTokens: nullableNumber(row.output_tokens),
      elapsedMs: Number(row.elapsed_ms),
    }));
  }
}
