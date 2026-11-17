import { randomBytes } from "node:crypto";
import { buildMcpAccessManifest, type ManifestSource, type SetupPermission } from "@dead-reckoning/domain";
import { describe, expect, it } from "vitest";

import {
  defaultAgentOperationRules,
  evaluateAgentAuthorization,
  type AgentAuthoritySnapshot,
} from "./agent-tenant-transaction-runner.js";

// Setup-focused Animates MCP tools, requirements 1.1, 1.3-1.5, 2.1-2.4: the owner's current
// role decides each setup operation on every request, and the manifest says why one is not available.
const NOW = new Date("2026-11-17T00:00:00.000Z");
const ALL_SETUP: readonly SetupPermission[] = [
  "inspect_world_setup", "inspect_registry", "draft_device_model", "draft_device_setup", "draft_mate_onboarding", "request_device_check",
];
const INSPECT = ["inspect_world_setup", "inspect_registry"] as const;
const DRAFT = ["draft_device_setup", "draft_mate_onboarding"] as const;
const rules = defaultAgentOperationRules();

function snapshot(ownerRole: string, permissions: readonly string[] = ALL_SETUP): AgentAuthoritySnapshot {
  return Object.freeze({
    credentialId: "c6000000-0000-4000-8000-000000000001",
    credentialGeneration: 1,
    keyedDigest: randomBytes(32),
    routeBinding: "/mcp",
    credentialExpiresAt: new Date(NOW.getTime() + 3_600_000),
    credentialInvalidatedAt: null,
    isLatestGeneration: true,
    connectionId: "c6000000-0000-4000-8000-000000000002",
    organizationId: "66000000-0000-4000-8000-000000000001",
    environmentId: "66000000-0000-4000-8000-000000000002",
    ownerUserId: "66000000-0000-4000-8000-000000000004",
    connectionState: "active",
    connectionExpiresAt: new Date(NOW.getTime() + 3_600_000),
    latestStateEvent: "connection_activated",
    ownerRole,
    ownerMembershipStatus: "active",
    organizationStatus: "active",
    environmentStatus: "active",
    permissions: Object.freeze([...permissions]),
  });
}

const decide = (s: AgentAuthoritySnapshot, operation: string) =>
  evaluateAgentAuthorization({ snapshot: s, digestValid: true, requestedWorld: null, operation, rules, now: NOW });

function manifestFor(ownerRole: ManifestSource["ownerRole"]) {
  const built = buildMcpAccessManifest({
    connectionId: "c6000000-0000-4000-8000-000000000002",
    agentName: "Agent",
    worldId: "66000000-0000-4000-8000-000000000002",
    worldName: "World",
    storedState: "active",
    latestStateEvent: "connection_activated",
    createdAt: new Date(NOW.getTime() - 1000),
    credentialExpiresAt: new Date(NOW.getTime() + 3_600_000),
    revokedAt: null,
    lastSuccessfulUseAt: null,
    permissions: ALL_SETUP,
    ownerRole,
  }, NOW);
  if (built.status !== "available") throw new Error("manifest unavailable");
  return Object.fromEntries(built.value.permissions.map((p) => [p.id, [p.availability, p.unavailableReason]]));
}

describe("setup operations and the owner's role", () => {
  it.each(INSPECT)("allows %s for an Observer owner", (operation) => {
    expect(decide(snapshot("observer"), operation)).toMatchObject({ kind: "authorized" });
  });

  it.each(DRAFT)("denies %s for an Observer or Operator owner and allows it for an Administrator", (operation) => {
    for (const role of ["observer", "operator"]) {
      expect(decide(snapshot(role), operation)).toEqual({ kind: "denied", category: "owner_authority_denied" });
    }
    expect(decide(snapshot("administrator"), operation)).toMatchObject({ kind: "authorized" });
  });

  it("applies a demotion between two requests to the second", () => {
    expect(decide(snapshot("administrator"), "draft_device_setup")).toMatchObject({ kind: "authorized" });
    expect(decide(snapshot("operator"), "draft_device_setup")).toEqual({ kind: "denied", category: "owner_authority_denied" });
  });

  it("rejects a connection that lacks the permission naming the tool", () => {
    const others = ALL_SETUP.filter((p) => p !== "inspect_registry");
    expect(decide(snapshot("administrator", others), "inspect_registry")).toEqual({ kind: "denied", category: "permission_denied" });
  });

  it("keeps the two unbuilt operations unavailable even for an Administrator", () => {
    for (const operation of ["draft_device_model", "request_device_check"]) {
      expect(decide(snapshot("administrator"), operation)).toEqual({ kind: "denied", category: "operation_unavailable" });
    }
  });
});

describe("the manifest reason", () => {
  it("shows not_built for the two unbuilt operations and nothing else for an Administrator", () => {
    expect(manifestFor("administrator")).toEqual({
      inspect_world_setup: ["implemented", undefined],
      inspect_registry: ["implemented", undefined],
      draft_device_model: ["unavailable", "not_built"],
      draft_device_setup: ["implemented", undefined],
      draft_mate_onboarding: ["implemented", undefined],
      request_device_check: ["unavailable", "not_built"],
    });
  });

  it("shows owner_role for the draft tools after a demotion, and not_built still wins for the unbuilt ones", () => {
    expect(manifestFor("operator")).toEqual({
      inspect_world_setup: ["implemented", undefined],
      inspect_registry: ["implemented", undefined],
      draft_device_model: ["unavailable", "not_built"],
      draft_device_setup: ["unavailable", "owner_role"],
      draft_mate_onboarding: ["unavailable", "owner_role"],
      request_device_check: ["unavailable", "not_built"],
    });
  });

  it("treats an owner with no active Membership as below every role", () => {
    expect(manifestFor(null).inspect_registry).toEqual(["unavailable", "owner_role"]);
  });
});
