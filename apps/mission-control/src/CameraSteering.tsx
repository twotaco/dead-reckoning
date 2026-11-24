/**
 * Steer gateway cameras: where a camera that turns may look. The owner saves named views from its stills (or keeps
 * the ones read from its own presets), renames and removes them, and sets the range a free look may point in.
 * Every member sees them; only the owner changes them.
 */
import { useState } from "react";

import { Fold } from "./DevicePage.js";
import { formatWhen, type SteeringView, type WorldView } from "./Platform.js";
import { useStill } from "./skin.js";

type Device = WorldView["smallWorld"]["devices"][number];
type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

/** A position in the camera's own numbers, short. */
export function positionWords(position: Readonly<{ pan: number; tilt: number }>): string {
  return `pan ${position.pan.toFixed(2)}, tilt ${position.tilt.toFixed(2)}`;
}

/** The plain words for the camera's generic numbers. */
export const GENERIC_WORDS = "-1 is one end of its turn and 1 the other; 0 is the middle.";

/** A still as a small picture, loaded with the member's session; an empty box when there is none. */
export function Thumb({ url, alt }: Readonly<{ url: string | null; alt: string }>) {
  const src = useStill(url);
  return src === null
    ? <span className="view-still view-still-empty" aria-hidden="true" />
    : <img className="view-still" src={src} alt={alt} loading="lazy" width={160} height={120} />;
}

function ViewRow({ device, view, owner, change }: Readonly<{
  device: Device; view: SteeringView["views"][number]; owner: boolean; change: Change;
}>) {
  const [renaming, setRenaming] = useState<string | null>(null);
  return (
    <li className="camera-view">
      <Thumb url={view.stillUrl} alt={`The view ${view.name}`} />
      <div className="view-caption">
        <strong>{view.name}</strong>
        <span className="muted">{positionWords(view)}{view.source === "camera_preset" ? ` · from the camera${view.presetName ? ` (${view.presetName})` : ""}` : ""}</span>
        {view.namedBy !== undefined && <span className="muted">Named by {view.namedBy}</span>}
        {owner && renaming === null && (
          <span className="view-tools">
            <button type="button" className="link-button" onClick={() => setRenaming(view.name)}>Rename</button>
            <button type="button" className="link-button" aria-label={`Remove ${view.name}`}
              title={view.source === "camera_preset" ? "Remove it from Animates. The preset stays on the camera." : "Remove this view"}
              onClick={() => { void change(`/devices/${device.id}/views/${view.id}`, "DELETE"); }}>Remove</button>
          </span>
        )}
        {owner && renaming !== null && (
          <form className="inline-field" onSubmit={(event) => {
            event.preventDefault();
            void change(`/devices/${device.id}/views/${view.id}`, "PATCH", { name: renaming }).then((ok) => { if (ok) setRenaming(null); });
          }}>
            <input value={renaming} maxLength={40} aria-label={`New name for ${view.name}`} onChange={(event) => setRenaming(event.target.value)} />
            <button type="submit" className="small-button">Save</button>
            <button type="button" onClick={() => setRenaming(null)}>Cancel</button>
          </form>
        )}
      </div>
    </li>
  );
}

function SaveFromStill({ device, still, change }: Readonly<{
  device: Device; still: SteeringView["recentStills"][number]; change: Change;
}>) {
  const [name, setName] = useState<string | null>(null);
  return (
    <li className="camera-still">
      <Thumb url={still.url} alt={`A still from ${formatWhen(still.at)}`} />
      <span className="view-caption muted"><span>{formatWhen(still.at)}</span><span>{positionWords(still)}</span></span>
      {name === null ? (
        <button type="button" className="small-button" onClick={() => setName("")}>Save as a view</button>
      ) : (
        <form className="inline-field" onSubmit={(event) => {
          event.preventDefault();
          void change(`/devices/${device.id}/views`, "POST", { name, observationId: still.observationId }).then((ok) => { if (ok) setName(null); });
        }}>
          <input value={name} maxLength={40} placeholder="the gate" aria-label="Name of the view" onChange={(event) => setName(event.target.value)} />
          <button type="submit" className="small-button" disabled={name.trim() === ""}>Save</button>
          <button type="button" onClick={() => setName(null)}>Cancel</button>
        </form>
      )}
    </li>
  );
}

/** Views: the camera's saved views, and Save as a view on each recent still that says where it pointed. */
export function ViewsSection({ device, owner, change }: Readonly<{ device: Device; owner: boolean; change: Change }>) {
  const steering = device.steering;
  if (steering == null) return null;
  return (
    <Fold title="Views" hint="The places its Mate may turn it to" label={`Views of ${device.alias}`} className="device-section">
      {steering.views.length === 0
        ? <p className="muted">No views saved yet. A Mate turns only to a saved view: save one from a still, or let its Mate name one from what it sees.</p>
        : <ul className="camera-views" aria-label="Saved views">{steering.views.map((view) => (
          <ViewRow key={view.id} device={device} view={view} owner={owner} change={change} />))}</ul>}
      {steering.views.length >= 20 && <p className="muted">That is the most a camera may have: remove one to save another.</p>}
      {owner && steering.recentStills.length > 0 && (
        <>
          <h5 className="camera-stills-head">Recent stills</h5>
          <ul className="camera-stills" aria-label="Recent stills">
            {steering.recentStills.map((still) => <SaveFromStill key={still.observationId} device={device} still={still} change={change} />)}
          </ul>
        </>
      )}
      {steering.lastOwnMoveAt !== null && (
        <p className="muted">Last moved on its own {formatWhen(steering.lastOwnMoveAt)}.</p>
      )}
    </Fold>
  );
}

/** One ownerRange setting: from and to, saved together, or cleared back to the whole range. */
function RangeRow({ device, capability, setting, label, change, owner, whole }: Readonly<{
  device: Device; capability: string; setting: string; label: string; change: Change; owner: boolean;
  whole: Readonly<{ min: number; max: number }>;
}>) {
  const range = device.steering?.ranges.find((item) => item.capability === capability && item.setting === setting);
  const [from, setFrom] = useState(range === undefined ? "" : String(range.smallest));
  const [to, setTo] = useState(range === undefined ? "" : String(range.largest));
  const path = `/devices/${device.id}/ranges/${encodeURIComponent(capability)}/${encodeURIComponent(setting)}`;
  const now = range === undefined ? `anywhere it can turn (${whole.min} to ${whole.max})` : `from ${range.smallest} to ${range.largest}`;
  if (!owner) {
    return <li>{label}: {now}</li>;
  }
  return (
    <li>
      <form className="camera-range" aria-label={`${label} range`} onSubmit={(event) => {
        event.preventDefault();
        void change(path, "PUT", { smallest: Number(from), largest: Number(to) });
      }}>
        <strong className="camera-range-name">{label}</strong>
        <label>from{" "}
          <input type="number" min={whole.min} max={whole.max} step={0.01} value={from} placeholder={String(whole.min)} aria-label={`${label} from`} onChange={(event) => setFrom(event.target.value)} />
        </label>
        <label>to{" "}
          <input type="number" min={whole.min} max={whole.max} step={0.01} value={to} placeholder={String(whole.max)} aria-label={`${label} to`} onChange={(event) => setTo(event.target.value)} />
        </label>
        <span className="camera-range-buttons">
          <button type="submit" className="small-button" disabled={from === "" || to === ""}>Save</button>
          {range !== undefined && (
            <button type="button" className="small-button secondary" onClick={() => { void change(path, "PUT", { smallest: null, largest: null }); }}>Clear</button>
          )}
        </span>
        <span className="muted camera-range-now">Now: {now}</span>
      </form>
    </li>
  );
}

/** Where it may look: the range a free look may point in, per setting the owner limits, beside where it points now. */
export function WhereItMayLook({ device, owner, change }: Readonly<{ device: Device; owner: boolean; change: Change }>) {
  const steering = device.steering;
  if (steering == null) return null;
  const limited = device.capabilities.flatMap((capability) => Object.entries(capability.action?.settings ?? {})
    .flatMap(([name, setting]) => setting.type === "number" && setting.ownerRange === true
      ? [{ capability: capability.name, setting: name, label: setting.label ?? name, enabled: capability.enabled !== false,
           whole: { min: setting.min, max: setting.max } }] : []));
  if (limited.length === 0) return null;
  const unset = limited.some((item) => !steering.ranges.some((range) => range.capability === item.capability && range.setting === item.setting));
  return (
    <Fold title="Where it may look" hint="The range a free look may point in" label={`Where ${device.alias} may look`} className="device-section">
      <p className="muted">Now pointing at {steering.position === null ? "a place not read yet" : positionWords(steering.position)}. {GENERIC_WORDS}</p>
      <ul className="camera-ranges">
        {limited.map((item) => {
          // Keyed by the saved range too, so the fields show what is saved after a Save or a Clear, not what was typed.
          const saved = steering.ranges.find((range) => range.capability === item.capability && range.setting === item.setting);
          return <RangeRow key={`${item.capability}:${item.setting}:${saved?.smallest ?? ""}:${saved?.largest ?? ""}`} device={device} capability={item.capability} setting={item.setting}
            label={item.label} change={change} owner={owner} whole={item.whole} />;
        })}
      </ul>
      {unset && <p className="muted">With no range saved, a free look may point anywhere the camera can turn. Save a range to keep it narrower.</p>}
    </Fold>
  );
}

/** The card's line for a camera that moves on its own. */
export function MovesOnItsOwnNote({ device }: Readonly<{ device: Device }>) {
  if (device.steering?.movesOnItsOwn !== true) return null;
  return (
    <p className="muted device-note">
      It moves on its own, such as with its maker&apos;s patrol or tracking, so a view a Mate asks for holds only until its next move.
    </p>
  );
}
