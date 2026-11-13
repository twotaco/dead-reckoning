import { randomBytes } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";

import {
  evaluateAgentAuthorization,
  parseRequestedWorld,
  requestedWorldMatches,
  type AgentAuthoritySnapshot,
  type AgentOperationRule,
} from "./agent-tenant-transaction-runner.js";

const NOW = new Date("2026-11-13T12:00:00.000Z");
const WORLD = "62000000-0000-4000-8000-000000000002";
const OTHER_WORLD = "62000000-0000-4000-8000-000000000003";

const rules: ReadonlyMap<string, AgentOperationRule> = new Map<string, AgentOperationRule>([
  ["connection_introspection", { operation: "connection_introspection", requiredPermission: null, minimumOwnerRole: "observer", availability: "implemented" }],
  ["draft_device_model", { operation: "draft_device_model", requiredPermission: "draft_device_model", minimumOwnerRole: "administrator", availability: "implemented" }],
  ["inspect_registry", { operation: "inspect_registry", requiredPermission: "inspect_registry", minimumOwnerRole: "observer", availability: "unavailable" }],
]);

const base: AgentAuthoritySnapshot = Object.freeze({
  credentialId: "c0000000-0000-4000-8000-000000000001",
  credentialGeneration: 1,
  keyedDigest: randomBytes(32),
  routeBinding: "/mcp",
  credentialExpiresAt: new Date(NOW.getTime() + 3_600_000),
  credentialInvalidatedAt: null,
  isLatestGeneration: true,
  connectionId: "c0000000-0000-4000-8000-000000000002",
  organizationId: "62000000-0000-4000-8000-000000000001",
  environmentId: WORLD,
  ownerUserId: "62000000-0000-4000-8000-000000000004",
  connectionState: "active",
  connectionExpiresAt: new Date(NOW.getTime() + 3_600_000),
  latestStateEvent: "connection_activated",
  ownerRole: "administrator",
  ownerMembershipStatus: "active",
  organizationStatus: "active",
  environmentStatus: "active",
  permissions: Object.freeze(["draft_device_model"]),
});

const offset = fc.constantFrom(-1000, -1, 0, 1, 1000);
const snapshotArb: fc.Arbitrary<AgentAuthoritySnapshot | null> = fc.option(
  fc.record({
    routeBinding: fc.constantFrom("/mcp", "/other", ""),
    credentialInvalidatedAt: fc.constantFrom(null, new Date(NOW.getTime() - 5)),
    isLatestGeneration: fc.boolean(),
    credentialExpiry: offset,
    connectionExpiry: offset,
    connectionState: fc.constantFrom("active", "revoked", "expired", "unknown"),
    latestStateEvent: fc.constantFrom("connection_activated", "connection_revoked", "connection_expired", null),
    ownerRole: fc.constantFrom("administrator", "operator", "observer", "owner", null),
    ownerMembershipStatus: fc.constantFrom("active", "inactive", null),
    organizationStatus: fc.constantFrom("active", "inactive"),
    environmentStatus: fc.constantFrom("active", "inactive"),
    permissions: fc.subarray(["draft_device_model", "inspect_registry", "*", "all"]),
  }).map((f): AgentAuthoritySnapshot => Object.freeze({
    ...base,
    routeBinding: f.routeBinding,
    credentialInvalidatedAt: f.credentialInvalidatedAt,
    isLatestGeneration: f.isLatestGeneration,
    credentialExpiresAt: new Date(NOW.getTime() + f.credentialExpiry),
    connectionExpiresAt: new Date(NOW.getTime() + f.connectionExpiry),
    connectionState: f.connectionState,
    latestStateEvent: f.latestStateEvent,
    ownerRole: f.ownerRole,
    ownerMembershipStatus: f.ownerMembershipStatus,
    organizationStatus: f.organizationStatus,
    environmentStatus: f.environmentStatus,
    permissions: Object.freeze(f.permissions),
  })),
  { nil: null },
);

const worldArb = fc.oneof(
  fc.constantFrom(WORLD, OTHER_WORLD, "", "*", "all", `${WORLD},${OTHER_WORLD}`, WORLD.toUpperCase(), ` ${WORLD}`),
  fc.uuid(),
  fc.string({ maxLength: 60 }),
);
const operationArb = fc.oneof(
  fc.constantFrom("connection_introspection", "draft_device_model", "inspect_registry", "*", "", "unknown_op", "__proto__", "constructor"),
  fc.string({ maxLength: 40 }),
  fc.constant(42 as unknown),
);

const rank: Record<string, number> = { observer: 1, operator: 2, administrator: 3 };

/** The design's conjunction, written without reusing the implementation's structure. */
function oracleAuthorizes(
  snapshot: AgentAuthoritySnapshot | null,
  digestValid: boolean,
  world: string,
  operation: unknown,
): boolean {
  if (snapshot === null || !digestValid) return false;
  const rule = typeof operation === "string" ? rules.get(operation) : undefined;
  return (
    snapshot.routeBinding === "/mcp"
    && snapshot.credentialInvalidatedAt === null
    && snapshot.isLatestGeneration
    && NOW.getTime() < snapshot.credentialExpiresAt.getTime()
    && snapshot.connectionState === "active"
    && NOW.getTime() < snapshot.connectionExpiresAt.getTime()
    && snapshot.latestStateEvent === "connection_activated"
    && world === snapshot.environmentId
    && snapshot.environmentStatus === "active"
    && snapshot.organizationStatus === "active"
    && snapshot.ownerMembershipStatus === "active"
    && snapshot.ownerRole !== null
    && rank[snapshot.ownerRole] !== undefined
    && rule !== undefined
    && rank[snapshot.ownerRole]! >= rank[rule.minimumOwnerRole]!
    && (rule.requiredPermission === null || snapshot.permissions.includes(rule.requiredPermission))
    && rule.availability === "implemented"
  );
}

describe("Effective Authorization evaluator", () => {
  // Feature: agent-world-permissions, Property 3: Effective Authorization is the exact current intersection
  // Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.9, 2.34, 3.2, 3.3, 3.4, 3.5, 3.6, 3.9, 3.10, 3.11, 3.12, 3.17, 3.18, 6.10, 6.12, 7.1, 7.2, 7.4, 7.5, 7.6, 7.8
  it("authorizes exactly when every current input holds, and binds exactly one connection, Organization, World and operation", () => {
    fc.assert(
      fc.property(snapshotArb, fc.boolean(), worldArb, operationArb, (snapshot, digestValid, world, operation) => {
        const decision = evaluateAgentAuthorization({
          snapshot,
          digestValid,
          requestedWorld: parseRequestedWorld(world),
          operation,
          rules,
          now: NOW,
        });
        const expected = oracleAuthorizes(snapshot, digestValid, world, operation);
        expect(decision.kind === "authorized").toBe(expected);
        if (decision.kind === "authorized") {
          expect(decision.authorization).toEqual({
            connectionId: snapshot!.connectionId,
            ownerUserId: snapshot!.ownerUserId,
            organizationId: snapshot!.organizationId,
            environmentId: snapshot!.environmentId,
            operation,
            requiredPermission: rules.get(operation as string)!.requiredPermission,
          });
        }
      }),
      { numRuns: 1000 },
    );
  });

  it("treats every credential failure as the same unauthenticated result", () => {
    const failures: Array<Partial<AgentAuthoritySnapshot> | null> = [
      null,
      { routeBinding: "/other" },
      { credentialInvalidatedAt: new Date(NOW.getTime() - 1) },
      { isLatestGeneration: false },
      { credentialExpiresAt: NOW },
      { connectionState: "revoked" },
      { connectionExpiresAt: NOW },
      { latestStateEvent: "connection_revoked" },
    ];
    for (const change of failures) {
      const decision = evaluateAgentAuthorization({
        snapshot: change === null ? null : { ...base, ...change },
        digestValid: true,
        requestedWorld: parseRequestedWorld(WORLD),
        operation: "connection_introspection",
        rules,
        now: NOW,
      });
      expect(decision).toEqual({ kind: "unauthenticated" });
    }
    expect(evaluateAgentAuthorization({
      snapshot: base, digestValid: false, requestedWorld: parseRequestedWorld(WORLD),
      operation: "connection_introspection", rules, now: NOW,
    })).toEqual({ kind: "unauthenticated" });
  });

  it("compares Worlds as 16 fixed bytes and never matches an invalid value", () => {
    expect(parseRequestedWorld(WORLD).bytes).toHaveLength(16);
    expect(parseRequestedWorld("nope").bytes.equals(Buffer.alloc(16))).toBe(true);
    expect(parseRequestedWorld("nope").valid).toBe(false);
    expect(requestedWorldMatches(parseRequestedWorld(WORLD), WORLD)).toBe(true);
    expect(requestedWorldMatches(parseRequestedWorld(WORLD.toUpperCase()), WORLD)).toBe(true);
    expect(requestedWorldMatches(parseRequestedWorld(OTHER_WORLD), WORLD)).toBe(false);
    // The all-zero UUID is valid, and an invalid value also parses to zero bytes: still no match.
    expect(requestedWorldMatches(parseRequestedWorld("nope"), "00000000-0000-0000-0000-000000000000")).toBe(false);
  });
});
