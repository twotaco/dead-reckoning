/**
 * Agent Connection domain types.
 *
 * Requirements: 1.26, 1.27, 3.4, 3.5, 3.11, 3.12, 3.17, 6.10, 6.12, 7.1, 8.16, 8.21
 *
 * Design decisions preserved here:
 * - `agent_client` is a distinct principal discriminant; it cannot be substituted for
 *   interactive_user, background_agent, or environment_gateway.
 * - Each Agent Connection is scoped to exactly one World (environmentId).
 * - SetupPermission is a closed six-value union; no wildcard or aggregate values exist.
 * - The operation registry is separate from grants; availability is not implied by a grant.
 * - All six setup operations are Unavailable in this story.
 * - Connection Introspection is NOT a SetupPermission; it is built-in.
 * - Fail-closed parsing: unknown values are denied, never accepted as a fallback.
 */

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
 * The closed six-value permission catalog.
 * Requirements: 1.3, 3.5, 3.11, 3.12 — exactly six values, no wildcard, no aggregate.
 */
export type SetupPermission =
  | "inspect_world_setup"
  | "inspect_registry"
  | "draft_device_model"
  | "draft_device_setup"
  | "draft_mate_onboarding"
  | "request_device_check";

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
   * In this story all six setup operations are Unavailable.
   * Only Connection Introspection (not in this catalog) is callable.
   */
  availability: PermissionAvailability;
  projectSafeResponse: (authorizedRows: unknown) => unknown;
}>;

/**
 * The immutable operation registry. This story registers no Implemented setup operation.
 * Requirements: 3.4 — all six setup operations are Unavailable.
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
        availability: "unavailable",
        projectSafeResponse: () => { throw new Error("inspect_world_setup is not implemented in this story"); },
      },
    ],
    [
      "inspect_registry",
      {
        operation: "inspect_registry",
        requiredPermission: "inspect_registry",
        equivalentWebOperation: "tenant_read",
        minimumOwnerRole: "observer",
        availability: "unavailable",
        projectSafeResponse: () => { throw new Error("inspect_registry is not implemented in this story"); },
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
        availability: "unavailable",
        projectSafeResponse: () => { throw new Error("draft_device_setup is not implemented in this story"); },
      },
    ],
    [
      "draft_mate_onboarding",
      {
        operation: "draft_mate_onboarding",
        requiredPermission: "draft_mate_onboarding",
        equivalentWebOperation: "tenant_admin",
        minimumOwnerRole: "administrator",
        availability: "unavailable",
        projectSafeResponse: () => { throw new Error("draft_mate_onboarding is not implemented in this story"); },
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
  | "request_denied";

export const LIFECYCLE_EVENT_KINDS: readonly LifecycleEventKind[] = [
  "connection_created",
  "connection_activated",
  "credential_rotated",
  "connection_revoked",
  "connection_expired",
  "request_denied",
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

export type PermissionGrant = Readonly<{
  id: SetupPermission;
  grant: "granted";
  availability: PermissionAvailability;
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

/**
 * Verifies the OPERATION_REGISTRY covers exactly the SETUP_PERMISSION_CATALOG
 * and that every registered operation is Unavailable in this story.
 *
 * Throws on any mismatch — called once at startup.
 * Requirements: 3.4, 8.16, 8.21
 */
export function assertOperationRegistryInvariant(): void {
  // Every catalog permission must have exactly one registry entry.
  for (const permission of SETUP_PERMISSION_CATALOG) {
    if (!OPERATION_REGISTRY.has(permission)) {
      throw new Error(
        `Operation registry invariant violated: no entry for catalog permission "${permission}".`,
      );
    }
  }

  // No entry outside the catalog.
  for (const key of OPERATION_REGISTRY.keys()) {
    if (!isSetupPermission(key)) {
      throw new Error(
        `Operation registry invariant violated: registry key "${key}" is not in the closed catalog.`,
      );
    }
  }

  // In this story every setup operation must be Unavailable.
  for (const [permission, def] of OPERATION_REGISTRY.entries()) {
    if (def.availability !== "unavailable") {
      throw new Error(
        `Operation registry invariant violated: "${permission}" is "${def.availability}" but must be "unavailable" in this story.`,
      );
    }
  }

  // Connection Introspection must NOT be in the registry.
  if ((OPERATION_REGISTRY as Map<string, unknown>).has(CONNECTION_INTROSPECTION_OPERATION)) {
    throw new Error(
      `Operation registry invariant violated: Connection Introspection ("${CONNECTION_INTROSPECTION_OPERATION}") must not be a SetupPermission.`,
    );
  }
}
