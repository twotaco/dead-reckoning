import { describe, expect, it } from "vitest";
import type { ManifestSource } from "@dead-reckoning/domain";

import { AgentAccessService, ManifestUnavailableError } from "./agent-access-service.js";
import type { AgentTenantTransactionRunner } from "./agent-tenant-transaction-runner.js";

const NOW = new Date("2026-11-14T12:00:00.000Z");

function goodSource(overrides: Partial<ManifestSource> = {}): ManifestSource {
  return {
    connectionId: "c1",
    agentName: "Agent",
    worldId: "w1",
    worldName: "World",
    storedState: "active",
    latestStateEvent: "connection_activated",
    createdAt: new Date(NOW.getTime() - 1000),
    credentialExpiresAt: new Date(NOW.getTime() + 60_000),
    revokedAt: null,
    lastSuccessfulUseAt: null,
    permissions: ["inspect_registry"],
    ownerRole: "administrator",
    ...overrides,
  };
}

/** Runs the callback with a fake repository, the way the real runner would after authorization. */
function serviceReading(source: ManifestSource | null): AgentAccessService {
  const agentRunner = {
    run: async (_request: unknown, callback: (repos: unknown, authorization: unknown) => Promise<unknown>) => ({
      outcome: "ok",
      value: await callback({ agentConnections: { readOwnManifestSource: async () => source } }, { ownerRole: "administrator" }),
    }),
  } as unknown as AgentTenantTransactionRunner;
  return new AgentAccessService({
    runner: { run: async () => { throw new Error("not used"); } },
    agentRunner,
    connections: {} as never,
    now: () => NOW,
  });
}

describe("Connection Introspection fails closed", () => {
  it("returns the manifest for a good source", async () => {
    const result = await serviceReading(goodSource()).introspect({ credential: "x", requestedWorldId: "w1" });
    expect(result).toMatchObject({ outcome: "ok", value: { connectionId: "c1", state: "active" } });
  });

  it.each([
    ["no source row", null],
    ["an unknown permission", goodSource({ permissions: ["inspect_registry", "wildcard"] })],
    ["a state that disagrees with its event", goodSource({ latestStateEvent: "connection_revoked" })],
    ["an unknown stored state", goodSource({ storedState: "paused" })],
  ])("raises ManifestUnavailableError for %s, so nothing is returned and no success is recorded", async (_name, source) => {
    await expect(
      serviceReading(source).introspect({ credential: "x", requestedWorldId: "w1" }),
    ).rejects.toBeInstanceOf(ManifestUnavailableError);
  });
});
