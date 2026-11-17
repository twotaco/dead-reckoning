import type { DirectorChoice, MateTurnInput } from "@dead-reckoning/application";
import { BOUNDED_MOVEMENT_CAPABILITY } from "@dead-reckoning/domain";
import type { ChannelMate, TenantRepositories } from "@dead-reckoning/postgres";

import { movementCapabilityView } from "./movement-capability.js";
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
  const state = await repositories.movementCapability.state(environmentId, body.providerId);
  const view = state === null ? null : movementCapabilityView(state);
  const loop = await repositories.deviceActions.openLoop(environmentId, body.providerId);
  const returned = await repositories.returnPolicy.state(environmentId, body.providerId);
  const phase = ((returned?.reportedStatus ?? null) as ReportedReturnStatus | null)?.movement?.phase;
  // Shortcut: "waiting away" is read from the board's last report plus an open loop with nothing running;
  // Safe Return Home's own waiting state is not reported to the cloud yet. Upgrade when it is.
  const idle = loop !== null && loop.sequences.every((sequence) => sequence.finished);
  const bodyState: MovementBlock["bodyState"] = phase === undefined ? (returned?.reportedStatus ? "home" : "unknown")
    : phase === "return_in_progress" ? "returning"
    : phase === "returned" || phase === "alerted" ? "home"
    : idle ? "waiting_away" : "unknown";
  return {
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
 * Whether a member's message asks a Mate to stop moving.
 * Shortcut: a keyword match. A turn that quotes "stop" without meaning it ends the loop too;
 * upgrade to the Director or the Mate reading the intent when that proves a problem.
 */
export function asksToStop(text: string): boolean {
  return /\b(stop|halt|freeze|abort|cancel|enough|come back|come home|go home|go back|return home)\b/iu.test(text);
}
