import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";

import {
  defaultAgentOperationRules,
  evaluateAgentAuthorization,
  parseRequestedWorld,
  type AgentAuthoritySnapshot,
} from "./agent-tenant-transaction-runner.js";

// An MCP call names no World, so the request means the connection's own World
// and the decision comes only from the snapshot.
const NOW = new Date("2026-11-14T00:00:00.000Z");
const WORLD = "65000000-0000-4000-8000-000000000002";
const snapshot: AgentAuthoritySnapshot = Object.freeze({
  credentialId: "c5000000-0000-4000-8000-000000000001",
  credentialGeneration: 1,
  keyedDigest: randomBytes(32),
  routeBinding: "/mcp",
  credentialExpiresAt: new Date(NOW.getTime() + 3_600_000),
  credentialInvalidatedAt: null,
  isLatestGeneration: true,
  connectionId: "c5000000-0000-4000-8000-000000000002",
  organizationId: "65000000-0000-4000-8000-000000000001",
  environmentId: WORLD,
  ownerUserId: "65000000-0000-4000-8000-000000000004",
  connectionState: "active",
  connectionExpiresAt: new Date(NOW.getTime() + 3_600_000),
  latestStateEvent: "connection_activated",
  ownerRole: "observer",
  ownerMembershipStatus: "active",
  organizationStatus: "active",
  environmentStatus: "active",
  permissions: Object.freeze([]),
});
const rules = defaultAgentOperationRules();

describe("a request that names no World", () => {
  it("is authorized for the connection's own World and no other", () => {
    const decision = evaluateAgentAuthorization({ snapshot, digestValid: true, requestedWorld: null, operation: "connection_introspection", rules, now: NOW });
    expect(decision).toMatchObject({ kind: "authorized", authorization: { environmentId: WORLD } });
  });

  it("still denies a supplied World that is not the connection's", () => {
    const other = parseRequestedWorld("65000000-0000-4000-8000-000000000003");
    expect(evaluateAgentAuthorization({ snapshot, digestValid: true, requestedWorld: other, operation: "connection_introspection", rules, now: NOW }))
      .toEqual({ kind: "denied", category: "scope_denied" });
  });

  it("changes nothing else: bad credentials, inactive Worlds and setup operations still fail", () => {
    const run = (s: AgentAuthoritySnapshot | null, valid: boolean, operation: string) =>
      evaluateAgentAuthorization({ snapshot: s, digestValid: valid, requestedWorld: null, operation, rules, now: NOW });
    expect(run(snapshot, false, "connection_introspection")).toEqual({ kind: "unauthenticated" });
    expect(run(null, true, "connection_introspection")).toEqual({ kind: "unauthenticated" });
    expect(run({ ...snapshot, environmentStatus: "inactive" }, true, "connection_introspection")).toEqual({ kind: "denied", category: "scope_denied" });
    expect(run({ ...snapshot, ownerMembershipStatus: "removed" }, true, "connection_introspection")).toEqual({ kind: "denied", category: "owner_authority_denied" });
    expect(run({ ...snapshot, ownerRole: "administrator", permissions: ["request_device_check"] }, true, "request_device_check")).toEqual({ kind: "denied", category: "operation_unavailable" });
  });
});
