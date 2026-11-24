import type { MateDrafter, ScenarioBrief, ScenarioDrafter } from "@dead-reckoning/application";
import type { TenantRepositories, TenantTransactionRunner } from "@dead-reckoning/postgres";
import { describe, expect, it, vi } from "vitest";

import { UserWorldsService, type MemberWorld, type SessionVerifier, type WorldDirectory } from "./user-worlds.js";

const ORG = "11111111-2222-4333-8444-555555555555";
const WORLD = "0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4e";

function service() {
  const snapshot = {
    environment: { name: "Cottage", description: "A cabin.", scenario: "Saved: wound tight." },
    mates: [{ id: "m1", name: "Pip", identitySummary: "A lamp." }],
  };
  const runner: TenantTransactionRunner = {
    run: async (_context, operation) => operation({ world: { loadWorkspace: async () => snapshot } } as unknown as TenantRepositories),
  };
  const verifier: SessionVerifier = { verify: async () => ({ subject: "auth-user-1" }) };
  const member: MemberWorld = {
    userId: "user-1", organizationId: ORG, environmentId: WORLD, slug: "cottage", name: "Cottage", description: null, experience: null,
    role: "administrator", personal: true,
  };
  const directory = { listWorlds: async () => [member] } as unknown as WorldDirectory;
  const draftScenario = vi.fn<(brief: ScenarioBrief) => Promise<string>>(async () => "A gentle comedy.");
  const drafter = { draft: vi.fn(), draftScenario } as unknown as MateDrafter & ScenarioDrafter;
  const users = new UserWorldsService(verifier, directory, runner, {}, undefined, undefined, drafter);
  return { users, draftScenario };
}

describe("Drafting the Scenario", () => {
  it("reworks the Scenario box as the owner sees it, unsaved edits included, with the World and its Mates", async () => {
    const { users, draftScenario } = service();
    expect(await users.draftScenario("good", WORLD, "Funnier.", "Unsaved draft in the box.")).toEqual({ scenario: "A gentle comedy." });
    expect(draftScenario.mock.calls[0]![0]).toEqual({
      brief: "Funnier.", world: { name: "Cottage", description: "A cabin." }, current: "Unsaved draft in the box.",
      mates: [{ name: "Pip", identitySummary: "A lamp." }],
    });
  });

  it("uses the saved Scenario when the box's text isn't given or is too long, and refuses an empty brief", async () => {
    const { users, draftScenario } = service();
    await users.draftScenario("good", WORLD, "Funnier.");
    await users.draftScenario("good", WORLD, "Funnier.", "x".repeat(2_001));
    expect(draftScenario.mock.calls.map((call) => call[0].current)).toEqual(["Saved: wound tight.", "Saved: wound tight."]);
    await expect(users.draftScenario("good", WORLD, "  ")).rejects.toThrow("Describe the World");
  });
});
