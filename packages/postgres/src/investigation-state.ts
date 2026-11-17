export type InvestigationStatus =
  | "gathering"
  | "interpreting"
  | "deciding"
  | "waiting_for_approval"
  | "command_ready"
  | "observing"
  | "concluding"
  | "memory_decisions"
  | "completed"
  | "incomplete";

export type DurableInvestigationOutcome =
  | "waiting_for_approval"
  | "completed"
  | "incomplete";

export type PendingStepKind =
  | "begin_interpretation"
  | "interpret_mate"
  | "make_decision"
  | "await_approval"
  | "prepare_command"
  | "collect_post_action_observation"
  | "finalize_case_history"
  | "decide_memory";

export type PendingCheckpointWork = Readonly<{
  kind: PendingStepKind;
  effectId: string;
  expectedVersion: number;
}>;

export type CaseHistoryState = Readonly<{
  schemaVersion: 1;
  id: string;
  investigationId: string;
  status: "open" | "completed" | "incomplete";
  /** Null for a Channel_Case that did not start from a physical Observation. */
  initiatingObservationId: string | null;
  participantMateIds: readonly string[];
  evidenceItemIds: readonly string[];
  decisions: readonly unknown[];
  memoryDecisions: readonly unknown[];
  continuityEffects: readonly unknown[];
  preservedStateReasons: readonly unknown[];
  unresolvedQuestions: readonly string[];
  createdAt: string;
  updatedAt: string;
  /** How a Channel_Case ended, kept apart from the status because concluded and unresolved both end completed. */
  outcome?: "concluded" | "unresolved" | "incomplete";
  outcomeReason?: string;
  /** Each participating Mate's position as the case ended. */
  positions?: readonly unknown[];
  completion?: Readonly<{
    kind: "completed" | "incomplete";
    reason: string;
    at: string;
    failedStep?: PendingStepKind;
  }>;
}>;

export type InvestigationCheckpointRecord = Readonly<{
  investigationId: string;
  organizationId: string;
  environmentId: string;
  version: number;
  status: InvestigationStatus;
  question: string;
  /** Null for a Channel_Case that did not start from a physical Observation. */
  initiatingObservationId: string | null;
  payload: unknown;
  caseHistory: CaseHistoryState;
  pendingWork: PendingCheckpointWork | null;
  completedEffectIds: readonly string[];
  retryState: Readonly<Record<string, unknown>>;
  outcomeState: DurableInvestigationOutcome | null;
  startedAt: string;
  endedAt: string | null;
  updatedAt: string;
}>;

export type InvestigationTransition =
  | Readonly<{
      kind: "continue";
      nextStatus: Exclude<
        InvestigationStatus,
        "waiting_for_approval" | "completed" | "incomplete"
      >;
      pendingStep: Readonly<{
        kind: Exclude<PendingStepKind, "await_approval">;
        effectId: string;
      }>;
      completedEffectId?: string;
    }>
  | Readonly<{
      kind: "wait_for_approval";
      effectId: string;
      completedEffectId?: string;
    }>
  | Readonly<{
      kind: "complete";
      reason: string;
      completedEffectId?: string;
    }>
  | Readonly<{
      kind: "mark_incomplete";
      reason: string;
      completedEffectId?: string;
    }>;

export type PlannedInvestigationTransition = Readonly<{
  expectedVersion: number;
  nextVersion: number;
  status: InvestigationStatus;
  pendingWork: PendingCheckpointWork | null;
  completedEffectIds: readonly string[];
  outcomeState: DurableInvestigationOutcome | null;
  caseHistory: CaseHistoryState;
  endedAt: string | null;
  updatedAt: string;
}>;

export type InvestigationCheckpointFailureCode =
  | "invalid_input"
  | "principal_not_authorized"
  | "observation_not_qualifying"
  | "participants_not_found"
  | "already_started_conflict"
  | "investigation_not_found"
  | "version_conflict"
  | "invalid_transition"
  | "persistence_conflict";

export class InvestigationCheckpointError extends Error {
  constructor(
    readonly code: InvestigationCheckpointFailureCode,
    message: string,
  ) {
    super(message);
    this.name = "InvestigationCheckpointError";
  }
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;
const effectIdPattern = /^[a-z0-9][a-z0-9:._/-]{0,199}$/iu;

const allowedNextStatuses: Readonly<Record<InvestigationStatus, readonly InvestigationStatus[]>> = {
  gathering: ["interpreting", "incomplete"],
  interpreting: ["interpreting", "deciding", "incomplete"],
  deciding: ["waiting_for_approval", "concluding", "incomplete"],
  waiting_for_approval: ["command_ready", "concluding", "incomplete"],
  command_ready: ["observing", "incomplete"],
  observing: ["concluding", "incomplete"],
  concluding: ["memory_decisions", "incomplete"],
  memory_decisions: ["memory_decisions", "completed", "incomplete"],
  completed: [],
  incomplete: [],
};

const requiredStepByStatus: Readonly<Partial<Record<InvestigationStatus, PendingStepKind>>> = {
  gathering: "begin_interpretation",
  interpreting: "interpret_mate",
  deciding: "make_decision",
  waiting_for_approval: "await_approval",
  command_ready: "prepare_command",
  observing: "collect_post_action_observation",
  concluding: "finalize_case_history",
  memory_decisions: "decide_memory",
};

function invalidInput(message: string): never {
  throw new InvestigationCheckpointError("invalid_input", message);
}

export function assertUuid(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    invalidInput(`${field} must be a UUID`);
  }
}

export function assertEffectId(value: unknown, field = "effectId"): asserts value is string {
  if (typeof value !== "string" || !effectIdPattern.test(value)) {
    invalidInput(`${field} must contain 1 to 200 safe characters`);
  }
}

export function assertBoundedReason(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || value.trim().length === 0 || value.length > 1000) {
    invalidInput(`${field} must contain 1 to 1000 characters`);
  }
}

function withCompletedEffect(
  existing: readonly string[],
  effectId: string | undefined,
): readonly string[] {
  if (effectId === undefined || existing.includes(effectId)) return Object.freeze([...existing]);
  assertEffectId(effectId, "completedEffectId");
  return Object.freeze([...existing, effectId]);
}

function assertCurrentState(record: InvestigationCheckpointRecord): void {
  if (!Number.isSafeInteger(record.version) || record.version < 1) {
    throw new InvestigationCheckpointError("persistence_conflict", "Checkpoint version is invalid");
  }
  if (record.status === "completed" || record.status === "incomplete") {
    if (record.pendingWork !== null || record.outcomeState !== record.status) {
      throw new InvestigationCheckpointError(
        "persistence_conflict",
        "Terminal Investigation and checkpoint state disagree",
      );
    }
    return;
  }
  if (record.pendingWork === null || record.pendingWork.expectedVersion !== record.version) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "Checkpoint must contain one pending step for its current version",
    );
  }
  if (requiredStepByStatus[record.status] !== record.pendingWork.kind) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "Investigation status and pending checkpoint step disagree",
    );
  }
  const expectedOutcome = record.status === "waiting_for_approval"
    ? "waiting_for_approval"
    : null;
  if (record.outcomeState !== expectedOutcome) {
    throw new InvestigationCheckpointError(
      "persistence_conflict",
      "Investigation status and durable outcome disagree",
    );
  }
}

function assertAllowedTransition(
  currentStatus: InvestigationStatus,
  nextStatus: InvestigationStatus,
): void {
  if (!allowedNextStatuses[currentStatus].includes(nextStatus)) {
    throw new InvestigationCheckpointError(
      "invalid_transition",
      `Cannot transition Investigation from ${currentStatus} to ${nextStatus}`,
    );
  }
}

function pendingWorkFor(
  nextStatus: InvestigationStatus,
  nextVersion: number,
  transition: InvestigationTransition,
): PendingCheckpointWork | null {
  if (nextStatus === "completed" || nextStatus === "incomplete") return null;

  if (transition.kind === "wait_for_approval") {
    assertEffectId(transition.effectId);
    return Object.freeze({
      kind: "await_approval",
      effectId: transition.effectId,
      expectedVersion: nextVersion,
    });
  }
  if (transition.kind !== "continue") {
    throw new InvestigationCheckpointError(
      "invalid_transition",
      "A non-terminal state requires exactly one pending checkpoint step",
    );
  }

  assertEffectId(transition.pendingStep.effectId);
  if (requiredStepByStatus[nextStatus] !== transition.pendingStep.kind) {
    throw new InvestigationCheckpointError(
      "invalid_transition",
      `${nextStatus} requires pending step ${String(requiredStepByStatus[nextStatus])}`,
    );
  }
  return Object.freeze({
    kind: transition.pendingStep.kind,
    effectId: transition.pendingStep.effectId,
    expectedVersion: nextVersion,
  });
}

export function planInvestigationTransition(
  current: InvestigationCheckpointRecord,
  expectedVersion: number,
  transition: InvestigationTransition,
  now: string,
): PlannedInvestigationTransition {
  assertCurrentState(current);
  if (!Number.isSafeInteger(expectedVersion) || expectedVersion < 1) {
    invalidInput("expectedVersion must be a positive safe integer");
  }
  if (current.version !== expectedVersion) {
    throw new InvestigationCheckpointError(
      "version_conflict",
      `Expected checkpoint version ${expectedVersion}, found ${current.version}`,
    );
  }
  if (Number.isNaN(new Date(now).valueOf())) invalidInput("transition time must be valid");

  let nextStatus: InvestigationStatus;
  if (transition.kind === "continue") nextStatus = transition.nextStatus;
  else if (transition.kind === "wait_for_approval") nextStatus = "waiting_for_approval";
  else if (transition.kind === "complete") nextStatus = "completed";
  else nextStatus = "incomplete";

  assertAllowedTransition(current.status, nextStatus);
  if (transition.kind === "complete") assertBoundedReason(transition.reason, "reason");
  if (transition.kind === "mark_incomplete") assertBoundedReason(transition.reason, "reason");

  const nextVersion = current.version + 1;
  const pendingWork = pendingWorkFor(nextStatus, nextVersion, transition);
  const completedEffectIds = withCompletedEffect(
    current.completedEffectIds,
    transition.completedEffectId,
  );
  const isTerminal = nextStatus === "completed" || nextStatus === "incomplete";
  const completion: CaseHistoryState["completion"] = isTerminal
    ? Object.freeze({
        kind: nextStatus === "completed" ? "completed" : "incomplete",
        reason: transition.kind === "complete" || transition.kind === "mark_incomplete"
          ? transition.reason.trim()
          : "Investigation reached a terminal state.",
        at: now,
        ...(nextStatus === "incomplete" && current.pendingWork !== null
          ? { failedStep: current.pendingWork.kind }
          : {}),
      })
    : undefined;
  const caseHistory: CaseHistoryState = Object.freeze({
    ...current.caseHistory,
    status: nextStatus === "completed"
      ? "completed"
      : nextStatus === "incomplete"
        ? "incomplete"
        : "open",
    updatedAt: now,
    ...(completion === undefined ? {} : { completion }),
  });

  const outcomeState: DurableInvestigationOutcome | null = nextStatus === "waiting_for_approval"
    ? "waiting_for_approval"
    : nextStatus === "completed"
      ? "completed"
      : nextStatus === "incomplete"
        ? "incomplete"
        : null;

  return Object.freeze({
    expectedVersion,
    nextVersion,
    status: nextStatus,
    pendingWork,
    completedEffectIds,
    outcomeState,
    caseHistory,
    endedAt: isTerminal ? now : null,
    updatedAt: now,
  });
}
