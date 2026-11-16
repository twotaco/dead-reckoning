import { timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import {
  CONNECTION_INTROSPECTION_OPERATION,
  OPERATION_REGISTRY,
  parseSetupPermission,
  READ_OPERATION_REGISTRY,
  type SetupPermission,
} from "@dead-reckoning/domain";

import {
  CREDENTIAL_ROUTE_BINDING,
  parseCredential,
  verifyCredentialDigest,
  type CredentialPepper,
} from "./agent-credential.js";
import {
  bindRepositoryTransactionClient,
  createTenantRepositories,
  type TenantRepositories,
} from "./repositories.js";
import {
  establishContext,
  snapshotContext,
  type AgentClientContext,
  type OrganizationRole,
} from "./transaction-runner.js";

/**
 * Agent tenant transaction runner (task group 4).
 *
 * One checked-out connection, one transaction: lock and read the authority
 * snapshot (the Authorization_Linearization_Point), decide, then either record
 * a denial or establish the Agent Client context, run the operation under RLS,
 * record the success and commit. Nothing outside the database is called from
 * inside the transaction.
 */

// ---------------------------------------------------------------------------
// Operation rules
// ---------------------------------------------------------------------------

/** What the runner needs to know about one registered Agent Operation. */
export type AgentOperationRule = Readonly<{
  operation: string;
  /**
   * Null only for Connection Introspection, which needs no permission. A list
   * means any one of them: the operation runs when at least one is granted, and
   * reads only what the granted ones allow.
   */
  requiredPermission: SetupPermission | readonly SetupPermission[] | null;
  minimumOwnerRole: OrganizationRole;
  availability: "implemented" | "unavailable";
}>;

/**
 * The registry the application ships: the six setup operations from the domain
 * registry (all Unavailable in this story) plus Connection Introspection, the
 * only callable operation. Introspection follows the web manifest rule: the
 * owner needs a current active Membership and no particular role.
 */
/** The operation the read_events_since tool runs as, made of the two event operations. */
export const READ_EVENTS_SINCE_OPERATION = "read_events_since";
const READ_EVENTS_CHANNEL_OPERATION = "read_channel_events";
const READ_EVENTS_DIAGNOSTICS_OPERATION = "read_diagnostics_events";

export function defaultAgentOperationRules(): ReadonlyMap<string, AgentOperationRule> {
  const rules = new Map<string, AgentOperationRule>();
  for (const [permission, definition] of OPERATION_REGISTRY) {
    rules.set(definition.operation, Object.freeze({
      operation: definition.operation,
      requiredPermission: permission,
      minimumOwnerRole: definition.minimumOwnerRole,
      availability: definition.availability,
    }));
  }
  for (const definition of READ_OPERATION_REGISTRY.values()) {
    rules.set(definition.operation, Object.freeze({
      operation: definition.operation,
      requiredPermission: definition.requiredPermission,
      minimumOwnerRole: definition.minimumOwnerRole,
      availability: definition.availability,
    }));
  }
  // The catch-up tool reads Channel events, diagnostic events, or both, as the
  // grants allow; any member may run it, and the database narrows what it returns.
  const channelEvents = READ_OPERATION_REGISTRY.get(READ_EVENTS_CHANNEL_OPERATION);
  const diagnosticEvents = READ_OPERATION_REGISTRY.get(READ_EVENTS_DIAGNOSTICS_OPERATION);
  rules.set(READ_EVENTS_SINCE_OPERATION, Object.freeze({
    operation: READ_EVENTS_SINCE_OPERATION,
    requiredPermission: Object.freeze(["read_channel", "read_diagnostics"] as const),
    minimumOwnerRole: "observer",
    availability: channelEvents?.availability === "implemented" || diagnosticEvents?.availability === "implemented"
      ? "implemented"
      : "unavailable",
  }));
  rules.set(CONNECTION_INTROSPECTION_OPERATION, Object.freeze({
    operation: CONNECTION_INTROSPECTION_OPERATION,
    requiredPermission: null,
    minimumOwnerRole: "observer",
    availability: "implemented",
  }));
  return rules;
}

// ---------------------------------------------------------------------------
// Requested World: fixed-size bytes, constant-time comparison
// ---------------------------------------------------------------------------

export type RequestedWorld = Readonly<{ bytes: Buffer; valid: boolean }>;

const worldIdPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const WORLD_ID_TEXT_LENGTH = 36;

/** A bounded UUID becomes 16 bytes; anything else becomes 16 zero bytes plus `valid: false`. */
export function parseRequestedWorld(value: unknown): RequestedWorld {
  if (
    typeof value === "string"
    && value.length === WORLD_ID_TEXT_LENGTH
    && worldIdPattern.test(value)
  ) {
    return Object.freeze({ bytes: Buffer.from(value.replaceAll("-", ""), "hex"), valid: true });
  }
  return Object.freeze({ bytes: Buffer.alloc(16), valid: false });
}

/** Compares with the persisted World without ever asking whether the requested one exists. */
export function requestedWorldMatches(requested: RequestedWorld, persistedWorldId: string): boolean {
  const persisted = Buffer.from(persistedWorldId.replaceAll("-", ""), "hex");
  const sameBytes = persisted.length === 16 && timingSafeEqual(requested.bytes, persisted);
  return sameBytes && requested.valid;
}

// ---------------------------------------------------------------------------
// Snapshot and decision
// ---------------------------------------------------------------------------

export type AgentAuthoritySnapshot = Readonly<{
  credentialId: string;
  credentialGeneration: number;
  keyedDigest: Buffer;
  routeBinding: string;
  credentialExpiresAt: Date;
  credentialInvalidatedAt: Date | null;
  isLatestGeneration: boolean;
  connectionId: string;
  organizationId: string;
  environmentId: string;
  ownerUserId: string;
  connectionState: string;
  connectionExpiresAt: Date;
  latestStateEvent: string | null;
  ownerRole: string | null;
  ownerMembershipStatus: string | null;
  organizationStatus: string;
  environmentStatus: string;
  permissions: readonly string[];
}>;

export type AgentDenialCategory =
  | "scope_denied"
  | "owner_authority_denied"
  | "permission_denied"
  | "operation_unavailable"
  | "operation_unknown";

/** Exactly one Agent Client, Organization, World and operation. */
export type EffectiveAgentAuthorization = Readonly<{
  connectionId: string;
  ownerUserId: string;
  organizationId: string;
  environmentId: string;
  operation: string;
  requiredPermission: SetupPermission | readonly SetupPermission[] | null;
  /** The permissions the connection held at the Authorization_Linearization_Point. */
  grantedPermissions: readonly SetupPermission[];
  /** When the presented credential stops working; nothing handed out may outlive it. */
  credentialExpiresAt: Date;
  /** The owner's Organization Role at the Authorization_Linearization_Point. */
  ownerRole: OrganizationRole;
}>;

export type AgentDecision =
  | Readonly<{ kind: "unauthenticated" }>
  | Readonly<{ kind: "denied"; category: AgentDenialCategory }>
  | Readonly<{ kind: "authorized"; authorization: EffectiveAgentAuthorization }>;

const roleRank: Readonly<Record<string, number>> = Object.freeze({
  observer: 1,
  operator: 2,
  administrator: 3,
});

export type AgentDecisionInput = Readonly<{
  snapshot: AgentAuthoritySnapshot | null;
  /** True only when the keyed digest of the presented secret matched. */
  digestValid: boolean;
  /**
   * Null when the request names no World (an MCP call carries none): the
   * request then means the connection's own persisted World, and there is
   * nothing caller-supplied to compare.
   */
  requestedWorld: RequestedWorld | null;
  operation: unknown;
  rules: ReadonlyMap<string, AgentOperationRule>;
  now: Date;
}>;

/**
 * The Effective Authorization conjunction. Pure: everything it reads came from
 * the one locked snapshot. Credential problems are indistinguishable
 * `unauthenticated` results; once a credential is good, each failure is a
 * named denial. Every unknown or inconsistent value denies.
 */
export function evaluateAgentAuthorization(input: AgentDecisionInput): AgentDecision {
  const { snapshot, now } = input;
  const unauthenticated: AgentDecision = Object.freeze({ kind: "unauthenticated" });
  const deny = (category: AgentDenialCategory): AgentDecision =>
    Object.freeze({ kind: "denied", category });

  if (
    snapshot === null
    || !input.digestValid
    || snapshot.routeBinding !== CREDENTIAL_ROUTE_BINDING
    || snapshot.credentialInvalidatedAt !== null
    || !snapshot.isLatestGeneration
    || now.getTime() >= snapshot.credentialExpiresAt.getTime()
    || snapshot.connectionState !== "active"
    || now.getTime() >= snapshot.connectionExpiresAt.getTime()
    || snapshot.latestStateEvent !== "connection_activated"
  ) {
    return unauthenticated;
  }

  if (
    (input.requestedWorld !== null && !requestedWorldMatches(input.requestedWorld, snapshot.environmentId))
    || snapshot.environmentStatus !== "active"
    || snapshot.organizationStatus !== "active"
  ) {
    return deny("scope_denied");
  }

  if (snapshot.ownerMembershipStatus !== "active" || roleRank[snapshot.ownerRole ?? ""] === undefined) {
    return deny("owner_authority_denied");
  }

  const rule = typeof input.operation === "string" ? input.rules.get(input.operation) : undefined;
  if (rule === undefined) {
    return deny("operation_unknown");
  }

  if (roleRank[snapshot.ownerRole!]! < roleRank[rule.minimumOwnerRole]!) {
    return deny("owner_authority_denied");
  }

  const granted = snapshot.permissions.flatMap((value) => {
    const permission = parseSetupPermission(value);
    return permission === null ? [] : [permission];
  });
  const needed = rule.requiredPermission === null
    ? null
    : typeof rule.requiredPermission === "string" ? [rule.requiredPermission] : rule.requiredPermission;
  if (needed !== null && !needed.some((permission) => granted.includes(permission))) {
    return deny("permission_denied");
  }

  if (rule.availability !== "implemented") {
    return deny("operation_unavailable");
  }

  return Object.freeze({
    kind: "authorized",
    authorization: Object.freeze({
      connectionId: snapshot.connectionId,
      ownerUserId: snapshot.ownerUserId,
      organizationId: snapshot.organizationId,
      environmentId: snapshot.environmentId,
      operation: rule.operation,
      requiredPermission: rule.requiredPermission,
      grantedPermissions: Object.freeze(granted),
      credentialExpiresAt: snapshot.credentialExpiresAt,
      ownerRole: snapshot.ownerRole as OrganizationRole,
    }),
  });
}

// ---------------------------------------------------------------------------
// Runner
// ---------------------------------------------------------------------------

export type AgentRequest = Readonly<{
  /** The raw bearer credential, already extracted from exactly one Authorization header. */
  credential: string;
  /**
   * Caller-supplied; compared with the connection's persisted World and never
   * looked up. Omitted when the request names no World, such as an MCP call:
   * authority then comes only from the connection's persisted World.
   */
  requestedWorldId?: string;
  operation: string;
  signal?: AbortSignal;
}>;

export type AgentRunResult<T> =
  | Readonly<{ outcome: "ok"; value: T; authorization: EffectiveAgentAuthorization }>
  | Readonly<{ outcome: "unauthenticated" }>
  | Readonly<{ outcome: "denied"; category: AgentDenialCategory }>;

export class AgentRequestCancelledError extends Error {
  constructor() {
    super("The Agent Request was cancelled");
    this.name = "AgentRequestCancelledError";
  }
}

export type AgentTenantTransactionRunnerOptions = Readonly<{
  pool: Pick<Pool, "connect">;
  pepper: CredentialPepper | undefined;
  now?: () => Date;
  rules?: ReadonlyMap<string, AgentOperationRule>;
}>;

type SnapshotRow = Record<string, unknown>;

function toSnapshot(row: SnapshotRow): AgentAuthoritySnapshot {
  return Object.freeze({
    credentialId: row.credential_id as string,
    credentialGeneration: Number(row.credential_generation),
    keyedDigest: row.keyed_digest as Buffer,
    routeBinding: row.route_binding as string,
    credentialExpiresAt: row.credential_expires_at as Date,
    credentialInvalidatedAt: (row.credential_invalidated_at as Date | null) ?? null,
    isLatestGeneration: row.is_latest_generation === true,
    connectionId: row.connection_id as string,
    organizationId: row.organization_id as string,
    environmentId: row.environment_id as string,
    ownerUserId: row.owner_user_id as string,
    connectionState: row.connection_state as string,
    connectionExpiresAt: row.connection_expires_at as Date,
    latestStateEvent: (row.latest_state_event as string | null) ?? null,
    ownerRole: (row.owner_role as string | null) ?? null,
    ownerMembershipStatus: (row.owner_membership_status as string | null) ?? null,
    organizationStatus: row.organization_status as string,
    environmentStatus: row.environment_status as string,
    permissions: Object.freeze([...(row.permissions as string[])]),
  });
}

export class AgentTenantTransactionRunner {
  private readonly now: () => Date;
  private readonly rules: ReadonlyMap<string, AgentOperationRule>;

  constructor(private readonly options: AgentTenantTransactionRunnerOptions) {
    this.now = options.now ?? (() => new Date());
    this.rules = options.rules ?? defaultAgentOperationRules();
  }

  async run<T>(
    request: AgentRequest,
    operation: (
      repositories: TenantRepositories,
      authorization: EffectiveAgentAuthorization,
    ) => Promise<T>,
  ): Promise<AgentRunResult<T>> {
    if (typeof operation !== "function") {
      throw new TypeError("operation callback must be a function");
    }
    const parsed = parseCredential(request.credential);
    if (parsed === null) {
      return Object.freeze({ outcome: "unauthenticated" });
    }
    const requestedWorld = request.requestedWorldId === undefined
      ? null
      : parseRequestedWorld(request.requestedWorldId);

    const client = await this.options.pool.connect();
    let transactionOpen = false;
    let releaseError: Error | undefined;
    let binding: ReturnType<typeof bindRepositoryTransactionClient> | undefined;

    const throwIfCancelled = (): void => {
      if (request.signal?.aborted === true) {
        throw new AgentRequestCancelledError();
      }
    };

    try {
      await client.query("BEGIN");
      transactionOpen = true;
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      throwIfCancelled();

      // The Authorization_Linearization_Point: everything below is decided
      // from this one locked snapshot.
      const now = this.now();
      const found = await client.query<SnapshotRow>(
        "SELECT * FROM app.lock_agent_authority_snapshot($1, $2)",
        [parsed.lookupId, now],
      );
      const snapshot = found.rows[0] === undefined ? null : toSnapshot(found.rows[0]);
      // Unknown lookup ids run the same digest path against a dummy.
      const digestValid = verifyCredentialDigest(
        this.options.pepper,
        parsed,
        snapshot === null ? null : snapshot.keyedDigest,
      );
      const decision = evaluateAgentAuthorization({
        snapshot,
        digestValid,
        requestedWorld,
        operation: request.operation,
        rules: this.rules,
        now,
      });

      if (decision.kind === "unauthenticated") {
        await client.query("ROLLBACK");
        transactionOpen = false;
        return Object.freeze({ outcome: "unauthenticated" });
      }

      if (decision.kind === "denied") {
        // A post-verification denial is recorded before it is reported. If the
        // event cannot be written, the error rolls back and nothing is reported.
        await client.query("SELECT app.record_agent_request_denial($1, $2, $3)", [
          snapshot!.connectionId,
          decision.category,
          now,
        ]);
        await client.query("COMMIT");
        transactionOpen = false;
        return Object.freeze({ outcome: "denied", category: decision.category });
      }

      const authorization = decision.authorization;
      const context: AgentClientContext = Object.freeze({
        principalId: authorization.connectionId,
        principalType: "agent_client",
        organizationId: authorization.organizationId,
        environmentIds: Object.freeze([authorization.environmentId]) as readonly [string],
        operation: authorization.operation,
      });
      const verified = snapshotContext(context);
      await establishContext(client, verified);
      throwIfCancelled();

      binding = bindRepositoryTransactionClient(client);
      const repositories = createTenantRepositories(binding.client, verified);
      const value = await operation(repositories, authorization);
      binding.deactivate();
      throwIfCancelled();

      await client.query("SELECT app.record_agent_request_success($1)", [this.now()]);
      await client.query("COMMIT");
      transactionOpen = false;
      return Object.freeze({ outcome: "ok", value, authorization });
    } catch (error) {
      binding?.deactivate();
      const original = error instanceof Error ? error : new Error(String(error));
      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
          transactionOpen = false;
        } catch (rollbackError) {
          const cleanup = rollbackError instanceof Error
            ? rollbackError
            : new Error(String(rollbackError));
          releaseError = cleanup;
          throw new AggregateError(
            [original, cleanup],
            "Agent transaction failed and rollback did not complete",
            { cause: original },
          );
        }
      }
      throw original;
    } finally {
      binding?.deactivate();
      client.release(releaseError);
    }
  }
}
