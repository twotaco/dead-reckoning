import { useEffect, useState, type FormEvent } from "react";

import { formatWhen } from "./Platform.js";
import { apiRequest } from "./session.js";

/** What the API shows an owner about one Body's Safe Return Home. The board is the authority; this is what it said. */
export type ReturnPolicyView = Readonly<{
  providerId: string;
  supported: boolean;
  pending: boolean;
  settings: readonly Readonly<{
    name: string;
    unit: string;
    safeMinimum: number;
    modelDefault: number;
    modelCeiling: number;
    activeValue: number | null;
    requestedValue: number | null;
    pendingValue: number | null;
  }>[];
  status: Readonly<{
    policyState: "ready" | "blocked";
    policyFailure: string | null;
    validation: Readonly<{ state: "passed" | "required" | "failed"; checkedAt: string | null; limitations: readonly string[] }>;
    movement: Readonly<{
      movementSessionId: string;
      phase: "admitted" | "moving" | "return_in_progress" | "returned" | "alerted";
      returnKind: "self_returning" | "route_based";
      returnReason: string | null;
      homeStatus: "unknown" | "away" | "confirmed";
      absoluteReturnDeadline: string | null;
    }> | null;
    alert: Readonly<{
      alertId: string;
      reason: string;
      absoluteReturnDeadline: string;
      homeStatus: string;
      localSignalStatus: string;
      cloudDeliveryStatus: "pending" | "acknowledged";
    }> | null;
    reportedAt: string;
  }> | null;
  requestedAt: string | null;
  reportedAt: string | null;
}>;

/** A deadline is a moment ahead, so it reads as a clock time, not "ago". */
export function clockTime(iso: string): string {
  return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit", second: "2-digit" });
}

/** "idleTimeout" → "Idle timeout": registry names read as plain words, whatever the device. */
export function settingLabel(name: string): string {
  const words = name.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const REASONS: Readonly<Record<string, string>> = {
  blocked_return_path: "its way home was blocked",
  return_deadline_reached: "it wasn't home by its deadline",
};

const RETURN_REASONS: Readonly<Record<string, string>> = {
  complete: "it finished",
  failure: "the movement failed",
  hard_limit: "it reached its time limit",
  idle_timeout: "it sat idle too long",
  battery: "its battery was low or unreadable",
  guard_stop: "a sensor stopped it",
  restart: "its board restarted",
  recalled: "it was sent home",
};

function phaseLine(movement: NonNullable<NonNullable<ReturnPolicyView["status"]>["movement"]>): string {
  const way = movement.returnKind === "route_based" ? "retracing its route" : "using its own way home";
  switch (movement.phase) {
    case "admitted":
    case "moving":
      return "Moving now, away from home.";
    case "return_in_progress": {
      const why = movement.returnReason ? ` because ${RETURN_REASONS[movement.returnReason] ?? movement.returnReason}` : "";
      const by = movement.absoluteReturnDeadline ? ` It must be home by ${clockTime(movement.absoluteReturnDeadline)}.` : "";
      return `Heading home, ${way}${why}.${by}`;
    }
    case "returned":
      return "Home: its board confirmed it's on the dock.";
    case "alerted":
      return "Missed its return.";
  }
}

export type ReturnAlertView = NonNullable<NonNullable<ReturnPolicyView["status"]>["alert"]>;

/** A missed-return alert: who missed it, why, the deadline, whether home is confirmed, and the alarm on the device. */
export function MissedReturnAlert({ alias, alert }: Readonly<{ alias: string; alert: ReturnAlertView }>) {
  return (
    <div className="return-alert" role="alert">
      <strong>Missed return: {alias}.</strong>{" "}
      {alias} didn&apos;t get home because {REASONS[alert.reason] ?? alert.reason}.{" "}
      Deadline: {clockTime(alert.absoluteReturnDeadline)}.{" "}
      Home: {alert.homeStatus === "unconfirmed" ? "not confirmed" : alert.homeStatus}.{" "}
      Alarm on the device: {alert.localSignalStatus}.{" "}
      Alert to Animates: {alert.cloudDeliveryStatus === "acknowledged" ? "delivered" : "still sending"}.
    </div>
  );
}

/** The Return safety section: a missed-return alert first, then status, then the owner's bounded settings. */
export function ReturnSafetyPanel({ alias, view, owner, onSave, saving = false, error, now = new Date() }: Readonly<{
  alias: string;
  view: ReturnPolicyView;
  owner: boolean;
  onSave?: (values: Readonly<Record<string, number>>) => void;
  saving?: boolean;
  error?: string | undefined;
  now?: Date;
}>) {
  const status = view.status;
  const alert = status?.alert ?? null;
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(view.settings.map((setting) => [
    setting.name, String(setting.pendingValue ?? setting.requestedValue ?? setting.activeValue ?? setting.modelDefault),
  ])));
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const values: Record<string, number> = {};
    for (const setting of view.settings) {
      const value = Number(draft[setting.name]);
      if (Number.isFinite(value) && value !== setting.modelDefault) values[setting.name] = value;
    }
    onSave?.(values);
  };
  if (!view.supported) return null;
  return (
    <section className="return-safety" aria-label={`Return safety for ${alias}`}>
      {alert !== null && <MissedReturnAlert alias={alias} alert={alert} />}
      <h5>Return safety</h5>
      {status === null ? (
        <p className="muted">Its board hasn&apos;t reported return safety yet. Until it does, it won&apos;t move on its own.</p>
      ) : (
        <ul className="return-status">
          <li>
            Return policy: {status.policyState === "ready" ? "ready" : `blocked${status.policyFailure ? ` (${status.policyFailure})` : ""}`}.
          </li>
          <li>
            Checked on this device: {status.validation.state === "passed"
              ? `passed${status.validation.checkedAt ? ` ${formatWhen(status.validation.checkedAt, now)}` : ""}`
              : status.validation.state === "failed" ? "failed" : "not yet; a supervised check is needed"}.
            {status.validation.limitations.length > 0 && ` ${status.validation.limitations.join(" ")}`}
          </li>
          <li>{status.movement === null ? "Not moving." : phaseLine(status.movement)}</li>
          <li className="muted">{`Reported ${formatWhen(status.reportedAt, now)}.`}</li>
        </ul>
      )}
      <form onSubmit={submit} className="return-settings" aria-label={`Return settings for ${alias}`}>
        <table>
          <thead>
            <tr><th scope="col">Setting</th><th scope="col">Allowed</th><th scope="col">In force</th><th scope="col">{owner ? "Yours" : "Chosen"}</th></tr>
          </thead>
          <tbody>
            {view.settings.map((setting) => {
              const label = settingLabel(setting.name);
              return (
                <tr key={setting.name}>
                  <th scope="row">{label}</th>
                  <td>{setting.safeMinimum} to {setting.modelCeiling} {setting.unit} (default {setting.modelDefault})</td>
                  <td>
                    {setting.activeValue === null ? "not reported" : `${setting.activeValue} ${setting.unit}`}
                    {setting.pendingValue !== null && <span className="muted"> · waiting for the board: {setting.pendingValue} {setting.unit}</span>}
                  </td>
                  <td>
                    {owner ? (
                      <label>
                        <span className="visually-hidden">{label} in {setting.unit}</span>
                        <input type="number" min={setting.safeMinimum} max={setting.modelCeiling} step="any" required
                          value={draft[setting.name] ?? ""} disabled={saving}
                          onChange={(event) => setDraft({ ...draft, [setting.name]: event.target.value })} />
                        {" "}{setting.unit}
                      </label>
                    ) : (
                      `${setting.requestedValue ?? setting.modelDefault} ${setting.unit}${setting.requestedValue === null ? " (default)" : ""}`
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        {view.pending && <p className="muted">Your latest choice is waiting for the board to apply it.</p>}
        {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        {owner && <button type="submit" className="small-button" disabled={saving}>Save return settings</button>}
      </form>
    </section>
  );
}

/** Loads a Body's return safety and saves the owner's settings; shows nothing for a device without a return policy. */
export function ReturnSafety({ worldId, deviceId, alias, owner }: Readonly<{
  worldId: string;
  deviceId: string;
  alias: string;
  owner: boolean;
}>) {
  const [view, setView] = useState<ReturnPolicyView | null>(null);
  const [error, setError] = useState<string>();
  const [saving, setSaving] = useState(false);
  const path = `/api/worlds/${worldId}/devices/${deviceId}/return-policy`;
  useEffect(() => {
    let active = true;
    apiRequest<{ returnPolicy: ReturnPolicyView }>(path).then(
      (result) => { if (active) setView(result.returnPolicy); },
      () => { if (active) setView(null); },
    );
    return () => { active = false; };
  }, [path]);
  if (view === null) return null;
  const save = async (values: Readonly<Record<string, number>>) => {
    setSaving(true);
    setError(undefined);
    try {
      const settings = Object.fromEntries(view.settings
        .filter((setting) => setting.name in values)
        .map((setting) => [setting.name, { value: values[setting.name], unit: setting.unit }]));
      const result = await apiRequest<{ returnPolicy: ReturnPolicyView }>(path, {
        method: "PATCH",
        body: { requestId: crypto.randomUUID(), settings },
      });
      setView(result.returnPolicy);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Those settings weren't saved.");
    } finally {
      setSaving(false);
    }
  };
  return <ReturnSafetyPanel key={view.requestedAt ?? "none"} alias={alias} view={view} owner={owner}
    onSave={(values) => { void save(values); }} saving={saving} error={error} />;
}

/** The missed-return alert for the top of a device card. It asks for the same return policy and draws only the alert. */
export function DeviceAlerts({ worldId, deviceId, alias, stamp }: Readonly<{
  worldId: string;
  deviceId: string;
  alias: string;
  /** Changes when the device reports again, so the alert is read again. */
  stamp?: string | null;
}>) {
  const [alert, setAlert] = useState<ReturnAlertView | null>(null);
  const path = `/api/worlds/${worldId}/devices/${deviceId}/return-policy`;
  useEffect(() => {
    let active = true;
    apiRequest<{ returnPolicy: ReturnPolicyView }>(path).then(
      (result) => { if (active) setAlert(result.returnPolicy.supported ? result.returnPolicy.status?.alert ?? null : null); },
      () => { if (active) setAlert(null); },
    );
    return () => { active = false; };
  }, [path, stamp]);
  return alert === null ? null : <MissedReturnAlert alias={alias} alert={alert} />;
}
