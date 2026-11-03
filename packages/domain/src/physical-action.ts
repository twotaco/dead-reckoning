import { assertModelFacingShapeIsSafe } from "./character-schemas.js";

type CapabilityStatus = "available" | "unavailable" | "unverified";

export type JsonValue = null | boolean | number | string | readonly JsonValue[] | JsonObject;
export type JsonObject = Readonly<{ [key: string]: JsonValue }>;

export type PhysicalActionProposalInput = Readonly<{
  actionId: string;
  organizationId: string;
  environmentId: string;
  investigationId: string;
  mateId: string;
  providerId: string;
  capabilityId: string;
  purpose: string;
  parameters: JsonObject;
  stoppingCondition: JsonObject;
  intendedObservableResult: JsonObject;
}>;

export type SelectedPhysicalAction = Readonly<{
  providerId: string;
  capabilityName: string;
}>;

export type ActionParameterRule = Readonly<{
  type: "boolean" | "integer" | "number" | "string";
  minimum?: number;
  maximum?: number;
  allowedValues?: readonly (boolean | number | string)[];
}>;

export type ActionParameterSchema = Readonly<{
  required: readonly string[];
  additionalProperties: false;
  properties: Readonly<Record<string, ActionParameterRule>>;
}>;

export type PhysicalActionHardLimits = Readonly<Record<string, Readonly<{
  minimum?: number;
  maximum?: number;
  allowedValues?: readonly (boolean | number | string)[];
}>>>;

export type PhysicalActionPolicyContext = Readonly<{
  investigation: Readonly<{
    id: string;
    organizationId: string;
    environmentId: string;
  }>;
  mate: Readonly<{
    id: string;
    organizationId: string;
  }>;
  provider: Readonly<{
    id: string;
    organizationId: string;
    environmentId: string;
    kind: "installed_device" | "external_source";
    status: "active" | "inactive" | "unavailable";
    displayAlias: string;
    hasInstalledDevice: boolean;
  }>;
  capability: Readonly<{
    id: string;
    organizationId: string;
    environmentId: string;
    providerId: string;
    name: string;
    kind: "read" | "query" | "physical_action" | "external_write";
    status: CapabilityStatus;
    limitations: readonly JsonValue[];
  }>;
  permission: Readonly<{
    organizationId: string;
    environmentId: string;
    mateId: string;
    providerId: string;
    capabilityId: string;
    operation: "read" | "query" | "request_action";
    status: "active" | "inactive" | "revoked";
  }> | null;
  selectedAction: SelectedPhysicalAction | null;
  parameterSchema: ActionParameterSchema;
  hardLimits: PhysicalActionHardLimits;
}>;

export type PhysicalActionBlockCode =
  | "invalid_proposal"
  | "scope_mismatch"
  | "physical_device_required"
  | "no_selected_action"
  | "capability_mismatch"
  | "capability_not_available"
  | "permission_required"
  | "invalid_parameters"
  | "hard_limit_exceeded";

export type PhysicalActionProposalDecision = Readonly<{
  proposal: PhysicalActionProposalInput;
  eligibleForApproval: boolean;
  blockedCode: PhysicalActionBlockCode | null;
  blockedReason: string | null;
  provider: Readonly<{
    id: string;
    displayAlias: string;
    kind: "installed_device" | "external_source";
  }>;
  capability: Readonly<{
    id: string;
    name: string;
    status: CapabilityStatus;
    limitations: readonly JsonValue[];
  }>;
}>;

export function evaluatePhysicalActionProposal(
  proposal: PhysicalActionProposalInput,
  context: PhysicalActionPolicyContext,
): PhysicalActionProposalDecision {
  const block = (blockedCode: PhysicalActionBlockCode, blockedReason: string) =>
    makeDecision(proposal, context, false, blockedCode, blockedReason);

  const invalidField = validateProposalShape(proposal);
  if (invalidField !== null) return block("invalid_proposal", invalidField);

  if (!hasSameScope(proposal, context)) {
    return block(
      "scope_mismatch",
      "The Investigation, Mate, Provider, capability, Organization, and Environment must share the proposal scope.",
    );
  }

  if (
    context.provider.kind !== "installed_device"
    || !context.provider.hasInstalledDevice
    || context.provider.status !== "active"
  ) {
    return block(
      "physical_device_required",
      "The requested Provider is not an active physical Installed Device.",
    );
  }

  if (
    context.selectedAction === null
    || context.selectedAction.providerId !== proposal.providerId
    || context.selectedAction.capabilityName !== context.capability.name
  ) {
    return block(
      "no_selected_action",
      "No validated bounded physical action is selected for this exact Installed Device and capability.",
    );
  }

  if (
    context.capability.id !== proposal.capabilityId
    || context.capability.providerId !== proposal.providerId
    || context.capability.kind !== "physical_action"
  ) {
    return block(
      "capability_mismatch",
      "The requested capability is not the exact physical-action capability for the Installed Device.",
    );
  }

  if (context.capability.status !== "available") {
    return block(
      "capability_not_available",
      `The exact capability is ${context.capability.status}; only an Available capability may be proposed for approval.`,
    );
  }

  if (!hasExactActivePermission(proposal, context)) {
    return block(
      "permission_required",
      "An active request_action Permission for this Mate, Installed Device, capability, Organization, and Environment is required.",
    );
  }

  const schemaFailure = validateParameters(proposal.parameters, context.parameterSchema);
  if (schemaFailure !== null) return block("invalid_parameters", schemaFailure);

  const limitFailure = validateHardLimits(proposal.parameters, context.hardLimits);
  if (limitFailure !== null) return block("hard_limit_exceeded", limitFailure);

  return makeDecision(proposal, context, true, null, null);
}

function validateProposalShape(proposal: PhysicalActionProposalInput): string | null {
  for (const [field, value] of Object.entries({
    actionId: proposal.actionId,
    organizationId: proposal.organizationId,
    environmentId: proposal.environmentId,
    investigationId: proposal.investigationId,
    mateId: proposal.mateId,
    providerId: proposal.providerId,
    capabilityId: proposal.capabilityId,
    purpose: proposal.purpose,
  })) {
    if (typeof value !== "string" || value.trim().length === 0) return `${field} must not be blank.`;
  }
  if (!isNonEmptyJsonObject(proposal.parameters)) return "Parameters must be a non-empty JSON object.";
  if (!isNonEmptyJsonObject(proposal.stoppingCondition)) {
    return "A non-empty stopping condition is required.";
  }
  if (!isNonEmptyJsonObject(proposal.intendedObservableResult)) {
    return "A non-empty intended observable result is required.";
  }
  return null;
}

function hasSameScope(
  proposal: PhysicalActionProposalInput,
  context: PhysicalActionPolicyContext,
): boolean {
  return context.investigation.id === proposal.investigationId
    && context.investigation.organizationId === proposal.organizationId
    && context.investigation.environmentId === proposal.environmentId
    && context.mate.id === proposal.mateId
    && context.mate.organizationId === proposal.organizationId
    && context.provider.id === proposal.providerId
    && context.provider.organizationId === proposal.organizationId
    && context.provider.environmentId === proposal.environmentId
    && context.capability.organizationId === proposal.organizationId
    && context.capability.environmentId === proposal.environmentId;
}

function hasExactActivePermission(
  proposal: PhysicalActionProposalInput,
  context: PhysicalActionPolicyContext,
): boolean {
  const permission = context.permission;
  return permission !== null
    && permission.status === "active"
    && permission.operation === "request_action"
    && permission.organizationId === proposal.organizationId
    && permission.environmentId === proposal.environmentId
    && permission.mateId === proposal.mateId
    && permission.providerId === proposal.providerId
    && permission.capabilityId === proposal.capabilityId;
}

function validateParameters(parameters: JsonObject, schema: ActionParameterSchema): string | null {
  const allowedKeys = new Set(Object.keys(schema.properties));
  for (const required of schema.required) {
    if (!(required in parameters)) return `Required parameter ${required} is missing.`;
  }
  if (schema.additionalProperties === false) {
    const unexpected = Object.keys(parameters).find((key) => !allowedKeys.has(key));
    if (unexpected !== undefined) return `Unexpected parameter ${unexpected}.`;
  }
  for (const [name, value] of Object.entries(parameters)) {
    const rule = schema.properties[name];
    if (rule === undefined) continue;
    if (!matchesType(value, rule.type)) return `Parameter ${name} must be ${rule.type}.`;
    if (typeof value === "number") {
      if (rule.minimum !== undefined && value < rule.minimum) return `Parameter ${name} is below its schema minimum.`;
      if (rule.maximum !== undefined && value > rule.maximum) return `Parameter ${name} exceeds its schema maximum.`;
    }
    if (rule.allowedValues !== undefined && !rule.allowedValues.includes(value as boolean | number | string)) {
      return `Parameter ${name} is not an allowed value.`;
    }
  }
  return null;
}

function validateHardLimits(parameters: JsonObject, limits: PhysicalActionHardLimits): string | null {
  for (const [name, limit] of Object.entries(limits)) {
    const value = parameters[name];
    if (value === undefined) continue;
    if (typeof value === "number") {
      if (limit.minimum !== undefined && value < limit.minimum) {
        return `Parameter ${name} is below the server hard limit.`;
      }
      if (limit.maximum !== undefined && value > limit.maximum) {
        return `Parameter ${name} exceeds the server hard limit.`;
      }
    }
    if (limit.allowedValues !== undefined && !limit.allowedValues.includes(value as boolean | number | string)) {
      return `Parameter ${name} violates the server allowlist.`;
    }
  }
  return null;
}

function matchesType(value: JsonValue, expected: ActionParameterRule["type"]): boolean {
  if (expected === "integer") return typeof value === "number" && Number.isSafeInteger(value);
  if (expected === "number") return typeof value === "number" && Number.isFinite(value);
  return typeof value === expected;
}

function isNonEmptyJsonObject(value: JsonObject): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0;
}

function makeDecision(
  proposal: PhysicalActionProposalInput,
  context: PhysicalActionPolicyContext,
  eligibleForApproval: boolean,
  blockedCode: PhysicalActionBlockCode | null,
  blockedReason: string | null,
): PhysicalActionProposalDecision {
  const decision: PhysicalActionProposalDecision = {
    proposal: copyProposal(proposal),
    eligibleForApproval,
    blockedCode,
    blockedReason,
    provider: {
      id: context.provider.id,
      displayAlias: context.provider.displayAlias,
      kind: context.provider.kind,
    },
    capability: {
      id: context.capability.id,
      name: context.capability.name,
      status: context.capability.status,
      limitations: structuredClone(context.capability.limitations),
    },
  };
  assertModelFacingShapeIsSafe(decision);
  return deepFreeze(decision);
}

function copyProposal(proposal: PhysicalActionProposalInput): PhysicalActionProposalInput {
  return {
    ...proposal,
    parameters: structuredClone(proposal.parameters),
    stoppingCondition: structuredClone(proposal.stoppingCondition),
    intendedObservableResult: structuredClone(proposal.intendedObservableResult),
  };
}

function deepFreeze<T>(value: T): T {
  if (value !== null && typeof value === "object" && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}
