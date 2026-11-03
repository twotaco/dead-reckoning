import {
  evaluatePhysicalActionProposal,
  type ActionParameterSchema,
  type PhysicalActionHardLimits,
  type PhysicalActionPolicyContext,
  type PhysicalActionProposalDecision,
  type PhysicalActionProposalInput,
  type SelectedPhysicalAction,
} from "@dead-reckoning/domain";

export type PersistedActionProposal = PhysicalActionProposalDecision & Readonly<{
  createdAt: string;
  approvalStatus: "pending";
  commandStatus: "not_claimed";
}>;

export interface ActionProposalRepository {
  loadPolicyContext(input: PhysicalActionProposalInput): Promise<Omit<
    PhysicalActionPolicyContext,
    "selectedAction" | "parameterSchema" | "hardLimits"
  >>;
  persistProposal(decision: PhysicalActionProposalDecision, now: string): Promise<PersistedActionProposal>;
}

export type PhysicalActionProposalPolicy = Readonly<{
  selectedAction: SelectedPhysicalAction | null;
  parameterSchemas: Readonly<Record<string, ActionParameterSchema>>;
  hardLimits: Readonly<Record<string, PhysicalActionHardLimits>>;
}>;

/**
 * Evaluates and persists one concise action proposal inside the caller's short
 * contextual transaction. Approval and command execution are deliberately
 * outside this task and remain impossible when blockedReason is present.
 */
export class PhysicalActionProposalService {
  constructor(
    private readonly repository: ActionProposalRepository,
    private readonly policy: PhysicalActionProposalPolicy,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {}

  async propose(input: PhysicalActionProposalInput): Promise<PersistedActionProposal> {
    const loaded = await this.repository.loadPolicyContext(input);
    const parameterSchema = this.policy.parameterSchemas[loaded.capability.name] ?? DENY_ALL_PARAMETER_SCHEMA;
    const hardLimits = this.policy.hardLimits[loaded.capability.name] ?? Object.freeze({});
    const decision = evaluatePhysicalActionProposal(input, {
      ...loaded,
      selectedAction: this.policy.selectedAction,
      parameterSchema,
      hardLimits,
    });
    return this.repository.persistProposal(decision, this.now());
  }
}

const DENY_ALL_PARAMETER_SCHEMA: ActionParameterSchema = Object.freeze({
  required: Object.freeze([]),
  additionalProperties: false,
  properties: Object.freeze({}),
});

export const BOUNDED_ACTION_POLICIES = Object.freeze({
  "local.action.bounded-start-stop": Object.freeze({
    parameterSchema: Object.freeze({
      required: Object.freeze(["durationSeconds"]),
      additionalProperties: false as const,
      properties: Object.freeze({
        durationSeconds: Object.freeze({ type: "integer" as const, minimum: 1 }),
      }),
    }),
    hardLimits: Object.freeze({
      durationSeconds: Object.freeze({ minimum: 1, maximum: 5 }),
    }),
  }),
  "local.action.bounded-on-then-off": Object.freeze({
    parameterSchema: Object.freeze({
      required: Object.freeze(["durationSeconds"]),
      additionalProperties: false as const,
      properties: Object.freeze({
        durationSeconds: Object.freeze({ type: "integer" as const, minimum: 1 }),
      }),
    }),
    hardLimits: Object.freeze({
      durationSeconds: Object.freeze({ minimum: 1, maximum: 5 }),
    }),
  }),
});

/** Current Capability Manifest truth: no bounded action has been validated. */
export const CURRENT_PHYSICAL_ACTION_POLICY: PhysicalActionProposalPolicy = Object.freeze({
  selectedAction: null,
  parameterSchemas: Object.freeze(Object.fromEntries(
    Object.entries(BOUNDED_ACTION_POLICIES).map(([name, value]) => [name, value.parameterSchema]),
  )),
  hardLimits: Object.freeze(Object.fromEntries(
    Object.entries(BOUNDED_ACTION_POLICIES).map(([name, value]) => [name, value.hardLimits]),
  )),
});
