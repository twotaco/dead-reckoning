import type { VerifiedPrincipalContext } from "./transaction-runner.js";
import type { RepositoryTransactionClient } from "./repositories.js";

/**
 * What a signed-in Administrator does with an Agent Connection's Review
 * Requests: list the open ones, lock one to decide it, and record the decision.
 * Every statement runs under the Administrator's own context (tenant_read to
 * list, tenant_admin to decide), so the policies on the table decide what it
 * can touch. An Agent Client never reaches this code.
 */

export type ReviewRequestStatus = "awaiting_decision" | "superseded" | "approved" | "declined";
export type ReviewConnectionState = "active" | "revoked" | "expired";

export type StoredReviewRequest = Readonly<{
  id: string;
  connectionId: string;
  environmentId: string;
  originatingOperation: string;
  affectedTargets: readonly unknown[];
  currentValues: unknown;
  proposedValues: unknown;
  revision: number;
  digest: string;
  status: ReviewRequestStatus;
  createdAt: Date;
}>;

export type ListedReviewRequest = StoredReviewRequest & Readonly<{
  agentName: string;
  connectionState: ReviewConnectionState;
}>;

/** A request locked for a decision, with the state of the connection that made it, read from the same lock. */
export type LockedReviewRequest = Readonly<{
  request: StoredReviewRequest;
  agentName: string;
  connectionState: ReviewConnectionState;
  lifecycleVersion: number;
}>;

export type ReviewOutcome = "approved" | "declined";

export interface ReviewRequestRepository {
  /** The World's requests still awaiting a decision, oldest first, each with its connection's current state. */
  listAwaiting(environmentId: string): Promise<readonly ListedReviewRequest[]>;
  /** Locks the request and its connection together; null when the caller may not decide it or it does not exist in this World. */
  lockForDecision(environmentId: string, reviewRequestId: string): Promise<LockedReviewRequest | null>;
  /** Marks a locked, still-awaiting request decided by the caller and records the Security Event; false when it was no longer awaiting. */
  recordDecision(locked: LockedReviewRequest, outcome: ReviewOutcome, at: Date): Promise<boolean>;
}

type Row = Record<string, unknown>;

const columns = `r.id, r.connection_id, r.environment_id, r.originating_operation, r.affected_targets,
  r.current_values, r.proposed_values, r.revision, r.digest, r.status, r.created_at`;

function stored(row: Row): StoredReviewRequest {
  return Object.freeze({
    id: row.id as string,
    connectionId: row.connection_id as string,
    environmentId: row.environment_id as string,
    originatingOperation: row.originating_operation as string,
    affectedTargets: Object.freeze(row.affected_targets as unknown[]),
    currentValues: row.current_values,
    proposedValues: row.proposed_values,
    revision: Number(row.revision),
    digest: row.digest as string,
    status: row.status as ReviewRequestStatus,
    createdAt: row.created_at as Date,
  });
}

export class PgReviewRequestRepository implements ReviewRequestRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async listAwaiting(environmentId: string): Promise<readonly ListedReviewRequest[]> {
    const result = await this.client.query<Row>(
      `SELECT ${columns}, c.name AS agent_name,
              CASE WHEN c.state = 'active' AND c.expires_at <= now() THEN 'expired' ELSE c.state END AS connection_state
         FROM app.review_request AS r
         JOIN app.agent_connection AS c ON c.id = r.connection_id AND c.organization_id = r.organization_id
        WHERE r.organization_id = $1 AND r.environment_id = $2 AND r.status = 'awaiting_decision'
        ORDER BY r.created_at, r.id`,
      [this.context.organizationId, environmentId],
    );
    return result.rows.map((row) => Object.freeze({
      ...stored(row),
      agentName: row.agent_name as string,
      connectionState: row.connection_state as ReviewConnectionState,
    }));
  }

  async lockForDecision(environmentId: string, reviewRequestId: string): Promise<LockedReviewRequest | null> {
    // The connection first, then its request: the same order as app.submit_review_request,
    // so a decision and an agent replacing the proposal cannot wait on each other.
    const connection = await this.client.query<Row>(
      "SELECT connection_name, state, lifecycle_version FROM app.review_request_connection_lock($1)",
      [reviewRequestId],
    );
    const locked = connection.rows[0];
    if (locked === undefined) return null;
    const found = await this.client.query<Row>(
      `SELECT ${columns}
         FROM app.review_request AS r
        WHERE r.id = $1 AND r.organization_id = $2 AND r.environment_id = $3
          FOR UPDATE`,
      [reviewRequestId, this.context.organizationId, environmentId],
    );
    const row = found.rows[0];
    if (row === undefined) return null;
    return Object.freeze({
      request: stored(row),
      agentName: locked.connection_name as string,
      connectionState: locked.state as ReviewConnectionState,
      lifecycleVersion: Number(locked.lifecycle_version),
    });
  }

  async recordDecision(locked: LockedReviewRequest, outcome: ReviewOutcome, at: Date): Promise<boolean> {
    const request = locked.request;
    const updated = await this.client.query(
      `UPDATE app.review_request
          SET status = $4, decided_by_user_id = $5, decided_at = $6
        WHERE id = $1 AND organization_id = $2 AND environment_id = $3 AND status = 'awaiting_decision'`,
      [request.id, this.context.organizationId, request.environmentId, outcome, this.context.principalId, at],
    );
    if (updated.rowCount !== 1) return false;
    // The connection row is locked FOR UPDATE until this transaction ends, so no other decision
    // can read the same MAX(sequence) and this number cannot collide.
    await this.client.query(
      `INSERT INTO app.agent_security_event
         (connection_id, organization_id, environment_id, sequence, event_time, event_kind,
          actor_kind, actor_id, outcome_category, lifecycle_version, idempotency_key)
       SELECT $1, $2, $3, COALESCE(MAX(ev.sequence), 0) + 1, $4, 'review_request_decided',
              'interactive_user', $5, $6, $7, $8
         FROM app.agent_security_event AS ev
        WHERE ev.connection_id = $1`,
      [
        request.connectionId, this.context.organizationId, request.environmentId, at,
        this.context.principalId, outcome, locked.lifecycleVersion, `review_decided:${request.id}`,
      ],
    );
    return true;
  }
}
