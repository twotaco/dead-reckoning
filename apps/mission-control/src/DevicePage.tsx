import { useEffect, useState, type ReactNode } from "react";

import { BoundedLimits, BoundedStatusBody, movementLimits, type MovementCapabilityView } from "./BoundedMovement.js";
import { cardRows, type CardCapability } from "./card-rows.js";
import { isDefaultLimits, useOf, type Use } from "./device-summary.js";
import { returnLimits, ReturnLimits, ReturnStatusBody, type ReturnPolicyView } from "./ReturnSafety.js";
import { formatWhen, readingAge, STATUS_LABELS, type WorldView } from "./Platform.js";
import { apiRequest } from "./session.js";

type Device = WorldView["smallWorld"]["devices"][number];

/** Sets one or more capabilities to a Use_State, one after another, through the `use` route. */
export type SetUse = (capabilities: readonly CardCapability[], use: Use) => Promise<void>;

/**
 * One section of the device page, folded until the owner opens it: a title, a line saying what is inside, and an arrow.
 * The page opens on the card alone, with each section one press away.
 */
export function Fold({ title, hint, label, open = false, className, children }: Readonly<{
  title: string;
  hint: string;
  /** What a screen reader names the section. */
  label: string;
  open?: boolean;
  className?: string;
  children: ReactNode;
}>) {
  return (
    <details className={`device-fold${className === undefined ? "" : ` ${className}`}`} aria-label={label} open={open}>
      <summary>
        <span>{title}</span>
        <span className="muted">{hint}</span>
      </summary>
      <div className="device-fold-body">{children}</div>
    </details>
  );
}

/** The one choice on a row's menu. */
const NOT_ON_DEVICE = "This device doesn't have it";

function UseMenu({ label, onChoose }: Readonly<{ label: string; onChoose: () => void }>) {
  return (
    <details className="wt-more use-menu">
      <summary aria-label={`More about ${label}`}>More</summary>
      <div className="wt-more-menu">
        <button type="button" onClick={onChoose}>{NOT_ON_DEVICE}</button>
      </div>
    </details>
  );
}

/** The one switch on a row: On is In use, off is Not using. On an action it is the Control_Switch. */
function UseSwitch({ capabilities, setUse }: Readonly<{ capabilities: readonly CardCapability[]; setUse: SetUse }>) {
  const saved = capabilities.every((capability) => useOf(capability) === "in_use");
  // The position the owner chose, shown at once while it saves; null once the saved state is back from the World.
  const [wanted, setWanted] = useState<boolean | null>(null);
  const on = wanted ?? saved;
  const saving = wanted !== null;
  const action = capabilities.some((capability) => capability.kind === "action");
  const wording = action ? "Its Mate may do this" : "Its Mates notice this";
  const flip = async () => {
    if (saving) return;
    setWanted(!on);
    try {
      await setUse(capabilities, on ? "not_using" : "in_use");
    } finally {
      // The World's answer decides: if the save failed, the switch goes back to what is saved.
      setWanted(null);
    }
  };
  return (
    <span className="use-switch-row">
      <span className="muted">{saving ? "Saving…" : wording}</span>{" "}
      <button type="button" className="small-button control-switch" aria-pressed={on} aria-label={wording}
        aria-busy={saving} data-own-feedback="" title={on ? "Not using it: no Mate is given it" : "Use it"}
        onClick={() => { void flip(); }}>
        {on ? "On" : "Off"}
      </button>
    </span>
  );
}

/**
 * What the device can do: its actions and senses that are on it, grouped as the registry entry says. Each row has one
 * switch for In use and Not using and one menu that folds it away as Not on this device.
 */
export function WhatItCanDo({ device, setUse, showAges, permission }: Readonly<{
  device: Device;
  /** Only the owner sets how a capability is used; for anyone else the rows have no switch or menu. */
  setUse?: SetUse | undefined;
  /** Whether a row says how long ago it reported. */
  showAges: boolean;
  /** A permission that belongs beside the capability that moves, and the capability it sits beside. */
  permission?: Readonly<{ node: ReactNode; beside: string | null }> | undefined;
}>) {
  const { rows, more } = cardRows(device.capabilities.filter((capability) => useOf(capability) !== "not_on_device"));
  const ability = (capability: CardCapability) => {
    const age = showAges && capability.kind === "sense" && capability.readingAt
      ? readingAge(capability.readingAt, capability.reports === "event", new Date(), capability.readingTimeUnknown === true) : null;
    return (
      <li key={capability.name}>
        <span className="wt-kind">{capability.kind === "action" ? "Action" : "Sense"}</span>
        <span>{capability.kind === "action" ? "Can " : "Senses "}{capability.summary.charAt(0).toLowerCase() + capability.summary.slice(1)}</span>
        {age !== null && <span className="muted reading-age">Reported {age.text}{age.old && <strong> · old reading</strong>}</span>}
        {setUse !== undefined && <UseSwitch capabilities={[capability]} setUse={setUse} />}
        {setUse !== undefined && <UseMenu label={capability.summary} onChoose={() => { void setUse([capability], "not_on_device"); }} />}
        <span className={`cap-status cap-${capability.status}`}>{STATUS_LABELS[capability.status]}</span>
        {permission?.beside === capability.name && <span className="use-permission">{permission.node}</span>}
      </li>
    );
  };
  return (
    <Fold title="What it can do" hint="Turn each action and sense on or off" label={`What ${device.alias} can do`} className="device-section">
      <ul className="device-abilities">
        {rows.map((row) => {
          if (row.kind === "plain") return ability(row.capability);
          const age = row.at === null ? null : readingAge(row.at, true, new Date(), false);
          const statuses = new Set(row.members.map((member) => member.status));
          const status = statuses.size === 1 ? row.members[0]!.status : null;
          return (
            <li key={`group:${row.group}`} className="device-group">
              <span className="wt-kind">Sense</span>
              <span>{row.label}: {row.text}</span>
              {age !== null && <span className="muted reading-age">Reported {age.text}</span>}
              {setUse !== undefined && <UseSwitch capabilities={row.members} setUse={setUse} />}
              {setUse !== undefined && <UseMenu label={row.label} onChoose={() => { void setUse(row.members, "not_on_device"); }} />}
              {status !== null && <span className={`cap-status cap-${status}`}>{STATUS_LABELS[status]}</span>}
            </li>
          );
        })}
        {permission !== undefined && permission.beside === null && <li className="use-permission">{permission.node}</li>}
      </ul>
      {more.length > 0 && (
        <details className="device-more">
          <summary>More ({more.length})</summary>
          <ul className="device-abilities" aria-label={`More that ${device.alias} senses`}>{more.map(ability)}</ul>
        </details>
      )}
    </Fold>
  );
}

/**
 * Activity and checks: the last action and how it went, the recent readings, each check of the last round, the safety
 * status lines, and Try it.
 */
/** One of a device's Cards in the Channel, as the device's activity route gives it. */
export type DeviceFeedEntry = Readonly<{ id: string; at: string; text: string }>;

/** Where the device's feed stands: being read, read, or not read. */
export type DeviceFeedState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "loaded"; entries: readonly DeviceFeedEntry[] }>
  | Readonly<{ kind: "failed" }>;

/**
 * "In the Channel": the device's Cards from the Channel, newest first, each with its words and time (A quiet Channel,
 * Requirement 4). A failed read says so here, with Try again; the rest of the page is unaffected.
 */
export function DeviceFeed({ state, onRetry }: Readonly<{ state: DeviceFeedState; onRetry: () => void }>) {
  return (
    <section className="device-feed" aria-labelledby="device-feed-title">
      <h3 id="device-feed-title">In the Channel</h3>
      {state.kind === "loading" ? <p className="muted">Loading…</p>
        : state.kind === "failed" ? (
          <p className="muted" role="alert">
            Couldn&apos;t load this device&apos;s Channel lines.{" "}
            <button type="button" className="link-button" onClick={onRetry}>Try again</button>
          </p>
        ) : state.entries.length === 0 ? <p className="muted">Nothing from this device in the Channel yet.</p> : (
          <ul className="device-feed-list">
            {state.entries.map((entry) => (
              <li key={entry.id}>
                <span>{entry.text}</span> <time className="muted" dateTime={entry.at}>{formatWhen(entry.at)}</time>
              </li>
            ))}
          </ul>
        )}
    </section>
  );
}

/** Reads the device's Cards when its page opens, and again on Try again. */
export function DeviceChannelFeed({ worldId, deviceId }: Readonly<{ worldId: string; deviceId: string }>) {
  const [state, setState] = useState<DeviceFeedState>({ kind: "loading" });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setState({ kind: "loading" });
    apiRequest<{ entries: readonly DeviceFeedEntry[] }>(`/api/worlds/${worldId}/devices/${deviceId}/activity`).then(
      (result) => { if (active) setState({ kind: "loaded", entries: result.entries }); },
      () => { if (active) setState({ kind: "failed" }); },
    );
    return () => { active = false; };
  }, [worldId, deviceId, attempt]);
  return <DeviceFeed state={state} onRetry={() => setAttempt((count) => count + 1)} />;
}

export function ActivityAndChecks({ device, lastAction, returnView, movementView, controls, alias, feed }: Readonly<{
  device: Device;
  alias: string;
  lastAction: ReactNode;
  returnView: ReturnPolicyView | null;
  movementView: MovementCapabilityView | null;
  /** Try it and Send home, with their panel. */
  controls: ReactNode;
  /** The device's Cards in the Channel. */
  feed?: ReactNode;
}>) {
  const readings = device.capabilities
    .filter((capability) => capability.kind === "sense" && capability.readingAt != null && useOf(capability) !== "not_on_device")
    .sort((a, b) => Date.parse(b.readingAt ?? "") - Date.parse(a.readingAt ?? ""))
    .slice(0, 8);
  const checks = (device.found?.parts ?? []).flatMap((part) => part.checks);
  return (
    <Fold title="Activity and checks" hint="What it did lately, and its readings and checks" label={`Activity and checks for ${device.alias}`}
      className="device-section">
      {lastAction ?? <p className="muted">Nothing has been asked of it yet.</p>}
      <p className="muted device-reported">
        {device.lastReportedAt === null ? "Has not reported yet." : `Last reported ${formatWhen(device.lastReportedAt)}.`}
      </p>
      {readings.length > 0 && (
        <ul className="device-readings" aria-label="Recent readings">
          {readings.map((capability) => (
            <li key={capability.name}>
              {capability.summary}{capability.latestValue ? `: ${capability.latestValue}` : ""}{" "}
              <span className="muted">{formatWhen(capability.readingAt ?? "")}{useOf(capability) === "not_using" ? " · not using" : ""}</span>
            </li>
          ))}
        </ul>
      )}
      {feed}
      {checks.length > 0 && (
        <ul className="device-checks" aria-label="Checks">
          {checks.map((check, index) => (
            <li key={index}>
              {check.ok ? "Worked" : "Didn't work"}: {check.summary}. {check.result}
              {check.reason !== undefined && <span className="muted"> ({check.reason === "login" ? "login refused" : "couldn't reach it"})</span>}
            </li>
          ))}
        </ul>
      )}
      {returnView !== null && returnView.supported && (
        <div className="return-safety"><ReturnStatusBody alias={alias} view={returnView} /></div>
      )}
      {movementView !== null && movementView.supported && (
        <div className="return-safety bounded-movement"><BoundedStatusBody view={movementView} /></div>
      )}
      {controls}
    </Fold>
  );
}

/** Connection: how the device is reached, whether that is online, when it was last visited, and what to run. */
export function Connection({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <Fold title="Connection" hint="How Animates reaches it" label="Connection" className="device-section">
      {children}
    </Fold>
  );
}

type ReturnState = Readonly<{ view: ReturnPolicyView | null; save: (values: Readonly<Record<string, number>>) => void; saving: boolean; error: string | undefined }>;
type MovementState = Readonly<{ view: MovementCapabilityView | null; saveLimits: (values: Readonly<Record<string, number>>) => void; saving: boolean; error: string | undefined }>;

/**
 * The safety limits. While the owner has changed none, one line says so and the fields stay out of sight until
 * Change limits is pressed; otherwise the changed limits are listed and each limit has its field.
 */
function SafetyLimits({ alias, owner, returnState, movementState }: Readonly<{ alias: string; owner: boolean; returnState: ReturnState; movementState: MovementState }>) {
  const [changing, setChanging] = useState(false);
  const ret = returnState.view;
  const mov = movementState.view;
  const limits = [...(ret?.supported ? returnLimits(ret) : []), ...(mov?.supported ? movementLimits(mov) : [])];
  const defaults = isDefaultLimits(limits.map((limit) => ({ modelDefault: limit.modelDefault, activeValue: limit.inForce, requestedValue: limit.yours })));
  if (limits.length === 0) return null;
  return (
    <div className="device-section" aria-label="Safety limits">
      <h4>Safety limits</h4>
      {defaults && !changing ? (
        <>
          <p>Using safe defaults</p>
          {owner && <button type="button" className="small-button" onClick={() => setChanging(true)}>Change limits</button>}
        </>
      ) : (
        <>
          {ret?.supported && (
            <ReturnLimits alias={alias} view={ret} owner={owner} onSave={returnState.save} saving={returnState.saving}
              error={returnState.error} alwaysOpen />
          )}
          {mov?.supported && (
            <BoundedLimits alias={alias} view={mov} owner={owner} onSave={movementState.saveLimits} saving={movementState.saving}
              error={movementState.error} alwaysOpen />
          )}
        </>
      )}
    </div>
  );
}

/**
 * The folded section: the safety limits, the capabilities' technical names, and the capabilities that are Not on this
 * device, each with a way to put it back.
 */
export function AdvancedFold({ device, owner, setUse, returnState, movementState }: Readonly<{
  device: Device;
  owner: boolean;
  setUse?: SetUse | undefined;
  returnState: ReturnState;
  movementState: MovementState;
}>) {
  const away = device.capabilities.filter((capability) => useOf(capability) === "not_on_device");
  return (
    <Fold title="Advanced" hint="Safety limits, technical names, and anything this device doesn't have" label="Advanced"
      className="device-advanced">
      <SafetyLimits alias={device.alias} owner={owner} returnState={returnState} movementState={movementState} />
      <div className="device-section">
        <h4>Technical names</h4>
        <ul className="device-names">
          {device.capabilities.map((capability) => (
            <li key={capability.name}>
              <code>{capability.name}</code>
              {capability.summary !== capability.name && <span className="muted"> {capability.summary}</span>}
            </li>
          ))}
        </ul>
      </div>
      {away.length > 0 && (
        <div className="device-section">
          <h4>Not on this device ({away.length})</h4>
          <ul className="device-abilities" aria-label={`Not on ${device.alias}`}>
            {away.map((capability) => (
              <li key={capability.name}>
                <span>{capability.summary}</span>
                {owner && setUse !== undefined && (
                  <button type="button" className="link-button" aria-label={`Put back ${capability.summary}`}
                    onClick={() => { void setUse([capability], "in_use"); }}>Put back</button>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Fold>
  );
}
