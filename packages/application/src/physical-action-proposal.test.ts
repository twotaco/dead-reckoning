import fc from "fast-check";
import { describe, expect, it } from "vitest";
import type {
  PhysicalActionPolicyContext,
  PhysicalActionProposalDecision,
  PhysicalActionProposalInput,
} from "@dead-reckoning/domain";

import {
  BOUNDED_ACTION_POLICIES,
  CURRENT_PHYSICAL_ACTION_POLICY,
  PhysicalActionProposalService,
  type ActionProposalRepository,
  type PersistedActionProposal,
  type PhysicalActionProposalPolicy,
} from "./physical-action-proposal.js";

const ids = Object.freeze({
  action: "a0000000-0000-4000-8000-000000000001",
  organization: "70000000-0000-4000-8000-000000000001",
  environment: "e0000000-0000-4000-8000-000000000001",
  investigation: "10000000-0000-4000-8000-000000000001",
  mate: "40000000-0000-4000-8000-000000000001",
  provider: "60000000-0000-4000-8000-000000000001",
  capability: "c0000000-0000-4000-8000-000000000001",
});

function proposal(durationSeconds = 3): PhysicalActionProposalInput {
  return {
    actionId: ids.action,
    organizationId: ids.organization,
    environmentId: ids.environment,
    investigationId: ids.investigation,
    mateId: ids.mate,
    providerId: ids.provider,
    capabilityId: ids.capability,
    purpose: "Move briefly to inspect the observed area.",
    parameters: { durationSeconds },
    stoppingCondition: { kind: "duration_elapsed", durationSeconds },
    intendedObservableResult: { kind: "position_changed", evidence: "independent_observation" },
  };
}

function loadedContext(
  overrides: Partial<PhysicalActionPolicyContext["capability"]> = {},
): Omit<PhysicalActionPolicyContext, "selectedAction" | "parameterSchema" | "hardLimits"> {
  return {
    investigation: {
      id: ids.investigation,
      organizationId: ids.organization,
      environmentId: ids.environment,
    },
    mate: { id: ids.mate, organizationId: ids.organization },
    provider: {
      id: ids.provider,
      organizationId: ids.organization,
      environmentId: ids.environment,
      kind: "installed_device",
      status: "active",
      displayAlias: "Retired Roomba 960",
      hasInstalledDevice: true,
    },
    capability: {
      id: ids.capability,
      organizationId: ids.organization,
      environmentId: ids.environment,
      providerId: ids.provider,
      name: "local.action.bounded-start-stop",
      kind: "physical_action",
      status: "available",
      limitations: ["Supervised indoor operation only."],
      ...overrides,
    },
    permission: {
      organizationId: ids.organization,
      environmentId: ids.environment,
      mateId: ids.mate,
      providerId: ids.provider,
      capabilityId: ids.capability,
      operation: "request_action",
      status: "active",
    },
  };
}

function availablePolicy(): PhysicalActionProposalPolicy {
  const bounded = BOUNDED_ACTION_POLICIES["local.action.bounded-start-stop"];
  return {
    selectedAction: {
      providerId: ids.provider,
      capabilityName: "local.action.bounded-start-stop",
    },
    parameterSchemas: {
      "local.action.bounded-start-stop": bounded.parameterSchema,
    },
    hardLimits: {
      "local.action.bounded-start-stop": bounded.hardLimits,
    },
  };
}

class RecordingRepository implements ActionProposalRepository {
  readonly persisted: PhysicalActionProposalDecision[] = [];

  constructor(
    readonly context: Omit<PhysicalActionPolicyContext, "selectedAction" | "parameterSchema" | "hardLimits">,
  ) {}

  async loadPolicyContext(): Promise<Omit<PhysicalActionPolicyContext, "selectedAction" | "parameterSchema" | "hardLimits">> {
    return this.context;
  }

  async persistProposal(
    decision: PhysicalActionProposalDecision,
    now: string,
  ): Promise<PersistedActionProposal> {
    this.persisted.push(decision);
    return Object.freeze({
      ...decision,
      createdAt: now,
      approvalStatus: "pending" as const,
      commandStatus: "not_claimed" as const,
    });
  }
}

describe("minimal physical-action proposal policy", () => {
  it("persists the current Unverified/no-selection state as blocked without fabricating availability", async () => {
    const repository = new RecordingRepository(loadedContext({ status: "unverified" }));
    const service = new PhysicalActionProposalService(
      repository,
      CURRENT_PHYSICAL_ACTION_POLICY,
      () => "2026-11-03T01:00:00.000Z",
    );

    await expect(service.propose(proposal())).resolves.toMatchObject({
      eligibleForApproval: false,
      blockedCode: "no_selected_action",
      blockedReason: "No validated bounded physical action is selected for this exact Installed Device and capability.",
      capability: { status: "unverified" },
      approvalStatus: "pending",
      commandStatus: "not_claimed",
    });
    expect(repository.persisted).toHaveLength(1);
  });

  it("requires exact scope, Installed Device, Available capability, Permission, schema, and hard limits", async () => {
    const validRepository = new RecordingRepository(loadedContext());
    const validService = new PhysicalActionProposalService(validRepository, availablePolicy());
    await expect(validService.propose(proposal(5))).resolves.toMatchObject({
      eligibleForApproval: true,
      blockedReason: null,
    });

    const cases: Array<{
      context: Omit<PhysicalActionPolicyContext, "selectedAction" | "parameterSchema" | "hardLimits">;
      input?: PhysicalActionProposalInput;
      code: string;
    }> = [
      {
        context: { ...loadedContext(), mate: { id: ids.mate, organizationId: "other-organization" } },
        code: "scope_mismatch",
      },
      {
        context: { ...loadedContext(), provider: { ...loadedContext().provider, hasInstalledDevice: false } },
        code: "physical_device_required",
      },
      { context: loadedContext({ status: "unverified" }), code: "capability_not_available" },
      { context: { ...loadedContext(), permission: null }, code: "permission_required" },
      { context: loadedContext(), input: { ...proposal(), parameters: { seconds: 3 } }, code: "invalid_parameters" },
      { context: loadedContext(), input: proposal(6), code: "hard_limit_exceeded" },
      { context: loadedContext(), input: { ...proposal(), purpose: " " }, code: "invalid_proposal" },
      { context: loadedContext(), input: { ...proposal(), stoppingCondition: {} }, code: "invalid_proposal" },
      { context: loadedContext(), input: { ...proposal(), intendedObservableResult: {} }, code: "invalid_proposal" },
    ];

    for (const testCase of cases) {
      const repository = new RecordingRepository(testCase.context);
      const service = new PhysicalActionProposalService(repository, availablePolicy());
      await expect(service.propose(testCase.input ?? proposal())).resolves.toMatchObject({
        eligibleForApproval: false,
        blockedCode: testCase.code,
      });
      expect(repository.persisted).toHaveLength(1);
    }
  });

  it("projects only safe Provider identity and capability facts", async () => {
    const contextWithPrivateData = {
      ...loadedContext(),
      provider: {
        ...loadedContext().provider,
        privateConfigReference: "vault://must-not-appear",
        privateAddress: "192.0.2.10",
      },
    } as Omit<PhysicalActionPolicyContext, "selectedAction" | "parameterSchema" | "hardLimits">;
    const repository = new RecordingRepository(contextWithPrivateData);
    const service = new PhysicalActionProposalService(repository, availablePolicy());

    const result = await service.propose(proposal());
    expect(JSON.stringify(result)).not.toContain("vault://must-not-appear");
    expect(JSON.stringify(result)).not.toContain("192.0.2.10");
    expect(result.provider).toEqual({
      id: ids.provider,
      displayAlias: "Retired Roomba 960",
      kind: "installed_device",
    });
  });

  it("rejects every generated duration outside the hard bound", async () => {
    // Feature: dead-reckoning, Property 6: Physical authorization, approval binding, and single execution are inseparable
    // **Validates: Requirements 2.5, 5.5, 6.4, 19.10, 19.11**
    await fc.assert(fc.asyncProperty(
      fc.oneof(fc.integer({ max: 0 }), fc.integer({ min: 6, max: 10_000 })),
      async (durationSeconds) => {
        const repository = new RecordingRepository(loadedContext());
        const service = new PhysicalActionProposalService(repository, availablePolicy());
        const result = await service.propose(proposal(durationSeconds));
        expect(result.eligibleForApproval).toBe(false);
        expect(["invalid_parameters", "hard_limit_exceeded"]).toContain(result.blockedCode);
        expect(repository.persisted).toHaveLength(1);
      },
    ), { numRuns: 100 });
  });
});
