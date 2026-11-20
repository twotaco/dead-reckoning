import { useCallback, useEffect, useState, type FormEvent } from "react";

import { CopyCommand } from "./MakerPages.js";
import { formatWhen, WORLD_REFRESH_MS, type ConnectionProtocol, type DeviceModel, type WorldView } from "./Platform.js";
import { apiRequest } from "./session.js";

/** One of a World's Gateways, as its owner sees it. A Gateway is never a device, a Body or a Mate. */
export type GatewaySummary = Readonly<{
  id: string;
  name: string;
  computer: string | null;
  online: boolean;
  lastSeenAt: string | null;
  speaks: readonly Readonly<{ protocol: string; version: number }>[];
  devices: readonly Readonly<{ id: string; name: string }>[];
}>;

/**
 * The line a new or reconnecting Gateway is shown once, with how its Gateway stood
 * when the line was made, so the panel can tell when the line has done its work.
 */
export type GatewayLine = Readonly<{
  name: string;
  command: string;
  expiresAt: string;
  gatewayId?: string;
  wasOnline?: boolean;
  lastSeenAt?: string | null;
}>;

/**
 * True once the Gateway the line is for has connected: a new one is seen for the
 * first time, or an offline one comes back. A Gateway that was online when its line
 * was made keeps it until the owner hides it, since its old self still reports in.
 */
export function lineConnected(line: GatewayLine, gateways: readonly GatewaySummary[] | undefined): boolean {
  if (line.gatewayId === undefined || line.wasOnline === true) return false;
  const gateway = gateways?.find((item) => item.id === line.gatewayId);
  return gateway !== undefined && gateway.online && gateway.lastSeenAt !== (line.lastSeenAt ?? null);
}

type Device = WorldView["smallWorld"]["devices"][number];

/**
 * Where the gateway program lives on its computer, and so how its commands are typed there.
 * shortcut: one fixed path, to change when the installer (task 4.2) puts it somewhere else.
 */
const PROGRAM = "python3 ~/.animates-gateway/animates_gateway.py";
export const GATEWAY_UPDATE_COMMAND = `${PROGRAM} update`;

const shellQuote = (text: string) => `'${text.replaceAll("'", "'\\''")}'`;

/** The one command that asks, on the Gateway's computer, for a device's login. */
export const gatewayLoginCommand = (deviceName: string) => `${PROGRAM} login ${shellQuote(deviceName)}`;

/** True when one of the model's ways to connect is reached through a Gateway. */
export const reachedByGateway = (model: Pick<DeviceModel, "connections"> | undefined): boolean =>
  (model?.connections ?? []).some((way) => way.reachedBy?.includes("gateway") === true);

const messageOf = (failure: unknown) => (failure instanceof Error ? failure.message : "Something went wrong.");

/** A World's Gateways, kept fresh, with the owner's changes to them. */
export function useGateways(environmentId: string, refreshKey: string) {
  const [gateways, setGateways] = useState<readonly GatewaySummary[]>();
  const [error, setError] = useState<string>();
  const [line, setLine] = useState<GatewayLine | null>(null);
  const reload = useCallback(async () => {
    try {
      setGateways((await apiRequest<{ gateways: readonly GatewaySummary[] }>(`/api/worlds/${environmentId}/gateways`)).gateways);
      setError(undefined);
    } catch (failure) {
      setError(messageOf(failure));
    }
  }, [environmentId]);
  // Reload when the World changes under it (a device assigned or taken off), and every so often for online status.
  useEffect(() => { void reload(); }, [reload, refreshKey]);
  // The line has done its work once its gateway connects
  useEffect(() => {
    if (line !== null && lineConnected(line, gateways)) setLine(null);
  }, [line, gateways]);
  useEffect(() => {
    const timer = window.setInterval(() => { void reload(); }, WORLD_REFRESH_MS);
    return () => { window.clearInterval(timer); };
  }, [reload]);

  const run = async (work: () => Promise<void>) => {
    try {
      await work();
      setError(undefined);
    } catch (failure) {
      setError(messageOf(failure));
    }
    await reload();
  };
  return {
    gateways,
    error,
    line,
    hideLine: () => setLine(null),
    add: (name: string) => run(async () => {
      const added = await apiRequest<{ id: string; command: string; expiresAt: string }>(`/api/worlds/${environmentId}/gateways`, { method: "POST", body: { name } });
      setLine({ name: name.trim(), command: added.command, expiresAt: added.expiresAt, gatewayId: added.id, wasOnline: false, lastSeenAt: null });
    }),
    reconnect: (gateway: GatewaySummary) => run(async () => {
      const again = await apiRequest<{ command: string; expiresAt: string }>(`/api/worlds/${environmentId}/gateways/${gateway.id}/connect`, { method: "POST" });
      setLine({
        name: gateway.name, command: again.command, expiresAt: again.expiresAt,
        gatewayId: gateway.id, wasOnline: gateway.online, lastSeenAt: gateway.lastSeenAt,
      });
    }),
    remove: (gateway: GatewaySummary) => run(async () => {
      await apiRequest(`/api/worlds/${environmentId}/gateways/${gateway.id}`, { method: "DELETE" });
      setLine(null);
    }),
  };
}

/** The panel's id, so a link elsewhere can bring the owner here. */
export const GATEWAYS_PANEL_ID = "gateways-panel";

export function GatewaysPanel({ gateways, error, line, onAdd, onReconnect, onRemove, onHideLine, now }: Readonly<{
  gateways: readonly GatewaySummary[] | undefined;
  error?: string | undefined;
  line: GatewayLine | null;
  onAdd: (name: string) => void;
  onReconnect: (gateway: GatewaySummary) => void;
  onRemove: (gateway: GatewaySummary) => void;
  onHideLine: () => void;
  now?: Date;
}>) {
  const [adding, setAdding] = useState(false);
  const [name, setName] = useState("");
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    onAdd(name);
    setName("");
    setAdding(false);
  };
  return (
    <section id={GATEWAYS_PANEL_ID} aria-label="Gateways" className="setup gateways">
      <div className="devices-head">
        <h3>Gateways</h3>
        <p className="muted">
          A gateway is a computer in your home that reaches devices that can&apos;t reach Animates themselves. It isn&apos;t a
          character and has none of its own.
        </p>
      </div>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
      {gateways === undefined ? (
        error === undefined && <p className="muted">Loading gateways…</p>
      ) : (
        <ul className="setup-list">
          {gateways.map((gateway) => (
            <li className="device-row" key={gateway.id}>
              <div className="device-row-head">
                <div>
                  <h4>{gateway.name}</h4>
                  <p className="muted">{gateway.computer ?? "Computer not reported yet"}</p>
                </div>
              </div>
              <p className={`muted board-line${gateway.online ? " board-online" : ""}`}>{gatewayStatus(gateway, now)}</p>
              {gateway.speaks.length > 0 && (
                <p className="muted">Speaks {gateway.speaks.map((item) => `${item.protocol}@${item.version}`).join(", ")}</p>
              )}
              <p className="muted">
                {gateway.devices.length === 0
                  ? "Reaches no devices yet. Choose it under Reached through when you add a device."
                  : `Reaches ${gateway.devices.map((device) => device.name).join(", ")}`}
              </p>
              <div className="device-actions">
                <button type="button" title="Get a new line to paste on its computer" onClick={() => onReconnect(gateway)}>Reconnect</button>
                <button type="button" className="danger" title="Its devices are then reached by nothing" onClick={() => {
                  if (window.confirm(`Remove ${gateway.name}? ${gateway.devices.length > 0 ? `${gateway.devices.map((device) => device.name).join(", ")} will be reached by nothing until you choose another gateway.` : ""}`)) {
                    onRemove(gateway);
                  }
                }}>Remove</button>
              </div>
            </li>
          ))}
          {gateways.length === 0 && <li className="device-row"><p className="muted">No gateways yet.</p></li>}
        </ul>
      )}
      {line !== null && !lineConnected(line, gateways) && <GatewayLineSteps line={line} onDone={onHideLine} />}
      {adding ? (
        <form className="setup-form inline-form" onSubmit={submit}>
          <label htmlFor="new-gateway-name">Name for the computer</label>
          <input id="new-gateway-name" required maxLength={60} value={name} placeholder="Study Mac" onChange={(event) => setName(event.target.value)} />
          <div className="form-buttons">
            <button type="submit">Get the line</button>
            <button type="button" className="secondary" onClick={() => setAdding(false)}>Cancel</button>
          </div>
        </form>
      ) : (
        <button type="button" className="small-button" onClick={() => setAdding(true)}>Add a gateway</button>
      )}
    </section>
  );
}

function gatewayStatus(gateway: GatewaySummary, now: Date | undefined): string {
  if (gateway.online) return "Online";
  if (gateway.lastSeenAt === null) return "Not connected yet. Paste its line on its computer.";
  return `Offline · last seen ${formatWhen(gateway.lastSeenAt, now)}`;
}

/** The line to paste on the Gateway's computer, shown once, with where to paste it. */
export function GatewayLineSteps({ line, onDone }: Readonly<{ line: GatewayLine; onDone: () => void }>) {
  return (
    <div className="connect-line">
      <p>1. On the computer in your home that will be {line.name}, open Terminal.</p>
      <p>2. Paste this line there and press Return:</p>
      <CopyCommand command={line.command} />
      <p className="muted">
        The line works once, until {new Date(line.expiresAt).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" })}. It works on
        macOS and Linux. It installs the gateway, keeps it running, and this panel shows it online when it connects.
      </p>
      <button type="button" className="link-button" onClick={onDone}>Hide</button>
    </div>
  );
}

/** Brings the owner to the Gateways panel from elsewhere on the page. */
export function ToGatewaysPanel({ children }: Readonly<{ children: string }>) {
  return (
    <button type="button" className="link-button"
      onClick={() => { document.getElementById(GATEWAYS_PANEL_ID)?.scrollIntoView({ behavior: "smooth" }); }}>
      {children}
    </button>
  );
}

/** "Reached through": the World's Gateways for a device whose model is reached through one. */
export function ReachedThrough({ id, gateways, value, onChange }: Readonly<{
  id: string;
  gateways: readonly Pick<GatewaySummary, "id" | "name">[] | undefined;
  value: string;
  onChange: (gatewayId: string) => void;
}>) {
  if (gateways !== undefined && gateways.length === 0) {
    return (
      <p className="muted" role="status">
        This device is reached through a gateway. Add a gateway first. <ToGatewaysPanel>Go to Gateways</ToGatewaysPanel>
      </p>
    );
  }
  return (
    <>
      <label htmlFor={`${id}-gateway`}>Reached through</label>
      <select id={`${id}-gateway`} value={value} onChange={(event) => onChange(event.target.value)}>
        <option value="">Choose a gateway…</option>
        {(gateways ?? []).map((gateway) => <option key={gateway.id} value={gateway.id}>{gateway.name}</option>)}
      </select>
    </>
  );
}

/** When a device behind a Gateway last passed a check, or null if none ever has. Checks come from its Gateway. */
export function lastReachable(device: Pick<Device, "found">): { at: string; reachable: boolean } | null {
  if (device.found == null) return null;
  return { at: device.found.reportedAt, reachable: device.found.parts.some((part) => part.checks.some((check) => check.ok)) };
}

/** The checks that failed when its Gateway last checked the device, each with the reason the Gateway gave. */
export function failingChecks(device: Pick<Device, "found">): readonly Readonly<{ summary: string; result: string }>[] {
  return (device.found?.parts ?? []).flatMap((part) => part.checks.filter((check) => !check.ok));
}

/**
 * Whether the card shows the login command and the setup steps: only before any check came back,
 * or while the last round failed because the device's login was refused.
 */
export function needsLogin(device: Pick<Device, "found">): boolean {
  return device.found == null || device.found.parts.some((part) => part.checks.some((check) => check.reason === "login"));
}

/**
 * What a device card says about how a device is reached when it is reached through
 * a Gateway, in place of a board: which one, when it was last reachable, the login
 * command, and the update command when its Gateway can't speak to it yet.
 */
export function GatewayReach({ device, reachedByModel, now }: Readonly<{ device: Device; reachedByModel: boolean; now?: Date }>) {
  const gateway = device.gateway ?? null;
  if (gateway === null) {
    return reachedByModel
      ? <p className="muted board-line">Nothing reaches this device. Edit it to choose a gateway.</p>
      : null;
  }
  const last = lastReachable(device);
  const failing = failingChecks(device);
  return (
    <>
      <p className={`muted board-line${gateway.online ? " board-online" : ""}`}>
        Reached through {gateway.name} · {gateway.online ? "online" : gateway.lastSeenAt === null ? "not connected yet" : `offline since ${formatWhen(gateway.lastSeenAt, now)}`}
      </p>
      <p className="muted">
        {last === null ? "Not checked yet."
          : last.reachable ? `Last reachable ${formatWhen(last.at, now)}.`
            : `Not reachable when last checked ${formatWhen(last.at, now)}.`}
      </p>
      {failing.map((check, index) => (
        <p className="form-error" key={index}>{check.summary}: {check.result}</p>
      ))}
      {gateway.needsUpdate ? (
        <div className="connect-line">
          <p>{gateway.name} needs updating to reach this device. On its computer, run:</p>
          <CopyCommand command={GATEWAY_UPDATE_COMMAND} />
        </div>
      ) : gateway.updateAvailable && (
        <div className="connect-line">
          <p>A newer gateway program is available. {gateway.name} runs {gateway.version}. On its computer, run:</p>
          <CopyCommand command={GATEWAY_UPDATE_COMMAND} />
        </div>
      )}
      {needsLogin(device) && (
        <div className="connect-line">
          <p>Enter its login on {gateway.name}&apos;s computer. It stays there and never reaches Animates:</p>
          <CopyCommand command={gatewayLoginCommand(device.alias)} />
        </div>
      )}
    </>
  );
}

/** True when one of the model's ways to connect speaks Tuya's cloud. */
export const isTuyaModel = (model: Pick<DeviceModel, "connections"> | undefined): boolean =>
  (model?.connections ?? []).some((way) => way.protocol === "tuya-cloud");

/** What the owner does outside Animates for a Tuya device. */
export function TuyaSteps() {
  return (
    <div className="connect-line">
      <p>To connect a Tuya device, you do this once outside Animates:</p>
      <ol>
        <li>Create a Tuya developer account and a cloud project.</li>
        <li>Link your Smart Life account to that project.</li>
        <li>Note the project&apos;s data center, Access ID and Access secret. You enter them on the gateway&apos;s computer, never here.</li>
      </ol>
      <p className="muted">Tuya&apos;s free trial for a cloud project must be renewed every few months.</p>
    </div>
  );
}

/** The door lock's remote unlock only works while someone is at the lock. */
export const REMOTE_UNLOCK = "tuya.action.remote-unlock";
export function RemoteUnlockNote() {
  return (
    <p className="muted device-note">
      Remote unlock works only while someone is at the lock with its keypad awake. A sleeping lock drops the command,
      and nothing in Animates can wake it or tell that it is asleep.
    </p>
  );
}

/* ---- Add a device model: through a gateway at home ---- */

export type GatewayDraft = Readonly<{
  protocol: string;
  /** Protocol feature to the model's capability name; empty means not used. */
  features: Readonly<Record<string, string>>;
  /** What the maker typed, by field or setting name. */
  defaults: Readonly<Record<string, string>>;
}>;
export const EMPTY_GATEWAY_DRAFT: GatewayDraft = { protocol: "", features: {}, defaults: {} };

type DefaultInput = Readonly<{ name: string; label: string; start: string; number: boolean; min?: number | undefined; max?: number | undefined }>;
type CapabilityChoice = Readonly<{ name: string; kind: "read" | "physical_action" }>;

/** A feature maps to a capability of its own kind: readings and events are senses, actions are actions. */
const kindOf = (feature: Readonly<{ kind?: string }>): CapabilityChoice["kind"] => (feature.kind === "action" ? "physical_action" : "read");

/** A feature name ending in `:*` stands for any code after the colon, such as `status:va_temperature`. */
const isPattern = (name: string) => name.endsWith(":*");
const patternPrefix = (name: string) => name.slice(0, -1);

/** The protocol's feature for a name: an exact one, else the pattern it falls under. */
function featureOf(protocol: ConnectionProtocol | undefined, name: string) {
  return protocol?.features[name]
    ?? Object.entries(protocol?.features ?? {}).find(([key]) => isPattern(key) && name.startsWith(patternPrefix(key)) && name.length > patternPrefix(key).length)?.[1];
}

/** The fields a model may give a default for: not secret, and with a value of their own to start from. */
function defaultableFields(protocol: ConnectionProtocol) {
  return Object.entries(protocol.connectionFields).filter(([, field]) => field.secret !== true && field.default !== undefined);
}

/** The body for a proposal: only mapped features, and only defaults that differ from the protocol's own. */
export function gatewayBody(draft: GatewayDraft, protocols: readonly ConnectionProtocol[]) {
  const protocol = protocols.find((item) => item.slug === draft.protocol);
  const features = Object.fromEntries(Object.entries(draft.features).filter(([name, capability]) => capability !== "" && featureOf(protocol, name) !== undefined));
  const defaults: Record<string, string | number> = {};
  if (protocol !== undefined) {
    const own = [
      ...defaultableFields(protocol).map(([name, field]) => [name, field.default] as const),
      ...Object.entries(protocol.settings).map(([name, setting]) => [name, setting.default] as const),
    ];
    for (const [name, original] of own) {
      const typed = draft.defaults[name];
      if (typed === undefined || typed.trim() === "" || typed === String(original)) continue;
      defaults[name] = typeof original === "number" ? Number(typed) : typed;
    }
  }
  return { protocol: draft.protocol, features, ...(Object.keys(defaults).length === 0 ? {} : { defaults }) };
}

/** Choose a protocol, map each of its features to one of the model's capabilities, and set the model's defaults. */
export function GatewayMapping({ protocols, capabilities, value, onChange }: Readonly<{
  protocols: readonly ConnectionProtocol[];
  capabilities: readonly CapabilityChoice[];
  value: GatewayDraft;
  onChange: (value: GatewayDraft) => void;
}>) {
  const protocol = protocols.find((item) => item.slug === value.protocol);
  return (
    <fieldset className="capability-draft">
      <legend>Through a gateway at home</legend>
      {protocols.length === 0 ? (
        <p className="muted">No gateway protocols are in the registry yet.</p>
      ) : (
        <>
          <label htmlFor="gateway-protocol">Protocol</label>
          <select id="gateway-protocol" value={value.protocol} onChange={(event) => onChange({ ...EMPTY_GATEWAY_DRAFT, protocol: event.target.value })}>
            <option value="">Choose a protocol…</option>
            {protocols.map((item) => <option key={item.slug} value={item.slug}>{item.name}</option>)}
          </select>
        </>
      )}
      {protocol !== undefined && (
        <>
          <p className="muted">{protocol.summary}</p>
          {Object.entries(protocol.features).map(([name, feature]) => {
            const kind = kindOf(feature);
            const choices = capabilities.filter((capability) => capability.kind === kind && capability.name.trim() !== "");
            if (isPattern(name)) {
              return <PatternFeature key={name} name={name} summary={feature.summary ?? name} choices={choices} value={value} onChange={onChange} />;
            }
            return (
              <div key={name}>
                <label htmlFor={`gateway-feature-${name}`}>{feature.summary ?? name}</label>
                <select id={`gateway-feature-${name}`} value={value.features[name] ?? ""}
                  onChange={(event) => onChange({ ...value, features: { ...value.features, [name]: event.target.value } })}>
                  <option value="">Not used</option>
                  {choices.map((capability) => <option key={capability.name} value={capability.name}>{capability.name}</option>)}
                </select>
              </div>
            );
          })}
          {([
            ...defaultableFields(protocol).map(([name, field]): DefaultInput => ({
              name, label: field.label ?? name, start: String(field.default), number: typeof field.default === "number",
            })),
            ...Object.entries(protocol.settings).map(([name, setting]): DefaultInput => ({
              name, label: `${setting.label ?? name}${setting.unit === undefined ? "" : ` (${setting.unit})`}`,
              start: String(setting.default ?? ""), number: true, min: setting.min, max: setting.max,
            })),
          ]).map((item) => (
            <div key={item.name}>
              <label htmlFor={`gateway-default-${item.name}`}>{item.label}</label>
              <input id={`gateway-default-${item.name}`} value={value.defaults[item.name] ?? item.start}
                type={item.number ? "number" : "text"} min={item.min} max={item.max}
                onChange={(event) => onChange({ ...value, defaults: { ...value.defaults, [item.name]: event.target.value } })} />
            </div>
          ))}
        </>
      )}
    </fieldset>
  );
}

/** A pattern feature: the maker types each code (a Tuya status code or a command) and picks the capability it maps to. */
function PatternFeature({ name, summary, choices, value, onChange }: Readonly<{
  name: string;
  summary: string;
  choices: readonly CapabilityChoice[];
  value: GatewayDraft;
  onChange: (value: GatewayDraft) => void;
}>) {
  const prefix = patternPrefix(name);
  const [code, setCode] = useState("");
  const mapped = Object.entries(value.features).filter(([key]) => key.startsWith(prefix) && key.length > prefix.length);
  const set = (key: string, capability: string) => onChange({ ...value, features: { ...value.features, [key]: capability } });
  const clear = ([key]: readonly [string, string]) => {
    onChange({ ...value, features: Object.fromEntries(Object.entries(value.features).filter(([name]) => name !== key)) });
  };
  return (
    <fieldset className="capability-draft">
      <legend>{summary}</legend>
      {mapped.map((entry) => (
        <div key={entry[0]}>
          <label htmlFor={`gateway-feature-${entry[0]}`}>{entry[0].slice(prefix.length)}</label>
          <select id={`gateway-feature-${entry[0]}`} value={entry[1]} onChange={(event) => set(entry[0], event.target.value)}>
            <option value="">Not used</option>
            {choices.map((capability) => <option key={capability.name} value={capability.name}>{capability.name}</option>)}
          </select>
          <button type="button" className="link-button" onClick={() => clear(entry)}>Remove</button>
        </div>
      ))}
      <label htmlFor={`gateway-code-${prefix}`}>Code</label>
      <input id={`gateway-code-${prefix}`} maxLength={60} value={code} placeholder={prefix === "status:" ? "va_temperature" : "switch_1"}
        onChange={(event) => setCode(event.target.value)} />
      <button type="button" className="link-button" disabled={!/^[a-z0-9_]+$/u.test(code.trim())}
        onClick={() => { set(`${prefix}${code.trim()}`, ""); setCode(""); }}>Map this code</button>
    </fieldset>
  );
}
