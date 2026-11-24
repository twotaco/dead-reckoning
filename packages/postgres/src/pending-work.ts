import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type PendingWorkKind = "observation" | "mate_turn" | "director_turn" | "heartbeat" | "investigation_step" | "diary" | "wrap_up" | "consolidate" | "perceive" | "action_outcome" | "social_post" | "social_post_check" | "social_refresh" | "speak" | "body_change" | "search_step";

/** What a `perceive` job carries: one Perception, who receives it, and where it stands in its Moment. */
export type PerceivePayload = Readonly<{
  perception: Readonly<{
    id: string;
    kind: "sensed" | "told" | "result";
    /** Where it came from: a device's name for a reading or a result, or the speaker for a line. */
    source: string;
    /** What it says, as the Mates are told it. */
    summary: string;
    /** What the device itself sent for this reading, as it sent it, apart from its summary: its own labels, values and codes. Absent when it sent only a summary. */
    reported?: string;
    at: string;
    /** Who posted a line; "reading" for a reading from a Body. */
    from: "reading" | "member" | "mate" | "card" | "director";
  }>;
  /** The Mates who receive it. */
  receiverMateIds: readonly string[];
  momentId: string;
  /** Mate lines this Moment holds so far. */
  mateLines: number;
  /** A Heartbeat's request, when the Perception is one: the Mate may ignore it. */
  heartbeat?: boolean;
}>;

export type EnqueueWorkInput = Readonly<{
  environmentId: string;
  kind: PendingWorkKind;
  payload?: Readonly<Record<string, unknown>>;
  /** Repeated triggers with the same key collapse into one pending job. */
  dedupeKey?: string;
  runAfter?: Date;
}>;

/** Adds work for a World inside the current principal's transaction. */
export interface PendingWorkRepository {
  enqueue(input: EnqueueWorkInput): Promise<string>;
}

export class PgPendingWorkRepository implements PendingWorkRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async enqueue(input: EnqueueWorkInput): Promise<string> {
    if (!this.context.environmentIds.includes(input.environmentId)) {
      throw new Error("Pending work is outside the current principal scope");
    }
    const result = await this.client.query<{ id: string }>(
      "SELECT app.enqueue_pending_work($1, $2, $3, $4::jsonb, $5, $6) AS id",
      [
        this.context.organizationId,
        input.environmentId,
        input.kind,
        JSON.stringify(input.payload ?? {}),
        input.dedupeKey ?? null,
        input.runAfter ?? new Date(),
      ],
    );
    const id = result.rows[0]?.id;
    if (!id) throw new Error("Pending work was not recorded");
    return id;
  }
}

/** A job the worker has claimed, with the World's character agent to run it as. */
export type ClaimedWork = Readonly<{
  id: string;
  organizationId: string;
  environmentId: string;
  kind: PendingWorkKind;
  payload: Readonly<Record<string, unknown>>;
  attempts: number;
  /** The World's background agent, or null if the World has none. */
  agentPrincipalId: string | null;
  /** When the job became ready to run, so the worker can say how long it waited (A quick Channel). */
  readyAt?: string;
}>;

/**
 * Which jobs a worker takes (A quick Channel, Requirement 3): "conversation" is the work a conversation waits on (a
 * Perception, a line said aloud, an action's outcome, a new reading, a Body change), "background" is everything else
 * (wrap-ups, consolidation, Heartbeats, social posts), and "all" is any job, conversation work first.
 */
export type WorkLane = "all" | "conversation" | "background";

export type WorkOutcome = "done" | "pending" | "failed" | null;

/** Claiming and finishing jobs across Worlds; used only by the web service's worker. */
export interface PendingWorkQueue {
  claim(workerId: string, lane?: WorkLane): Promise<ClaimedWork | null>;
  /** Queues a Heartbeat for every World whose interval has passed; returns how many. */
  queueDueHeartbeats?(): Promise<number>;
  finish(jobId: string, workerId: string, result: Readonly<{ succeeded: boolean; error?: string; retrySeconds?: number }>): Promise<WorkOutcome>;
}

type Queryable = { query<Row extends QueryResultRow>(sql: string, values?: unknown[]): Promise<{ rows: Row[] }> };

export class PgPendingWorkQueue implements PendingWorkQueue {
  constructor(private readonly database: Queryable, private readonly leaseSeconds = 300) {}

  async claim(workerId: string, lane: WorkLane = "all"): Promise<ClaimedWork | null> {
    const result = await this.database.query<{
      id: string;
      organization_id: string;
      environment_id: string;
      kind: PendingWorkKind;
      payload: Record<string, unknown>;
      attempts: number;
      agent_principal_id: string | null;
      ready_at: Date | string | null;
    }>("SELECT * FROM app.claim_pending_work($1, $2, $3)", [workerId, this.leaseSeconds, lane]);
    const row = result.rows[0];
    if (row === undefined || row.id === null) return null;
    return {
      id: row.id,
      organizationId: row.organization_id,
      environmentId: row.environment_id,
      kind: row.kind,
      payload: row.payload ?? {},
      attempts: row.attempts,
      agentPrincipalId: row.agent_principal_id,
      ...(row.ready_at === null || row.ready_at === undefined ? {} : { readyAt: new Date(row.ready_at).toISOString() }),
    };
  }

  async queueDueHeartbeats(): Promise<number> {
    const result = await this.database.query<{ queued: number }>("SELECT app.enqueue_due_heartbeats() AS queued");
    return Number(result.rows[0]?.queued ?? 0);
  }

  async finish(
    jobId: string,
    workerId: string,
    result: Readonly<{ succeeded: boolean; error?: string; retrySeconds?: number }>,
  ): Promise<WorkOutcome> {
    const finished = await this.database.query<{ status: WorkOutcome }>(
      "SELECT app.finish_pending_work($1, $2, $3, $4, $5) AS status",
      [jobId, workerId, result.succeeded, result.error ?? null, result.retrySeconds ?? 30],
    );
    return finished.rows[0]?.status ?? null;
  }
}
