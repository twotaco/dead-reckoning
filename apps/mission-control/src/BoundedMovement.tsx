import { useEffect, useState, type FormEvent } from "react";

import { ChannelPicture, formatWhen } from "./Platform.js";
import { ReturnSafety, ReturnSafetyPanel, settingLabel, type ReturnPolicyView } from "./ReturnSafety.js";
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
  bodyState: "home" | "waiting_away" | "returning" | "unknown";
  endedBecause: string | null;
  endedAt: string | null;
  latestLook: Readonly<{ summary: string; at: string; pictureUrl: string | null }> | null;
}>;

const BODY_STATES: Readonly<Record<MovementLoopView["bodyState"], string>> = {
  home: "at Home", waiting_away: "waiting away from Home for the next move", returning: "on its way Home", unknown: "somewhere the board has not said",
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
    actionId: text("actionId"), state: text("state"), stopState: text("stopState"),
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

/** One line per fact; it never claims the Body got anywhere unless its board confirmed Home. */
export function executionLines(raw: unknown): readonly string[] {
  const run = execution(raw);
  if (run === null) return [];
  const lines = [`Last movement: ${STATES[run.state ?? ""] ?? run.state ?? "unknown"}${run.activeStep !== null ? `, at step ${run.activeStep}` : ""}.`];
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

/** The Bounded movement section: the owner's switch and limits, the board's readiness, and the last movement. */
export function BoundedMovementPanel({ alias, view, owner, onSave, saving = false, error, now = new Date() }: Readonly<{
  alias: string;
  view: MovementCapabilityView;
  owner: boolean;
  onSave?: (enabled: boolean, values: Readonly<Record<string, number>>) => void;
  saving?: boolean;
  error?: string | undefined;
  now?: Date;
}>) {
  const adjustable = view.settings.filter((setting) => setting.ownerAdjustable);
  const [enabled, setEnabled] = useState(view.enabled);
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(adjustable.map((setting) => [
    setting.name, String(setting.pendingValue ?? setting.activeValue),
  ])));
  if (!view.supported) return null;
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const values: Record<string, number> = {};
    for (const setting of adjustable) {
      const value = Number(draft[setting.name]);
      if (Number.isFinite(value) && value !== setting.modelDefault) values[setting.name] = value;
    }
    onSave?.(enabled, values);
  };
  const lines = executionLines(view.execution);
  return (
    <section className="return-safety bounded-movement" aria-label={`Bounded movement for ${alias}`}>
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
      <form onSubmit={submit} className="return-settings" aria-label={`Bounded movement settings for ${alias}`}>
        {owner && (
          <label className="bounded-switch">
            <input type="checkbox" checked={enabled} disabled={saving} onChange={(event) => setEnabled(event.target.checked)} />
            {" "}Let its Mate propose short moves (each one still needs your approval or the World&apos;s Auto mode)
          </label>
        )}
        <table>
          <thead>
            <tr><th scope="col">Limit</th><th scope="col">Allowed</th><th scope="col">In force</th>{owner && <th scope="col">Yours</th>}</tr>
          </thead>
          <tbody>
            {view.settings.map((setting) => {
              const label = settingLabel(setting.name);
              return (
                <tr key={setting.name}>
                  <th scope="row">{label}</th>
                  <td>{setting.safeMinimum} to {setting.modelCeiling} {setting.unit} (default {setting.modelDefault})</td>
                  <td>
                    {`${setting.activeValue} ${setting.unit}${setting.source === "default" ? " (default)" : " (yours)"}`}
                    {setting.pendingValue !== null && <span className="muted"> · waiting for the board: {setting.pendingValue} {setting.unit}</span>}
                  </td>
                  {owner && (
                    <td>
                      {setting.ownerAdjustable ? (
                        <label>
                          <span className="visually-hidden">{label} in {setting.unit}</span>
                          <input type="number" min={setting.safeMinimum} max={setting.modelCeiling} step="any" required
                            value={draft[setting.name] ?? ""} disabled={saving}
                            onChange={(event) => setDraft({ ...draft, [setting.name]: event.target.value })} />
                          {" "}{setting.unit}
                        </label>
                      ) : "fixed"}
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
        {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        {owner && <button type="submit" className="small-button" disabled={saving}>Save movement settings</button>}
      </form>
    </section>
  );
}

/** Loads a Body's bounded movement and saves the owner's choices; shows nothing for a device without it. */
export function BoundedMovement({ worldId, deviceId, alias, owner }: Readonly<{
  worldId: string;
  deviceId: string;
  alias: string;
  owner: boolean;
}>) {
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
  if (view === null) return null;
  const save = async (enabled: boolean, values: Readonly<Record<string, number>>) => {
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
  return <BoundedMovementPanel key={view.requestedAt ?? "none"} alias={alias} view={view} owner={owner}
    onSave={(enabled, values) => { void save(enabled, values); }} saving={saving} error={error} />;
}

/**
 * A device card's safety sections, in reading order: Safe Return Home (its missed-return
 * alert comes first), then bounded movement's controls. Bounded movement only reads the
 * sibling's alert; it never creates or changes one.
 */
export function DeviceSafety({ worldId, deviceId, alias, owner }: Readonly<{
  worldId: string;
  deviceId: string;
  alias: string;
  owner: boolean;
}>) {
  return (
    <>
      <ReturnSafety worldId={worldId} deviceId={deviceId} alias={alias} owner={owner} />
      <BoundedMovement worldId={worldId} deviceId={deviceId} alias={alias} owner={owner} />
    </>
  );
}

/** The same order as DeviceSafety, from views already loaded. */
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
