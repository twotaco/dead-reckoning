import { useEffect, useRef, useState, type FormEvent } from "react";

import { ApiError, apiRequest } from "./session.js";
import { track } from "./analytics.js";

/**
 * Agent access: name an MCP agent, give it one World and the permissions you
 * choose, and manage the connection. The raw credential is held in component
 * state only. It is never written to storage, a URL or the console, and it is
 * gone when the maker leaves this tab or reloads.
 */

export const SETUP_PERMISSIONS = [
  "inspect_world_setup",
  "inspect_registry",
  "draft_device_model",
  "draft_device_setup",
  "draft_mate_onboarding",
  "request_device_check",
] as const;
export type SetupPermissionId = (typeof SETUP_PERMISSIONS)[number];

export const READ_PERMISSIONS: readonly { id: string; label: string }[] = [
  { id: "read_channel", label: "Watch the World's channel — messages, wake reasons, and timing" },
  { id: "read_diagnostics", label: "Read device health, turn facts, and model spend" },
  { id: "see_pictures", label: "Include picture URLs in channel and turn fact responses" },
];

const DAY_MS = 24 * 60 * 60 * 1000;
export const MIN_EXPIRY_MS = 60_000;
export const MAX_EXPIRY_MS = 30 * DAY_MS;

export type SafeEvent = Readonly<{ sequence: number; eventTime: string; eventKind: string; actorKind: string; outcomeCategory: string }>;

export type ConnectionManifest = Readonly<{
  generatedAt: string;
  connectionId: string;
  agentName: string;
  world: Readonly<{ id: string; name: string }>;
  state: "active" | "revoked" | "expired";
  createdAt: string;
  credentialExpiresAt: string;
  revokedAt: string | null;
  lastSuccessfulUseAt: string | null;
  lastSuccessfulUseLabel: string;
  permissions: readonly Readonly<{ id: string; grant: "granted"; availability: "implemented" | "unavailable"; unavailableReason?: "not_built" | "owner_role" }>[];
  approvalsGranted: false;
}>;

export type ConnectionEntry =
  | Readonly<{ connectionId: string; status: "unavailable" }>
  | Readonly<{
    connectionId: string;
    status: "available";
    connection: Readonly<{
      manifest: ConnectionManifest;
      owner: Readonly<{ userId: string; displayName: string | null }>;
      canManage: boolean;
      canDelete?: boolean;
      securityEvents: readonly SafeEvent[];
    }>;
  }>;

type CredentialResponse = Readonly<{
  connectionId: string;
  credentialExpiresAt: string;
  rawCredential: Readonly<{ status: "display_once"; value: string }> | Readonly<{ status: "omitted" }>;
  setupInstructions: Readonly<{ endpoint: string }>;
}>;

type Confirmation = Readonly<{
  setupSubmissionId: string;
  summary: Readonly<{ agentName: string; world: Readonly<{ id: string; name: string }>; permissions: readonly string[]; credentialExpiresAt: string }>;
}>;

/** Date, time and time zone, as the maker's browser shows them. */
export function formatExpiry(iso: string): string {
  return new Date(iso).toLocaleString(undefined, {
    year: "numeric", month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZoneName: "short",
  });
}

/** `datetime-local` text for a moment, in the browser's own time zone. */
export function localInputValue(at: Date): string {
  const shifted = new Date(at.getTime() - at.getTimezoneOffset() * 60_000);
  return shifted.toISOString().slice(0, 16);
}

/** The ready-to-paste client configuration. It names the variable, never the token. */
export function clientConfiguration(endpoint: string): string {
  return JSON.stringify({
    mcpServers: {
      animates: { url: endpoint, headers: { Authorization: "Bearer ${ANIMATES_AGENT_TOKEN}" } },
    },
  }, null, 2);
}

export function AgentAccess({ environmentId }: Readonly<{ environmentId: string }>) {
  const base = `/api/worlds/${environmentId}/agent-connections`;
  const [list, setList] = useState<{ endpoint: string; connections: readonly ConnectionEntry[] } | null | undefined>();
  const [error, setError] = useState<string>();
  /** The one place a raw credential lives: this component's state. */
  const [issued, setIssued] = useState<CredentialResponse>();

  const load = async () => {
    try {
      setList(await apiRequest<{ endpoint: string; connections: ConnectionEntry[] }>(base));
      setError(undefined);
    } catch (failure) {
      // Never show an earlier list as if it were current.
      setList(null);
      setError(failure instanceof Error ? failure.message : "Agent access couldn't be loaded.");
    }
  };
  useEffect(() => { void load(); }, [environmentId]);

  const endpoint = list?.endpoint ?? `${typeof window === "undefined" ? "" : window.location.origin}/mcp`;

  return (
    <section aria-label="Agent access" className="setup">
      <h3>Agent access</h3>
      <p className="muted">
        Connect an MCP agent to this world. It gets only the permissions you tick, for this world only, until the credential
        expires or you revoke it. Permissions are not approvals: changes and physical actions still wait for you.
      </p>
      {issued !== undefined && (
        <CredentialPanel response={issued} onDone={() => { setIssued(undefined); void load(); }} />
      )}
      <SetupFlow base={base} onCreated={(response) => { setIssued(response); void load(); }} />
      <h3>Connections</h3>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
      {list === undefined && <p className="empty-state">Loading…</p>}
      {list === null && <p className="empty-state">Access manifest unavailable</p>}
      {list !== null && list !== undefined && list.connections.length === 0 && <p className="empty-state">No agent connections yet.</p>}
      {list !== null && list !== undefined && (
        <ul className="agent-list">
          {list.connections.map((entry) => (
            <li key={entry.connectionId}>
              <ConnectionCard
                entry={entry}
                base={base}
                onChanged={() => { void load(); }}
                onRotated={(response) => { setIssued(response); void load(); }}
              />
            </li>
          ))}
        </ul>
      )}
      <p className="muted">MCP endpoint: <code>{endpoint}</code></p>
    </section>
  );
}

/** A copy button that says "Copied" once its own text is on the clipboard. */
function CopyButton({ text, label, secondary = false }: Readonly<{ text: string; label: string; secondary?: boolean }>) {
  const [copied, setCopied] = useState(false);
  useEffect(() => setCopied(false), [text]);
  return (
    <button type="button" className={secondary ? "small-button secondary" : "small-button"} onClick={() => {
      void navigator.clipboard.writeText(text).then(() => setCopied(true), () => setCopied(false));
    }}>{copied ? "Copied" : label}</button>
  );
}

/** The one-time credential, with the endpoint and a ready-to-paste configuration. */
export function CredentialPanel({ response, onDone }: Readonly<{ response: CredentialResponse; onDone: () => void }>) {
  const panel = useRef<HTMLDivElement>(null);
  const { endpoint } = response.setupInstructions;
  const raw = response.rawCredential;
  // A new credential appears at the top of a long page: bring it into view and move focus to it.
  useEffect(() => {
    panel.current?.scrollIntoView?.({ block: "start", behavior: "smooth" });
    panel.current?.focus({ preventScroll: true });
  }, [response]);
  return (
    <div className="agent-credential" role="region" aria-label="Connection credential" tabIndex={-1} ref={panel}>
      {raw.status === "display_once" ? (
        <>
          <h4>Copy your credential now</h4>
          <p role="alert"><strong>It will not be shown again.</strong> Animates keeps no copy it can show you. If you lose it, rotate the credential to get a new one.</p>
          <div className="connect-command">
            <code aria-label="Connection credential" data-testid="raw-credential">{raw.value}</code>
            <CopyButton text={raw.value} label="Copy" />
          </div>
        </>
      ) : (
        <>
          <h4>This credential was already shown</h4>
          <p role="alert">Animates can't show it again. Rotate the credential to get a new one.</p>
        </>
      )}
      <p>Valid until {formatExpiry(response.credentialExpiresAt)}.</p>
      <h4>Set it up</h4>
      <ol>
        <li>Store the credential in a secret or an environment variable named <code>ANIMATES_AGENT_TOKEN</code>.</li>
        <li>Set your MCP client to send <code>{"Authorization: Bearer ${ANIMATES_AGENT_TOKEN}"}</code> to the endpoint below.</li>
        <li>Keep the credential out of any file you commit.</li>
        <li>Reload the changed environment or configuration, then reconnect the MCP client.</li>
      </ol>
      <p>MCP endpoint: <code>{endpoint}</code></p>
      <div className="connect-command">
        <pre className="agent-config" aria-label="Client configuration">{clientConfiguration(endpoint)}</pre>
        <CopyButton text={clientConfiguration(endpoint)} label="Copy configuration" secondary />
      </div>
      <div className="form-buttons">
        <button type="button" onClick={onDone}>{raw.status === "display_once" ? "I've saved it" : "Close"}</button>
      </div>
    </div>
  );
}

function SetupFlow({ base, onCreated }: Readonly<{ base: string; onCreated: (response: CredentialResponse) => void }>) {
  const [name, setName] = useState("");
  const [granted, setGranted] = useState<readonly string[]>([]);
  const [expires, setExpires] = useState(() => localInputValue(new Date(Date.now() + 7 * DAY_MS)));
  const [fields, setFields] = useState<Readonly<Record<string, string>>>({});
  const [problem, setProblem] = useState<string>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [busy, setBusy] = useState(false);
  const now = Date.now();

  const body = () => ({ agentName: name, permissions: granted, credentialExpiresAt: new Date(expires).toISOString() });
  const fail = (failure: unknown) => {
    setProblem(failure instanceof Error ? failure.message : "That didn't work.");
    setFields(failure instanceof ApiError ? failure.fields : {});
  };

  async function review(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setBusy(true);
    setProblem(undefined);
    setFields({});
    try {
      if (Number.isNaN(new Date(expires).getTime())) {
        setFields({ credentialExpiresAt: "Choose an expiry date and time." });
        return;
      }
      setConfirmation(await apiRequest<Confirmation>(`${base}/validate`, { method: "POST", body: body() }));
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  async function confirm() {
    if (confirmation === undefined) return;
    setBusy(true);
    setProblem(undefined);
    try {
      // The confirmed values are the ones shown, not whatever the form holds now.
      const response = await apiRequest<CredentialResponse>(base, {
        method: "POST",
        body: {
          setupSubmissionId: confirmation.setupSubmissionId,
          agentName: confirmation.summary.agentName,
          permissions: confirmation.summary.permissions,
          credentialExpiresAt: confirmation.summary.credentialExpiresAt,
        },
      });
      track("agent_connected");
      setConfirmation(undefined);
      setName("");
      setGranted([]);
      onCreated(response);
    } catch (failure) {
      fail(failure);
    } finally {
      setBusy(false);
    }
  }

  if (confirmation !== undefined) {
    return (
      <ConfirmationSummary
        confirmation={confirmation}
        busy={busy}
        problem={problem}
        onConfirm={() => { void confirm(); }}
        onBack={() => { setConfirmation(undefined); setProblem(undefined); }}
      />
    );
  }

  return (
    <form className="setup-form" onSubmit={review} aria-label="Connect an agent">
      <h4>Connect an agent</h4>
      <label htmlFor="agent-name">Agent name</label>
      <input id="agent-name" required maxLength={100} value={name} placeholder="Kiro on my laptop"
        aria-invalid={fields.agentName !== undefined} aria-describedby={fields.agentName ? "agent-name-error" : undefined}
        onChange={(event) => setName(event.target.value)} />
      {fields.agentName !== undefined && <p className="form-error" id="agent-name-error" role="alert">{fields.agentName}</p>}
      <label htmlFor="agent-world">World</label>
      <select id="agent-world" disabled value="this"><option value="this">This world only</option></select>
      <PermissionChoices granted={granted} onChange={setGranted} errorId={fields.permissions ? "agent-permissions-error" : undefined} />
      {fields.permissions !== undefined && <p className="form-error" id="agent-permissions-error" role="alert">{fields.permissions}</p>}
      <label htmlFor="agent-expires">Credential expires</label>
      <input id="agent-expires" type="datetime-local" required value={expires}
        min={localInputValue(new Date(now + MIN_EXPIRY_MS))} max={localInputValue(new Date(now + MAX_EXPIRY_MS))}
        aria-invalid={fields.credentialExpiresAt !== undefined} aria-describedby="agent-expires-help"
        onChange={(event) => setExpires(event.target.value)} />
      <p className="muted" id="agent-expires-help">From 1 minute to 30 days from now, in your time zone.</p>
      {fields.credentialExpiresAt !== undefined && <p className="form-error" role="alert">{fields.credentialExpiresAt}</p>}
      <p className="muted">You can revoke an active connection at any time from this page.</p>
      <button type="submit" disabled={busy}>{busy ? "Checking…" : "Review"}</button>
      {problem !== undefined && <p className="form-error" role="alert">{problem}</p>}
    </form>
  );
}

/** The permission checkboxes, for a new connection and for changing an active one. */
export function PermissionChoices({ granted, onChange, idPrefix = "permission", errorId }: Readonly<{
  granted: readonly string[];
  onChange: (granted: readonly string[]) => void;
  idPrefix?: string;
  errorId?: string | undefined;
}>) {
  const toggle = (id: string, on: boolean) => onChange(on ? [...granted, id] : granted.filter((item) => item !== id));
  return (
    <fieldset className="agent-permissions" aria-describedby={errorId}>
      <legend>Permissions</legend>
      <p className="permission-section-label">Setup permissions</p>
      {SETUP_PERMISSIONS.map((permission) => (
        <label className="choice" key={permission} htmlFor={`${idPrefix}-${permission}`}>
          <input id={`${idPrefix}-${permission}`} type="checkbox" checked={granted.includes(permission)}
            onChange={(event) => toggle(permission, event.target.checked)} />
          <code>{permission}</code>
        </label>
      ))}
      <p className="permission-section-label">Read permissions</p>
      {READ_PERMISSIONS.map(({ id, label }) => (
        <label className="choice" key={id} htmlFor={`${idPrefix}-${id}`}>
          <input id={`${idPrefix}-${id}`} type="checkbox" checked={granted.includes(id)}
            onChange={(event) => toggle(id, event.target.checked)} />
          <code>{id}</code>
          <span className="permission-desc">{label}</span>
        </label>
      ))}
    </fieldset>
  );
}

export function ConfirmationSummary({ confirmation, busy, problem, onConfirm, onBack }: Readonly<{
  confirmation: Confirmation;
  busy: boolean;
  problem: string | undefined;
  onConfirm: () => void;
  onBack: () => void;
}>) {
  const { summary } = confirmation;
  return (
    <div className="setup-form" role="region" aria-label="Confirm agent connection">
      <h4>Confirm this connection</h4>
      <dl className="agent-facts">
        <dt>Agent</dt><dd>{summary.agentName}</dd>
        <dt>World</dt><dd>{summary.world.name}</dd>
        <dt>Permissions</dt>
        <dd><ul>{summary.permissions.map((permission) => <li key={permission}><code>{permission}</code></li>)}</ul></dd>
        <dt>Expires</dt><dd>{formatExpiry(summary.credentialExpiresAt)}</dd>
      </dl>
      <p className="muted">These permissions let the agent ask. They do not approve any change or physical action. You do that here.</p>
      <div className="form-buttons">
        <button type="button" disabled={busy} onClick={onConfirm}>{busy ? "Creating…" : "Confirm and create"}</button>
        <button type="button" className="secondary" disabled={busy} onClick={onBack}>Back</button>
      </div>
      {problem !== undefined && <p className="form-error" role="alert">{problem}</p>}
    </div>
  );
}

const EVENT_LABELS: Readonly<Record<string, string>> = {
  connection_created: "Created",
  connection_activated: "Activated",
  credential_rotated: "Credential rotated",
  connection_revoked: "Revoked",
  connection_expired: "Expired",
  request_denied: "Request denied",
  review_request_decided: "Proposal decided",
  permissions_changed: "Permissions changed",
  credential_expiry_changed: "Expiry changed",
  connection_removed: "Deleted from the list",
};

/**
 * The latest expiry the current credential may have: 30 days from when it was issued, which is the time of the
 * connection's activation or its latest rotation. Never later than 30 days from now.
 */
export function latestExpiryOf(events: readonly SafeEvent[], now = Date.now()): Date {
  const issued = events
    .filter((event) => event.eventKind === "connection_activated" || event.eventKind === "credential_rotated")
    .reduce((latest, event) => Math.max(latest, Date.parse(event.eventTime)), Number.NEGATIVE_INFINITY);
  const cap = Number.isFinite(issued) ? issued + MAX_EXPIRY_MS : now + MAX_EXPIRY_MS;
  return new Date(Math.min(cap, now + MAX_EXPIRY_MS));
}

const UNAVAILABLE_LABELS = { not_built: "Not built yet", owner_role: "Your role can't do this" } as const;

const STATE_LABELS = { active: "Active", revoked: "Revoked", expired: "Expired" } as const;

export function ConnectionCard({ entry, base, onChanged, onRotated }: Readonly<{
  entry: ConnectionEntry;
  base: string;
  onChanged: () => void;
  onRotated: (response: CredentialResponse) => void;
}>) {
  const [panel, setPanel] = useState<"none" | "permissions" | "expiry" | "rotate" | "revoke" | "delete">("none");
  const [rotationRequestId, setRotationRequestId] = useState("");
  const [expires, setExpires] = useState("");
  const [granted, setGranted] = useState<readonly string[]>([]);
  const [problem, setProblem] = useState<string>();
  const [busy, setBusy] = useState(false);

  if (entry.status === "unavailable") {
    return <article className="device-card"><p className="empty-state">Access manifest unavailable</p></article>;
  }
  const { manifest, owner, canManage, canDelete = false, securityEvents } = entry.connection;

  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setProblem(undefined);
    try {
      await work();
    } catch (failure) {
      // A field message says what to change; show it rather than the general "Check the highlighted fields."
      const field = failure instanceof ApiError ? Object.values(failure.fields)[0] : undefined;
      setProblem(field ?? (failure instanceof Error ? failure.message : "That didn't work."));
    } finally {
      setBusy(false);
    }
  };
  const latestExpiry = latestExpiryOf(securityEvents);

  return (
    <article className="device-card agent-card">
      <p className="card-kicker">{STATE_LABELS[manifest.state]}</p>
      <h4>{manifest.agentName}</h4>
      <dl className="agent-facts">
        <dt>Owner</dt><dd>{owner.displayName ?? owner.userId}</dd>
        <dt>World</dt><dd>{manifest.world.name}</dd>
        <dt>Created</dt><dd>{formatExpiry(manifest.createdAt)}</dd>
        <dt>Credential expires</dt><dd>{formatExpiry(manifest.credentialExpiresAt)}</dd>
        <dt>Revoked</dt><dd>{manifest.revokedAt === null ? "Not revoked" : formatExpiry(manifest.revokedAt)}</dd>
        <dt>Manifest generated</dt><dd>{formatExpiry(manifest.generatedAt)}</dd>
        <dt>Last successful use</dt>
        <dd>{manifest.lastSuccessfulUseAt === null ? "Never used" : formatExpiry(manifest.lastSuccessfulUseAt)}</dd>
      </dl>
      <h5>Granted permissions</h5>
      <ul className="device-abilities">
        {manifest.permissions.map((permission) => (
          <li key={permission.id}>
            <code>{permission.id}</code>
            <span>Granted · {permission.availability === "implemented" ? "Available" : permission.unavailableReason === undefined ? "Not available yet" : UNAVAILABLE_LABELS[permission.unavailableReason]}</span>
          </li>
        ))}
      </ul>
      <p className="muted">Granted is not approved. Approvals granted: none. Changes and physical actions wait for you.</p>

      {canManage && panel === "none" && manifest.state === "active" && (
        <div className="form-buttons">
          <button type="button" className="secondary" onClick={() => {
            setGranted(manifest.permissions.map((permission) => permission.id));
            setPanel("permissions");
          }}>Edit permissions</button>
          <button type="button" className="secondary" onClick={() => {
            setExpires(localInputValue(new Date(manifest.credentialExpiresAt)));
            setPanel("expiry");
          }}>Change expiry</button>
          <button type="button" className="secondary" onClick={() => {
            setRotationRequestId(crypto.randomUUID());
            setExpires(localInputValue(new Date(Date.now() + 7 * DAY_MS)));
            setPanel("rotate");
          }}>Rotate credential</button>
          <button type="button" className="danger" onClick={() => setPanel("revoke")}>Revoke</button>
        </div>
      )}
      {canDelete && panel === "none" && manifest.state !== "active" && (
        <div className="form-buttons">
          <button type="button" className="secondary" onClick={() => setPanel("delete")}>Delete</button>
        </div>
      )}
      {panel === "permissions" && (
        <form className="setup-form inline-form" aria-label={`Edit permissions for ${manifest.agentName}`} onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await apiRequest(`${base}/${entry.connectionId}/permissions`, { method: "POST", body: { permissions: granted } });
            setPanel("none");
            onChanged();
          });
        }}>
          <PermissionChoices granted={granted} onChange={setGranted} idPrefix={`edit-${entry.connectionId}`} />
          <p className="muted">The agent's next request uses these. Its credential stays the same.</p>
          <div className="form-buttons">
            <button type="submit" disabled={busy || granted.length === 0}>{busy ? "Saving…" : "Save permissions"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPanel("none")}>Cancel</button>
          </div>
        </form>
      )}
      {panel === "expiry" && (
        <form className="setup-form inline-form" aria-label={`Change expiry for ${manifest.agentName}`} onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            await apiRequest(`${base}/${entry.connectionId}/expiry`, {
              method: "POST",
              body: { credentialExpiresAt: new Date(expires).toISOString() },
            });
            setPanel("none");
            onChanged();
          });
        }}>
          <label htmlFor={`expiry-${entry.connectionId}`}>Credential expires</label>
          <input id={`expiry-${entry.connectionId}`} type="datetime-local" required value={expires}
            min={localInputValue(new Date(Date.now() + MIN_EXPIRY_MS))} max={localInputValue(latestExpiry)}
            onChange={(event) => setExpires(event.target.value)} />
          <p className="muted">
            From 1 minute from now up to {formatExpiry(latestExpiry.toISOString())}, 30 days from when this credential was issued.
            The credential stays the same. To go further, rotate it.
          </p>
          <div className="form-buttons">
            <button type="submit" disabled={busy}>{busy ? "Saving…" : "Save expiry"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPanel("none")}>Cancel</button>
          </div>
        </form>
      )}
      {panel === "delete" && (
        <div className="setup-form inline-form" role="group" aria-label={`Delete ${manifest.agentName}`}>
          <p>This takes it off the list for good. Its security history is kept.</p>
          <div className="form-buttons">
            <button type="button" className="danger" disabled={busy} onClick={() => {
              void run(async () => {
                await apiRequest(`${base}/${entry.connectionId}`, { method: "DELETE" });
                setPanel("none");
                onChanged();
              });
            }}>{busy ? "Deleting…" : "Confirm delete"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPanel("none")}>Cancel</button>
          </div>
        </div>
      )}
      {panel === "rotate" && (
        <form className="setup-form inline-form" aria-label={`Rotate credential for ${manifest.agentName}`} onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const response = await apiRequest<CredentialResponse>(`${base}/${entry.connectionId}/rotate`, {
              method: "POST",
              body: { rotationRequestId, credentialExpiresAt: new Date(expires).toISOString() },
            });
            setPanel("none");
            onRotated(response);
          });
        }}>
          <p>The current credential stops working at once. The new one is shown once.</p>
          <label htmlFor={`rotate-${entry.connectionId}`}>New credential expires</label>
          <input id={`rotate-${entry.connectionId}`} type="datetime-local" required value={expires}
            min={localInputValue(new Date(Date.now() + MIN_EXPIRY_MS))} max={localInputValue(new Date(Date.now() + MAX_EXPIRY_MS))}
            onChange={(event) => setExpires(event.target.value)} />
          <div className="form-buttons">
            <button type="submit" disabled={busy}>{busy ? "Rotating…" : "Confirm rotation"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPanel("none")}>Cancel</button>
          </div>
        </form>
      )}
      {panel === "revoke" && (
        <div className="setup-form inline-form" role="group" aria-label={`Revoke ${manifest.agentName}`}>
          <p>Revoking stops this agent at once. It can't be undone; create a new connection to give access again.</p>
          <div className="form-buttons">
            <button type="button" className="danger" disabled={busy} onClick={() => {
              void run(async () => {
                await apiRequest(`${base}/${entry.connectionId}/revoke`, { method: "POST", body: {} });
                setPanel("none");
                onChanged();
              });
            }}>{busy ? "Revoking…" : "Confirm revoke"}</button>
            <button type="button" className="secondary" disabled={busy} onClick={() => setPanel("none")}>Cancel</button>
          </div>
        </div>
      )}
      {problem !== undefined && <p className="form-error" role="alert">{problem}</p>}

      <h5>Security history</h5>
      <ol className="agent-events">
        {securityEvents.map((event) => (
          <li key={event.sequence}>
            <time dateTime={event.eventTime}>{formatExpiry(event.eventTime)}</time>{" "}
            {EVENT_LABELS[event.eventKind] ?? event.eventKind}
            <span className="muted"> · by {event.actorKind.replaceAll("_", " ")}</span>
          </li>
        ))}
      </ol>
    </article>
  );
}
