import type { DirectorChoice, MateTurnInput, StepKindRule, StepRules } from "@dead-reckoning/application";
import { BOUNDED_MOVEMENT_CAPABILITY, type BoundedMovementPolicy } from "@dead-reckoning/domain";
import type { ChannelMate, MovementCapabilityState, MovementProposalInputs, TenantRepositories } from "@dead-reckoning/postgres";

import { movementCapabilityView, movementPolicyFor, type MovementLoopView } from "./movement-capability.js";
import { memberStillPath } from "./skin-images.js";
import type { ReportedReturnStatus } from "./return-policy.js";

/** The Observation a Body takes after each movement sequence in a loop. */
export const LOOK_AGAIN = "local.telemetry.look-again";

export type MovementBlock = NonNullable<MateTurnInput["mate"]["movement"]>;

/**
 * What a Moving_Mate is told about its Body's movement: readiness and limits, where the Body is, and its open
 * loop with each finished sequence's measured result. Undefined when the Body has no bounded movement capability.
 */
export async function movementFor(repositories: TenantRepositories, environmentId: string, mate: ChannelMate): Promise<MovementBlock | undefined> {
  const body = mate.body;
  if (body === null || !body.capabilities.some((capability) => capability.name === BOUNDED_MOVEMENT_CAPABILITY && capability.kind === "physical_action")) {
    return undefined;
  }
  // Read the way a Mate's own proposal is: the board's reports are not the character agent's to read directly, so
  // reading the tables found nothing and every Mate was told "not ready" and "unknown" (fixed 2026-11-24).
  const inputs = await repositories.movementCapability.proposalInputs(environmentId, mate.id);
  const state = inputs === null ? null : stateFromInputs(inputs);
  const view = state === null ? null : movementCapabilityView(state);
  const loop = await repositories.deviceActions.openLoop(environmentId, body.providerId);
  const reported = await repositories.returnPolicy.mateReturnStatus(environmentId, mate.id);
  const bodyState = bodyStateOf(reported, loop !== null && loop.sequences.every((sequence) => sequence.finished));
  const policy = state === null ? null : movementPolicyFor(state.modelSlug);
  const steps = policy === null || view === null ? null : stepRules(policy, new Map(view.settings.map((setting) => [setting.name, setting.activeValue])));
  return {
    ...(steps === null ? {} : { steps }),
    limits: view === null ? [] : [
      view.readiness === "available" ? "Movement is ready." : `Movement is not ready (${view.readiness}).`,
      ...view.readinessFailures,
      ...view.settings.map((setting) => `${words(setting.name)}: up to ${setting.activeValue} ${setting.unit}`),
    ],
    bodyState,
    loop: loop === null ? null : {
      used: loop.used,
      budget: loop.budget,
      moves: loop.sequences.filter((sequence) => sequence.finished).map((sequence, index) => moveWords(index + 1, sequence.response)),
    },
  };
}

/**
 * A Body's movement state from what a Mate's own proposal reads (app.movement_proposal_inputs): readiness, the applied
 * settings and whether the validation for them passed. Null when the owner has not set movement up for the device.
 */
export function stateFromInputs(inputs: MovementProposalInputs): MovementCapabilityState | null {
  if (inputs.ownerRequestRevision === null) return null;
  const settings = inputs.activeSettings ?? {};
  const readiness = inputs.readiness === "available" || inputs.readiness === "unavailable" || inputs.readiness === "validation_required"
    ? inputs.readiness : null;
  return {
    providerId: inputs.providerId,
    modelSlug: inputs.modelSlug,
    config: {
      ownerRequestRevision: inputs.ownerRequestRevision, enabledRequested: inputs.enabledRequested,
      selectedSettings: {}, requestedSettings: settings,
      appliedRevision: inputs.appliedRevision ?? -1, enabledApplied: inputs.enabledApplied, activeSettings: inputs.activeSettings,
      registryRevision: inputs.registryRevision, driverRevision: inputs.driverRevision, validationKey: inputs.validationKey,
      validationResult: inputs.passedValidationKey !== null && inputs.passedValidationKey === inputs.validationKey ? "passed" : null,
      compatibleReturnCapabilityId: inputs.compatibleReturnCapabilityId,
      readiness: inputs.paused ? "unavailable" : readiness,
      reportedStatus: null, requestedAt: new Date(0).toISOString(), appliedAt: null, reportedAt: null,
    },
  };
}

/**
 * The exact steps a Body accepts: each enabled direction, the unit its policy declares, from its Safe Minimum up to the
 * owner's active setting (the largest of a kind's directions), the speed's range, and the steps one move may hold.
 * Null when a value the steps need is missing, so the Mate gets the plain response format instead.
 */
export function stepRules(policy: BoundedMovementPolicy, active: ReadonlyMap<string, number>): StepRules | null {
  const range = (name: string) => {
    const definition = policy.values[name];
    const value = active.get(name);
    return definition === undefined || value === undefined ? null : { unit: definition.unit, min: definition.safeMinimum, max: value };
  };
  const kind = (which: "straight" | "turn"): StepKindRule | null | undefined => {
    const directions = policy.enabledDirections[which];
    if (directions.length === 0) return undefined;
    const ranges = directions.map((direction) => range(policy.directionValues[which][direction] ?? ""));
    if (ranges.some((item) => item === null)) return null;
    const known = ranges as { unit: string; min: number; max: number }[];
    if (new Set(known.map((item) => item.unit)).size !== 1) return null;
    const max = Math.max(...known.map((item) => item.max));
    const differ = known.some((item) => item.max !== max);
    return {
      directions: [...directions], unit: known[0]!.unit, min: Math.min(...known.map((item) => item.min)), max,
      ...(differ ? { most: Object.fromEntries(directions.map((direction, index) => [direction, known[index]!.max])) } : {}),
    };
  };
  const straight = kind("straight");
  const turn = kind("turn");
  const speed = range("speed");
  const most = active.get("stepCount");
  if (straight === null || turn === null || speed === null || most === undefined || (straight === undefined && turn === undefined)) return null;
  return { ...(straight === undefined ? {} : { straight }), ...(turn === undefined ? {} : { turn }), speed, most };
}

/**
 * Where a Body is, from the board's last report.
 * Shortcut: "waiting away" is read from the board's last report plus an open loop with nothing running;
 * Safe Return Home's own waiting state is not reported to the cloud yet. Upgrade when it is.
 */
export function bodyStateOf(reported: Readonly<Record<string, unknown>> | null, idle: boolean): MovementBlock["bodyState"] {
  const phase = (reported as ReportedReturnStatus | null)?.movement?.phase;
  if (phase === undefined) return reported === null ? "unknown" : "home";
  if (phase === "return_in_progress") return "returning";
  if (phase === "returned") return "home";
  // Alerted: the way home failed, so it is somewhere it could not get back from (changed: it was told "home").
  if (phase === "alerted") return "stuck";
  return idle ? "waiting_away" : "unknown";
}

const ENDINGS: Readonly<Record<string, string>> = {
  ended_by_mate: "its Mate ended the loop",
  budget: "it used all its moves",
  stopped: "a member stopped it",
  look_failed: "the look after a move failed",
  not_completed: "a move did not finish every step",
  idle_timeout: "it waited too long for the next move, so it went home",
  stale: "the next move was out of date, so it did not run",
  returned: "Safe Return Home took its Body home",
};

/** A Body's open loop, or else its latest ended one, for the World page; null when it has never had one. */
export async function loopFor(repositories: TenantRepositories, environmentId: string, providerId: string): Promise<MovementLoopView | null> {
  const loop = await repositories.deviceActions.latestLoop(environmentId, providerId);
  if (loop === null) return null;
  const returned = await repositories.returnPolicy.state(environmentId, providerId);
  const open = loop.endedAt === null;
  return {
    mate: loop.mateName, open, used: loop.used, budget: loop.budget,
    bodyState: bodyStateOf(returned?.reportedStatus ?? null, open),
    endedBecause: loop.endReason === null ? null : ENDINGS[loop.endReason] ?? loop.endReason,
    endedAt: loop.endedAt,
    latestLook: loop.lastLook === null ? null : {
      summary: loop.lastLook.summary, at: loop.lastLook.at,
      pictureUrl: loop.lastLook.mediaId === null ? null : memberStillPath(environmentId)(loop.lastLook.mediaId),
    },
  };
}

/** "forwardDistance" → "forward distance". */
function words(name: string): string {
  return name.replace(/([a-z])([A-Z])/gu, "$1 $2").toLowerCase();
}

/** One finished sequence, from what the board measured and reported; facts only. */
export function moveWords(position: number, response: Readonly<Record<string, unknown>> | null): string {
  const result = (response?.sequenceExecutionResult ?? {}) as { terminalReason?: unknown; stepMeasurements?: unknown };
  const steps = Array.isArray(result.stepMeasurements) ? result.stepMeasurements as { linearDistance?: Quantity; turn?: Quantity }[] : [];
  const distance = total(steps.map((step) => step.linearDistance));
  const turn = total(steps.map((step) => step.turn));
  const ended = result.terminalReason === "complete" ? "finished every step" : `ended early (${String(result.terminalReason ?? "unknown")})`;
  const measured = steps.length === 0 ? "nothing measured" : `measured ${distance} and ${turn}`;
  return `Move ${position}: ${ended}; ${measured}.`;
}

type Quantity = Readonly<{ value?: unknown; unit?: unknown }>;

function total(quantities: readonly (Quantity | undefined)[]): string {
  const given = quantities.filter((quantity): quantity is Quantity => quantity !== undefined && typeof quantity.value === "number");
  const sum = Math.round(given.reduce((all, quantity) => all + (quantity.value as number), 0) * 10) / 10;
  const unit = typeof given[0]?.unit === "string" ? given[0].unit : "";
  return `${sum} ${unit}`.trim();
}

/** What a Mate was given, by id, in a few words, so a move's grounds stay readable in its record. */
export function groundLabels(
  lines: readonly Readonly<{ id: string; speaker: string; text: string }>[],
  sensed: Readonly<{ id: string; summary: string }> | null,
): Map<string, string> {
  const labels = new Map<string, string>();
  for (const line of lines) labels.set(line.id, `${line.speaker}: ${line.text}`.slice(0, 120));
  if (sensed !== null) labels.set(sensed.id, `what its own device sensed: ${sensed.summary}`.slice(0, 120));
  return labels;
}

/**
 * The Director's move or look ask, in plain words for the Mate it wakes: what is asked, the question,
 * and what prompted it. The Mate decides; it may decline.
 */
export function askPointer(choice: DirectorChoice, labels: ReadonlyMap<string, string>): string | null {
  if (choice.ask == null) return null;
  const because = choice.ask.grounds.flatMap((id) => (labels.has(id) ? [labels.get(id)!] : [])).join("; ");
  return `${choice.ask.kind === "move" ? "Asked to move" : "Asked to look"}: ${choice.ask.question}${because === "" ? "" : ` (because: ${because})`}`.slice(0, 600);
}

/**
 * Whether a member's message asks a Mate to stop moving: only plain words for stopping or coming home. Anything
 * subtler ("that's enough of the kitchen", "go back to the hall") is the Mate's to read in its turn.
 * Shortcut: a keyword match. A turn that quotes "stop" without meaning it ends the loop too;
 * upgrade to the Director or the Mate reading the intent when that proves a problem.
 */
export function asksToStop(text: string): boolean {
  return /\b(stop|halt|freeze|come back|come home|go home|return home)\b/iu.test(text);
}
