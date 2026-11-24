import { randomUUID } from "node:crypto";
import {
  parseSetupPermission,
  type SetupPermission,
} from "@dead-reckoning/domain";

import type {
  AgentConnectionMetadata,
  AgentConnectionRepository,
} from "./agent-connection-repository.js";
import {
  generateCredential,
  type CredentialPepper,
  type GeneratedCredential,
  type OneTimeCredential,
} from "./agent-credential.js";
import type { TenantTransactionRunner } from "./transaction-runner.js";

/**
 * Direct Agent Connection creation and the credential lifecycle
 * (task group 3). Interactive User only. Every method runs in one tenant
 * transaction as a current administrator under `agent_connection_manage`.
 * The raw credential exists only in the OneTimeCredential returned from the
 * call that created or rotated it.
 */

export const AGENT_CONNECTION_OPERATION = "agent_connection_manage";
export const MIN_CREDENTIAL_LIFETIME_MS = 60_000;
export const MAX_CREDENTIAL_LIFETIME_MS = 30 * 24 * 60 * 60 * 1000;

/** The signed-in maker, as resolved by the web layer from the Supabase session. */
export type AgentSession = Readonly<{ userId: string; organizationId: string }>;

export type AgentConnectionFailureCode =
  | "validation_failed"
  | "authority_denied"
  | "not_found"
  | "revoked"
  | "expired"
  | "still_active"
  | "submission_conflict";

export type AgentConnectionField = "agentName" | "environmentId" | "permissions" | "credentialExpiresAt" | "setupSubmissionId" | "rotationRequestId";

export class AgentConnectionError extends Error {
  constructor(
    readonly code: AgentConnectionFailureCode,
    /** Field-safe validation messages; empty for every other code. */
    readonly fields: Readonly<Partial<Record<AgentConnectionField, string>>> = {},
  ) {
    super(code);
    this.name = "AgentConnectionError";
  }
}

export type CreateAgentConnectionInput = Readonly<{
  setupSubmissionId: string;
  agentName: string;
  environmentId: string;
  permissions: readonly string[];
  credentialExpiresAt: Date;
}>;

export type RotateCredentialInput = Readonly<{
  connectionId: string;
  environmentId: string;
  rotationRequestId: string;
  credentialExpiresAt: Date;
}>;

export type ConnectionTarget = Readonly<{ connectionId: string; environmentId: string }>;

/**
 * `credential` is non-null only on the original committed creation or
 * rotation; a retry, or any later read, gets `null` and must tell the maker to
 * rotate if the first response was lost.
 */
export type CredentialDelivery = Readonly<{
  connection: AgentConnectionMetadata;
  credential: OneTimeCredential | null;
}>;

export type AgentConnectionServiceOptions = Readonly<{
  runner: TenantTransactionRunner;
  pepper: CredentialPepper | undefined;
  now?: () => Date;
  generate?: (pepper: CredentialPepper | undefined) => GeneratedCredential;
}>;

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
// eslint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;

export function validateAgentName(raw: unknown): string | null {
  if (typeof raw !== "string") {
    return null;
  }
  const name = raw.trim();
  const length = [...name].length;
  return length >= 1 && length <= 100 && !controlCharacters.test(name) ? name : null;
}

/** Returns the deduplicated, non-empty list of catalog values, or null when any value is unknown. */
export function validatePermissions(raw: unknown): readonly SetupPermission[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    return null;
  }
  const parsed: SetupPermission[] = [];
  for (const value of raw as unknown[]) {
    const permission = parseSetupPermission(value);
    if (permission === null) {
      return null;
    }
    if (!parsed.includes(permission)) {
      parsed.push(permission);
    }
  }
  return Object.freeze(parsed);
}

export function credentialExpiryIsValid(expiresAt: unknown, now: Date): expiresAt is Date {
  if (!(expiresAt instanceof Date) || Number.isNaN(expiresAt.getTime())) {
    return false;
  }
  const lifetime = expiresAt.getTime() - now.getTime();
  return lifetime >= MIN_CREDENTIAL_LIFETIME_MS && lifetime <= MAX_CREDENTIAL_LIFETIME_MS;
}

function isUuid(value: unknown): value is string {
  return typeof value === "string" && uuidPattern.test(value);
}

function isPermissionDenied(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === "42501";
}

export class AgentConnectionService {
  private readonly now: () => Date;
  private readonly generate: (pepper: CredentialPepper | undefined) => GeneratedCredential;

  constructor(private readonly options: AgentConnectionServiceOptions) {
    this.now = options.now ?? (() => new Date());
    this.generate = options.generate ?? ((pepper) => generateCredential(pepper));
  }

  /** Creates one Active connection with its grants, credential metadata and two events. */
  async create(session: AgentSession, input: CreateAgentConnectionInput): Promise<CredentialDelivery> {
    const now = this.now();
    const fields: Partial<Record<AgentConnectionField, string>> = {};
    const name = validateAgentName(input?.agentName);
    const permissions = validatePermissions(input?.permissions);
    if (name === null) fields.agentName = "Name must be 1 to 100 characters.";
    if (!isUuid(input?.environmentId)) fields.environmentId = "Choose exactly one World.";
    if (permissions === null) fields.permissions = "Choose at least one permission from the list.";
    if (!credentialExpiryIsValid(input?.credentialExpiresAt, now)) {
      fields.credentialExpiresAt = "Expiry must be from 1 minute to 30 days from now.";
    }
    if (!isUuid(input?.setupSubmissionId)) fields.setupSubmissionId = "Submission id is invalid.";
    if (name === null || permissions === null || Object.keys(fields).length > 0) {
      throw new AgentConnectionError("validation_failed", fields);
    }

    // Generated before the transaction; it is cleared on every path that does
    // not end in a successful commit.
    const generated = this.generate(this.options.pepper);
    let revealed = false;
    try {
      const connection = await this.runAsAdministrator(session, input.environmentId, async (repo) => {
        if (!(await repo.checkAdministratorMembership()) || !(await repo.checkActiveWorld(input.environmentId))) {
          throw new AgentConnectionError("authority_denied");
        }
        const connectionId = randomUUID();
        const inserted = await repo.insertConnection({
          id: connectionId,
          environmentId: input.environmentId,
          ownerUserId: session.userId,
          name,
          setupSubmissionId: input.setupSubmissionId,
          createdAt: now,
          expiresAt: input.credentialExpiresAt,
        });
        if (!inserted) {
          // A retry of an earlier committed submission: return it, no secret.
          const existingId = await repo.findIdBySubmission(input.setupSubmissionId);
          const existing = existingId === null ? null : await repo.readMetadata(existingId);
          if (existing === null) {
            throw new AgentConnectionError("submission_conflict");
          }
          return { metadata: existing, fresh: false };
        }
        await repo.insertPermissions(connectionId, permissions);
        await repo.insertCredential({
          connectionId,
          generation: 1,
          lookupId: generated.lookupId,
          keyedDigest: generated.keyedDigest,
          issuedAt: now,
          expiresAt: input.credentialExpiresAt,
        });
        await repo.insertSecurityEvent({
          connectionId,
          environmentId: input.environmentId,
          sequence: 1,
          eventTime: now,
          kind: "connection_created",
          actorKind: "interactive_user",
          actorId: session.userId,
          outcome: "created",
          lifecycleVersion: 0,
          idempotencyKey: "created",
        });
        await repo.insertSecurityEvent({
          connectionId,
          environmentId: input.environmentId,
          sequence: 2,
          eventTime: now,
          kind: "connection_activated",
          actorKind: "interactive_user",
          actorId: session.userId,
          outcome: "activated",
          lifecycleVersion: 1,
          idempotencyKey: "activated",
        });
        const metadata = await repo.readMetadata(connectionId);
        if (metadata === null) {
          throw new AgentConnectionError("not_found");
        }
        return { metadata, fresh: true };
      });
      if (!connection.fresh) {
        return Object.freeze({ connection: connection.metadata, credential: null });
      }
      revealed = true;
      return Object.freeze({ connection: connection.metadata, credential: generated.holder });
    } finally {
      if (!revealed) {
        generated.holder.clear();
      }
    }
  }

  /** Replaces the credential: one new generation, every older one invalidated, one event. */
  async rotate(session: AgentSession, input: RotateCredentialInput): Promise<CredentialDelivery> {
    const now = this.now();
    const fields: Partial<Record<AgentConnectionField, string>> = {};
    if (!isUuid(input?.connectionId) || !isUuid(input?.environmentId)) fields.environmentId = "Connection is invalid.";
    if (!isUuid(input?.rotationRequestId)) fields.rotationRequestId = "Rotation request id is invalid.";
    // The expiry range is checked inside the transaction, after the retry
    // check, so a delayed retry of a committed rotation still gets its metadata.
    if (!(input?.credentialExpiresAt instanceof Date) || Number.isNaN(input.credentialExpiresAt.getTime())) {
      fields.credentialExpiresAt = "Expiry must be from 1 minute to 30 days from now.";
    }
    if (Object.keys(fields).length > 0) {
      throw new AgentConnectionError("validation_failed", fields);
    }

    const generated = this.generate(this.options.pepper);
    let revealed = false;
    try {
      const outcome = await this.runAsAdministrator(session, input.environmentId, async (repo) => {
        if (!(await repo.checkAdministratorMembership())) {
          throw new AgentConnectionError("authority_denied");
        }
        const locked = await repo.lockConnection(input.connectionId, input.environmentId);
        if (locked === null) {
          throw new AgentConnectionError("not_found");
        }
        const eventKey = `rotated:${input.rotationRequestId}`;
        if (await repo.securityEventExists(input.connectionId, eventKey)) {
          // A retry of a rotation that already committed: no secret.
          const existing = await repo.readMetadata(input.connectionId);
          if (existing === null) {
            throw new AgentConnectionError("not_found");
          }
          return { kind: "retry" as const, metadata: existing };
        }
        if (locked.state === "revoked") {
          return { kind: "revoked" as const };
        }
        if (locked.state !== "active") {
          return { kind: "expired" as const };
        }
        if (now.getTime() >= locked.expiresAt.getTime()) {
          // Lapsed but not yet finalized: finalize it, and refuse the rotation.
          await this.finalizeExpired(repo, input.connectionId, input.environmentId, locked.lifecycleVersion, now);
          return { kind: "expired" as const };
        }

        if (!credentialExpiryIsValid(input.credentialExpiresAt, now)) {
          throw new AgentConnectionError("validation_failed", {
            credentialExpiresAt: "Expiry must be from 1 minute to 30 days from now.",
          });
        }
        const lifecycleVersion = locked.lifecycleVersion + 1;
        const generation = await repo.nextCredentialGeneration(input.connectionId);
        await repo.invalidateCredentials(input.connectionId, now);
        await repo.insertCredential({
          connectionId: input.connectionId,
          generation,
          lookupId: generated.lookupId,
          keyedDigest: generated.keyedDigest,
          issuedAt: now,
          expiresAt: input.credentialExpiresAt,
        });
        await repo.setConnectionAfterRotation({
          connectionId: input.connectionId,
          rotationRequestId: input.rotationRequestId,
          expiresAt: input.credentialExpiresAt,
          lifecycleVersion,
        });
        await repo.insertSecurityEvent({
          connectionId: input.connectionId,
          environmentId: input.environmentId,
          sequence: await repo.nextEventSequence(input.connectionId),
          eventTime: now,
          kind: "credential_rotated",
          actorKind: "interactive_user",
          actorId: session.userId,
          outcome: "rotated",
          lifecycleVersion,
          idempotencyKey: eventKey,
        });
        const metadata = await repo.readMetadata(input.connectionId);
        if (metadata === null) {
          throw new AgentConnectionError("not_found");
        }
        return { kind: "rotated" as const, metadata };
      });

      if (outcome.kind === "revoked") throw new AgentConnectionError("revoked");
      if (outcome.kind === "expired") throw new AgentConnectionError("expired");
      if (outcome.kind === "retry") {
        return Object.freeze({ connection: outcome.metadata, credential: null });
      }
      revealed = true;
      return Object.freeze({ connection: outcome.metadata, credential: generated.holder });
    } finally {
      if (!revealed) {
        generated.holder.clear();
      }
    }
  }

  /** Revokes without needing the credential. Absorbing and idempotent. */
  async revoke(session: AgentSession, target: ConnectionTarget): Promise<AgentConnectionMetadata> {
    this.assertTarget(target);
    const now = this.now();
    return this.runAsAdministrator(session, target.environmentId, async (repo) => {
      if (!(await repo.checkAdministratorMembership())) {
        throw new AgentConnectionError("authority_denied");
      }
      const locked = await repo.lockConnection(target.connectionId, target.environmentId);
      if (locked === null) {
        throw new AgentConnectionError("not_found");
      }
      // Only an Active connection changes. Revoked stays revoked; an Expired
      // one is already unusable and keeps its Expired record.
      if (locked.state === "active") {
        const lifecycleVersion = locked.lifecycleVersion + 1;
        await repo.invalidateCredentials(target.connectionId, now);
        await repo.setConnectionState({
          connectionId: target.connectionId,
          state: "revoked",
          revokedAt: now,
          lifecycleVersion,
        });
        await repo.insertSecurityEvent({
          connectionId: target.connectionId,
          environmentId: target.environmentId,
          sequence: await repo.nextEventSequence(target.connectionId),
          eventTime: now,
          kind: "connection_revoked",
          actorKind: "interactive_user",
          actorId: session.userId,
          outcome: "revoked",
          lifecycleVersion,
          idempotencyKey: "revoked",
        });
      }
      const metadata = await repo.readMetadata(target.connectionId);
      if (metadata === null) {
        throw new AgentConnectionError("not_found");
      }
      return metadata;
    });
  }

  /**
   * Replaces an Active connection's Granted Permission Set, with one
   * `permissions_changed` event. The next Agent Request is authorized against
   * the new set. Saving the set it already has changes nothing.
   */
  async changePermissions(
    session: AgentSession,
    target: ConnectionTarget & Readonly<{ permissions: unknown }>,
  ): Promise<AgentConnectionMetadata> {
    this.assertTarget(target);
    const permissions = validatePermissions(target.permissions);
    if (permissions === null) {
      throw new AgentConnectionError("validation_failed", { permissions: "Choose at least one permission from the list." });
    }
    const now = this.now();
    return this.changeActive(session, target, now, async (repo, lifecycleVersion, current) => {
      const same = current.permissions.length === permissions.length
        && permissions.every((permission) => current.permissions.includes(permission));
      if (same) return;
      const next = lifecycleVersion + 1;
      await repo.replacePermissions(target.connectionId, permissions, next);
      await repo.insertSecurityEvent({
        connectionId: target.connectionId,
        environmentId: target.environmentId,
        sequence: await repo.nextEventSequence(target.connectionId),
        eventTime: now,
        kind: "permissions_changed",
        actorKind: "interactive_user",
        actorId: session.userId,
        outcome: "changed",
        lifecycleVersion: next,
        idempotencyKey: `permissions:${next}`,
      });
    });
  }

  /**
   * Moves an Active connection's expiry, and its current credential's, to a
   * new time from 1 minute to 30 days from now, with one
   * `credential_expiry_changed` event. The credential itself is unchanged.
   */
  async changeExpiry(
    session: AgentSession,
    target: ConnectionTarget & Readonly<{ credentialExpiresAt: Date }>,
  ): Promise<AgentConnectionMetadata> {
    this.assertTarget(target);
    const now = this.now();
    if (!credentialExpiryIsValid(target.credentialExpiresAt, now)) {
      throw new AgentConnectionError("validation_failed", {
        credentialExpiresAt: "Expiry must be from 1 minute to 30 days from now.",
      });
    }
    return this.changeActive(session, target, now, async (repo, lifecycleVersion, current) => {
      if (current.credentialExpiresAt === target.credentialExpiresAt.toISOString()) return;
      // A credential lives at most 30 days from when it was issued; past that, rotate it.
      const issuedAt = current.credentialIssuedAt === null ? null : new Date(current.credentialIssuedAt);
      if (issuedAt === null || target.credentialExpiresAt.getTime() > issuedAt.getTime() + MAX_CREDENTIAL_LIFETIME_MS) {
        throw new AgentConnectionError("validation_failed", {
          credentialExpiresAt: "A credential can last at most 30 days from when it was issued. Rotate it to go further.",
        });
      }
      const next = lifecycleVersion + 1;
      await repo.setExpiry(target.connectionId, target.credentialExpiresAt, next);
      await repo.insertSecurityEvent({
        connectionId: target.connectionId,
        environmentId: target.environmentId,
        sequence: await repo.nextEventSequence(target.connectionId),
        eventTime: now,
        kind: "credential_expiry_changed",
        actorKind: "interactive_user",
        actorId: session.userId,
        outcome: "changed",
        lifecycleVersion: next,
        idempotencyKey: `expiry:${next}`,
      });
    });
  }

  /**
   * Deletes a Revoked or Expired connection from the maker's list, with one
   * `connection_removed` event. The connection, its credentials and its
   * Security Events are kept for review. An Active one must be revoked first.
   * Idempotent.
   */
  async remove(session: AgentSession, target: ConnectionTarget): Promise<void> {
    this.assertTarget(target);
    const now = this.now();
    const outcome = await this.runAsAdministrator(session, target.environmentId, async (repo) => {
      if (!(await repo.checkAdministratorMembership())) {
        throw new AgentConnectionError("authority_denied");
      }
      const locked = await repo.lockConnection(target.connectionId, target.environmentId);
      if (locked === null) {
        throw new AgentConnectionError("not_found");
      }
      let { state, lifecycleVersion } = locked;
      if (state === "active" && now.getTime() >= locked.expiresAt.getTime()) {
        await this.finalizeExpired(repo, target.connectionId, target.environmentId, lifecycleVersion, now);
        state = "expired";
        lifecycleVersion += 1;
      }
      if (state === "active") {
        return "still_active" as const;
      }
      if (await repo.isRemoved(target.connectionId)) {
        return "removed" as const;
      }
      await repo.markRemoved(target.connectionId, now);
      await repo.insertSecurityEvent({
        connectionId: target.connectionId,
        environmentId: target.environmentId,
        sequence: await repo.nextEventSequence(target.connectionId),
        eventTime: now,
        kind: "connection_removed",
        actorKind: "interactive_user",
        actorId: session.userId,
        outcome: "removed",
        lifecycleVersion,
        idempotencyKey: "removed",
      });
      return "removed" as const;
    });
    if (outcome === "still_active") throw new AgentConnectionError("still_active");
  }

  /** Runs one change on an Active connection; refuses a Revoked or Expired one, finalizing a lapsed one. */
  private async changeActive(
    session: AgentSession,
    target: ConnectionTarget,
    now: Date,
    change: (repo: AgentConnectionRepository, lifecycleVersion: number, current: AgentConnectionMetadata) => Promise<void>,
  ): Promise<AgentConnectionMetadata> {
    const outcome = await this.runAsAdministrator(session, target.environmentId, async (repo) => {
      if (!(await repo.checkAdministratorMembership())) {
        throw new AgentConnectionError("authority_denied");
      }
      const locked = await repo.lockConnection(target.connectionId, target.environmentId);
      if (locked === null) {
        throw new AgentConnectionError("not_found");
      }
      if (locked.state === "revoked") return { kind: "revoked" as const };
      if (locked.state !== "active") return { kind: "expired" as const };
      if (now.getTime() >= locked.expiresAt.getTime()) {
        await this.finalizeExpired(repo, target.connectionId, target.environmentId, locked.lifecycleVersion, now);
        return { kind: "expired" as const };
      }
      const current = await repo.readMetadata(target.connectionId);
      if (current === null) {
        throw new AgentConnectionError("not_found");
      }
      await change(repo, locked.lifecycleVersion, current);
      const metadata = await repo.readMetadata(target.connectionId);
      if (metadata === null) {
        throw new AgentConnectionError("not_found");
      }
      return { kind: "changed" as const, metadata };
    });
    if (outcome.kind === "revoked") throw new AgentConnectionError("revoked");
    if (outcome.kind === "expired") throw new AgentConnectionError("expired");
    return outcome.metadata;
  }

  /**
   * Finalizes time-derived expiry: at `now >= expires_at` an Active connection
   * becomes Expired with one event. Idempotent. If the write fails the error
   * propagates and nothing changes, so the timestamp guard (not this call)
   * is what keeps the credential unusable meanwhile.
   */
  async finalizeExpiry(session: AgentSession, target: ConnectionTarget): Promise<AgentConnectionMetadata> {
    this.assertTarget(target);
    const now = this.now();
    return this.runAsAdministrator(session, target.environmentId, async (repo) => {
      if (!(await repo.checkAdministratorMembership())) {
        throw new AgentConnectionError("authority_denied");
      }
      const locked = await repo.lockConnection(target.connectionId, target.environmentId);
      if (locked === null) {
        throw new AgentConnectionError("not_found");
      }
      if (locked.state === "active" && now.getTime() >= locked.expiresAt.getTime()) {
        await this.finalizeExpired(repo, target.connectionId, target.environmentId, locked.lifecycleVersion, now);
      }
      const metadata = await repo.readMetadata(target.connectionId);
      if (metadata === null) {
        throw new AgentConnectionError("not_found");
      }
      return metadata;
    });
  }

  private async finalizeExpired(
    repo: AgentConnectionRepository,
    connectionId: string,
    environmentId: string,
    lifecycleVersion: number,
    now: Date,
  ): Promise<void> {
    const next = lifecycleVersion + 1;
    await repo.invalidateCredentials(connectionId, now);
    await repo.setConnectionState({ connectionId, state: "expired", revokedAt: null, lifecycleVersion: next });
    await repo.insertSecurityEvent({
      connectionId,
      environmentId,
      sequence: await repo.nextEventSequence(connectionId),
      eventTime: now,
      kind: "connection_expired",
      actorKind: "system",
      actorId: null,
      outcome: "expired",
      lifecycleVersion: next,
      idempotencyKey: "expired",
    });
  }

  private assertTarget(target: ConnectionTarget): void {
    if (!isUuid(target?.connectionId) || !isUuid(target?.environmentId)) {
      throw new AgentConnectionError("validation_failed", { environmentId: "Connection is invalid." });
    }
  }

  private async runAsAdministrator<T>(
    session: AgentSession,
    environmentId: string,
    work: (repo: AgentConnectionRepository) => Promise<T>,
  ): Promise<T> {
    try {
      return await this.options.runner.run(
        {
          principalType: "interactive_user",
          principalId: session.userId,
          organizationId: session.organizationId,
          environmentIds: [environmentId],
          organizationRole: "administrator",
          operation: AGENT_CONNECTION_OPERATION,
        },
        (repositories) => work(repositories.agentConnections),
      );
    } catch (error) {
      // The database refused the context or a policy: the caller is not a
      // current administrator of this Organization and World.
      if (isPermissionDenied(error)) {
        throw new AgentConnectionError("authority_denied");
      }
      throw error;
    }
  }
}
