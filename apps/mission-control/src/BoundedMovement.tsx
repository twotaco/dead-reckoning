import { useEffect, useState } from "react";

import { ChannelPicture, formatWhen } from "./Platform.js";
import { LimitFields, type LimitView } from "./LimitFields.js";
import { ReturnSafetyPanel, type ReturnPolicyView } from "./ReturnSafety.js";
import { apiRequest } from "./session.js";

/** What the API shows about one Body's bounded movement. The board is the authority; this is what it said. */
export type MovementCapabilityView = Readonly<{
  providerId: string;
  supported: boolean;
  registryRevision: string | null;
  enabled: boolean;
  pending: boolean;
  exposedToMate: boolean;
  readiness: "available" | "unavailable" | "validation_required" | "not_reported";
  readinessFailures: readonly string[];
  driverRevision: string | null;
  validationKey: string | null;
  validationResult: "passed" | "failed" | null;
  settings: readonly Readonly<{
    name: string;
    unit: string;
    safeMinimum: number;
    modelDefault: number;
    modelCeiling: number;
    activeValue: number;
    source: "owner" | "default";
    ownerAdjustable: boolean;
    pendingValue: number | null;
  }>[];
  execution: unknown;
  requestedAt: string | null;
  appliedAt: string | null;
  reportedAt: string | null;
  /** The Body's open movement loop, or the latest one that ended. */
  loop?: MovementLoopView | null;
}>;

/** A movement loop as the API shows it. */
export type MovementLoopView = Readonly<{
  mate: string;
  open: boolean;
  used: number;
  budget: number;
  bodyState: "home" | "waiting_away" | "returning" | "stuck" | "unknown";
  endedBecause: string | null;
  endedAt: string | null;
  latestLook: Readonly<{ summary: string; at: string; pictureUrl: string | null }> | null;
}>;

const BODY_STATES: Readonly<Record<MovementLoopView["bodyState"], string>> = {
  home: "at Home", waiting_away: "waiting away from Home for the next move", returning: "on its way Home", stuck: "stuck away from Home: its way home failed", unknown: "somewhere the board has not said",
};

/** The Movement_Loop section: who is searching, how many moves are used and left, the latest look, and why it ended. */
export function MovementLoopLines({ loop, now }: Readonly<{ loop: MovementLoopView; now?: Date }>) {
  const left = Math.max(0, loop.budget - loop.used);
  return (
    <>
      <li>
        {loop.open
          ? `${loop.mate} is searching: ${loop.used} of ${loop.budget} moves used, ${left} left. Its Body is ${BODY_STATES[loop.bodyState]}.`
          : `${loop.mate}'s last search made ${loop.used} of ${loop.budget} moves and ended because ${loop.endedBecause ?? "it ended"}${loop.endedAt === null ? "" : ` (${formatWhen(loop.endedAt, now)})`}.`}
      </li>
      {loop.latestLook !== null && (
        <li>
          Latest look, {formatWhen(loop.latestLook.at, now)}: {loop.latestLook.summary}
          {loop.latestLook.pictureUrl !== null && <ChannelPicture url={loop.latestLook.pictureUrl} speaker={loop.mate} />}
        </li>
      )}
    </>
  );
}

type Execution = Readonly<{
  /** When the board last updated this movement; null from boards that don't say. */
  at: string | null;
  actionId: string | null;
  state: string | null;
  activeStep: number | null;
  stopState: string | null;
  terminalReason: string | null;
  returnState: string | null;
}>;

function execution(value: unknown): Execution | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const text = (key: string) => (typeof record[key] === "string" ? record[key] as string : null);
  return {
    at: text("at"), actionId: text("actionId"), state: text("state"), stopState: text("stopState"),
    terminalReason: text("terminalReason"), returnState: text("returnState"),
    activeStep: typeof record.activeStep === "number" ? record.activeStep : null,
  };
}

const STATES: Readonly<Record<string, string>> = {
  starting: "starting", verifying: "checking the approved command", admitted: "admitted",
  step_ready: "about to move", moving: "moving", stopping: "stopping", saving_completion: "saving the step",
  refused: "refused by a sensor check", ending: "handing over to Safe Return Home", ended: "ended",
  end_failed: "ended, but the hand-over wasn't saved", not_started: "not started",
};

const ENDINGS: Readonly<Record<string, string>> = {
  complete: "every step was stopped, measured and saved",
  guard_stop: "a sensor check stopped it",
  hard_limit: "it reached its time limit",
  failure: "it stopped after a failure",
};

const RETURN_STATES: Readonly<Record<string, string>> = {
  return_in_progress: "Safe Return Home is taking it home; that isn't confirmed yet",
  returned: "its board confirmed it's on the dock",
  alerted: "Safe Return Home raised a missed-return alert",
  admitted: "not yet moving", moving: "still out",
};

/** One line per fact, dated when the board says when; it never claims the Body got anywhere unless its board confirmed Home. */
export function executionLines(raw: unknown, now: Date = new Date()): readonly string[] {
  const run = execution(raw);
  if (run === null) return [];
  const when = run.at === null ? "" : ` (${formatWhen(run.at, now)})`;
  const lines = [`Last movement${when}: ${STATES[run.state ?? ""] ?? run.state ?? "unknown"}${run.activeStep !== null ? `, at step ${run.activeStep}` : ""}.`];
  if (run.stopState !== null) lines.push(`Stop: ${run.stopState === "stopped" ? "the wheels were stopped" : run.stopState === "failed" ? "the stop command failed" : run.stopState}.`);
  if (run.terminalReason !== null) lines.push(`It ended because ${ENDINGS[run.terminalReason] ?? run.terminalReason}.`);
  if (run.returnState !== null) lines.push(`Return: ${RETURN_STATES[run.returnState] ?? run.returnState}.`);
  return lines;
}

function readinessLine(view: MovementCapabilityView): string {
  switch (view.readiness) {
    case "available":
      return view.exposedToMate ? "Ready: its Mate can propose short moves for you to approve." : "Ready on its board.";
    case "validation_required":
      return "Needs a supervised movement check on this device before its Mate can use it.";
    case "unavailable":
      return "Not available.";
    case "not_reported":
      return "Its board hasn't reported bounded movement yet.";
  }
}

/** The bounded limits as the shared form shows them. */
export function movementLimits(view: MovementCapabilityView): readonly LimitView[] {
  return view.settings.map((setting) => ({
    name: setting.name, unit: setting.unit, safeMinimum: setting.safeMinimum, modelDefault: setting.modelDefault,
    modelCeiling: setting.modelCeiling, inForce: setting.activeValue, yours: setting.pendingValue, adjustable: setting.ownerAdjustable,
  }));
}

/** The status part of Bounded movement: the owner's choice, the board's readiness, and the last movement. */
export function BoundedStatusBody({ view, now = new Date() }: Readonly<{ view: MovementCapabilityView; now?: Date }>) {
  if (!view.supported) return null;
  const lines = executionLines(view.execution, now);
  return (
    <>
      <h5>Bounded movement</h5>
      <ul className="return-status">
        <li>{view.enabled ? "Turned on" : "Turned off"}{view.pending ? ", waiting for its board to apply your latest choice" : ""}.</li>
        <li>{readinessLine(view)}</li>
        {view.readinessFailures.length > 0 && <li>Why: {view.readinessFailures.join("; ")}.</li>}
        <li>
          Movement check on this device: {view.validationResult === "passed" ? "passed" : view.validationResult === "failed" ? "failed" : "not yet"}.
        </li>
        {lines.map((line) => <li key={line}>{line}</li>)}
        {view.loop != null && <MovementLoopLines loop={view.loop} {...(now ? { now } : {})} />}
        {view.reportedAt !== null && <li className="muted">{`Reported ${formatWhen(view.reportedAt, now)}.`}</li>}
      </ul>
    </>
  );
}

/** The permission to propose short moves. It is the owner's, not a limit, so it sits beside the movement it governs. */
export function BoundedPermission({ view, owner, saving = false, onToggle }: Readonly<{
  view: MovementCapabilityView;
  owner: boolean;
  saving?: boolean;
  onToggle?: (enabled: boolean) => void;
}>) {
  if (!view.supported || !owner) return null;
  return (
    <label className="bounded-switch">
      <input type="checkbox" checked={view.enabled} disabled={saving} onChange={() => onToggle?.(!view.enabled)} />
      {" "}Let its Mate propose short moves (each one still needs your approval or the World&apos;s Auto mode)
    </label>
  );
}

/** The limits part of Bounded movement: one field for each limit. */
export function BoundedLimits({ alias, view, owner, onSave, saving = false, error, alwaysOpen = false }: Readonly<{
  alwaysOpen?: boolean;
  alias: string;
  view: MovementCapabilityView;
  owner: boolean;
  onSave?: (values: Readonly<Record<string, number>>) => void;
  saving?: boolean;
  error?: string | undefined;
}>) {
  if (!view.supported) return null;
  return (
    <LimitFields key={view.requestedAt ?? "none"} alias={alias} heading="Bounded movement" limits={movementLimits(view)} owner={owner}
      saving={saving} error={error} saveLabel="Save movement settings" alwaysOpen={alwaysOpen} {...(onSave ? { onSave } : {})} />
  );
}

/** The whole Bounded movement section: status, the owner's permission, then the limits. */
export function BoundedMovementPanel({ alias, view, owner, onSave, onToggle, saving = false, error, now = new Date() }: Readonly<{
  alias: string;
  view: MovementCapabilityView;
  owner: boolean;
  onSave?: (values: Readonly<Record<string, number>>) => void;
  onToggle?: (enabled: boolean) => void;
  saving?: boolean;
  error?: string | undefined;
  now?: Date;
}>) {
  if (!view.supported) return null;
  return (
    <section className="return-safety bounded-movement" aria-label={`Bounded movement for ${alias}`}>
      <BoundedStatusBody view={view} now={now} />
      <BoundedPermission view={view} owner={owner} saving={saving} {...(onToggle ? { onToggle } : {})} />
      <BoundedLimits alias={alias} view={view} owner={owner} saving={saving} error={error} {...(onSave ? { onSave } : {})} />
    </section>
  );
}

/** The limits the owner has chosen, as the request carries them: only those that differ from the model's default. */
function chosenValues(view: MovementCapabilityView): Record<string, number> {
  const values: Record<string, number> = {};
  for (const setting of view.settings.filter((item) => item.ownerAdjustable)) {
    const value = setting.pendingValue ?? setting.activeValue;
    if (value !== setting.modelDefault) values[setting.name] = value;
  }
  return values;
}

/** Loads a Body's bounded movement and saves the owner's choices; the view is null for a device without it. */
export function useBoundedMovement(worldId: string, deviceId: string): Readonly<{
  view: MovementCapabilityView | null;
  /** Saves the limits, keeping the permission as it is. */
  saveLimits: (values: Readonly<Record<string, number>>) => void;
  /** Saves the permission, keeping the limits as they are. */
  toggle: (enabled: boolean) => void;
  saving: boolean;
  error: string | undefined;
}> {
  const [view, setView] = useState<MovementCapabilityView | null>(null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const path = `/api/worlds/${worldId}/devices/${deviceId}/movement-capability`;
  useEffect(() => {
    let active = true;
    apiRequest<{ movementCapability: MovementCapabilityView }>(path).then(
      (result) => { if (active) setView(result.movementCapability); },
      () => { if (active) setView(null); },
    );
    return () => { active = false; };
  }, [path]);
  const save = async (enabled: boolean, values: Readonly<Record<string, number>>) => {
    if (view === null) return;
    setSaving(true);
    setError(undefined);
    try {
      const settings = Object.fromEntries(view.settings
        .filter((setting) => setting.name in values)
        .map((setting) => [setting.name, { value: values[setting.name], unit: setting.unit }]));
      const result = await apiRequest<{ movementCapability: MovementCapabilityView }>(path, {
        method: "PATCH",
        body: { requestId: crypto.randomUUID(), enabled, settings },
      });
      setView(result.movementCapability);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Those settings weren't saved.");
    } finally {
      setSaving(false);
    }
  };
  return {
    view,
    saveLimits: (values) => { if (view !== null) void save(view.enabled, values); },
    toggle: (enabled) => { if (view !== null) void save(enabled, chosenValues(view)); },
    saving, error,
  };
}

/** Both status parts and both limit parts in one place, from views already loaded. */
export function DeviceSafetyPanels({ alias, returnView, movementView, owner, now }: Readonly<{
  alias: string;
  returnView: ReturnPolicyView | null;
  movementView: MovementCapabilityView | null;
  owner: boolean;
  now?: Date;
}>) {
  return (
    <>
      {returnView !== null && <ReturnSafetyPanel alias={alias} view={returnView} owner={owner} {...(now ? { now } : {})} />}
      {movementView !== null && <BoundedMovementPanel alias={alias} view={movementView} owner={owner} {...(now ? { now } : {})} />}
    </>
  );
}
