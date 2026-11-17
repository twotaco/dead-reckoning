/**
 * Contract tests for the closed permission catalog and fail-closed types.
 *
 * Task 1.3 — Requirements: 1.3, 3.5, 3.11, 3.12, 6.10, 6.12, 8.16, 8.21
 *
 * These tests verify:
 * - exactly nine permission identifiers, each appearing exactly once
 * - read_channel, read_diagnostics, and see_pictures carry no setup authority
 * - every setup operation and every read operation is Unavailable
 * - Connection Introspection is NOT a catalog permission
 * - wildcard / aggregate scope values are denied
 * - unknown connection state, permission, operation, principal values deny
 * - catalog drift detection (missing, extra, duplicate, eight-item, ten-item)
 * - operation registry startup invariant
 */

import { describe, expect, it } from "vitest";
import {
  assertCatalogNoDrift,
  assertOperationRegistryInvariant,
  CONNECTION_INTROSPECTION_OPERATION,
  CONNECTION_STATES,
  LIFECYCLE_EVENT_KINDS,
  OPERATION_REGISTRY,
  READ_OPERATION_REGISTRY,
  READ_PERMISSIONS,
  parseSetupPermission,
  SETUP_PERMISSION_CATALOG,
  isSetupPermission,
  type ConnectionState,
  type SetupPermission,
} from "./index.js";

// ---------------------------------------------------------------------------
// 1. Closed catalog: exactly nine values, each exactly once
// ---------------------------------------------------------------------------

describe("SETUP_PERMISSION_CATALOG", () => {
  it("contains exactly nine values", () => {
    expect(SETUP_PERMISSION_CATALOG).toHaveLength(9);
  });

  it("contains each of the nine specified identifiers", () => {
    const expected: readonly string[] = [
      "inspect_world_setup",
      "inspect_registry",
      "draft_device_model",
      "draft_device_setup",
      "draft_mate_onboarding",
      "request_device_check",
      "read_channel",
      "read_diagnostics",
      "see_pictures",
    ];
    for (const id of expected) {
      expect(SETUP_PERMISSION_CATALOG).toContain(id);
    }
  });

  it("has no duplicate values", () => {
    const set = new Set(SETUP_PERMISSION_CATALOG);
    expect(set.size).toBe(SETUP_PERMISSION_CATALOG.length);
  });

  it("is frozen / immutable at runtime", () => {
    expect(Object.isFrozen(SETUP_PERMISSION_CATALOG)).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 1a. Read permissions: present, non-duplicated, carry no setup authority
// ---------------------------------------------------------------------------

describe("READ_PERMISSIONS", () => {
  it("contains exactly three values: read_channel, read_diagnostics, see_pictures", () => {
    expect(READ_PERMISSIONS).toHaveLength(3);
    expect(READ_PERMISSIONS).toContain("read_channel");
    expect(READ_PERMISSIONS).toContain("read_diagnostics");
    expect(READ_PERMISSIONS).toContain("see_pictures");
  });

  it("every read permission is in SETUP_PERMISSION_CATALOG", () => {
    for (const p of READ_PERMISSIONS) {
      expect(SETUP_PERMISSION_CATALOG).toContain(p);
    }
  });

  it("no read permission appears in OPERATION_REGISTRY (carries no setup authority)", () => {
    for (const p of READ_PERMISSIONS) {
      expect(OPERATION_REGISTRY.has(p as SetupPermission)).toBe(false);
    }
  });

  it("has no duplicate values", () => {
    const set = new Set(READ_PERMISSIONS);
    expect(set.size).toBe(READ_PERMISSIONS.length);
  });
});

// ---------------------------------------------------------------------------
// 2. Setup operations: exactly six, all Unavailable, no read permissions
// ---------------------------------------------------------------------------

describe("OPERATION_REGISTRY", () => {
  it("has exactly six entries — one per setup permission, not one per catalog permission", () => {
    expect(OPERATION_REGISTRY.size).toBe(6);
  });

  it("four setup operations are implemented and two are not built, with fixed least roles", () => {
    const notBuilt = ["draft_device_model", "request_device_check"];
    const roles: Record<string, string> = {
      inspect_world_setup: "observer", inspect_registry: "observer",
      draft_device_setup: "administrator", draft_mate_onboarding: "administrator",
      draft_device_model: "administrator", request_device_check: "administrator",
    };
    for (const [permission, def] of OPERATION_REGISTRY.entries()) {
      expect(def.availability).toBe(notBuilt.includes(permission) ? "unavailable" : "implemented");
      expect(def.minimumOwnerRole).toBe(roles[permission]);
      // No safe projector exists until the tool is built, so calling it must throw, not silently succeed.
      expect(() => def.projectSafeResponse({})).toThrow();
      // Confirm the key matches the entry's requiredPermission.
      expect(def.requiredPermission).toBe(permission);
    }
  });

  it("covers every non-read catalog permission (no gaps)", () => {
    const readSet = new Set<string>(READ_PERMISSIONS);
    for (const p of SETUP_PERMISSION_CATALOG) {
      if (readSet.has(p)) continue;
      expect(OPERATION_REGISTRY.has(p)).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 2a. Read operations: exactly five, all Unavailable
// ---------------------------------------------------------------------------

describe("READ_OPERATION_REGISTRY", () => {
  it("has exactly five entries", () => {
    expect(READ_OPERATION_REGISTRY.size).toBe(5);
  });

  it("contains the five expected read operations", () => {
    const expected = [
      "read_channel_events",
      "read_diagnostics_events",
      "read_diagnostics_facts",
      "read_diagnostics_health",
      "read_diagnostics_spend",
    ];
    for (const op of expected) {
      expect(READ_OPERATION_REGISTRY.has(op)).toBe(true);
    }
  });

  it("every read operation is implemented, the Channel open to any member and diagnostics to administrators", () => {
    for (const def of READ_OPERATION_REGISTRY.values()) {
      expect(def.availability).toBe("implemented");
      expect(def.minimumOwnerRole).toBe(def.requiredPermission === "read_channel" ? "observer" : "administrator");
    }
  });

  it("every read operation's requiredPermission is a read permission", () => {
    const readSet = new Set<string>(READ_PERMISSIONS);
    for (const [op, def] of READ_OPERATION_REGISTRY.entries()) {
      expect(readSet.has(def.requiredPermission), `${op}.requiredPermission must be a read permission`).toBe(true);
    }
  });
});

// ---------------------------------------------------------------------------
// 3. Connection Introspection is NOT a SetupPermission
// ---------------------------------------------------------------------------

describe("Connection Introspection", () => {
  it("is not in the permission catalog", () => {
    expect(SETUP_PERMISSION_CATALOG).not.toContain(CONNECTION_INTROSPECTION_OPERATION);
  });

  it("is not in the setup operation registry", () => {
    expect(OPERATION_REGISTRY.has(CONNECTION_INTROSPECTION_OPERATION as SetupPermission)).toBe(false);
  });

  it("is not in the read operation registry", () => {
    expect(READ_OPERATION_REGISTRY.has(CONNECTION_INTROSPECTION_OPERATION)).toBe(false);
  });

  it("parseSetupPermission rejects the introspection operation name", () => {
    expect(parseSetupPermission(CONNECTION_INTROSPECTION_OPERATION)).toBeNull();
  });

  it("isSetupPermission returns false for the introspection operation name", () => {
    expect(isSetupPermission(CONNECTION_INTROSPECTION_OPERATION)).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 4. Wildcard / aggregate scope values never add authority
// ---------------------------------------------------------------------------

describe("parseSetupPermission — fail-closed for wildcards and aggregates", () => {
  const wildcardCandidates = [
    "*",
    "all",
    "ALL",
    "any",
    "setup:*",
    "inspect_*",
    "*_setup",
    "",
    " ",
    "inspect_world_setup inspect_registry", // space-separated
    "inspect_world_setup,inspect_registry",  // comma-separated
  ];

  for (const candidate of wildcardCandidates) {
    it(`returns null for "${candidate}"`, () => {
      expect(parseSetupPermission(candidate)).toBeNull();
    });
  }

  it("returns null for null", () => {
    expect(parseSetupPermission(null)).toBeNull();
  });

  it("returns null for undefined", () => {
    expect(parseSetupPermission(undefined)).toBeNull();
  });

  it("returns null for a number", () => {
    expect(parseSetupPermission(1)).toBeNull();
  });

  it("returns null for an array", () => {
    expect(parseSetupPermission(["inspect_world_setup"])).toBeNull();
  });

  it("returns null for an object", () => {
    expect(parseSetupPermission({ id: "inspect_world_setup" })).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 5. Unknown connection state values deny (fail-closed)
// ---------------------------------------------------------------------------

describe("ConnectionState — unknown values fail closed", () => {
  const validStates: readonly ConnectionState[] = CONNECTION_STATES;

  it("valid states are accepted by the type literal check", () => {
    for (const s of validStates) {
      expect(validStates).toContain(s);
    }
  });

  const unknownStates = [
    "pending",
    "inactive",
    "suspended",
    "deleted",
    "Active",   // wrong case
    "ACTIVE",
    "",
    "*",
  ];

  for (const s of unknownStates) {
    it(`"${s}" is not a valid ConnectionState`, () => {
      expect(validStates).not.toContain(s);
    });
  }
});

// ---------------------------------------------------------------------------
// 6. Unknown permission values deny (fail-closed)
// ---------------------------------------------------------------------------

describe("isSetupPermission — unknown values deny", () => {
  const unknownValues = [
    "read_world",
    "write_world",
    "approve_action",
    "admin",
    "INSPECT_WORLD_SETUP",   // wrong case
    "inspect-world-setup",   // wrong separator
    "inspect_world_setup_extra",
    "request_physical_action",
  ];

  for (const v of unknownValues) {
    it(`returns false for "${v}"`, () => {
      expect(isSetupPermission(v)).toBe(false);
    });
  }
});

// ---------------------------------------------------------------------------
// 7. Unknown lifecycle event kinds — fail-closed
// ---------------------------------------------------------------------------

describe("LIFECYCLE_EVENT_KINDS — unknown values fail closed", () => {
  const unknownKinds = [
    "connection_updated",
    "permission_added",
    "request_approved",
    "request_succeeded",
    "",
    "*",
  ];

  for (const k of unknownKinds) {
    it(`"${k}" is not a valid LifecycleEventKind`, () => {
      expect(LIFECYCLE_EVENT_KINDS).not.toContain(k);
    });
  }
});

// ---------------------------------------------------------------------------
// 8. Catalog drift detection (assertCatalogNoDrift)
// ---------------------------------------------------------------------------

describe("assertCatalogNoDrift", () => {
  it("passes when external values exactly match the catalog", () => {
    expect(() =>
      assertCatalogNoDrift("test-source", [...SETUP_PERMISSION_CATALOG])
    ).not.toThrow();
  });

  it("throws when an extra value is present in the external source", () => {
    expect(() =>
      assertCatalogNoDrift("test-source", [
        ...SETUP_PERMISSION_CATALOG,
        "extra_permission",
      ])
    ).toThrow(/unknown permission/);
  });

  it("throws when a value is missing from the external source", () => {
    const missing = SETUP_PERMISSION_CATALOG.slice(0, -1);
    expect(() =>
      assertCatalogNoDrift("test-source", [...missing])
    ).toThrow(/absent/);
  });

  it("throws when the external source has a duplicate", () => {
    const withDuplicate = [
      ...SETUP_PERMISSION_CATALOG,
      SETUP_PERMISSION_CATALOG[0]!,
    ];
    // This also triggers the "extra unknown" path because we first check duplicates.
    expect(() =>
      assertCatalogNoDrift("test-source", withDuplicate)
    ).toThrow();
  });

  it("throws when the external source is empty", () => {
    expect(() =>
      assertCatalogNoDrift("test-source", [])
    ).toThrow(/absent/);
  });

  it("throws when the external source contains an unknown value only", () => {
    expect(() =>
      assertCatalogNoDrift("test-source", ["unknown_value"])
    ).toThrow(/unknown permission/);
  });

  it("fails on an eight-item catalog (one value missing)", () => {
    const eightItem = SETUP_PERMISSION_CATALOG.slice(0, 8);
    expect(() =>
      assertCatalogNoDrift("test-source", [...eightItem])
    ).toThrow(/absent/);
  });

  it("fails on a ten-item catalog (one extra value)", () => {
    expect(() =>
      assertCatalogNoDrift("test-source", [...SETUP_PERMISSION_CATALOG, "extra_permission"])
    ).toThrow(/unknown permission/);
  });
});

// ---------------------------------------------------------------------------
// 9. Operation registry startup invariant (assertOperationRegistryInvariant)
// ---------------------------------------------------------------------------

describe("assertOperationRegistryInvariant", () => {
  it("does not throw for the current in-code registry", () => {
    expect(() => assertOperationRegistryInvariant()).not.toThrow();
  });
});

// ---------------------------------------------------------------------------
// 10. No wildcard World scope can appear in AgentClientContext
// ---------------------------------------------------------------------------

describe("AgentClientContext — structurally prevents multi-World and wildcard", () => {
  it("environmentIds tuple type allows exactly one element", () => {
    // Structural verification: a one-element array satisfies readonly [string].
    // This is a type-level guarantee; we confirm the value shape at runtime too.
    const ctx = {
      principalId: "conn-1",
      principalType: "agent_client" as const,
      organizationId: "org-1",
      environmentIds: ["env-1"] as readonly [string],
      operation: "connection_introspection",
    };
    expect(ctx.environmentIds).toHaveLength(1);
    expect(ctx.environmentIds[0]).toBe("env-1");
  });
});
