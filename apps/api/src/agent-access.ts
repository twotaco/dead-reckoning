import { randomUUID } from "node:crypto";
import {
  AgentConnectionError,
  credentialExpiryIsValid,
  validateAgentName,
  validatePermissions,
  type AccessViewer,
  type AgentAccessService,
  type AgentConnectionService,
  type AgentConnectionField,
  type CredentialDelivery,
} from "@dead-reckoning/postgres";
import type { MakerAgentConnectionView, SecurityEvent } from "@dead-reckoning/domain";

import type { MemberWorld } from "./user-worlds.js";

/**
 * Maker-facing Agent access (task group 7). A thin layer over the group 3
 * connection service and the group 5 access service: it resolves the signed-in
 * maker's current Membership, passes the World from the path (never a submitted
 * owner or Organization), and shapes the answers for the browser. It reads and
 * changes nothing any other way.
 */

/** Resolves a Supabase session token to the maker's current Membership of one World. */
export type MembershipResolver = (accessToken: string | undefined, environmentId: string) => Promise<MemberWorld>;

export type AgentAccessErrorCode = "invalid_input" | "forbidden" | "not_found" | "conflict";

export class AgentAccessError extends Error {
  constructor(
    readonly code: AgentAccessErrorCode,
    message: string,
    readonly fields: Readonly<Partial<Record<AgentConnectionField, string>>> = {},
  ) {
    super(message);
    this.name = "AgentAccessError";
  }
}

export type SetupInstructions = Readonly<{
  environmentVariable: "ANIMATES_AGENT_TOKEN";
  endpoint: string;
  authorizationHeaderTemplate: "Bearer ${ANIMATES_AGENT_TOKEN}";
  keepOutOfCommittedConfiguration: true;
  reloadAndReconnect: true;
}>;

/** One raw credential, only in the original successful creation or rotation response. */
export type OneTimeCredentialResponse = Readonly<{
  connectionId: string;
  credentialExpiresAt: string;
  rawCredential:
    | Readonly<{ status: "display_once"; value: string }>
    | Readonly<{ status: "omitted"; reason: "already_delivered_or_unavailable" }>;
  setupInstructions: SetupInstructions;
}>;

/** A Security Event as a maker sees it: no ids, no idempotency keys. */
export type SafeSecurityEvent = Readonly<{
  sequence: number;
  eventTime: string;
  eventKind: SecurityEvent["eventKind"];
  actorKind: SecurityEvent["actorKind"];
  outcomeCategory: string;
}>;

export type ConnectionEntry =
  | Readonly<{
    connectionId: string;
    status: "available";
    connection: Omit<MakerAgentConnectionView, "securityEvents" | "revocationControlAvailable" | "owner"> & Readonly<{
      owner: Readonly<{ userId: string; displayName: string | null }>;
      canManage: boolean;
      /** An Administrator may delete a revoked or expired connection from the list. */
      canDelete: boolean;
      securityEvents: readonly SafeSecurityEvent[];
    }>;
  }>
  | Readonly<{ connectionId: string; status: "unavailable" }>;

export type SetupConfirmation = Readonly<{
  setupSubmissionId: string;
  summary: Readonly<{
    agentName: string;
    world: Readonly<{ id: string; name: string }>;
    permissions: readonly string[];
    credentialExpiresAt: string;
  }>;
}>;

export class AgentAccessManagement {
  constructor(
    private readonly membership: MembershipResolver,
    private readonly connections: AgentConnectionService,
    private readonly access: AgentAccessService,
  ) {}

  /** Connections the maker may see in one World, with a current manifest or an unavailable state. */
  async list(accessToken: string | undefined, environmentId: string): Promise<readonly ConnectionEntry[]> {
    const member = await this.membership(accessToken, environmentId);
    const items = await this.access.listConnections(viewerOf(member), environmentId);
    return items.map((item) => entryOf(item.connectionId, item.result, member.role === "administrator"));
  }

  async view(accessToken: string | undefined, environmentId: string, connectionId: string): Promise<ConnectionEntry> {
    const member = await this.membership(accessToken, environmentId);
    const result = await this.guard(() => this.access.viewConnection(viewerOf(member), { connectionId, environmentId }));
    return entryOf(connectionId, result, member.role === "administrator");
  }

  /** Validates a setup and returns the Final Confirmation Summary; creates nothing. */
  async validateSetup(accessToken: string | undefined, environmentId: string, input: SetupBody): Promise<SetupConfirmation> {
    const member = await this.administrator(accessToken, environmentId);
    const { agentName, permissions, expiresAt } = this.checkSetup(input);
    return {
      setupSubmissionId: randomUUID(),
      summary: {
        agentName,
        world: { id: member.environmentId, name: member.name },
        permissions,
        credentialExpiresAt: expiresAt.toISOString(),
      },
    };
  }

  /** Confirms a setup. The raw credential leaves only from this call's own successful commit. */
  async create(
    accessToken: string | undefined,
    environmentId: string,
    input: SetupBody & Readonly<{ setupSubmissionId?: unknown }>,
    endpoint: string,
  ): Promise<OneTimeCredentialResponse> {
    const member = await this.administrator(accessToken, environmentId);
    const { agentName, permissions, expiresAt } = this.checkSetup(input);
    const delivery = await this.guard(() => this.connections.create(
      { userId: member.userId, organizationId: member.organizationId },
      {
        setupSubmissionId: typeof input.setupSubmissionId === "string" ? input.setupSubmissionId : "",
        agentName,
        environmentId,
        permissions,
        credentialExpiresAt: expiresAt,
      },
    ));
    return respond(delivery, endpoint);
  }

  async rotate(
    accessToken: string | undefined,
    environmentId: string,
    connectionId: string,
    input: Readonly<{ rotationRequestId?: unknown; credentialExpiresAt?: unknown }>,
    endpoint: string,
  ): Promise<OneTimeCredentialResponse> {
    const member = await this.administrator(accessToken, environmentId);
    const delivery = await this.guard(() => this.connections.rotate(
      { userId: member.userId, organizationId: member.organizationId },
      {
        connectionId,
        environmentId,
        rotationRequestId: typeof input.rotationRequestId === "string" ? input.rotationRequestId : "",
        credentialExpiresAt: parseDate(input.credentialExpiresAt),
      },
    ));
    return respond(delivery, endpoint);
  }

  /** Idempotent. Returns the connection as it now stands, never a credential. */
  async revoke(accessToken: string | undefined, environmentId: string, connectionId: string): Promise<ConnectionEntry> {
    const member = await this.administrator(accessToken, environmentId);
    await this.guard(() => this.connections.revoke(
      { userId: member.userId, organizationId: member.organizationId },
      { connectionId, environmentId },
    ));
    return this.view(accessToken, environmentId, connectionId);
  }

  /** Replaces an active connection's permissions. Returns the connection as it now stands. */
  async changePermissions(
    accessToken: string | undefined,
    environmentId: string,
    connectionId: string,
    input: Readonly<{ permissions?: unknown }>,
  ): Promise<ConnectionEntry> {
    const member = await this.administrator(accessToken, environmentId);
    await this.guard(() => this.connections.changePermissions(
      { userId: member.userId, organizationId: member.organizationId },
      { connectionId, environmentId, permissions: input.permissions },
    ));
    return this.view(accessToken, environmentId, connectionId);
  }

  /** Moves an active connection's expiry. The credential itself is unchanged. */
  async changeExpiry(
    accessToken: string | undefined,
    environmentId: string,
    connectionId: string,
    input: Readonly<{ credentialExpiresAt?: unknown }>,
  ): Promise<ConnectionEntry> {
    const member = await this.administrator(accessToken, environmentId);
    await this.guard(() => this.connections.changeExpiry(
      { userId: member.userId, organizationId: member.organizationId },
      { connectionId, environmentId, credentialExpiresAt: parseDate(input.credentialExpiresAt) },
    ));
    return this.view(accessToken, environmentId, connectionId);
  }

  /** Deletes a revoked or expired connection from the list. Its history is kept. Idempotent. */
  async remove(accessToken: string | undefined, environmentId: string, connectionId: string): Promise<Readonly<{ removed: true }>> {
    const member = await this.administrator(accessToken, environmentId);
    await this.guard(() => this.connections.remove(
      { userId: member.userId, organizationId: member.organizationId },
      { connectionId, environmentId },
    ));
    return { removed: true };
  }

  private async administrator(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    const member = await this.membership(accessToken, environmentId);
    if (member.role !== "administrator") {
      throw new AgentAccessError("forbidden", "Only a world's owner can manage agent access.");
    }
    return member;
  }

  private checkSetup(input: SetupBody): Readonly<{ agentName: string; permissions: readonly string[]; expiresAt: Date }> {
    const agentName = validateAgentName(input.agentName);
    const permissions = validatePermissions(input.permissions);
    const expiresAt = parseDate(input.credentialExpiresAt);
    const fields: Partial<Record<AgentConnectionField, string>> = {};
    if (agentName === null) fields.agentName = "Name must be 1 to 100 characters.";
    if (permissions === null) fields.permissions = "Choose at least one permission from the list.";
    if (!credentialExpiryIsValid(expiresAt, new Date())) fields.credentialExpiresAt = "Expiry must be from 1 minute to 30 days from now.";
    if (agentName === null || permissions === null || Object.keys(fields).length > 0) {
      throw new AgentAccessError("invalid_input", "Check the highlighted fields.", fields);
    }
    return { agentName, permissions, expiresAt };
  }

  private async guard<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (!(error instanceof AgentConnectionError)) throw error;
      switch (error.code) {
        case "validation_failed": throw new AgentAccessError("invalid_input", "Check the highlighted fields.", error.fields);
        case "authority_denied": throw new AgentAccessError("forbidden", "Only a world's owner can manage agent access.");
        case "not_found": throw new AgentAccessError("not_found", "Connection not found.");
        case "revoked": throw new AgentAccessError("conflict", "That connection was revoked, so it can't be changed.");
        case "expired": throw new AgentAccessError("conflict", "That connection has expired, so it can't be changed. Create a new one.");
        case "still_active": throw new AgentAccessError("conflict", "That connection is still active. Revoke it before deleting it.");
        case "submission_conflict": throw new AgentAccessError("conflict", "That setup was already submitted. Start again.");
      }
    }
  }
}

export type SetupBody = Readonly<{ agentName?: unknown; permissions?: unknown; credentialExpiresAt?: unknown }>;

function parseDate(value: unknown): Date {
  return typeof value === "string" ? new Date(value) : new Date(Number.NaN);
}

function viewerOf(member: MemberWorld): AccessViewer {
  return { userId: member.userId, organizationId: member.organizationId, organizationRole: member.role };
}

function entryOf(
  connectionId: string,
  result: Awaited<ReturnType<AgentAccessService["viewConnection"]>>,
  administrator: boolean,
): ConnectionEntry {
  if (result.status !== "available") return { connectionId, status: "unavailable" };
  const { securityEvents, revocationControlAvailable, ...rest } = result.view;
  return {
    connectionId,
    status: "available",
    connection: {
      ...rest,
      canManage: revocationControlAvailable,
      canDelete: administrator && rest.manifest.state !== "active",
      securityEvents: securityEvents.map((event) => ({
        sequence: event.sequence,
        eventTime: event.eventTime,
        eventKind: event.eventKind,
        actorKind: event.actorKind,
        outcomeCategory: event.outcomeCategory,
      })),
    },
  };
}

function respond(delivery: CredentialDelivery, endpoint: string): OneTimeCredentialResponse {
  return {
    connectionId: delivery.connection.connectionId,
    credentialExpiresAt: delivery.connection.credentialExpiresAt,
    rawCredential: delivery.credential === null
      ? { status: "omitted", reason: "already_delivered_or_unavailable" }
      : { status: "display_once", value: delivery.credential.consume() },
    setupInstructions: {
      environmentVariable: "ANIMATES_AGENT_TOKEN",
      endpoint,
      authorizationHeaderTemplate: "Bearer ${ANIMATES_AGENT_TOKEN}",
      keepOutOfCommittedConfiguration: true,
      reloadAndReconnect: true,
    },
  };
}
