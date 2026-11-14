import type { QueryResultRow } from "pg";
import type {
  ActorKind,
  ConnectionState,
  LifecycleEventKind,
  SetupPermission,
} from "@dead-reckoning/domain";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

/** Committed, non-secret facts about one Agent Connection. */
export type AgentConnectionMetadata = Readonly<{
  connectionId: string;
  organizationId: string;
  environmentId: string;
  ownerUserId: string;
  name: string;
  state: ConnectionState;
  lifecycleVersion: number;
  permissions: readonly SetupPermission[];
  createdAt: string;
  credentialGeneration: number | null;
  credentialIssuedAt: string | null;
  credentialExpiresAt: string;
  lastSuccessfulUseAt: string | null;
  revokedAt: string | null;
}>;

export type LockedConnection = Readonly<{
  id: string;
  state: string;
  lifecycleVersion: number;
  expiresAt: Date;
}>;

export type NewConnection = Readonly<{
  id: string;
  environmentId: string;
  ownerUserId: string;
  name: string;
  setupSubmissionId: string;
  createdAt: Date;
  expiresAt: Date;
}>;

export type NewCredential = Readonly<{
  connectionId: string;
  generation: number;
  lookupId: string;
  keyedDigest: Buffer;
  issuedAt: Date;
  expiresAt: Date;
}>;

export type NewSecurityEvent = Readonly<{
  connectionId: string;
  environmentId: string;
  sequence: number;
  eventTime: Date;
  kind: LifecycleEventKind;
  actorKind: ActorKind;
  actorId: string | null;
  outcome: string;
  lifecycleVersion: number;
  idempotencyKey: string;
}>;

/**
 * Narrow SQL for the connection lifecycle. Runs only inside a tenant
 * transaction as an Interactive User under `agent_connection_manage`; the
 * policies from migrations 023 and 024 decide what it can touch. None of its
 * methods accepts or returns a raw credential: it only sees keyed digests.
 */
export interface AgentConnectionRepository {
  /**
   * Rechecks, inside the transaction, that the caller is a current administrator.
   * shortcut: a plain read, not a row lock. Forced RLS skips rows a lock cannot also
   * update, and the Membership UPDATE policy needs a different operation. Upgrade to
   * a SECURITY DEFINER lock function if concurrent demotion must block creation.
   */
  checkAdministratorMembership(): Promise<boolean>;
  /** Checks that the World is active in the caller's Organization. */
  checkActiveWorld(environmentId: string): Promise<boolean>;
  /** Inserts one Active connection; false when the submission id already exists. */
  insertConnection(connection: NewConnection): Promise<boolean>;
  insertPermissions(connectionId: string, permissions: readonly SetupPermission[]): Promise<void>;
  insertCredential(credential: NewCredential): Promise<void>;
  insertSecurityEvent(event: NewSecurityEvent): Promise<void>;
  findIdBySubmission(setupSubmissionId: string): Promise<string | null>;
  lockConnection(connectionId: string, environmentId: string): Promise<LockedConnection | null>;
  nextEventSequence(connectionId: string): Promise<number>;
  nextCredentialGeneration(connectionId: string): Promise<number>;
  securityEventExists(connectionId: string, idempotencyKey: string): Promise<boolean>;
  invalidateCredentials(connectionId: string, at: Date): Promise<void>;
  setConnectionAfterRotation(input: Readonly<{
    connectionId: string;
    rotationRequestId: string;
    expiresAt: Date;
    lifecycleVersion: number;
  }>): Promise<void>;
  setConnectionState(input: Readonly<{
    connectionId: string;
    state: "revoked" | "expired";
    revokedAt: Date | null;
    lifecycleVersion: number;
  }>): Promise<void>;
  readMetadata(connectionId: string): Promise<AgentConnectionMetadata | null>;
}

type Row = QueryResultRow & Record<string, unknown>;

function iso(value: unknown): string {
  return (value as Date).toISOString();
}

function isoOrNull(value: unknown): string | null {
  return value === null || value === undefined ? null : iso(value);
}

export class PgAgentConnectionRepository implements AgentConnectionRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async checkAdministratorMembership(): Promise<boolean> {
    const result = await this.client.query(
      `SELECT 1
         FROM app.membership
        WHERE organization_id = $1
          AND user_id = $2
          AND status = 'active'
          AND role = 'administrator'`,
      [this.context.organizationId, this.context.principalId],
    );
    return result.rowCount === 1;
  }

  async checkActiveWorld(environmentId: string): Promise<boolean> {
    const result = await this.client.query(
      `SELECT 1
         FROM app.environment
        WHERE organization_id = $1
          AND id = $2
          AND status = 'active'`,
      [this.context.organizationId, environmentId],
    );
    return result.rowCount === 1;
  }

  async insertConnection(connection: NewConnection): Promise<boolean> {
    const result = await this.client.query(
      `INSERT INTO app.agent_connection
         (id, organization_id, environment_id, owner_user_id, name, state,
          lifecycle_version, setup_submission_id, created_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, 'active', 1, $6, $7, $8)
       ON CONFLICT (setup_submission_id) DO NOTHING
       RETURNING id`,
      [
        connection.id,
        this.context.organizationId,
        connection.environmentId,
        connection.ownerUserId,
        connection.name,
        connection.setupSubmissionId,
        connection.createdAt,
        connection.expiresAt,
      ],
    );
    return result.rowCount === 1;
  }

  async insertPermissions(
    connectionId: string,
    permissions: readonly SetupPermission[],
  ): Promise<void> {
    await this.client.query(
      `INSERT INTO app.agent_connection_permission (organization_id, connection_id, permission)
       SELECT $1, $2, permission FROM unnest($3::text[]) AS permission`,
      [this.context.organizationId, connectionId, [...permissions]],
    );
  }

  async insertCredential(credential: NewCredential): Promise<void> {
    await this.client.query(
      `INSERT INTO app.agent_credential
         (connection_id, organization_id, generation, lookup_id, keyed_digest,
          issued_at, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [
        credential.connectionId,
        this.context.organizationId,
        credential.generation,
        credential.lookupId,
        credential.keyedDigest,
        credential.issuedAt,
        credential.expiresAt,
      ],
    );
  }

  async insertSecurityEvent(event: NewSecurityEvent): Promise<void> {
    await this.client.query(
      `INSERT INTO app.agent_security_event
         (connection_id, organization_id, environment_id, sequence, event_time,
          event_kind, actor_kind, actor_id, outcome_category, lifecycle_version,
          idempotency_key)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
      [
        event.connectionId,
        this.context.organizationId,
        event.environmentId,
        event.sequence,
        event.eventTime,
        event.kind,
        event.actorKind,
        event.actorId,
        event.outcome,
        event.lifecycleVersion,
        event.idempotencyKey,
      ],
    );
  }

  async findIdBySubmission(setupSubmissionId: string): Promise<string | null> {
    const result = await this.client.query<Row>(
      `SELECT id FROM app.agent_connection
        WHERE setup_submission_id = $1
          AND organization_id = $2
          AND owner_user_id = $3`,
      [setupSubmissionId, this.context.organizationId, this.context.principalId],
    );
    return result.rows[0] === undefined ? null : (result.rows[0].id as string);
  }

  async lockConnection(
    connectionId: string,
    environmentId: string,
  ): Promise<LockedConnection | null> {
    const result = await this.client.query<Row>(
      `SELECT id, state, lifecycle_version, expires_at
         FROM app.agent_connection
        WHERE id = $1 AND organization_id = $2 AND environment_id = $3
          FOR UPDATE`,
      [connectionId, this.context.organizationId, environmentId],
    );
    const row = result.rows[0];
    return row === undefined
      ? null
      : Object.freeze({
          id: row.id as string,
          state: row.state as string,
          lifecycleVersion: row.lifecycle_version as number,
          expiresAt: row.expires_at as Date,
        });
  }

  async nextEventSequence(connectionId: string): Promise<number> {
    const result = await this.client.query<Row>(
      `SELECT COALESCE(MAX(sequence), 0) + 1 AS next
         FROM app.agent_security_event WHERE connection_id = $1`,
      [connectionId],
    );
    return Number(result.rows[0]!.next);
  }

  async nextCredentialGeneration(connectionId: string): Promise<number> {
    const result = await this.client.query<Row>(
      `SELECT COALESCE(MAX(generation), 0) + 1 AS next
         FROM app.agent_credential WHERE connection_id = $1`,
      [connectionId],
    );
    return Number(result.rows[0]!.next);
  }

  async securityEventExists(connectionId: string, idempotencyKey: string): Promise<boolean> {
    const result = await this.client.query(
      `SELECT 1 FROM app.agent_security_event
        WHERE connection_id = $1 AND idempotency_key = $2`,
      [connectionId, idempotencyKey],
    );
    return result.rowCount === 1;
  }

  async invalidateCredentials(connectionId: string, at: Date): Promise<void> {
    await this.client.query(
      `UPDATE app.agent_credential SET invalidated_at = $2
        WHERE connection_id = $1 AND invalidated_at IS NULL`,
      [connectionId, at],
    );
  }

  async setConnectionAfterRotation(input: Readonly<{
    connectionId: string;
    rotationRequestId: string;
    expiresAt: Date;
    lifecycleVersion: number;
  }>): Promise<void> {
    await this.client.query(
      `UPDATE app.agent_connection
          SET expires_at = $2, rotation_request_id = $3, lifecycle_version = $4
        WHERE id = $1`,
      [input.connectionId, input.expiresAt, input.rotationRequestId, input.lifecycleVersion],
    );
  }

  async setConnectionState(input: Readonly<{
    connectionId: string;
    state: "revoked" | "expired";
    revokedAt: Date | null;
    lifecycleVersion: number;
  }>): Promise<void> {
    await this.client.query(
      `UPDATE app.agent_connection
          SET state = $2, revoked_at = $3, lifecycle_version = $4
        WHERE id = $1`,
      [input.connectionId, input.state, input.revokedAt, input.lifecycleVersion],
    );
  }

  async readMetadata(connectionId: string): Promise<AgentConnectionMetadata | null> {
    const result = await this.client.query<Row>(
      `SELECT c.id, c.organization_id, c.environment_id, c.owner_user_id, c.name,
              c.state, c.lifecycle_version, c.created_at, c.expires_at,
              c.last_successful_use_at, c.revoked_at,
              COALESCE((SELECT array_agg(p.permission ORDER BY p.permission)
                          FROM app.agent_connection_permission p
                         WHERE p.connection_id = c.id), '{}') AS permissions,
              cr.generation AS credential_generation,
              cr.issued_at AS credential_issued_at
         FROM app.agent_connection c
         LEFT JOIN LATERAL (
           SELECT generation, issued_at FROM app.agent_credential
            WHERE connection_id = c.id ORDER BY generation DESC LIMIT 1
         ) cr ON true
        WHERE c.id = $1 AND c.organization_id = $2`,
      [connectionId, this.context.organizationId],
    );
    const row = result.rows[0];
    if (row === undefined) {
      return null;
    }
    return Object.freeze({
      connectionId: row.id as string,
      organizationId: row.organization_id as string,
      environmentId: row.environment_id as string,
      ownerUserId: row.owner_user_id as string,
      name: row.name as string,
      state: row.state as ConnectionState,
      lifecycleVersion: row.lifecycle_version as number,
      permissions: Object.freeze([...(row.permissions as SetupPermission[])]),
      createdAt: iso(row.created_at),
      credentialGeneration: row.credential_generation === null ? null : Number(row.credential_generation),
      credentialIssuedAt: isoOrNull(row.credential_issued_at),
      credentialExpiresAt: iso(row.expires_at),
      lastSuccessfulUseAt: isoOrNull(row.last_successful_use_at),
      revokedAt: isoOrNull(row.revoked_at),
    });
  }
}
