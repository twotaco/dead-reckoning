import { useEffect, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";

import { Skinned, SmallWorld, WORLD_REFRESH_MS, type Route, type WorldView } from "./Platform.js";
import { useBackdrop, type WorldTheme } from "./skin.js";
import { EpisodeReview } from "./Episodes.js";
import { apiRequest, sendSignInLink, type SessionState } from "./session.js";

export type MemberWorld = Readonly<{
  environmentId: string;
  name: string;
  description: string | null;
  role: "administrator" | "operator" | "observer";
  personal: boolean;
}>;

export type MemberWorldView = WorldView & Readonly<{
  world: Readonly<{
    id: string;
    role: MemberWorld["role"];
    canEdit: boolean;
    canSpeak: boolean;
    themePrompt: string | null;
    scenario: string;
    heartbeatMinutes: number | null;
  }>;
}>;

type Navigate = (to: Route) => (event: MouseEvent<HTMLAnchorElement>) => void;

const ROLE_LABELS: Readonly<Record<MemberWorld["role"], string>> = {
  administrator: "Owner",
  operator: "Operator",
  observer: "Viewer",
};

export function SignIn({ session, navigate }: Readonly<{ session: SessionState; navigate: Navigate }>) {
  const [email, setEmail] = useState("");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">("idle");
  const [error, setError] = useState<string>();

  if (session.kind === "signed_in") {
    return (
      <PageHead eyebrow="Account" title="You're signed in">
        <p className="lede-small">Signed in as {session.email}.</p>
        <a className="button-link" href="/my-worlds" onClick={navigate("/my-worlds")}>Go to my worlds</a>
      </PageHead>
    );
  }
  if (session.kind === "unavailable") {
    return <PageHead eyebrow="Account" title="Sign-in is unavailable"><p className="lede-small">This server isn't configured for sign-in.</p></PageHead>;
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setStatus("sending");
    try {
      await sendSignInLink(email.trim(), "/my-worlds");
      setStatus("sent");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Couldn't send the link.");
      setStatus("idle");
    }
  }

  return (
    <PageHead eyebrow="Account" title="Sign in to Animates">
      <p className="lede-small">
        We'll email you a sign-in link. New here? The same link creates your account, and then you can set up your
        own world.
      </p>
      {status === "sent" ? (
        <p className="notice">Check {email.trim()} for your sign-in link. You can close this tab.</p>
      ) : (
        <form className="setup-form" onSubmit={submit}>
          <label htmlFor="sign-in-email">Email</label>
          <div className="form-row">
            <input id="sign-in-email" type="email" required autoComplete="email" value={email}
              onChange={(event) => setEmail(event.target.value)} />
            <button type="submit" disabled={status === "sending"}>{status === "sending" ? "Sending…" : "Email me a link"}</button>
          </div>
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        </form>
      )}
    </PageHead>
  );
}

export function MyWorlds({ session, navigate }: Readonly<{ session: SessionState; navigate: Navigate }>) {
  const [worlds, setWorlds] = useState<readonly MemberWorld[]>();
  const [error, setError] = useState<string>();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [creating, setCreating] = useState(false);

  useEffect(() => {
    if (session.kind !== "signed_in") return;
    let active = true;
    apiRequest<{ worlds: MemberWorld[] }>("/api/me/worlds").then(
      (result) => { if (active) setWorlds(result.worlds); },
      (failure: unknown) => { if (active) setError(messageOf(failure)); },
    );
    return () => { active = false; };
  }, [session.kind]);

  if (session.kind === "loading") return <p className="empty-state">Loading…</p>;
  if (session.kind !== "signed_in") return <SignedOutPrompt navigate={navigate} />;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError(undefined);
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const world = await apiRequest<MemberWorld>("/api/worlds", { method: "POST", body: { name, description, timeZone } });
      window.history.pushState({}, "", `/my-worlds/${world.environmentId}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setCreating(false);
    }
  }

  return (
    <>
      <PageHead eyebrow="My worlds" title="Your worlds">
        <p className="lede-small">A world is self-contained: its devices, the Mates who live in them, its channel, and its Director.</p>
      </PageHead>
      <section aria-labelledby="owned-title">
        <div className="section-heading"><p className="section-number">01</p><h2 id="owned-title">Worlds</h2></div>
        {worlds === undefined && error === undefined && <p className="empty-state">Loading your worlds…</p>}
        {worlds !== undefined && worlds.length === 0 && <p className="empty-state">You don't have a world yet. Create one below.</p>}
        {worlds !== undefined && worlds.length > 0 && (
          <div className="world-grid">
            {worlds.map((world) => (
              <article className="world-card" key={world.environmentId}>
                <p className="card-kicker">{ROLE_LABELS[world.role]}</p>
                <h3>{world.name}</h3>
                <p>{world.description ?? ""}</p>
                <a className="button-link" href={`/my-worlds/${world.environmentId}`}
                  onClick={navigate(`/my-worlds/${world.environmentId}`)}>Open</a>
              </article>
            ))}
          </div>
        )}
      </section>
      <section aria-labelledby="create-title">
        <div className="section-heading"><p className="section-number">02</p><h2 id="create-title">Create a world</h2></div>
        <form className="setup-form" onSubmit={create}>
          <label htmlFor="world-name">Name</label>
          <input id="world-name" required maxLength={80} value={name} placeholder="Garage workshop"
            onChange={(event) => setName(event.target.value)} />
          <label htmlFor="world-description">What's there</label>
          <textarea id="world-description" maxLength={500} value={description}
            placeholder="A garage with a 3D printer, a webcam over the bench, and a cat who visits."
            onChange={(event) => setDescription(event.target.value)} />
          <button type="submit" disabled={creating}>{creating ? "Creating…" : "Create world"}</button>
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        </form>
      </section>
    </>
  );
}

export function OwnedWorld({ session, navigate, environmentId }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  environmentId: string;
}>) {
  const [view, setView] = useState<MemberWorldView>();
  const [error, setError] = useState<string>();
  const [preview, setPreview] = useState<WorldTheme | null>();

  useEffect(() => {
    if (session.kind !== "signed_in") return;
    let active = true;
    setView(undefined);
    const load = () => apiRequest<MemberWorldView>(`/api/worlds/${environmentId}`).then(
      (result) => { if (active) setView(result); },
      (failure: unknown) => { if (active) setError(messageOf(failure)); },
    );
    void load();
    const timer = window.setInterval(() => { void load(); }, WORLD_REFRESH_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [session.kind, environmentId]);

  if (session.kind === "loading") return <main className="platform"><p className="empty-state">Loading…</p></main>;
  if (session.kind !== "signed_in") return <main className="platform"><SignedOutPrompt navigate={navigate} /></main>;
  if (view === undefined) {
    return (
      <main className="platform">
        <p className="empty-state" role={error === undefined ? undefined : "alert"}>{error ?? "Loading the world…"}</p>
      </main>
    );
  }

  /** Every setup change returns the updated world. */
  const change = async (path: string, method: string, body?: unknown) => {
    setError(undefined);
    try {
      setView(await apiRequest<MemberWorldView>(`/api/worlds/${environmentId}${path}`, { method, body }));
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      return false;
    }
  };

  return (
    <Skinned theme={preview === undefined ? view.theme : preview}>
      <p className="breadcrumb"><a href="/my-worlds" onClick={navigate("/my-worlds")}>My worlds</a> / {view.smallWorld.name}</p>
      <SmallWorld
        world={view}
        episodes={<EpisodeReview environmentId={environmentId} canReview={view.world.role !== "observer"} />}
        speak={view.world.canSpeak ? <SpeakBox environmentId={environmentId} onSpoken={setView} /> : undefined}
      />
      {view.world.canEdit && (
        <SkinDesigner
          view={view}
          preview={preview}
          onPreview={setPreview}
          onSaved={(next) => { setView(next); setPreview(undefined); }}
          environmentId={environmentId}
        />
      )}
      {view.world.canEdit && <WorldSetup view={view} change={change} error={error} />}
    </Skinned>
  );
}

type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

const SKIN_IDEAS = [
  "A haunted house on a foggy hill",
  "Sunny balcony garden, terracotta and morning light",
  "Underwater shipwreck with glowing jellyfish",
  "Quiet Japanese tea room, paper and ink",
];

/** Describe a look; the AI designs a skin you can preview, save, or drop. */
export function SkinDesigner({ view, preview, onPreview, onSaved, environmentId }: Readonly<{
  view: MemberWorldView;
  preview: WorldTheme | null | undefined;
  onPreview: (theme: WorldTheme | null | undefined) => void;
  onSaved: (view: MemberWorldView) => void;
  environmentId: string;
}>) {
  const [prompt, setPrompt] = useState(view.world.themePrompt ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const base = `/api/worlds/${environmentId}/theme`;
  const shown = preview === undefined ? view.theme : preview;
  const picture = useBackdrop(shown);
  const previewing = preview !== undefined && preview !== null;

  useEffect(() => {
    if (!previewing) return undefined;
    const cancel = (event: KeyboardEvent) => { if (event.key === "Escape" && !busy) onPreview(undefined); };
    window.addEventListener("keydown", cancel);
    return () => window.removeEventListener("keydown", cancel);
  }, [previewing, busy, onPreview]);

  async function design() {
    setBusy(true);
    setError(undefined);
    setNotice(undefined);
    try {
      const result = await apiRequest<{ theme: WorldTheme; notice?: string }>(`${base}/design`, { method: "POST", body: { prompt } });
      onPreview(result.theme);
      setNotice(result.notice);
      // Show the whole page in the new skin, with the preview bar below.
      window.scrollTo({ top: 0, behavior: "smooth" });
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  async function save(theme: WorldTheme | null) {
    setBusy(true);
    setError(undefined);
    try {
      onSaved(theme === null
        ? await apiRequest<MemberWorldView>(base, { method: "DELETE" })
        : await apiRequest<MemberWorldView>(base, { method: "PUT", body: { theme, prompt } }));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="skin-title" className="setup">
      <div className="section-heading"><p className="section-number">✦</p><h2 id="skin-title">Skin</h2></div>
      <p className="lede-small">
        Describe how this world's pages should look. The designer paints a background picture, then picks colors and
        fonts to match it, and keeps the text readable. Only the world pages change; the Animates bar stays the same.
      </p>
      <form className="setup-form" onSubmit={(event) => { event.preventDefault(); void design(); }}>
        <label htmlFor="skin-prompt">The look</label>
        <textarea id="skin-prompt" required maxLength={300} value={prompt}
          placeholder={SKIN_IDEAS[0]} onChange={(event) => setPrompt(event.target.value)} />
        <div className="skin-ideas">
          {SKIN_IDEAS.map((idea) => (
            <button type="button" className="link-button" key={idea} onClick={() => setPrompt(idea)}>{idea}</button>
          ))}
        </div>
        <button type="submit" disabled={busy || previewing}>{busy && !previewing ? "Designing… about 20 seconds" : "Design it"}</button>
        {!previewing && notice !== undefined && <p className="notice">{notice}</p>}
        {!previewing && error !== undefined && <p className="form-error" role="alert">{error}</p>}
      </form>
      {!previewing && shown && (
        <div className="skin-current">
          <p className="card-kicker">{preview === undefined ? "Current skin" : "Preview, not saved yet"}</p>
          <h3>{shown.name}</h3>
          {picture !== null && <img className="skin-picture" src={picture} alt="" />}
          <ul className="swatches" aria-label="Palette">
            {Object.entries(shown.colors).map(([role, color]) => (
              <li key={role} title={`${role} ${color}`} style={{ background: color }} />
            ))}
          </ul>
          <p className="muted">{shown.headingFont} headings · {shown.bodyFont} text{picture === null ? " · no picture" : ""}</p>
        </div>
      )}
      {view.theme !== null && preview === undefined && (
        <div className="episode-review-buttons">
          <button type="button" className="secondary" disabled={busy} onClick={() => { void save(null); }}>Back to the default look</button>
        </div>
      )}
      {previewing && (
        <>
          <div className="skin-preview-spacer" aria-hidden="true" />
          <form
            className="skin-preview-bar"
            aria-labelledby="skin-preview-title"
            onSubmit={(event) => { event.preventDefault(); void design(); }}
          >
            <div className="skin-preview-heading">
              <p className="card-kicker">Previewing, not saved yet</p>
              <h3 id="skin-preview-title">{preview.name}</h3>
              <ul className="swatches" aria-label="Palette">
                {Object.entries(preview.colors).map(([role, color]) => (
                  <li key={role} title={`${role} ${color}`} style={{ background: color }} />
                ))}
              </ul>
            </div>
            <div className="skin-preview-prompt">
              <label htmlFor="skin-preview-prompt">The look</label>
              <textarea id="skin-preview-prompt" required maxLength={300} rows={2} value={prompt}
                onChange={(event) => setPrompt(event.target.value)} />
              {notice !== undefined && <p className="muted">{notice}</p>}
              {error !== undefined && <p className="form-error" role="alert">{error}</p>}
            </div>
            <div className="skin-preview-actions">
              <button type="button" disabled={busy} onClick={() => { void save(preview); }}>Save this skin</button>
              <button type="submit" className="secondary" disabled={busy}>{busy ? "Designing… about 20 seconds" : "Regenerate"}</button>
              <button type="button" className="secondary" disabled={busy} onClick={() => onPreview(undefined)}>Cancel</button>
            </div>
          </form>
        </>
      )}
    </section>
  );
}

/** A member speaks in the Channel; the Mates answer through the worker, so the page checks back a few times. */
function SpeakBox({ environmentId, onSpoken }: Readonly<{ environmentId: string; onSpoken: (view: MemberWorldView) => void }>) {
  const [text, setText] = useState("");
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [waiting, setWaiting] = useState(false);
  const url = `/api/worlds/${environmentId}`;

  async function send() {
    setSending(true);
    setError(undefined);
    try {
      onSpoken(await apiRequest<MemberWorldView>(`${url}/channel`, { method: "POST", body: { text } }));
      setText("");
      setWaiting(true);
      for (const delay of [6_000, 15_000, 30_000, 60_000]) {
        window.setTimeout(() => {
          void apiRequest<MemberWorldView>(url).then(onSpoken, () => undefined);
          if (delay === 60_000) setWaiting(false);
        }, delay);
      }
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setSending(false);
    }
  }

  return (
    <form className="speak-form" onSubmit={(event) => { event.preventDefault(); void send(); }}>
      <label className="visually-hidden" htmlFor="speak-text">Say something to the World</label>
      <textarea id="speak-text" required maxLength={1000} value={text} placeholder="Say something. Name a Mate to ask them directly."
        onChange={(event) => setText(event.target.value)} />
      <button type="submit" disabled={sending || text.trim() === ""}>{sending ? "Sending…" : "Say it"}</button>
      {waiting && <span className="muted" role="status">The Mates are thinking…</span>}
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
    </form>
  );
}

const HEARTBEATS: readonly Readonly<{ label: string; minutes: number | null }>[] = [
  { label: "Off", minutes: null },
  { label: "Every 15 minutes", minutes: 15 },
  { label: "Every 30 minutes", minutes: 30 },
  { label: "Every hour", minutes: 60 },
  { label: "Every 3 hours", minutes: 180 },
];

/** The Director runs the World's Scenario: who speaks next, and what happens on each Heartbeat. */
function DirectorSettings({ view, change }: Readonly<{ view: MemberWorldView; change: Change }>) {
  const [scenario, setScenario] = useState(view.world.scenario);
  const [minutes, setMinutes] = useState<number | null>(view.world.heartbeatMinutes);
  return (
    <form className="setup-form" onSubmit={(event) => {
      event.preventDefault();
      void change("/director", "PUT", { scenario, heartbeatMinutes: minutes });
    }}>
      <h3>Director</h3>
      <p className="muted">
        The Director is this world's game master. It never speaks as a character. It picks who answers in the channel,
        and on each heartbeat it checks the world against your scenario and decides whether anything needs doing.
      </p>
      <label htmlFor="director-scenario">Scenario</label>
      <textarea id="director-scenario" maxLength={2000} value={scenario}
        placeholder="Keep the house safe: check the sensors and send someone to look when something seems wrong."
        onChange={(event) => setScenario(event.target.value)} />
      <label htmlFor="director-heartbeat">Heartbeat</label>
      <select id="director-heartbeat" value={minutes === null ? "" : String(minutes)}
        onChange={(event) => setMinutes(event.target.value === "" ? null : Number(event.target.value))}>
        {HEARTBEATS.map((option) => (
          <option key={option.label} value={option.minutes === null ? "" : String(option.minutes)}>{option.label}</option>
        ))}
      </select>
      <button type="submit">Save director</button>
    </form>
  );
}

type MateDraft = { name: string; identitySummary: string; traits: string };
const EMPTY_MATE: MateDraft = { name: "", identitySummary: "", traits: "" };

function mateBody(draft: MateDraft, deviceId: string | null) {
  return {
    name: draft.name,
    identitySummary: draft.identitySummary,
    traits: draft.traits.split(",").map((trait) => trait.trim()).filter(Boolean),
    deviceId,
  };
}

/**
 * Owner setup in two steps: register a device (choosing its parts from the
 * registry), then put a Mate in it or leave it as a shared tool.
 */
export function WorldSetup({ view, change, error }: Readonly<{ view: MemberWorldView; change: Change; error?: string | undefined }>) {
  const { smallWorld } = view;
  const [details, setDetails] = useState({ name: smallWorld.name, description: smallWorld.description });
  const [device, setDevice] = useState({ model: view.registry[0]?.id ?? "", parts: [] as string[], alias: "", placement: "" });
  const [newMateFor, setNewMateFor] = useState<string | null>();
  const [mate, setMate] = useState<MateDraft>(EMPTY_MATE);
  const waiting = smallWorld.mates.filter((item) => item.bodyDeviceId === null);
  const mateNames = new Map(smallWorld.mates.map((item) => [item.id, item.name]));

  const mateForm = (deviceId: string | null) => (
    <form className="setup-form mate-form" onSubmit={async (event) => {
      event.preventDefault();
      if (await change("/mates", "POST", mateBody(mate, deviceId))) {
        setMate(EMPTY_MATE);
        setNewMateFor(undefined);
      }
    }}>
      <label htmlFor="mate-name">Name</label>
      <input id="mate-name" required maxLength={40} value={mate.name}
        onChange={(event) => setMate({ ...mate, name: event.target.value })} />
      <label htmlFor="mate-identity">Who they are</label>
      <textarea id="mate-identity" required maxLength={300} value={mate.identitySummary}
        placeholder="A fussy perfectionist who watches the printer and narrates every layer."
        onChange={(event) => setMate({ ...mate, identitySummary: event.target.value })} />
      <label htmlFor="mate-traits">Traits, separated by commas</label>
      <input id="mate-traits" value={mate.traits} placeholder="meticulous, dramatic"
        onChange={(event) => setMate({ ...mate, traits: event.target.value })} />
      <div className="episode-review-buttons">
        <button type="submit">{deviceId === null ? "Add Mate" : "Put this Mate in it"}</button>
        <button type="button" className="secondary" onClick={() => { setNewMateFor(undefined); setMate(EMPTY_MATE); }}>Cancel</button>
      </div>
    </form>
  );

  return (
    <section aria-labelledby="setup-title" className="setup">
      <div className="section-heading"><p className="section-number">05</p><h2 id="setup-title">Set up this world</h2></div>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}

      <div className="setup-grid">
        <form className="setup-form" onSubmit={(event) => { event.preventDefault(); void change("", "PATCH", details); }}>
          <h3>Details</h3>
          <label htmlFor="setup-name">Name</label>
          <input id="setup-name" required maxLength={80} value={details.name}
            onChange={(event) => setDetails({ ...details, name: event.target.value })} />
          <label htmlFor="setup-description">What's there</label>
          <textarea id="setup-description" maxLength={500} value={details.description}
            onChange={(event) => setDetails({ ...details, description: event.target.value })} />
          <button type="submit">Save details</button>
        </form>

        <DirectorSettings view={view} change={change} />

        <form className="setup-form" onSubmit={async (event) => {
          event.preventDefault();
          const ok = await change("/devices", "POST", device);
          if (ok) setDevice({ ...device, parts: [], alias: "", placement: "" });
        }}>
          <h3>1. Register a device</h3>
          <label htmlFor="device-model">What it is, from the registry</label>
          <select id="device-model" value={device.model} onChange={(event) => setDevice({ ...device, model: event.target.value })}>
            {view.registry.map((model) => (
              <option key={model.id} value={model.id}>{model.manufacturer} {model.model}</option>
            ))}
          </select>
          <details className="device-parts">
            <summary>Built from more than one part?</summary>
            <p className="muted">A robot with a Raspberry Pi and camera riding on it is one device. Tick the other parts.</p>
            {view.registry.filter((model) => model.id !== device.model).map((model) => (
              <label className="check-row" key={model.id}>
                <input type="checkbox" checked={device.parts.includes(model.id)}
                  onChange={(event) => setDevice({
                    ...device,
                    parts: event.target.checked ? [...device.parts, model.id] : device.parts.filter((id) => id !== model.id),
                  })} />
                {model.manufacturer} {model.model}
              </label>
            ))}
          </details>
          <label htmlFor="device-alias">Name in this world</label>
          <input id="device-alias" required maxLength={60} value={device.alias} placeholder="Bench robot"
            onChange={(event) => setDevice({ ...device, alias: event.target.value })} />
          <label htmlFor="device-placement">Where it is</label>
          <input id="device-placement" maxLength={120} value={device.placement} placeholder="On the workbench"
            onChange={(event) => setDevice({ ...device, placement: event.target.value })} />
          <button type="submit">Register device</button>
          <p className="muted">New devices show as not connected until they report.</p>
        </form>
      </div>

      <h3>2. Put a Mate in a device</h3>
      <p className="muted">A device with a Mate comes alive as a character that senses only through it. A device without one is a shared tool every Mate can read.</p>
      {smallWorld.devices.length === 0 ? (
        <p className="empty-state">Register a device first.</p>
      ) : (
        <ul className="setup-devices">
          {smallWorld.devices.map((item) => (
            <li key={item.id}>
              <div className="setup-device-head">
                <div>
                  <strong>{item.alias}</strong>
                  <span className="muted"> · {[item.model, ...item.parts].map((part) => `${part.manufacturer} ${part.model}`).join(" + ")}</span>
                </div>
                <button type="button" className="link-button"
                  onClick={() => { void change(`/devices/${item.id}`, "DELETE"); }}>Remove device</button>
              </div>
              {item.mateId !== null ? (
                <p>
                  This is <strong>{mateNames.get(item.mateId)}</strong>.{" "}
                  <button type="button" className="link-button"
                    onClick={() => { void change(`/mates/${item.mateId}/body`, "PUT", { deviceId: null }); }}>Take the Mate out</button>
                </p>
              ) : newMateFor === item.id ? (
                mateForm(item.id)
              ) : (
                <div className="setup-device-actions">
                  <span className="muted">Shared tool, no Mate.</span>
                  <button type="button" onClick={() => { setNewMateFor(item.id); setMate(EMPTY_MATE); }}>Give it a Mate</button>
                  {waiting.length > 0 && (
                    <select aria-label={`Move a waiting Mate into ${item.alias}`} value=""
                      onChange={(event) => {
                        if (event.target.value) void change(`/mates/${event.target.value}/body`, "PUT", { deviceId: item.id });
                      }}>
                      <option value="">Or move in a waiting Mate…</option>
                      {waiting.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
                    </select>
                  )}
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      <h3>Mates waiting for a device</h3>
      <p className="muted">A Mate without a device can talk with the others but cannot sense or act, until you move it into one.</p>
      {waiting.length > 0 && (
        <ul className="chip-list">{waiting.map((m) => <li key={m.id}>{m.name}</li>)}</ul>
      )}
      {newMateFor === null
        ? mateForm(null)
        : <button type="button" className="secondary-button" onClick={() => { setNewMateFor(null); setMate(EMPTY_MATE); }}>Add a Mate with no device yet</button>}
    </section>
  );
}

type CapabilityDraft = { name: string; kind: "read" | "physical_action"; summary: string };
const EMPTY_CAPABILITY: CapabilityDraft = { name: "", kind: "read", summary: "" };

/** Lets a signed-in maker add a Device Model to the shared registry. */
export function ProposeModel({ session, navigate, onProposed }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  onProposed: () => void;
}>) {
  const [draft, setDraft] = useState({
    manufacturer: "", model: "", category: "", connectionType: "local_bridge", connectionDetail: "", notes: "",
  });
  const [capabilities, setCapabilities] = useState<CapabilityDraft[]>([{ ...EMPTY_CAPABILITY }]);
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);

  if (session.kind !== "signed_in") {
    return (
      <section aria-labelledby="propose-title">
        <div className="section-heading"><p className="section-number">+</p><h2 id="propose-title">Add a device model</h2></div>
        <p className="lede-small">Know a device that isn't here? <a href="/sign-in" onClick={navigate("/sign-in")}>Sign in</a> to propose it.</p>
      </section>
    );
  }

  const setCapability = (index: number, patch: Partial<CapabilityDraft>) =>
    setCapabilities(capabilities.map((item, at) => (at === index ? { ...item, ...patch } : item)));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSending(true);
    setError(undefined);
    try {
      await apiRequest("/api/registry/proposals", { method: "POST", body: { ...draft, capabilities } });
      onProposed();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="propose-title">
      <div className="section-heading"><p className="section-number">+</p><h2 id="propose-title">Add a device model</h2></div>
      <p className="lede-small">
        Describe what this kind of device can do and how it connects. Leave out anything about your own unit: no
        addresses, accounts, or serial numbers. It shows as not yet proven until a real device of this model passes a test.
      </p>
      <form className="setup-form" onSubmit={submit}>
        <label htmlFor="proposal-manufacturer">Manufacturer</label>
        <input id="proposal-manufacturer" required maxLength={60} value={draft.manufacturer}
          onChange={(event) => setDraft({ ...draft, manufacturer: event.target.value })} />
        <label htmlFor="proposal-model">Model</label>
        <input id="proposal-model" required maxLength={80} value={draft.model}
          onChange={(event) => setDraft({ ...draft, model: event.target.value })} />
        <label htmlFor="proposal-category">Category</label>
        <input id="proposal-category" maxLength={40} value={draft.category} placeholder="Camera"
          onChange={(event) => setDraft({ ...draft, category: event.target.value })} />
        <label htmlFor="proposal-connection">How it connects</label>
        <select id="proposal-connection" value={draft.connectionType}
          onChange={(event) => setDraft({ ...draft, connectionType: event.target.value })}>
          <option value="local_bridge">Local, via a bridge on the home network</option>
          <option value="vendor_cloud">Through the vendor's cloud</option>
          <option value="direct">Directly</option>
        </select>
        <label htmlFor="proposal-detail">Connection notes</label>
        <input id="proposal-detail" maxLength={300} value={draft.connectionDetail} placeholder="RTSP stream and ONVIF on the LAN."
          onChange={(event) => setDraft({ ...draft, connectionDetail: event.target.value })} />
        {capabilities.map((capability, index) => (
          <fieldset className="capability-draft" key={index}>
            <legend>Capability {index + 1}</legend>
            <label htmlFor={`cap-name-${index}`}>Name</label>
            <input id={`cap-name-${index}`} required maxLength={80} value={capability.name} placeholder="camera.still-frame"
              onChange={(event) => setCapability(index, { name: event.target.value })} />
            <label htmlFor={`cap-kind-${index}`}>Kind</label>
            <select id={`cap-kind-${index}`} value={capability.kind}
              onChange={(event) => setCapability(index, { kind: event.target.value === "physical_action" ? "physical_action" : "read" })}>
              <option value="read">Sense (reads something)</option>
              <option value="physical_action">Action (does something physical)</option>
            </select>
            <label htmlFor={`cap-summary-${index}`}>What it does</label>
            <input id={`cap-summary-${index}`} required maxLength={160} value={capability.summary} placeholder="Capture a still frame."
              onChange={(event) => setCapability(index, { summary: event.target.value })} />
            {capabilities.length > 1 && (
              <button type="button" className="link-button"
                onClick={() => setCapabilities(capabilities.filter((_, at) => at !== index))}>Remove capability</button>
            )}
          </fieldset>
        ))}
        {capabilities.length < 12 && (
          <button type="button" className="link-button"
            onClick={() => setCapabilities([...capabilities, { ...EMPTY_CAPABILITY }])}>Add another capability</button>
        )}
        <label htmlFor="proposal-notes">Notes</label>
        <textarea id="proposal-notes" maxLength={500} value={draft.notes}
          onChange={(event) => setDraft({ ...draft, notes: event.target.value })} />
        <button type="submit" disabled={sending}>{sending ? "Adding…" : "Add to the registry"}</button>
        {error !== undefined && <p className="form-error" role="alert">{error}</p>}
      </form>
    </section>
  );
}

function SignedOutPrompt({ navigate }: Readonly<{ navigate: Navigate }>) {
  return (
    <PageHead eyebrow="My worlds" title="Sign in to see your worlds">
      <a className="button-link" href="/sign-in" onClick={navigate("/sign-in")}>Sign in</a>
    </PageHead>
  );
}

function PageHead({ eyebrow, title, children }: Readonly<{ eyebrow: string; title: string; children?: ReactNode }>) {
  return (
    <header className="page-head">
      <p className="eyebrow">{eyebrow}</p>
      <h1>{title}</h1>
      {children}
    </header>
  );
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : "Something went wrong.";
}
