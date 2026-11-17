/**
 * Review Request policy ports and unavailable-control guards (task 5.4).
 *
 * Requirements: 6.1-6.9, 6.11, 6.13, 6.14
 *
 * A contract only. This story has no Review Request table and no setup tool.
 * It fixes what later stories must honor: a proposal is immutable, an approval
 * is bound to exactly what was shown, any change makes the approval stale with
 * no effect and no automatic replacement, and an Agent Client can never
 * decide, apply, approve or touch an excluded control.
 */

// ---------------------------------------------------------------------------
// Proposal and approval binding
// ---------------------------------------------------------------------------

export type ReviewRequestStatus = "awaiting_decision" | "superseded" | "approved" | "declined";

/** The immutable proposal as stored. Nothing here may change after submission. */
export type ReviewRequestRecord = Readonly<{
  id: string;
  connectionId: string;
  environmentId: string;
  originatingOperation: string;
  affectedTargets: readonly unknown[];
  currentValues: unknown;
  proposedValues: unknown;
  revision: number;
  digest: string;
  status: ReviewRequestStatus;
}>;

/** What the maker was shown, sent back with the decision. */
export type ApprovalBinding = Readonly<{
  reviewRequestId: string;
  connectionId: string;
  environmentId: string;
  originatingOperation: string;
  affectedTargets: readonly unknown[];
  currentValues: unknown;
  proposedValues: unknown;
  revision: number;
  digest: string;
}>;

/**
 * Stable JSON: object keys sorted, so equal values always serialize equally.
 * Only plain objects, arrays and JSON primitives are accepted. Date, Map, Set,
 * class instances, undefined, functions, symbols, bigints and non-finite
 * numbers throw instead of collapsing to `{}` or `null`, because two different
 * proposals must never share one digest.
 */
export function canonicalJson(value: unknown): string {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("canonicalJson accepts only finite numbers");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const prototype: unknown = Object.getPrototypeOf(value);
    if (prototype === Object.prototype || prototype === null) {
      const record = value as Record<string, unknown>;
      const keys = Object.keys(record).sort();
      return `{${keys.map((key) => `${JSON.stringify(key)}:${canonicalJson(record[key])}`).join(",")}}`;
    }
  }
  throw new TypeError("canonicalJson accepts only plain objects, arrays and JSON primitives");
}

export type ApprovalOutcome =
  | Readonly<{ effect: "apply" }>
  | Readonly<{ effect: "none"; reason: "not_found" | "not_awaiting_decision" | "stale_binding" }>;

/**
 * Decides whether an Interactive User's approval still matches the stored
 * request. Every bound field is compared; any difference means no effect. It
 * returns a decision only: no replacement request is ever created here.
 */
export function evaluateApproval(
  presented: ApprovalBinding,
  current: ReviewRequestRecord | null,
): ApprovalOutcome {
  const none = (reason: "not_found" | "not_awaiting_decision" | "stale_binding"): ApprovalOutcome =>
    Object.freeze({ effect: "none", reason });
  if (current === null || current.id !== presented.reviewRequestId) {
    return none("not_found");
  }
  if (current.status !== "awaiting_decision") {
    return none("not_awaiting_decision");
  }
  let same = false;
  try {
    same =
    current.connectionId === presented.connectionId
    && current.environmentId === presented.environmentId
    && current.originatingOperation === presented.originatingOperation
    && current.revision === presented.revision
    && current.digest === presented.digest
    && canonicalJson(current.affectedTargets) === canonicalJson(presented.affectedTargets)
    && canonicalJson(current.currentValues) === canonicalJson(presented.currentValues)
    && canonicalJson(current.proposedValues) === canonicalJson(presented.proposedValues);
  } catch {
    // A value that is not plain JSON can never match what was approved.
    same = false;
  }
  return same ? Object.freeze({ effect: "apply" }) : none("stale_binding");
}

/**
 * A changed proposal may replace an earlier one only when the same Agent
 * Operation, for the same connection and World, submits it afresh. Anything
 * else (a stale approval, another operation, another connection) yields null.
 */
export function planResubmission(
  previous: ReviewRequestRecord,
  submission: Readonly<{
    connectionId: string;
    environmentId: string;
    originatingOperation: string;
    viaOriginatingOperation: boolean;
  }>,
): Readonly<{ supersede: string }> | null {
  if (
    !submission.viaOriginatingOperation
    || previous.status !== "awaiting_decision"
    || submission.connectionId !== previous.connectionId
    || submission.environmentId !== previous.environmentId
    || submission.originatingOperation !== previous.originatingOperation
  ) {
    return null;
  }
  return Object.freeze({ supersede: previous.id });
}

/**
 * The port a later story implements. There is deliberately no method an Agent
 * Client could use to decide or apply, and none that creates a replacement
 * from a stale decision. Nothing in this story calls it.
 */
export interface AgentReviewRequestPort {
  submitFromOriginatingOperation(input: Readonly<{
    connectionId: string;
    operation: string;
    environmentId: string;
    affectedTargets: readonly unknown[];
    currentValues: unknown;
    proposedValues: unknown;
  }>): Promise<Readonly<{ reviewRequestId: string; revision: number; digest: string }>>;

  decideAsInteractiveUser(input: Readonly<{
    reviewRequestId: string;
    expectedRevision: number;
    expectedDigest: string;
    approve: boolean;
  }>): Promise<void>;
}

// ---------------------------------------------------------------------------
// Draft validators
// ---------------------------------------------------------------------------

export type DraftResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; reason: string }>;

const rejected = (reason: string): DraftResult<never> => Object.freeze({ ok: false, reason });

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function onlyKeys(record: Record<string, unknown>, allowed: readonly string[]): boolean {
  return Object.keys(record).every((key) => allowed.includes(key));
}

// eslint-disable-next-line no-control-regex
const controlCharacters = /[\u0000-\u001f\u007f-\u009f]/u;

export type NewMateDraft = Readonly<{
  name: string;
  identitySummary: string;
  traits: readonly string[];
  deviceId: string | null;
}>;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * A Mate onboarding draft is one new Mate with the fields the web app's add-Mate
 * form has: a name (1 to 40 characters), who they are (1 to 300), up to six
 * traits (1 to 30 each) and optionally the device they would be in. It has no
 * field that could name an existing Mate or touch continuity, Memories,
 * beliefs, goals or relationships, so unknown fields are refused.
 * shortcut: the limits repeat the web app's (validateNewMate in the postgres
 * package); change them in both places.
 */
export function validateMateOnboardingDraft(draft: unknown): DraftResult<NewMateDraft> {
  if (!isRecord(draft) || !onlyKeys(draft, ["name", "identitySummary", "traits", "deviceId"])) {
    return rejected("draft_shape");
  }
  const short = (value: unknown, max: number): string | null => {
    const text = typeof value === "string" ? value.trim() : "";
    return text.length >= 1 && text.length <= max && !controlCharacters.test(text) ? text : null;
  };
  const name = short(draft.name, 40);
  if (name === null) return rejected("mate_name");
  const identitySummary = short(draft.identitySummary, 300);
  if (identitySummary === null) return rejected("mate_identity_summary");
  const rawTraits: unknown = draft.traits === undefined ? [] : draft.traits;
  if (!Array.isArray(rawTraits) || rawTraits.length > 6) return rejected("mate_traits");
  const traits = rawTraits.map((trait) => short(trait, 30));
  if (traits.some((trait) => trait === null)) return rejected("mate_traits");
  if (draft.deviceId !== undefined && (typeof draft.deviceId !== "string" || !UUID.test(draft.deviceId))) {
    return rejected("mate_device");
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      name,
      identitySummary,
      traits: Object.freeze(traits as string[]),
      deviceId: typeof draft.deviceId === "string" ? draft.deviceId.toLowerCase() : null,
    }),
  });
}

export type DeviceCheckRequestDraft = Readonly<{ installedDeviceId: string; capabilityId: string }>;

function identifier(value: unknown): value is string {
  return typeof value === "string" && value.length >= 1 && value.length <= 100
    && !controlCharacters.test(value);
}

/**
 * A Device Check request names one Installed Device and one capability. It
 * has no field for approving or executing the check, and no list form.
 */
export function validateDeviceCheckRequest(request: unknown): DraftResult<DeviceCheckRequestDraft> {
  if (!isRecord(request) || !onlyKeys(request, ["installedDeviceId", "capabilityId"])) {
    return rejected("request_shape");
  }
  if (!identifier(request.installedDeviceId) || !identifier(request.capabilityId)) {
    return rejected("one_device_one_capability");
  }
  return Object.freeze({
    ok: true,
    value: Object.freeze({
      installedDeviceId: request.installedDeviceId,
      capabilityId: request.capabilityId,
    }),
  });
}

// ---------------------------------------------------------------------------
// Unavailable-control guards
// ---------------------------------------------------------------------------

/** Controls that stay in the Animates web application and never reach an Agent Client. */
export const AGENT_UNAVAILABLE_CONTROLS = Object.freeze([
  "apply_setup_change",
  "review_request_decision",
  "device_check_execution",
  "device_check_approval",
  "human_approval",
  "physical_action",
  "mate_personality",
  "mate_continuity",
  "memory",
  "channel",
  "scenario",
  "heartbeat",
  "autonomy_setting",
  "body_assignment",
] as const);

export type AgentUnavailableControl = (typeof AGENT_UNAVAILABLE_CONTROLS)[number];

export type ControlDenial = Readonly<{ allowed: false; code: "control_unavailable" }>;

const CONTROL_DENIAL: ControlDenial = Object.freeze({ allowed: false, code: "control_unavailable" });

/**
 * The guard in front of every control an Agent Client must not have. Nothing
 * is allowed in this story, and an unknown control name is denied the same
 * way. The effect is accepted only so callers cannot forget it must not run:
 * it is never invoked.
 */
export function guardAgentControl(control: unknown, effect?: () => unknown): ControlDenial {
  void control;
  void effect;
  return CONTROL_DENIAL;
}
