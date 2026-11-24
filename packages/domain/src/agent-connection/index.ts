/**
 * Agent Connection domain types.
 *
 * Requirements: 1.26, 1.27, 3.4, 3.5, 3.11, 3.12, 3.17, 6.10, 6.12, 7.1, 8.16, 8.21
 *
 * Design decisions preserved here:
 * - `agent_client` is a distinct principal discriminant; it cannot be substituted for
 *   interactive_user, background_agent, or environment_gateway.
 * - Each Agent Connection is scoped to exactly one World (environmentId).
 * - SetupPermission is a closed nine-value union: six setup permissions plus three read
 *   permissions (read_channel, read_diagnostics, see_pictures). No wildcard or aggregate
 *   values exist.
 * - The setup operation registry (OPERATION_REGISTRY) covers only the six setup permissions.
 *   The read operation registry (READ_OPERATION_REGISTRY) covers the five read operations.
 *   see_pictures is a gate permission with no corresponding operation.
 * - All six setup operations are Unavailable. The five read operations are Implemented by the
 *   Read and watch a running World story; read_events_since is authorized when either of its two
 *   event operations' permissions is granted.
 * - Connection Introspection is NOT a SetupPermission; it is built-in.
 * - Fail-closed parsing: unknown values are denied, never accepted as a fallback.
 */

import {
  draftDeviceSetupProjector,
  draftMateOnboardingProjector,
  inspectRegistryProjector,
  inspectWorldSetupProjector,
} from "./setup-projectors.js";

// ---------------------------------------------------------------------------
// Principal discriminant
// ---------------------------------------------------------------------------

/**
 * The four runtime principal discriminants. `agent_client` is additive and
 * must not be confused with any existing principal kind.
 */
export type RuntimePrincipalType =
  | "interactive_user"
  | "background_agent"
  | "environment_gateway"
  | "agent_client";

/** Narrowed principal context for an Agent Client. Requirement 7.1 */
export type AgentClientContext = Readonly<{
  principalId: string; // Agent Connection ID
  principalType: "agent_client";
  organizationId: string;
  /** Always exactly one element. Multi-World and wildcard values are structurally impossible. */
  environmentIds: readonly [string];
  operation: string;
}>;

// ---------------------------------------------------------------------------
// Connection state
// ---------------------------------------------------------------------------

/** The three connection states. Any other string is unknown and must deny. */
export type ConnectionState = "active" | "revoked" | "expired";

/** All valid connection state values, used in exhaustiveness checks. */
export const CONNECTION_STATES: readonly ConnectionState[] = [
  "active",
  "revoked",
  "expired",
] as const;

// ---------------------------------------------------------------------------
// Setup permission catalog
// ---------------------------------------------------------------------------

/**
 * The closed nine-value permission catalog.
 * Six setup permissions plus three read permissions.
 * Requirements: 1.3, 3.5, 3.11, 3.12 — exactly nine values, no wildcard, no aggregate.
 */
export type SetupPermission =
  | "inspect_world_setup"
  | "inspect_registry"
  | "draft_device_model"
  | "draft_device_setup"
  | "draft_mate_onboarding"
  | "request_device_check"
  | "read_channel"
  | "read_diagnostics"
  | "see_pictures";

/**
 * The immutable ordered catalog array. Used for startup catalog drift checks.
 * Any application code that changes this list must update the DB constraint too.
 */
export const SETUP_PERMISSION_CATALOG: readonly SetupPermission[] = Object.freeze([
  "inspect_world_setup",
  "inspect_registry",
  "draft_device_model",
  "draft_device_setup",
  "draft_mate_onboarding",
  "request_device_check",
  "read_channel",
  "read_diagnostics",
  "see_pictures",
] as const);

/**
 * The three read-only permissions that extend the catalog.
 * These have no entries in OPERATION_REGISTRY; see_pictures has no operation at all.
 */
export const READ_PERMISSIONS: readonly SetupPermission[] = Object.freeze([
  "read_channel",
  "read_diagnostics",
  "see_pictures",
] as const);

/** Type-guard: return true only for known catalog values. */
export function isSetupPermission(value: unknown): value is SetupPermission {
  return (
    typeof value === "string" &&
    (SETUP_PERMISSION_CATALOG as readonly string[]).includes(value)
  );
}

/**
 * Parse a raw value as SetupPermission. Returns null for any unknown,
 * wildcard, or aggregate value — always fails closed.
 */
export function parseSetupPermission(value: unknown): SetupPermission | null {
  return isSetupPermission(value) ? value : null;
}

// ---------------------------------------------------------------------------
// Operation availability
// ---------------------------------------------------------------------------

export type PermissionAvailability = "implemented" | "unavailable";

/** Definition of one Agent Operation in the immutable registry. */
export type AgentOperationDefinition = Readonly<{
  operation: string;
  requiredPermission: SetupPermission;
  equivalentWebOperation: string;
  minimumOwnerRole: "administrator" | "operator" | "observer";
  /**
   * Four setup operations are Implemented; draft_device_model and request_device_check are not built.
   * Only Connection Introspection (not in this catalog) is callable.
   */
  availability: PermissionAvailability;
  projectSafeResponse: (authorizedRows: unknown) => unknown;
}>;

/**
 * The immutable setup operation registry. Covers only the six setup permissions;
 * read permissions (read_channel, read_diagnostics, see_pictures) are absent.
 * Requirements: 3.4; Setup-focused Animates MCP tools 1.2, 1.3.
 */
export const OPERATION_REGISTRY: ReadonlyMap<SetupPermission, AgentOperationDefinition> =
  new Map<SetupPermission, AgentOperationDefinition>([
    [
      "inspect_world_setup",
      {
        operation: "inspect_world_setup",
        requiredPermission: "inspect_world_setup",
        equivalentWebOperation: "tenant_read",
        minimumOwnerRole: "observer",
        availability: "implemented",
        projectSafeResponse: inspectWorldSetupProjector,
      },
    ],
    [
      "inspect_registry",
      {
        operation: "inspect_registry",
        requiredPermission: "inspect_registry",
        equivalentWebOperation: "tenant_read",
        minimumOwnerRole: "observer",
        availability: "implemented",
        projectSafeResponse: inspectRegistryProjector,
      },
    ],
    [
      "draft_device_model",
      {
        operation: "draft_device_model",
        requiredPermission: "draft_device_model",
        equivalentWebOperation: "tenant_admin",
        minimumOwnerRole: "administrator",
        availability: "unavailable",
        projectSafeResponse: () => { throw new Error("draft_device_model is not implemented in this story"); },
      },
    ],
    [
      "draft_device_setup",
      {
        operation: "draft_device_setup",
        requiredPermission: "draft_device_setup",
        equivalentWebOperation: "tenant_admin",
        minimumOwnerRole: "administrator",
        availability: "implemented",
        projectSafeResponse: draftDeviceSetupProjector,
      },
    ],
    [
      "draft_mate_onboarding",
      {
        operation: "draft_mate_onboarding",
        requiredPermission: "draft_mate_onboarding",
        equivalentWebOperation: "tenant_admin",
        minimumOwnerRole: "administrator",
        availability: "implemented",
        projectSafeResponse: draftMateOnboardingProjector,
      },
    ],
    [
      "request_device_check",
      {
        operation: "request_device_check",
        requiredPermission: "request_device_check",
        equivalentWebOperation: "tenant_admin",
        minimumOwnerRole: "administrator",
        availability: "unavailable",
        projectSafeResponse: () => { throw new Error("request_device_check is not implemented in this story"); },
      },
    ],
  ]);

// ---------------------------------------------------------------------------
// Read operation registry (five MCP tool operations, all Unavailable)
// ---------------------------------------------------------------------------

/** Definition of one read-only Agent Operation in the read registry. */
export type ReadOperationDefinition = Readonly<{
  operation: string;
  /** The read permission that gates this operation. */
  requiredPermission: SetupPermission;
  /**
   * The least role the connection's owner must hold, matching what that role may see in the
   * web app: any member sees the Channel; only an administrator sees device checks and health.
   */
  minimumOwnerRole: "administrator" | "operator" | "observer";
  availability: PermissionAvailability;
}>;

/**
 * The five read operations, Implemented by the read MCP tools: read_events_since uses the two
 * event operations, and read_turn_facts, read_health and read_spend one each.
 * see_pictures is not an operation; it is a gate applied within other operations.
 */
export const READ_OPERATION_REGISTRY: ReadonlyMap<string, ReadOperationDefinition> =
  new Map<string, ReadOperationDefinition>([
    [
      "read_channel_events",
      { operation: "read_channel_events", requiredPermission: "read_channel", minimumOwnerRole: "observer", availability: "implemented" },
    ],
    [
      "read_diagnostics_events",
      { operation: "read_diagnostics_events", requiredPermission: "read_diagnostics", minimumOwnerRole: "administrator", availability: "implemented" },
    ],
    [
      "read_diagnostics_facts",
      { operation: "read_diagnostics_facts", requiredPermission: "read_diagnostics", minimumOwnerRole: "administrator", availability: "implemented" },
    ],
    [
      "read_diagnostics_health",
      { operation: "read_diagnostics_health", requiredPermission: "read_diagnostics", minimumOwnerRole: "administrator", availability: "implemented" },
    ],
    [
      "read_diagnostics_spend",
      { operation: "read_diagnostics_spend", requiredPermission: "read_diagnostics", minimumOwnerRole: "administrator", availability: "implemented" },
    ],
  ]);

// ---------------------------------------------------------------------------
// Connection Introspection — NOT a SetupPermission
// ---------------------------------------------------------------------------

/**
 * The built-in Connection Introspection operation name.
 * It is NOT in the permission catalog; it requires no SetupPermission.
 * Requirement 6.12 — Connection Introspection is outside the permission catalog.
 */
export const CONNECTION_INTROSPECTION_OPERATION = "connection_introspection" as const;
export type ConnectionIntrospectionOperation = typeof CONNECTION_INTROSPECTION_OPERATION;

// ---------------------------------------------------------------------------
// Credential metadata types (non-secret; raw credentials are never stored)
// ---------------------------------------------------------------------------

export type CredentialMetadata = Readonly<{
  credentialId: string;
  connectionId: string;
  generation: number;
  lookupId: string;       // non-secret; used for fast lookup before digest check
  routeBinding: "/mcp";   // must equal "/mcp"; any other value fails closed
  issuedAt: string;       // ISO-8601 UTC
  expiresAt: string;      // ISO-8601 UTC; 1 min–30 days after issuedAt
  invalidatedAt: string | null; // null = current generation
}>;

// ---------------------------------------------------------------------------
// Lifecycle event types
// ---------------------------------------------------------------------------

export type LifecycleEventKind =
  | "connection_created"
  | "connection_activated"
  | "credential_rotated"
  | "connection_revoked"
  | "connection_expired"
  | "request_denied"
  | "review_request_decided"
  | "permissions_changed"
  | "credential_expiry_changed"
  | "connection_removed";

export const LIFECYCLE_EVENT_KINDS: readonly LifecycleEventKind[] = [
  "connection_created",
  "connection_activated",
  "credential_rotated",
  "connection_revoked",
  "connection_expired",
  "request_denied",
  "review_request_decided",
  "permissions_changed",
  "credential_expiry_changed",
  "connection_removed",
] as const;

export type ActorKind = "interactive_user" | "agent_client" | "system";

export type SecurityEvent = Readonly<{
  id: string;
  connectionId: string;
  organizationId: string;
  environmentId: string;
  sequence: number;         // strictly increasing per connection
  eventTime: string;        // ISO-8601 UTC; immutable after append
  eventKind: LifecycleEventKind;
  actorKind: ActorKind;
  actorId: string | null;   // null for system events
  outcomeCategory: string;
  lifecycleVersion: number | null;
  idempotencyKey: string;   // prevents duplicate events for same lifecycle transition
}>;

// ---------------------------------------------------------------------------
// Access Manifest DTOs
// ---------------------------------------------------------------------------

/**
 * Why a granted permission is Unavailable: `not_built` when no tool implements the operation,
 * `owner_role` when the owner's current role is below the operation's Minimum_Role.
 */
export type UnavailableReason = "not_built" | "owner_role";

export type PermissionGrant = Readonly<{
  id: SetupPermission;
  grant: "granted";
  availability: PermissionAvailability;
  /** Present only when availability is "unavailable". */
  unavailableReason?: UnavailableReason;
}>;

/**
 * The Access Manifest. Returned by Connection Introspection and the web manifest view.
 * `approvalsGranted` is always false — an MCP Agent cannot approve its own proposals.
 * `lastSuccessfulUseLabel` is exactly "Never used" when lastSuccessfulUseAt is null.
 */
export type AccessManifest = Readonly<{
  generatedAt: string;
  connectionId: string;
  agentName: string;
  world: Readonly<{ id: string; name: string }>;
  state: ConnectionState;
  createdAt: string;
  credentialExpiresAt: string;
  revokedAt: string | null;
  lastSuccessfulUseAt: string | null;
  lastSuccessfulUseLabel: string;
  permissions: readonly PermissionGrant[];
  approvalsGranted: false;
}>;

export type MakerAgentConnectionView = Readonly<{
  manifest: AccessManifest;
  owner: Readonly<{ userId: string; displayName: string | null }>;
  revocationControlAvailable: boolean;
  securityEvents: readonly SecurityEvent[];
}>;

// ---------------------------------------------------------------------------
// Fail-closed catalog drift check (called at application startup)
// ---------------------------------------------------------------------------

/**
 * Verifies the in-process catalog against an expected set of identifiers from
 * another source (e.g. a database constraint or seed).
 *
 * Throws if there is any drift: a missing value, an extra value, a duplicate,
 * or a count mismatch. This prevents the application from starting with a
 * catalog that differs from the database.
 *
 * Requirements: 8.16, 8.21
 */
export function assertCatalogNoDrift(
  sourceLabel: string,
  externalValues: readonly string[],
): void {
  const catalogSet = new Set<string>(SETUP_PERMISSION_CATALOG);
  const externalSet = new Set<string>(externalValues);

  // Reject duplicates in the external source.
  if (externalSet.size !== externalValues.length) {
    const seen = new Set<string>();
    for (const v of externalValues) {
      if (seen.has(v)) {
        throw new Error(
          `Catalog drift: ${sourceLabel} contains duplicate permission "${v}".`,
        );
      }
      seen.add(v);
    }
  }

  // Reject anything missing from or added to the catalog.
  for (const v of externalValues) {
    if (!catalogSet.has(v)) {
      throw new Error(
        `Catalog drift: ${sourceLabel} contains unknown permission "${v}" not in application catalog.`,
      );
    }
  }
  for (const v of SETUP_PERMISSION_CATALOG) {
    if (!externalSet.has(v)) {
      throw new Error(
        `Catalog drift: application catalog contains "${v}" absent from ${sourceLabel}.`,
      );
    }
  }

  if (externalValues.length !== SETUP_PERMISSION_CATALOG.length) {
    throw new Error(
      `Catalog drift: ${sourceLabel} has ${externalValues.length} values; expected ${SETUP_PERMISSION_CATALOG.length}.`,
    );
  }
}

const SETUP_OPERATION_EXPECTATIONS: Readonly<Partial<Record<SetupPermission, Readonly<{
  availability: PermissionAvailability;
  minimumOwnerRole: "administrator" | "operator" | "observer";
}>>>> = Object.freeze({
  inspect_world_setup: { availability: "implemented", minimumOwnerRole: "observer" },
  inspect_registry: { availability: "implemented", minimumOwnerRole: "observer" },
  draft_device_setup: { availability: "implemented", minimumOwnerRole: "administrator" },
  draft_mate_onboarding: { availability: "implemented", minimumOwnerRole: "administrator" },
  draft_device_model: { availability: "unavailable", minimumOwnerRole: "administrator" },
  request_device_check: { availability: "unavailable", minimumOwnerRole: "administrator" },
});

/**
 * Verifies OPERATION_REGISTRY covers exactly the six setup permissions, and
 * READ_OPERATION_REGISTRY has exactly the five read operations, all Unavailable.
 * The three read permissions (read_channel, read_diagnostics, see_pictures) must
 * NOT appear in OPERATION_REGISTRY; see_pictures has no operation at all.
 *
 * Throws on any mismatch — called once at startup.
 * Requirements: 3.4, 8.16, 8.21
 */
export function assertOperationRegistryInvariant(): void {
  const readPermissionSet = new Set<string>(READ_PERMISSIONS);

  // Every OPERATION_REGISTRY key must be in the catalog but NOT a read permission.
  for (const key of OPERATION_REGISTRY.keys()) {
    if (!isSetupPermission(key)) {
      throw new Error(
        `Operation registry invariant violated: registry key "${key}" is not in the closed catalog.`,
      );
    }
    if (readPermissionSet.has(key)) {
      throw new Error(
        `Operation registry invariant violated: read permission "${key}" must not be in OPERATION_REGISTRY.`,
      );
    }
  }

  // Every non-read catalog permission must have exactly one registry entry.
  for (const permission of SETUP_PERMISSION_CATALOG) {
    if (readPermissionSet.has(permission)) continue;
    if (!OPERATION_REGISTRY.has(permission)) {
      throw new Error(
        `Operation registry invariant violated: no entry for setup permission "${permission}".`,
      );
    }
  }

  // Exactly four setup operations are Implemented, with fixed least roles; the other two are not built.
  for (const [permission, def] of OPERATION_REGISTRY.entries()) {
    const expected = SETUP_OPERATION_EXPECTATIONS[permission];
    if (expected === undefined) {
      throw new Error(`Operation registry invariant violated: no expectation for "${permission}".`);
    }
    if (def.availability !== expected.availability) {
      throw new Error(
        `Operation registry invariant violated: "${permission}" is "${def.availability}" but must be "${expected.availability}".`,
      );
    }
    if (def.minimumOwnerRole !== expected.minimumOwnerRole) {
      throw new Error(
        `Operation registry invariant violated: "${permission}" minimum role is "${def.minimumOwnerRole}" but must be "${expected.minimumOwnerRole}".`,
      );
    }
  }

  // READ_OPERATION_REGISTRY must have exactly five entries, all Unavailable.
  if (READ_OPERATION_REGISTRY.size !== 5) {
    throw new Error(
      `Operation registry invariant violated: READ_OPERATION_REGISTRY has ${READ_OPERATION_REGISTRY.size} entries; expected 5.`,
    );
  }
  for (const [operation, def] of READ_OPERATION_REGISTRY.entries()) {
    if (def.availability !== "implemented") {
      throw new Error(
        `Operation registry invariant violated: read operation "${operation}" is "${def.availability}" but must be "implemented".`,
      );
    }
    if (!isSetupPermission(def.requiredPermission)) {
      throw new Error(
        `Operation registry invariant violated: read operation "${operation}" requiredPermission "${def.requiredPermission}" is not in the catalog.`,
      );
    }
    if (!readPermissionSet.has(def.requiredPermission)) {
      throw new Error(
        `Operation registry invariant violated: read operation "${operation}" requiredPermission "${def.requiredPermission}" is not a read permission.`,
      );
    }
  }

  // Connection Introspection must NOT be in either registry.
  if ((OPERATION_REGISTRY as Map<string, unknown>).has(CONNECTION_INTROSPECTION_OPERATION)) {
    throw new Error(
      `Operation registry invariant violated: Connection Introspection ("${CONNECTION_INTROSPECTION_OPERATION}") must not be a SetupPermission.`,
    );
  }
  if (READ_OPERATION_REGISTRY.has(CONNECTION_INTROSPECTION_OPERATION)) {
    throw new Error(
      `Operation registry invariant violated: Connection Introspection ("${CONNECTION_INTROSPECTION_OPERATION}") must not be in READ_OPERATION_REGISTRY.`,
    );
  }
}
