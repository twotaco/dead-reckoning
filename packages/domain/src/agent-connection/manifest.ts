/**
 * Access Manifest projections (task 5.1).
 *
 * Requirements: 2.40, 2.41, 4.1-4.13, 5.1, 5.7
 *
 * One pure builder reads an explicit source shape and produces a new DTO.
 * The MCP projection is the base manifest alone. The maker projection adds
 * the owner, the revocation control and the ordered Security Events. A grant
 * is reported on its own, apart from availability, and never as an approval.
 * Neither projection can contain a credential, digest or lookup id because
 * neither source type has one.
 */

import {
  OPERATION_REGISTRY,
  READ_OPERATION_REGISTRY,
  isSetupPermission,
  SETUP_PERMISSION_CATALOG,
  type AccessManifest,
  type MakerAgentConnectionView,
  type PermissionAvailability,
  type PermissionGrant,
  type UnavailableReason,
  type SecurityEvent,
  type SetupPermission,
} from "./index.js";
import { createSafeProjector, type SafeProjector } from "./safe-projection.js";
import {
  orderSecurityEvents,
  restoreConnectionState,
  restoreFromHistory,
  type HistoryFailure,
} from "./security-history.js";

/** Exactly the facts a manifest is built from. Nothing secret is in this shape. */
export type ManifestSource = Readonly<{
  connectionId: string;
  agentName: string;
  worldId: string;
  worldName: string;
  /** The state stored on the connection row; checked against the events. */
  storedState: unknown;
  /** Kind of the newest state-bearing event, or null when there is none. */
  latestStateEvent: unknown;
  createdAt: Date;
  credentialExpiresAt: Date;
  revokedAt: Date | null;
  lastSuccessfulUseAt: Date | null;
  /** Raw permission values as stored; unknown values make the manifest unavailable. */
  permissions: readonly unknown[];
  /**
   * The owner's current Organization Role, read from the same committed snapshot as the rest.
   * Null when the owner has no active Membership; every setup tool is then Unavailable.
   */
  ownerRole: "administrator" | "operator" | "observer" | null;
}>;

const ROLE_RANK: Readonly<Record<string, number>> = Object.freeze({ observer: 1, operator: 2, administrator: 3 });

export const NEVER_USED_LABEL = "Never used";

/**
 * The only fields Connection Introspection may return. The MCP manifest is
 * rebuilt from this list, so a field added to the source can never leak.
 */
export const accessManifestProjector: SafeProjector<AccessManifest> =
  createSafeProjector<AccessManifest>("connection_introspection", {
    generatedAt: "string",
    connectionId: "string",
    agentName: "string",
    world: { object: { id: "string", name: "string" } },
    state: "string",
    createdAt: "string",
    credentialExpiresAt: "string",
    revokedAt: { nullable: "string" },
    lastSuccessfulUseAt: { nullable: "string" },
    lastSuccessfulUseLabel: "string",
    permissions: {
      array: {
        object: { id: "string", grant: "string", availability: "string", unavailableReason: { optional: "string" } },
      },
      maxItems: SETUP_PERMISSION_CATALOG.length,
    },
    approvalsGranted: "boolean",
  });

export type ManifestFailure =
  | HistoryFailure
  | "unknown_permission"
  | "invalid_source"
  | "read_failed";

export type ManifestResult<T> =
  | Readonly<{ status: "available"; value: T }>
  | Readonly<{ status: "unavailable"; reason: ManifestFailure }>;

const unavailable = (reason: ManifestFailure): ManifestResult<never> =>
  Object.freeze({ status: "unavailable", reason });

/** Looks up current availability; anything unknown is Unavailable. */
export type AvailabilityLookup = (permission: SetupPermission) => PermissionAvailability;

export const registryAvailability: AvailabilityLookup = (permission) => {
  if (OPERATION_REGISTRY.get(permission)?.availability === "implemented") return "implemented";
  // A read permission is available when a read operation it gates is; see_pictures gates the
  // pictures inside those operations, so it is available when any of them is.
  const reads = [...READ_OPERATION_REGISTRY.values()].filter((definition) => definition.availability === "implemented");
  const available = permission === "see_pictures"
    ? reads.length > 0
    : reads.some((definition) => definition.requiredPermission === permission);
  return available ? "implemented" : "unavailable";
};

function validDate(value: unknown): value is Date {
  return value instanceof Date && !Number.isNaN(value.getTime());
}

/** `not_built` first: the owner's role cannot help an operation nobody has built. */
function grantFor(
  id: SetupPermission,
  availability: AvailabilityLookup,
  ownerRole: ManifestSource["ownerRole"],
): PermissionGrant {
  const base = availability(id);
  if (base !== "implemented") {
    return Object.freeze({ id, grant: "granted" as const, availability: base, unavailableReason: "not_built" as UnavailableReason });
  }
  // Only the setup operations are role-gated here; read permissions keep their own rule.
  const setup = OPERATION_REGISTRY.get(id);
  if (setup !== undefined && (ownerRole === null || (ROLE_RANK[ownerRole] ?? 0) < ROLE_RANK[setup.minimumOwnerRole]!)) {
    return Object.freeze({ id, grant: "granted" as const, availability: "unavailable" as const, unavailableReason: "owner_role" as UnavailableReason });
  }
  return Object.freeze({ id, grant: "granted" as const, availability: base });
}

function buildPermissions(
  raw: readonly unknown[],
  availability: AvailabilityLookup,
  ownerRole: ManifestSource["ownerRole"],
): readonly PermissionGrant[] | null {
  const granted = new Set<SetupPermission>();
  for (const value of raw) {
    if (!isSetupPermission(value)) {
      return null;
    }
    granted.add(value);
  }
  // Catalog order, so the output never depends on storage order.
  return Object.freeze(
    SETUP_PERMISSION_CATALOG.filter((id) => granted.has(id)).map((id) => grantFor(id, availability, ownerRole)),
  );
}

function buildManifestFrom(
  source: ManifestSource,
  state: AccessManifest["state"],
  now: Date,
  availability: AvailabilityLookup,
): ManifestResult<AccessManifest> {
  if (
    typeof source.connectionId !== "string"
    || typeof source.agentName !== "string"
    || typeof source.worldId !== "string"
    || typeof source.worldName !== "string"
    || !validDate(source.createdAt)
    || !validDate(source.credentialExpiresAt)
    || !validDate(now)
    || (source.revokedAt !== null && !validDate(source.revokedAt))
    || (source.lastSuccessfulUseAt !== null && !validDate(source.lastSuccessfulUseAt))
    || !Array.isArray(source.permissions)
  ) {
    return unavailable("invalid_source");
  }
  const permissions = buildPermissions(source.permissions, availability, source.ownerRole);
  if (permissions === null) {
    return unavailable("unknown_permission");
  }
  const lastUse = source.lastSuccessfulUseAt;
  return Object.freeze({
    status: "available",
    value: Object.freeze({
      generatedAt: now.toISOString(),
      connectionId: source.connectionId,
      agentName: source.agentName,
      world: Object.freeze({ id: source.worldId, name: source.worldName }),
      state,
      createdAt: source.createdAt.toISOString(),
      credentialExpiresAt: source.credentialExpiresAt.toISOString(),
      revokedAt: source.revokedAt === null ? null : source.revokedAt.toISOString(),
      lastSuccessfulUseAt: lastUse === null ? null : lastUse.toISOString(),
      lastSuccessfulUseLabel: lastUse === null ? NEVER_USED_LABEL : lastUse.toISOString(),
      permissions,
      approvalsGranted: false as const,
    }),
  });
}

/**
 * The MCP manifest: the requesting connection's own base manifest only. State
 * comes from the newest state-bearing event reconciled with the stored state
 * and the expiry guard; a disagreement means no manifest at all.
 */
export function buildMcpAccessManifest(
  source: ManifestSource,
  now: Date,
  availability: AvailabilityLookup = registryAvailability,
): ManifestResult<AccessManifest> {
  const restored = restoreConnectionState({
    storedState: source.storedState,
    expiresAt: source.credentialExpiresAt,
    latestStateEvent: source.latestStateEvent,
    now,
  });
  if (!restored.ok) {
    return unavailable(restored.reason);
  }
  const built = buildManifestFrom(source, restored.value, now, availability);
  if (built.status !== "available") {
    return built;
  }
  try {
    return Object.freeze({ status: "available", value: accessManifestProjector(built.value) });
  } catch {
    return unavailable("invalid_source");
  }
}

export type MakerViewInput = Readonly<{
  source: ManifestSource;
  /** The connection's whole committed history. */
  events: readonly SecurityEvent[];
  organizationId: string;
  ownerUserId: string;
  ownerDisplayName: string | null;
  /** True when the viewer is a current Administrator of the Organization. */
  viewerIsAdministrator: boolean;
}>;

/**
 * The maker view: the base manifest, the owner, the revocation control and the
 * Security Events in ascending time-then-sequence order. State is restored
 * from the full history, so a history that cannot be reconciled is unavailable.
 */
export function buildMakerAccessView(
  input: MakerViewInput,
  now: Date,
  availability: AvailabilityLookup = registryAvailability,
): ManifestResult<MakerAgentConnectionView> {
  const { source } = input;
  if (!validDate(source.credentialExpiresAt)) {
    return unavailable("invalid_expiry");
  }
  const restored = restoreFromHistory(
    {
      connectionId: source.connectionId,
      organizationId: input.organizationId,
      environmentId: source.worldId,
    },
    input.events,
    source.storedState,
    source.credentialExpiresAt,
    now,
  );
  if (!restored.ok) {
    return unavailable(restored.reason);
  }
  const manifest = buildManifestFrom(source, restored.value, now, availability);
  if (manifest.status !== "available") {
    return manifest;
  }
  return Object.freeze({
    status: "available",
    value: Object.freeze({
      manifest: manifest.value,
      owner: Object.freeze({
        userId: input.ownerUserId,
        displayName: input.ownerDisplayName,
      }),
      revocationControlAvailable:
        input.viewerIsAdministrator && restored.value === "active",
      securityEvents: orderSecurityEvents(input.events),
    }),
  });
}
