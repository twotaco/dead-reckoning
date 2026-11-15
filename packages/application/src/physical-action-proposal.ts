import {
  buildApprovedMovementCommand,
  checkCapabilityReadiness,
  evaluatePhysicalActionProposal,
  type ApprovedMovementCommand,
  type BoundedMovementPolicy,
  type CapabilityReadinessInput,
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

// ---------------------------------------------------------------------------
// Bounded movement sequence (bounded-movement-from-mates, task group 2)
// ---------------------------------------------------------------------------

/**
 * Closed model-facing schema for one movement proposal: additionalProperties
 * is false at every level. Directions come from the active registry policy.
 */
export function boundedMovementSequenceSchema(policy: BoundedMovementPolicy) {
  const quantity = {
    type: "object",
    additionalProperties: false,
    required: ["value", "unit"],
    properties: { value: { type: "number", exclusiveMinimum: 0 }, unit: { type: "string" } },
  } as const;
  const step = (kind: "straight" | "turn", travel: string, directions: readonly string[]) => ({
    type: "object",
    additionalProperties: false,
    required: ["kind", "direction", travel, "speed"],
    properties: {
      kind: { const: kind },
      direction: { enum: [...directions] },
      [travel]: quantity,
      speed: quantity,
    },
  });
  return {
    type: "object",
    additionalProperties: false,
    required: ["steps"],
    properties: {
      steps: {
        type: "array",
        minItems: 1,
        items: {
          oneOf: [
            step("straight", "distance", policy.enabledDirections.straight),
            step("turn", "headingChange", policy.enabledDirections.turn),
          ],
        },
      },
    },
  } as const;
}

export type BoundedMovementProposalInput = Readonly<{
  proposalId: string;
  actionBoundsId: string;
  mateId: string;
  /** The Body the proposal targets. Must equal the Mate's own Body. */
  targetBodyId: string;
  /** The Provider of that Body's installed device, from the caller's records. */
  providerId: string;
  /** The Body the server derives from the Mate's active embodiment; null when not embodied. */
  embodiedBodyId: string | null;
  hasRequestActionPermission: boolean;
  /** Current prerequisites for this Body, as loaded by the caller. */
  readiness: Omit<
    CapabilityReadinessInput,
    "mateBodyId" | "targetBodyId" | "hasRequestActionPermission"
  >;
  /** Untrusted model output. */
  sequence: unknown;
}>;

export type BoundedMovementProposalResult =
  | Readonly<{ eligibleForApproval: true; command: ApprovedMovementCommand }>
  | Readonly<{
      eligibleForApproval: false;
      blockedCode: "capability_not_ready" | "body_mismatch" | "invalid_sequence";
      reasons: readonly string[];
    }>;

/**
 * Checks readiness and Body ownership, then validates, normalizes, and binds
 * the sequence. Nothing is approval-eligible unless every check passes.
 * Ask/Auto approval, expiry, and authorization stay in the existing action
 * path; persisting the returned command is task 3.1.
 */
export function prepareBoundedMovementProposal(
  input: BoundedMovementProposalInput,
): BoundedMovementProposalResult {
  if (input.embodiedBodyId !== null && input.embodiedBodyId !== input.targetBodyId) {
    return {
      eligibleForApproval: false,
      blockedCode: "body_mismatch",
      reasons: ["A Mate may propose movement only for its own Body."],
    };
  }
  const readiness = checkCapabilityReadiness({
    ...input.readiness,
    mateBodyId: input.embodiedBodyId,
    targetBodyId: input.targetBodyId,
    hasRequestActionPermission: input.hasRequestActionPermission,
  });
  const { policy, activeSettings, driverRevision, currentValidationKey, compatibleReturnCapabilityId } =
    input.readiness;
  if (
    !readiness.ready ||
    policy === null ||
    activeSettings === null ||
    driverRevision === null ||
    currentValidationKey === null ||
    compatibleReturnCapabilityId === null
  ) {
    return {
      eligibleForApproval: false,
      blockedCode: "capability_not_ready",
      reasons: readiness.ready ? ["Readiness inputs are incomplete."] : readiness.failures,
    };
  }
  const built = buildApprovedMovementCommand({
    proposalId: input.proposalId,
    actionBoundsId: input.actionBoundsId,
    bodyId: readiness.mateBodyId,
    providerId: input.providerId,
    mateId: input.mateId,
    driverRevision,
    validationKey: currentValidationKey,
    compatibleReturnCapabilityId,
    policy,
    settings: activeSettings,
    sequence: input.sequence,
  });
  if (!built.ok) {
    return {
      eligibleForApproval: false,
      blockedCode: "invalid_sequence",
      reasons: built.errors.map((e) => `${e.path}: ${e.reason}`),
    };
  }
  return { eligibleForApproval: true, command: built.command };
}
