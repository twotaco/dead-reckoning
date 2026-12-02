import { createContext, useContext, useEffect, useState, type FormEvent, type ReactNode } from "react";

import { BoundedLimits, BoundedStatusBody, movementLimits, type MovementCapabilityView } from "./BoundedMovement.js";
import { cardRows, type CardCapability } from "./card-rows.js";
import { isDefaultLimits, useOf, type Use } from "./device-summary.js";
import { returnLimits, ReturnLimits, ReturnStatusBody, type ReturnPolicyView } from "./ReturnSafety.js";
import { ClipPlayer, type ClipLink } from "./ClipPlayer.js";
import { ChannelPicture, formatWhen, readingAge, STATUS_LABELS, type BodySearchView, type DeviceTriggerView, type WorldView } from "./Platform.js";
import { apiRequest } from "./session.js";

type Device = WorldView["smallWorld"]["devices"][number];

/** Sets one or more capabilities to a Use_State, one after another, through the `use` route. */
export type SetUse = (capabilities: readonly CardCapability[], use: Use) => Promise<void>;

/** Inside one of the device page's tabs a section is shown open, as a panel with its title, not folded. */
export const SectionsOpen = createContext(false);

/**
 * One section of the device page: a title, a line saying what is inside, and what it holds. Inside a tab it is an open
 * panel; elsewhere, or when it is kept folded (Advanced), it is folded until the owner opens it.
 */
export function Fold({ title, hint, label, open = false, keepFolded = false, className, children }: Readonly<{
  title: string;
  hint: string;
  /** What a screen reader names the section. */
  label: string;
  open?: boolean;
  /** Stays folded even inside a tab. */
  keepFolded?: boolean;
  className?: string;
  children: ReactNode;
}>) {
  if (useContext(SectionsOpen) && !keepFolded) {
    return (
      <section className={`device-fold device-open-section${className === undefined ? "" : ` ${className}`}`} aria-label={label}>
        <div className="device-section-head">
          <h3>{title}</h3>
          <span className="muted">{hint}</span>
        </div>
        <div className="device-fold-body">{children}</div>
      </section>
    );
  }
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

/** One of a device's Cards in the Channel, as the device's activity route gives it. */
export type DeviceFeedEntry = Readonly<{ id: string; at: string; text: string }>;

/** A detection that carries a clip, as the device's activity route gives it: its still, and the route to play the clip. */
export type DeviceClipEntry = Readonly<{
  id: string;
  observationId: string;
  at: string;
  summary: string;
  pictureUrl: string | null;
  clipUrl: string;
  startsAfterSeconds: number | null;
}>;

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

/**
 * Its latest detections with a clip (Camera detections with clips, Requirement 4.3): each with its still, and the clip
 * below it, which loads only when played. Nothing shows for a device with no clips.
 */
export function DeviceClips({ clips }: Readonly<{ clips: readonly DeviceClipEntry[] }>) {
  if (clips.length === 0) return null;
  return (
    <div className="device-clips">
      <h4>Clips</h4>
      <ul className="device-clip-list">
        {clips.map((clip) => (
          <li key={clip.id}>
            <p>
              <span>{clip.summary}</span> <time className="muted" dateTime={clip.at}>{formatWhen(clip.at)}</time>
            </p>
            {clip.pictureUrl !== null && <ChannelPicture url={clip.pictureUrl} speaker="the camera" alt={`The still of ${clip.summary}`} />}
            <ClipPlayer link={() => apiRequest<ClipLink>(clip.clipUrl)} startsAfterSeconds={clip.startsAfterSeconds} />
          </li>
        ))}
      </ul>
    </div>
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
  return (
    <>
      <DeviceFeed state={state} onRetry={() => setAttempt((count) => count + 1)} />
      <DeviceClipsFeed worldId={worldId} deviceId={deviceId} />
    </>
  );
}

/** Reads the device's clips when its page opens. A device with none, or a read that fails, shows nothing. */
export function DeviceClipsFeed({ worldId, deviceId }: Readonly<{ worldId: string; deviceId: string }>) {
  const [clips, setClips] = useState<readonly DeviceClipEntry[]>([]);
  useEffect(() => {
    let active = true;
    apiRequest<{ clips: readonly DeviceClipEntry[] }>(`/api/worlds/${worldId}/devices/${deviceId}/clips`).then(
      (result) => { if (active) setClips(result.clips); },
      () => { if (active) setClips([]); },
    );
    return () => { active = false; };
  }, [worldId, deviceId]);
  return <DeviceClips clips={clips} />;
}

const SEARCH_STATUS_LABELS: Record<string, string> = {
  running: "Running", found: "Found", gave_up: "Gave up", limit: "Reached limit", stopped: "Stopped",
};

/** A Mate searches with its Body: the Search activity list for the device page. */
export function BodySearchList({ searches }: Readonly<{ searches: readonly BodySearchView[] }>) {
  if (searches.length === 0) return null;
  return (
    <ul className="device-readings" aria-label="Searches">
      {searches.map((search) => (
        <li key={search.id}>
          <strong>{SEARCH_STATUS_LABELS[search.status] ?? search.status}:</strong>{" "}
          {search.goal}
          {search.endedReason !== null && <span className="muted"> — {search.endedReason}</span>}
          <span className="muted">{" · "}{search.uses} use{search.uses === 1 ? "" : "s"}{" · "}{formatWhen(search.startedAt)}</span>
        </li>
      ))}
    </ul>
  );
}

/** Activity: when it last reported, its newest readings, and its Cards in the Channel. */
export function DeviceActivity({ device, feed }: Readonly<{
  device: Device;
  /** The device's Cards in the Channel. */
  feed?: ReactNode;
}>) {
  const readings = device.capabilities
    .filter((capability) => capability.kind === "sense" && capability.readingAt != null && useOf(capability) !== "not_on_device")
    .sort((a, b) => Date.parse(b.readingAt ?? "") - Date.parse(a.readingAt ?? ""))
    .slice(0, 8);
  return (
    <Fold title="Activity" hint="What it reported lately, and its lines in the Channel" label={`Activity for ${device.alias}`}
      className="device-section">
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
      {(device.bodySearch ?? []).length > 0 && <BodySearchList searches={device.bodySearch ?? []} />}
      {feed}
    </Fold>
  );
}

/** The Return safety and Bounded movement status lines, such as "Return policy: ready". */
export function SafetyStatus({ alias, returnView, movementView }: Readonly<{
  alias: string;
  returnView: ReturnPolicyView | null;
  movementView: MovementCapabilityView | null;
}>) {
  return (
    <>
      {returnView !== null && returnView.supported && (
        <div className="return-safety"><ReturnStatusBody alias={alias} view={returnView} /></div>
      )}
      {movementView !== null && movementView.supported && (
        <div className="return-safety bounded-movement"><BoundedStatusBody view={movementView} /></div>
      )}
    </>
  );
}

/** "Hue 320 degrees." and not "Hue 320 degrees..": a check's words may end in their own full stop. */
function sentence(text: string): string {
  const trimmed = text.trim();
  return /[.!?]$/u.test(trimmed) ? trimmed : `${trimmed}.`;
}

/**
 * Connection test: each check from the last time its board or gateway connected, with its result. A check that didn't
 * work is always shown; the ones that worked fold under a count.
 */
export function ConnectionTest({ device }: Readonly<{ device: Device }>) {
  const checks = (device.found?.parts ?? []).flatMap((part) => part.checks);
  const failed = checks.filter((check) => !check.ok);
  const worked = checks.filter((check) => check.ok);
  const line = (check: (typeof checks)[number], index: number) => (
    <li key={index}>
      <strong>{check.ok ? "Worked" : "Didn't work"}:</strong> {sentence(check.summary)} {check.result}
      {check.reason !== undefined && <span className="muted"> ({check.reason === "login" ? "needs its login" : "couldn't reach it"})</span>}
    </li>
  );
  return (
    <div className="connection-test" aria-label="Connection test">
      <h4>Connection test</h4>
      {checks.length === 0 ? <p className="muted">No results yet. It runs when its board or gateway connects.</p> : (
        <>
          <p className="muted">
            {worked.length} of {checks.length} worked{device.found?.reportedAt ? `, ${formatWhen(device.found.reportedAt)}` : ""}.
          </p>
          {failed.length > 0 && <ul className="device-checks" aria-label="Checks that didn't work">{failed.map(line)}</ul>}
          {worked.length > 0 && (
            <details className="device-more">
              <summary>{failed.length > 0 ? `The ${worked.length} that worked` : `Show all ${worked.length}`}</summary>
              <ul className="device-checks" aria-label="Checks that worked">{worked.map(line)}</ul>
            </details>
          )}
        </>
      )}
    </div>
  );
}

/** The device page's tabs. Testing comes first: it is what an owner most often comes to do. */
export const DEVICE_TABS = [
  { id: "test", label: "Test it" },
  { id: "can-do", label: "What it can do" },
  { id: "activity", label: "Activity" },
  { id: "setup", label: "Setup" },
] as const;
export type DeviceTab = (typeof DEVICE_TABS)[number]["id"];

/** The tabs this viewer has: only the owner tests a device. */
export function deviceTabs(owner: boolean): readonly (typeof DEVICE_TABS)[number][] {
  return DEVICE_TABS.filter((tab) => owner || tab.id !== "test");
}

/** The tab an address asks for (its #hash), or the first this viewer has: What it can do for one who may not edit. */
export function deviceTabOf(hash: string, owner: boolean, readOnly = false): DeviceTab {
  const tabs = deviceTabs(owner);
  return tabs.find((tab) => tab.id === hash.replace(/^#/u, ""))?.id ?? (readOnly ? "can-do" : tabs[0]!.id);
}

/** The open tab lives in the address (#setup), so it survives a reload and can be linked to. */
export function useDeviceTab(owner: boolean, readOnly = false): [DeviceTab, (tab: DeviceTab) => void] {
  const read = () => deviceTabOf(typeof window === "undefined" ? "" : window.location.hash, owner, readOnly);
  const [tab, setTab] = useState<DeviceTab>(read);
  useEffect(() => {
    const follow = () => setTab(deviceTabOf(window.location.hash, owner, readOnly));
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, [owner, readOnly]);
  return [tab, (next) => {
    window.history.replaceState(window.history.state, "", `${window.location.pathname}${window.location.search}#${next}`);
    setTab(next);
  }];
}

/** The row of tabs, drawn as the World's own tabs are: each a link to its #hash. */
export function DeviceTabBar({ alias, owner, tab, onTab }: Readonly<{
  alias: string; owner: boolean; tab: DeviceTab; onTab: (tab: DeviceTab) => void;
}>) {
  return (
    <nav className="world-tabs device-tabs" aria-label={`${alias}'s page`}>
      {deviceTabs(owner).map((item) => (
        <a key={item.id} href={`#${item.id}`} aria-current={item.id === tab ? "page" : undefined} aria-controls={`device-tab-${item.id}`}
          onClick={(event) => { event.preventDefault(); onTab(item.id); }}>{item.label}</a>
      ))}
    </nav>
  );
}

/**
 * One tab's sections, shown open. Every tab stays drawn and the others are hidden, so a half-filled form in Setup
 * keeps what was typed while the owner tests the device.
 */
export function DeviceTabPanel({ id, tab, label, children }: Readonly<{ id: DeviceTab; tab: DeviceTab; label: string; children: ReactNode }>) {
  return (
    <div className="device-tab-panel" id={`device-tab-${id}`} aria-label={label} hidden={id !== tab}>
      <SectionsOpen.Provider value>{children}</SectionsOpen.Provider>
    </div>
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

/** One trigger setting as the route takes it: `{}` puts the trigger back to the registry's default. */
export type TriggerSetting = Readonly<{ enabled?: boolean; below?: number; above?: number; values?: readonly string[] }>;

/** What the "When it tells the World" part saves with: which trigger is saving, and each refused save's message. */
export type TriggerState = Readonly<{
  save: (capability: string, setting: TriggerSetting) => void;
  /** The capability whose setting is saving, or null. */
  saving: string | null;
  /** The server's message for each capability whose last save was refused. */
  errors: Readonly<Record<string, string>>;
}>;

/**
 * Pass on readings that changed: saves one trigger setting through its route and hands the World view it answers with
 * to `onView`. A refused save keeps its message for that trigger's row.
 */
export function useTriggerSettings<View>(worldId: string, deviceId: string, onView: (view: View) => void): TriggerState {
  const [saving, setSaving] = useState<string | null>(null);
  const [errors, setErrors] = useState<Readonly<Record<string, string>>>({});
  const save = async (capability: string, setting: TriggerSetting) => {
    setSaving(capability);
    setErrors((current) => Object.fromEntries(Object.entries(current).filter(([name]) => name !== capability)));
    try {
      onView(await apiRequest<View>(`/api/worlds/${worldId}/devices/${deviceId}/triggers/${encodeURIComponent(capability)}`,
        { method: "PUT", body: setting }));
    } catch (failure) {
      setErrors((current) => ({ ...current, [capability]: failure instanceof Error ? failure.message : "That wasn't saved." }));
    } finally {
      setSaving(null);
    }
  };
  return { save: (capability, setting) => { void save(capability, setting); }, saving, errors };
}

/** A registry sentence as a name in a line: without its closing full stop. */
const triggerName = (trigger: DeviceTriggerView) => trigger.label.replace(/\.$/u, "");
const sameValues = (left: readonly string[], right: readonly string[]) => {
  const norm = (list: readonly string[]) => [...new Set(list.map((value) => value.trim().toLowerCase()))].sort().join("\n");
  return norm(left) === norm(right);
};
/** A trigger that watches for any change, or for every reading, has nothing to set but on or off. */
const onlyASwitch = (trigger: DeviceTriggerView) => trigger.kind === "event"
  || (trigger.kind === "value" && (trigger.default.values ?? []).length === 0 && trigger.options === undefined);

/**
 * One trigger's row while changing: its On/Off switch, its limits or values with the registry's default beside each,
 * Save, and Back to default. What the owner typed stays after a refused save, with the server's message under it.
 */
function TriggerRow({ alias, trigger, owner, saving, error, onSave }: Readonly<{
  alias: string;
  trigger: DeviceTriggerView;
  owner: boolean;
  saving: boolean;
  error: string | undefined;
  onSave: (setting: TriggerSetting) => void;
}>) {
  const name = triggerName(trigger);
  const [enabled, setEnabled] = useState(trigger.enabled);
  const [limits, setLimits] = useState<Readonly<Record<"below" | "above", string>>>({
    below: String(trigger.yours?.below ?? trigger.default.below ?? ""),
    above: String(trigger.yours?.above ?? trigger.default.above ?? ""),
  });
  const watched = trigger.yours?.values ?? trigger.default.values ?? [];
  const [values, setValues] = useState<readonly string[]>(watched);
  const [typed, setTyped] = useState(watched.join(", "));
  const [problem, setProblem] = useState<string>();
  const submit = (event: FormEvent) => {
    event.preventDefault();
    setProblem(undefined);
    const setting: { enabled?: boolean; below?: number; above?: number; values?: readonly string[] } = enabled ? {} : { enabled: false };
    if (trigger.kind === "threshold") {
      for (const key of ["below", "above"] as const) {
        const text = limits[key].trim();
        if (text === "") continue;
        const number = Number(text);
        if (!Number.isFinite(number)) { setProblem("A limit must be a number."); return; }
        if (number !== trigger.default[key]) setting[key] = number;
      }
    }
    if (trigger.kind === "value" && !onlyASwitch(trigger)) {
      const chosen = trigger.options === undefined ? typed.split(",").map((value) => value.trim()).filter((value) => value !== "") : values;
      if (!sameValues(chosen, trigger.default.values ?? [])) setting.values = chosen;
    }
    onSave(setting);
  };
  const shownError = problem ?? error;
  return (
    <li className="trigger-row">
      <form onSubmit={submit} className="return-settings" aria-label={`When ${alias} tells the World: ${name}`}>
        <p className="trigger-row-name"><strong>{name}</strong> <span className="muted">{trigger.watches}</span></p>
        {owner ? (
          <span className="use-switch-row">
            <span className="muted">Tells the World</span>{" "}
            <button type="button" className="small-button control-switch" aria-pressed={enabled} aria-label={`Tells the World: ${name}`}
              disabled={saving} onClick={() => setEnabled(!enabled)}>{enabled ? "On" : "Off"}</button>
          </span>
        ) : <span>{trigger.enabled ? "On" : "Off"}</span>}
        {trigger.kind === "threshold" && (["below", "above"] as const).map((key) => {
          const label = key === "below" ? "Below" : "Above";
          const fallback = trigger.default[key];
          return (
            <div className="limit-field" key={key}>
              {owner ? (
                <label>
                  <span>{label}</span>
                  <input type="number" step="any" aria-label={`${label}, for ${name}`} value={limits[key]} disabled={saving}
                    {...(fallback === undefined ? {} : { placeholder: String(fallback) })}
                    onChange={(event) => setLimits({ ...limits, [key]: event.target.value })} />
                </label>
              ) : <p><strong>{label}</strong>: {trigger.yours?.[key] ?? fallback ?? "none"}</p>}
              {/* This story adds no way to remove the registry's limit, so an empty field says what it does. */}
              <small className="muted">{fallback === undefined ? "Empty means no limit" : `Empty uses the default (${fallback})`}</small>
            </div>
          );
        })}
        {trigger.kind === "value" && !onlyASwitch(trigger) && (trigger.options !== undefined ? (
          <fieldset className="limit-field trigger-values" disabled={saving || !owner}>
            <legend>When it is</legend>
            {trigger.options.map((option) => (
              <label key={option}>
                <input type="checkbox" checked={values.some((value) => value.trim().toLowerCase() === option.toLowerCase())}
                  onChange={(event) => setValues(event.target.checked ? [...values, option]
                    : values.filter((value) => value.trim().toLowerCase() !== option.toLowerCase()))} />
                {" "}{option}
              </label>
            ))}
            <small className="muted">Default {(trigger.default.values ?? []).join(" or ")}</small>
          </fieldset>
        ) : (
          <div className="limit-field">
            <label>
              <span>When it is</span>
              <input type="text" aria-label={`Values to watch for, for ${name}`} value={typed} disabled={saving || !owner}
                onChange={(event) => setTyped(event.target.value)} />
            </label>
            <small className="muted">Separate values with commas. Default {(trigger.default.values ?? []).join(", ")}</small>
          </div>
        ))}
        {shownError !== undefined && <p className="form-error" role="alert">{shownError}</p>}
        {owner && (
          <span className="trigger-row-buttons">
            <button type="submit" className="small-button" disabled={saving}>{saving ? "Saving…" : "Save"}</button>
            <button type="button" className="link-button" disabled={saving || trigger.yours === null}
              onClick={() => { setProblem(undefined); onSave({}); }}>Back to default</button>
          </span>
        )}
      </form>
    </li>
  );
}

/**
 * When it tells the World: each capability of the device with a trigger, what it watches for, and whether it is on.
 * While the owner has changed none, one line says it uses the registry's settings, with Change for the owner; otherwise
 * each trigger has its row. A member who is not the owner sees the lines and no buttons.
 */
export function WhenItTellsTheWorld({ alias, triggers, owner, state, changing: startChanging = false }: Readonly<{
  alias: string;
  triggers: readonly DeviceTriggerView[];
  owner: boolean;
  state: TriggerState | undefined;
  /** Opens with the rows showing, as after Change is pressed. */
  changing?: boolean;
}>) {
  const [changing, setChanging] = useState(startChanging);
  if (triggers.length === 0) return null;
  const defaults = triggers.every((trigger) => trigger.yours === null);
  return (
    <div className="device-section" aria-label="When it tells the World">
      <h4>When it tells the World</h4>
      {defaults && !(changing && owner) ? (
        <>
          <p>Uses the registry&apos;s settings</p>
          <ul className="device-abilities" aria-label={`What makes ${alias} tell the World`}>
            {triggers.map((trigger) => (
              <li key={trigger.capability}>
                <span>{triggerName(trigger)}</span>
                <span className="muted">{trigger.watches}</span>
                <span>{trigger.enabled ? "On" : "Off"}</span>
              </li>
            ))}
          </ul>
          {owner && state !== undefined && <button type="button" className="small-button" onClick={() => setChanging(true)}>Change</button>}
        </>
      ) : (
        <ul className="trigger-rows" aria-label={`What makes ${alias} tell the World`}>
          {triggers.map((trigger) => (
            // A saved setting comes back in the World view and starts its row again; a refused one keeps what was typed.
            <TriggerRow key={`${trigger.capability}:${JSON.stringify(trigger.yours)}`} alias={alias} trigger={trigger}
              owner={owner && state !== undefined} saving={state?.saving === trigger.capability}
              error={state?.errors[trigger.capability]} onSave={(setting) => state?.save(trigger.capability, setting)} />
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * The folded section: the safety limits, the capabilities' technical names, and the capabilities that are Not on this
 * device, each with a way to put it back.
 */
export function AdvancedFold({ device, owner, setUse, returnState, movementState, triggerState }: Readonly<{
  device: Device;
  owner: boolean;
  setUse?: SetUse | undefined;
  returnState: ReturnState;
  movementState: MovementState;
  /** Saves the owner's trigger settings; without it the triggers are shown with no buttons. */
  triggerState?: TriggerState | undefined;
}>) {
  const away = device.capabilities.filter((capability) => useOf(capability) === "not_on_device");
  return (
    <Fold title="Advanced" hint="Safety limits, when it tells the World, technical names, and anything this device doesn't have" label="Advanced"
      className="device-advanced" keepFolded>
      <SafetyLimits alias={device.alias} owner={owner} returnState={returnState} movementState={movementState} />
      <WhenItTellsTheWorld alias={device.alias} triggers={device.triggers ?? []} owner={owner} state={triggerState} />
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
