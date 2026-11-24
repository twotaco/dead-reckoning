import { useState, type FormEvent } from "react";


/** One safety limit as the form shows it, whichever panel it comes from. */
export type LimitView = Readonly<{
  name: string;
  unit: string;
  safeMinimum: number;
  modelDefault: number;
  modelCeiling: number;
  /** What the device applies now, or null before it reported. */
  inForce: number | null;
  /** What the owner asked for and the device has not taken yet, or has taken: null when nothing was asked. */
  yours: number | null;
  /** False for a limit the owner cannot change. */
  adjustable: boolean;
}>;

/** Names that read wrong as plain words: they are per move, not per search (a World's moves are another setting). */
const PLAIN_NAMES: Readonly<Record<string, string>> = {
  stepCount: "Steps per move",
  aggregateDistance: "Distance per move",
  plannedMovementTime: "Time per move",
};

/** "idleTimeout" → "Idle timeout": registry names read as plain words, whatever the device. */
export function settingLabel(name: string): string {
  if (PLAIN_NAMES[name] !== undefined) return PLAIN_NAMES[name]!;
  const words = name.replace(/([a-z0-9])([A-Z])/gu, "$1 $2").toLowerCase();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

const isChanged = (limit: LimitView) =>
  (limit.yours !== null && limit.yours !== limit.modelDefault) || (limit.inForce !== null && limit.inForce !== limit.modelDefault);

/**
 * The safety limits as one labelled field each, with the unit beside it and the range and default under it.
 * While the owner has changed none, it says "Using safe defaults" and shows no field until Change limits is pressed.
 * A limit the device has not yet taken says so under its field.
 */
export function LimitFields({ alias, heading, limits, owner, saving = false, error, note, saveLabel, onSave, alwaysOpen = false }: Readonly<{
  alias: string;
  heading: string;
  limits: readonly LimitView[];
  owner: boolean;
  saving?: boolean;
  error?: string | undefined;
  note?: string | undefined;
  saveLabel: string;
  onSave?: (values: Readonly<Record<string, number>>) => void;
  /** The page says "Using safe defaults" once for all its limits, so this shows its fields without saying it again. */
  alwaysOpen?: boolean;
}>) {
  const [pressed, setPressed] = useState(false);
  const open = pressed || alwaysOpen;
  const [draft, setDraft] = useState<Record<string, string>>(() => Object.fromEntries(limits.map((limit) => [
    limit.name, String(limit.yours ?? limit.inForce ?? limit.modelDefault),
  ])));
  const changed = limits.filter(isChanged);
  const submit = (event: FormEvent) => {
    event.preventDefault();
    const values: Record<string, number> = {};
    for (const limit of limits.filter((item) => item.adjustable)) {
      const value = Number(draft[limit.name]);
      if (Number.isFinite(value) && value !== limit.modelDefault) values[limit.name] = value;
    }
    onSave?.(values);
  };
  const value = (limit: LimitView) => limit.yours ?? limit.inForce ?? limit.modelDefault;
  return (
    <div className="device-limits">
      <h5>{heading}</h5>
      {changed.length === 0 ? (alwaysOpen ? null : <p>Using safe defaults</p>) : (
        <ul className="changed-limits" aria-label={`Limits changed on ${alias}`}>
          {changed.map((limit) => <li key={limit.name}>{settingLabel(limit.name)}: {value(limit)} {limit.unit}</li>)}
        </ul>
      )}
      {note !== undefined && <p className="muted">{note}</p>}
      {owner && changed.length === 0 && !open && (
        <button type="button" className="small-button" onClick={() => setPressed(true)}>Change limits</button>
      )}
      {(changed.length > 0 || open) && (
        <form onSubmit={submit} className="return-settings" aria-label={`${heading} settings for ${alias}`}>
          {limits.map((limit) => {
            const label = settingLabel(limit.name);
            const waiting = limit.yours !== null && limit.inForce !== null && limit.yours !== limit.inForce;
            const hint = `${limit.safeMinimum} to ${limit.modelCeiling} ${limit.unit} (default ${limit.modelDefault})`;
            return (
              <div className="limit-field" key={limit.name}>
                {owner && limit.adjustable ? (
                  <label>
                    <span>{label}</span>{" "}
                    <input type="number" min={limit.safeMinimum} max={limit.modelCeiling} step="any" required
                      aria-label={`${label} in ${limit.unit}`} value={draft[limit.name] ?? ""} disabled={saving}
                      onChange={(event) => setDraft({ ...draft, [limit.name]: event.target.value })} />
                    {" "}{limit.unit}
                  </label>
                ) : (
                  <p><strong>{label}</strong>: {value(limit)} {limit.unit}{owner ? " (fixed)" : ""}</p>
                )}
                <small className="muted">{hint}</small>
                {waiting && <small className="muted"> Waiting for the device: {limit.inForce} now</small>}
              </div>
            );
          })}
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
          {owner && <button type="submit" className="small-button" disabled={saving}>{saveLabel}</button>}
        </form>
      )}
      {error !== undefined && changed.length === 0 && !open && <p className="form-error" role="alert">{error}</p>}
    </div>
  );
}
