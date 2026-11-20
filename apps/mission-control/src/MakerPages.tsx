import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";

import {
  boardLine, BUILT_MODEL, PlainPage, Channel, CrewList, DeviceCards, EarlierTurns, formatWhen, isWorldId, loadWorld, MateCards, readingAge, Skinned, STATUS_LABELS, WorldEpisodes,
  WorldHead, WORLD_REFRESH_MS,
  type ConnectionProtocol, type DeviceActionView, type DeviceModel, type FoundParts, type Route, type WorldView,
} from "./Platform.js";
import { useBackdrop, usePortrait, type WorldTheme } from "./skin.js";
import { useKiroween } from "./kiroween.js";
import { DEVICE_TYPES, startingModel, VERBS } from "./registry-find.js";
import { EpisodeReview } from "./Episodes.js";
import { AgentAccess } from "./AgentAccess.js";
import { AgentProposals } from "./AgentProposals.js";
import {
  EMPTY_GATEWAY_DRAFT, GatewayMapping, GatewayReach, GatewaysPanel, gatewayBody, isTuyaModel, reachedByGateway, ReachedThrough,
  needsLogin, RemoteUnlockNote, REMOTE_UNLOCK, TuyaSteps, useGateways,
  type GatewayDraft, type GatewaySummary,
} from "./Gateways.js";
import { cardRows, type CardCapability } from "./card-rows.js";
import { apiRequest, sendSignInLink, type SessionState } from "./session.js";
import { DeviceSafety } from "./BoundedMovement.js";
import { Avatar } from "./ui/Avatar.js";
import { ConfirmDialog, Dialog } from "./ui/Dialog.js";
import { PortraitDialog } from "./ui/Portrait.js";

export type MemberWorld = Readonly<{
  environmentId: string;
  slug: string;
  name: string;
  description: string | null;
  role: "administrator" | "operator" | "observer";
  personal: boolean;
  /** The World's painted picture, or null when its skin has none. */
  backdropUrl?: string | null;
}>;

export type MemberWorldView = WorldView & Readonly<{
  world: Readonly<{
    id: string;
    role: MemberWorld["role"];
    canEdit: boolean;
    canSpeak: boolean;
    canApprove?: boolean;
    themePrompt: string | null;
    scenario: string;
    heartbeatMinutes: number | null;
    /** Most sequences one movement loop may use, 1 to 20. */
    moveBudget?: number;
    /** Input plus output tokens a day before the owner is warned; null when none is set. */
    spendAlarm?: number | null;
    /** Given on every load for the rest of the local day, to the owner, once today's tokens pass the alarm. */
    spendWarning?: SpendWarningView | null;
    mode?: "setup" | "live";
    hours?: Readonly<{ from: string; to: string }> | null;
    /** The world's time zone; its hours are in it. */
    timeZone: string;
  }>;
}>;

export type SpendWarningView = Readonly<{ tokens: number; alarm: number }>;

type Navigate = (to: Route) => (event: MouseEvent<HTMLAnchorElement>) => void;

const ROLE_LABELS: Readonly<Record<MemberWorld["role"], string>> = {
  administrator: "Owner",
  operator: "Operator",
  observer: "Viewer",
};

/** A member of the cast beside the sign-in card: Deep Focus by day, in its sheet in Kiroween. */
function CastPicture() {
  const [kiroween] = useKiroween();
  return (
    <figure className="pp-art">
      <img src={kiroween ? "/art/focus-ghost.jpg" : "/art/focus.jpg"} width={800} height={800}
        alt={kiroween ? "Deep Focus the camera under a ghost sheet, one eye showing" : "Deep Focus, a dome camera with one big sleepy eye"} />
    </figure>
  );
}

export function SignIn({ session, navigate, initialSentTo }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  /** For tests: the link already sent to this address. */
  initialSentTo?: string;
}>) {
  const [email, setEmail] = useState(initialSentTo ?? "");
  const [status, setStatus] = useState<"idle" | "sending" | "sent">(initialSentTo === undefined ? "idle" : "sent");
  const [error, setError] = useState<string>();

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

  const card = session.kind === "signed_in" ? (
    <>
      <h1>You're signed in</h1>
      <p>Signed in as {session.email}.</p>
      <a className="button-link" href="/my-worlds" onClick={navigate("/my-worlds")}>Go to my worlds</a>
    </>
  ) : session.kind === "unavailable" ? (
    <>
      <h1>Sign-in is unavailable</h1>
      <p>This server isn't configured for sign-in.</p>
    </>
  ) : (
    <>
      <h1>Sign in to Animates</h1>
      <p>
        We'll email you a sign-in link. New here? The same link creates your account, and then you can set up your
        own world.
      </p>
      {status === "sent" ? (
        <p className="notice" role="status">Check {email.trim()} for your sign-in link. You can close this tab.</p>
      ) : (
        <form className="pp-email" onSubmit={submit}>
          <label htmlFor="sign-in-email">Email</label>
          <div>
            <input id="sign-in-email" type="email" required autoComplete="email" value={email}
              onChange={(event) => setEmail(event.target.value)} />
            <button type="submit" disabled={status === "sending"}>{status === "sending" ? "Sending…" : "Email me a link"}</button>
          </div>
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        </form>
      )}
    </>
  );
  return (
    <div className="pp-signin">
      <div className="pp-card">{card}</div>
      <CastPicture />
    </div>
  );
}

const RESERVED_SLUGS = ["new", "edit", "create", "settings", "admin", "api", "registry", "sign-in", "my-worlds", "world", "worlds"];

/**
 * The address a name would get, as a hint. The database makes the real one by the same rule
 * (migration 1762100000049) and adds a number when it is taken, which only it can know.
 */
export function suggestSlug(name: string): string {
  const cut = name.toLowerCase().replace(/[^a-z0-9]+/gu, "-").replace(/^-+|-+$/gu, "").slice(0, 36).replace(/^-+|-+$/gu, "");
  const base = cut.length < 2 ? "world" : cut;
  return RESERVED_SLUGS.includes(base) ? `${base}-2` : base;
}

/** Homepage pictures for a World that has no painted picture of its own. */
export const FALLBACK_WORLD_ART = [
  { src: "/art/card-workshop.jpg", alt: "A small robot on a workbench beside a 3D printer" },
  { src: "/art/card-garden.jpg", alt: "A camera on a garden fence watching a young deer at dusk" },
  { src: "/art/card-cottage.jpg", alt: "A cabin in a misty forest watched by a camera" },
] as const;

/** The same homepage picture for the same World, every time. */
export function fallbackWorldArt(worldId: string): (typeof FALLBACK_WORLD_ART)[number] {
  let hash = 0;
  for (const char of worldId) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return FALLBACK_WORLD_ART[hash % FALLBACK_WORLD_ART.length] ?? FALLBACK_WORLD_ART[0];
}

/** One of the member's Worlds, as a picture card that opens it. */
export function WorldCard({ world, navigate }: Readonly<{ world: MemberWorld; navigate: Navigate }>) {
  const painted = usePortrait(world.backdropUrl ?? null);
  const [failed, setFailed] = useState(false);
  const picture = painted !== null && !failed
    ? { src: painted, alt: `${world.name}'s own painted picture` }
    : fallbackWorldArt(world.environmentId);
  return (
    <a className="pp-world" href={`/worlds/${world.slug}`} onClick={navigate(`/worlds/${world.slug}`)}>
      <span className="pp-world-picture">
        <img src={picture.src} alt={picture.alt} width={1000} height={750} loading="lazy" onError={() => setFailed(true)} />
      </span>
      <span className="pp-world-text">
        <span className="pp-name">{world.name}</span>
        {world.description && <span>{world.description}</span>}
        <span className="pp-role">{ROLE_LABELS[world.role]}</span>
      </span>
    </a>
  );
}

export function MyWorlds({ session, navigate, initialWorlds, initialCreating = false }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  /** For tests: the Worlds as already loaded. */
  initialWorlds?: readonly MemberWorld[];
  /** For tests: the create dialog already open. */
  initialCreating?: boolean;
}>) {
  const [worlds, setWorlds] = useState<readonly MemberWorld[] | undefined>(initialWorlds);
  const [error, setError] = useState<string>();
  const [name, setName] = useState("");
  const [description, setDescription] = useState("");
  const [address, setAddress] = useState("");
  const [creating, setCreating] = useState(false);
  const [open, setOpen] = useState(initialCreating);

  useEffect(() => {
    if (session.kind !== "signed_in" || initialWorlds !== undefined) return;
    let active = true;
    apiRequest<{ worlds: MemberWorld[] }>("/api/me/worlds").then(
      (result) => { if (active) setWorlds(result.worlds); },
      (failure: unknown) => { if (active) setError(messageOf(failure)); },
    );
    return () => { active = false; };
  }, [session.kind, initialWorlds]);

  if (session.kind === "loading") return <p className="empty-state">Loading…</p>;
  if (session.kind !== "signed_in") return <SignedOutPrompt navigate={navigate} />;

  async function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setCreating(true);
    setError(undefined);
    try {
      const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
      const typed = address.trim().toLowerCase();
      const world = await apiRequest<MemberWorld>("/api/worlds", {
        method: "POST",
        body: { name, description, timeZone, ...(typed === "" ? {} : { slug: typed }) },
      });
      window.history.pushState({}, "", `/worlds/${world.slug}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setCreating(false);
    }
  }

  const none = worlds !== undefined && worlds.length === 0;
  return (
    <>
      <PageHead title="Your worlds">
        <p className="lede-small">A world is self-contained: its devices, the Mates who live in them, its channel, and its Director.</p>
      </PageHead>
      {worlds === undefined && error === undefined && <p className="empty-state">Loading your worlds…</p>}
      {worlds === undefined && error !== undefined && !open && <p className="form-error" role="alert">{error}</p>}
      {worlds !== undefined && (
        <ul className="pp-world-grid" aria-label="Your worlds">
          {worlds.map((world) => <li key={world.environmentId}><WorldCard world={world} navigate={navigate} /></li>)}
          <li>
            <button type="button" className="wt-add-card" onClick={() => setOpen(true)}>
              <span className="wt-add-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M12 5 V19 M5 12 H19" /></svg>
              </span>
              <strong>{none ? "Create your first world" : "Create a world"}</strong>
              <span>A home, a workshop, a garden: anywhere your devices live.</span>
            </button>
          </li>
        </ul>
      )}
      <Dialog title="Create a world" open={open} onClose={() => setOpen(false)}>
        <form className="setup-form" onSubmit={create}>
          <label htmlFor="world-name">Name</label>
          <input id="world-name" required maxLength={80} value={name} placeholder="Garage workshop"
            onChange={(event) => setName(event.target.value)} />
          <label htmlFor="world-address">Address</label>
          <input id="world-address" maxLength={40} value={address} placeholder={suggestSlug(name)} autoCapitalize="none"
            onChange={(event) => setAddress(event.target.value)} />
          <p className="muted">
            Your world will be at <code>/worlds/{address.trim() === "" ? suggestSlug(name) : address.trim().toLowerCase()}</code>.
            {address.trim() === "" ? " That is a suggestion; a number follows if it is taken." : ""} It can't be changed later.
          </p>
          <label htmlFor="world-description">What's there</label>
          <textarea id="world-description" rows={5} maxLength={500} value={description}
            placeholder="A garage with a 3D printer, a webcam over the bench, and a cat who visits."
            onChange={(event) => setDescription(event.target.value)} />
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
          <div className="form-buttons">
            <button type="submit" disabled={creating}>{creating ? "Creating…" : "Create world"}</button>
            <button type="button" className="secondary" onClick={() => setOpen(false)}>Cancel</button>
          </div>
        </form>
      </Dialog>
    </>
  );
}

type LoadedWorld =
  | Readonly<{ mode: "member"; id: string; view: MemberWorldView }>
  | Readonly<{ mode: "visitor"; id: string; view: WorldView }>;

/** Whether a loaded World is the one the address names (by slug, or by id on an older link). */
const isAddressOf = (loaded: LoadedWorld, address: string) => loaded.id === address || loaded.view.worldSlug === address;

/** The Spend_Alarm warning: shown to the owner until they close it. The alarm stops nothing. */
/** The warning belongs to members who may edit the World's setup; nobody else sees it. */
export function spendWarningOf(view: MemberWorldView | undefined): SpendWarningView | undefined {
  return view?.world.canEdit === true ? view.world.spendWarning ?? undefined : undefined;
}

/** The kept warning, only when it came from this World's address. */
export const warningForAddress = (kept: { address: string; warning: SpendWarningView } | undefined, address: string) =>
  kept?.address === address ? kept.warning : undefined;

export function SpendWarning({ warning, onClose }: Readonly<{ warning: SpendWarningView; onClose: () => void }>) {
  return (
    <div className="notice" role="status">
      <p>
        Today the Mates and the Director have used {warning.tokens.toLocaleString("en-US")} tokens, past your alarm of {warning.alarm.toLocaleString("en-US")} a day.
        Nothing was stopped. You can change the alarm under Settings.
      </p>
      <button type="button" className="small-button" onClick={onClose}>Close</button>
    </div>
  );
}

/** The World's page, for a member and for a visitor, at /worlds/<slug>. */
export function WorldPage({ session, navigate, address, initialWorld }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  /** The World's slug, or its id from an older link. */
  address: string;
  /** The public World's response, when the page already has it. */
  initialWorld?: WorldView | undefined;
}>) {
  const [loaded, setLoaded] = useState<LoadedWorld | undefined>(() =>
    initialWorld !== undefined && (initialWorld.worldSlug === address || initialWorld.worldId === address)
      ? { mode: "visitor", id: initialWorld.worldId, view: initialWorld }
      : undefined);
  const [error, setError] = useState<string>();
  const [missing, setMissing] = useState(false);
  const [preview, setPreview] = useState<WorldTheme | null>();
  const [tab, setTab] = useWorldTab();
  // The warning comes with each load of the day; keep it until the owner closes it, past the page's refreshes.
  // It is kept with the address it came from, so one World's warning never shows on another World's page.
  const [kept, setKept] = useState<{ address: string; warning: SpendWarningView }>();
  const incoming = spendWarningOf(loaded?.mode === "member" && isAddressOf(loaded, address) ? loaded.view : undefined);
  useEffect(() => { if (incoming !== undefined) setKept({ address, warning: incoming }); }, [address, incoming?.tokens, incoming?.alarm]);
  const warning = warningForAddress(kept, address);

  useEffect(() => {
    if (session.kind === "loading") return;
    let active = true;
    /** A member's own list first; the public World only when this is not one of theirs. */
    const resolve = async (): Promise<LoadedWorld | null> => {
      if (session.kind === "signed_in") {
        const { worlds } = await apiRequest<{ worlds: MemberWorld[] }>("/api/me/worlds");
        const mine = worlds.find((item) => (isWorldId(address) ? item.environmentId === address : item.slug === address));
        if (mine !== undefined) {
          return { mode: "member", id: mine.environmentId, view: await apiRequest<MemberWorldView>(`/api/worlds/${mine.environmentId}`) };
        }
      }
      const open = await loadWorld();
      return open.worldSlug === address || open.worldId === address ? { mode: "visitor", id: open.worldId, view: open } : null;
    };
    const load = () => resolve().then(
      (result) => {
        if (!active) return;
        setError(undefined);
        setMissing(result === null);
        setLoaded(result ?? undefined);
        // An older link by id continues at the World's own address.
        if (result !== null && isWorldId(address)) {
          window.history.replaceState(null, "", `/worlds/${result.view.worldSlug}${window.location.hash}`);
          window.dispatchEvent(new PopStateEvent("popstate"));
        }
      },
      (failure: unknown) => { if (active) setError(messageOf(failure)); },
    );
    void load();
    const timer = window.setInterval(() => { void load(); }, WORLD_REFRESH_MS);
    return () => { active = false; window.clearInterval(timer); };
  }, [session.kind, address]);

  if (loaded === undefined || !isAddressOf(loaded, address)) {
    if (session.kind === "loading") return <PlainPage><p className="empty-state">Loading…</p></PlainPage>;
    if (error !== undefined) return <PlainPage><p className="empty-state" role="alert">{error}</p></PlainPage>;
    // One message for a World that does not exist and one the viewer may not open.
    if (missing) {
      return session.kind === "signed_in"
        ? <PlainPage><p className="empty-state" role="alert">World not found.</p></PlainPage>
        : <PlainPage><SignedOutPrompt navigate={navigate} /></PlainPage>;
    }
    return <PlainPage><p className="empty-state">Loading the world…</p></PlainPage>;
  }

  const member = loaded.mode === "member" ? loaded.view : undefined;
  const environmentId = loaded.id;
  const view: WorldView = loaded.view;

  /** Every setup change returns the updated world. */
  const change = async (path: string, method: string, body?: unknown) => {
    setError(undefined);
    try {
      setLoaded({ mode: "member", id: environmentId, view: await apiRequest<MemberWorldView>(`/api/worlds/${environmentId}${path}`, { method, body }) });
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      return false;
    }
  };
  const setView = (next: MemberWorldView) => setLoaded({ mode: "member", id: environmentId, view: next });

  const portraits = new Map(view.smallWorld.mates.map((mate) => [mate.id, mate.portraitUrl ?? null]));
  const tabs = WORLD_TABS.filter((item) => (item.id !== "settings" && item.id !== "access") || member?.world.canEdit === true);
  const shown = tabs.some((item) => item.id === tab) ? tab : "channel";
  return (
    <Skinned theme={preview === undefined ? view.theme : preview}>
      {member !== undefined && <p className="breadcrumb"><a href="/my-worlds" onClick={navigate("/my-worlds")}>My worlds</a> / {view.smallWorld.name}</p>}
      <WorldHead world={view}>
        {member !== undefined && (
          <p className="world-status">
            <a href="#settings" className={`mode-badge mode-${member.world.mode ?? "setup"}`}
              onClick={(event) => { if (member.world.canEdit) { event.preventDefault(); setTab("settings"); } }}>
              {modeLine(member.world)}
            </a>
          </p>
        )}
      </WorldHead>
      <nav className="world-tabs" aria-label="World">
        {tabs.map((item) => (
          <a key={item.id} href={`#${item.id}`} aria-current={item.id === shown ? "page" : undefined}
            onClick={(event) => { event.preventDefault(); setTab(item.id); }}>{item.label}</a>
        ))}
      </nav>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
      {member?.world.canEdit === true && warning !== undefined && <SpendWarning warning={warning} onClose={() => setKept(undefined)} />}

      {shown === "channel" && (
        <div className="wt-channel-layout">
          <div className="wt-channel-main">
            <section aria-label="Channel" className="wt-channel">
              <Channel entries={view.smallWorld.channel} portraits={portraits}
                speak={member?.world.canSpeak ? <SpeakBox environmentId={environmentId} onSpoken={setView} /> : undefined}
                decide={member?.world.canApprove ? (actionId, approve) => { void change(`/actions/${actionId}/decision`, "POST", { approve }); } : undefined} />
            </section>
            <details className="earlier-turns">
              <summary>Earlier turns</summary>
              <EarlierTurns world={view} />
            </details>
          </div>
          <aside className="wt-crew" aria-label="About this World">
            <CrewList world={view} portraits={portraits} />
          </aside>
        </div>
      )}
      {shown === "crew" && (member?.world.canEdit ? <WorldSetup view={member} change={change} /> : (
        <>
          <section aria-label="Mates"><MateCards world={view} /></section>
          <section aria-label="Devices"><DeviceCards world={view} /></section>
        </>
      ))}
      {shown === "episodes" && (
        <section aria-label="Episodes">
          {member !== undefined
            ? <EpisodeReview environmentId={environmentId} canReview={member.world.role !== "observer"} />
            : <WorldEpisodes world={view} />}
        </section>
      )}
      {shown === "access" && member?.world.canEdit && (
        <>
          <AgentProposals environmentId={environmentId} />
          <AgentAccess environmentId={environmentId} />
        </>
      )}
      {shown === "settings" && member?.world.canEdit && (
        <>
          <WorldSettings view={member} change={change} />
          <SkinDesigner
            view={member}
            preview={preview}
            onPreview={setPreview}
            onSaved={(next) => { setView(next); setPreview(undefined); }}
            environmentId={environmentId}
          />
        </>
      )}
    </Skinned>
  );
}

type WorldTab = "channel" | "crew" | "episodes" | "access" | "settings";
const WORLD_TABS: readonly Readonly<{ id: WorldTab; label: string }>[] = [
  { id: "channel", label: "Channel" },
  { id: "crew", label: "Mates & devices" },
  { id: "episodes", label: "Episodes" },
  { id: "access", label: "Agent access" },
  { id: "settings", label: "Settings" },
];

/** The open tab lives in the address (#settings), so it survives a reload and can be linked. */
function useWorldTab(): [WorldTab, (tab: WorldTab) => void] {
  const read = (): WorldTab => {
    const hash = typeof window === "undefined" ? "" : window.location.hash.slice(1);
    return WORLD_TABS.some((item) => item.id === hash) ? hash as WorldTab : "channel";
  };
  const [tab, setTab] = useState<WorldTab>(read);
  useEffect(() => {
    const follow = () => setTab(read());
    window.addEventListener("hashchange", follow);
    return () => window.removeEventListener("hashchange", follow);
  }, []);
  return [tab, (next) => {
    window.history.replaceState(null, "", `${window.location.pathname}${window.location.search}#${next}`);
    setTab(next);
  }];
}

/** "Setting up" or "Live · 08:00–18:00": how the World acts, at a glance. */
export function modeLine(world: MemberWorldView["world"]): string {
  const hours = world.hours ? ` · ${world.hours.from}–${world.hours.to}` : "";
  return world.mode === "live" ? `Live${hours}` : `Setting up${hours}`;
}

/** The World's details and how it runs. */
export function WorldSettings({ view, change }: Readonly<{ view: MemberWorldView; change: Change }>) {
  const { smallWorld } = view;
  const saved = { name: smallWorld.name, description: smallWorld.description, timeZone: view.world.timeZone };
  const [details, setDetails] = useState(saved);
  const [state, save] = useSave(change);
  const zones = timeZones(details.timeZone);
  return (
    <section aria-label="Settings" className="setup">
      <div className="setup-grid">
        <DirectorSettings view={view} change={change} />
        <form className="setup-form wt-groups" onSubmit={(event) => { event.preventDefault(); void save("", "PATCH", details); }}>
          <div className="wt-groups-head">
            <h3>Details</h3>
            <p className="muted">What visitors see about this world, and the clock it runs on.</p>
          </div>
          <div className="wt-group">
            <div className="wt-group-label"><h4>About it</h4><p className="muted">Its name and what's there.</p></div>
            <div className="wt-group-fields">
              <label htmlFor="setup-name">Name</label>
              <input id="setup-name" required maxLength={80} value={details.name}
                onChange={(event) => setDetails({ ...details, name: event.target.value })} />
              <label htmlFor="setup-description">What's there</label>
              <textarea id="setup-description" rows={5} maxLength={500} value={details.description}
                onChange={(event) => setDetails({ ...details, description: event.target.value })} />
            </div>
          </div>
          <div className="wt-group">
            <div className="wt-group-label"><h4>Clock</h4><p className="muted">Where the world is.</p></div>
            <div className="wt-group-fields">
              <label htmlFor="setup-time-zone">Time zone</label>
              <select id="setup-time-zone" value={details.timeZone}
                onChange={(event) => setDetails({ ...details, timeZone: event.target.value })}>
                {zones.map((zone) => <option key={zone} value={zone}>{zone.replaceAll("_", " ")}</option>)}
              </select>
              <p className="muted">Its operating hours and its day for episodes follow this clock.</p>
            </div>
          </div>
          <SaveButton state={state} dirty={JSON.stringify(details) !== JSON.stringify(saved)}>Save details</SaveButton>
        </form>
      </div>
    </section>
  );
}

type Change = (path: string, method: string, body?: unknown) => Promise<boolean>;

type SaveState = "idle" | "saving" | "saved";

/** A form's save: "saving" while it goes, then "saved" for a few seconds. */
function useSave(change: Change) {
  const [state, setState] = useState<SaveState>("idle");
  useEffect(() => {
    if (state !== "saved") return;
    const timer = window.setTimeout(() => setState("idle"), 3000);
    return () => { window.clearTimeout(timer); };
  }, [state]);
  const save = async (path: string, method: string, body?: unknown) => {
    setState("saving");
    setState(await change(path, method, body) ? "saved" : "idle");
  };
  return [state, save] as const;
}

/** Disabled until something changed; says when it's saving and when it's saved. */
function SaveButton({ state, dirty, children }: Readonly<{ state: SaveState; dirty: boolean; children: ReactNode }>) {
  return (
    <div className="save-row">
      <button type="submit" disabled={!dirty || state === "saving"} aria-busy={state === "saving"}>
        {state === "saving" && <span className="spinner" aria-hidden="true" />}
        {state === "saving" ? "Saving…" : children}
      </button>
      <span className="save-note" role="status">{state === "saved" && !dirty ? "Saved ✓" : !dirty && state === "idle" ? "No changes" : ""}</span>
    </div>
  );
}

/** Every IANA time zone the browser knows, with the given one first if it's missing. */
function timeZones(current: string): readonly string[] {
  const known = typeof Intl.supportedValuesOf === "function" ? Intl.supportedValuesOf("timeZone") : [];
  return known.includes(current) ? known : [current, ...known];
}

/** The time now in a time zone, as HH:MM. */
export function clockIn(timeZone: string, now = new Date()): string {
  try {
    return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(now);
  } catch {
    return "";
  }
}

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
/** Enter sends; Shift+Enter is a new line. Not while an input method is still composing (Japanese, Chinese…). */
export const enterSends = (key: Readonly<{ key: string; shiftKey: boolean; isComposing: boolean }>): boolean =>
  key.key === "Enter" && !key.shiftKey && !key.isComposing;

export function SpeakBox({ environmentId, onSpoken }: Readonly<{ environmentId: string; onSpoken: (view: MemberWorldView) => void }>) {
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
      <textarea id="speak-text" required maxLength={1000} value={text} placeholder="Say something. Name a Mate to ask them directly. Enter sends; Shift+Enter for a new line."
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (!enterSends({ key: event.key, shiftKey: event.shiftKey, isComposing: event.nativeEvent.isComposing })) return;
          event.preventDefault();
          if (!sending && text.trim() !== "") event.currentTarget.form?.requestSubmit();
        }} />
      <button type="submit" disabled={sending || text.trim() === ""}>{sending ? "Sending…" : "Send to World"}</button>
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
export function DirectorSettings({ view, change }: Readonly<{ view: MemberWorldView; change: Change }>) {
  const [scenario, setScenario] = useState(view.world.scenario);
  const [minutes, setMinutes] = useState<number | null>(view.world.heartbeatMinutes);
  const [mode, setMode] = useState<"setup" | "live">(view.world.mode ?? "setup");
  const [limited, setLimited] = useState(Boolean(view.world.hours));
  const [from, setFrom] = useState(view.world.hours?.from ?? "08:00");
  const [to, setTo] = useState(view.world.hours?.to ?? "18:00");
  const [budget, setBudget] = useState(String(view.world.moveBudget ?? 10));
  // Empty means no alarm.
  const [alarm, setAlarm] = useState(view.world.spendAlarm == null ? "" : String(view.world.spendAlarm));
  const [state, save] = useSave(change);
  const draft = { scenario, heartbeatMinutes: minutes, mode, hours: limited ? { from, to } : null, moveBudget: Number(budget),
    spendAlarm: alarm.trim() === "" ? null : Number(alarm) };
  const saved = { scenario: view.world.scenario, heartbeatMinutes: view.world.heartbeatMinutes,
    mode: view.world.mode ?? "setup", hours: view.world.hours ? { from: view.world.hours.from, to: view.world.hours.to } : null,
    moveBudget: view.world.moveBudget ?? 10, spendAlarm: view.world.spendAlarm ?? null };
  const zone = view.world.timeZone;
  const yours = Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <form className="setup-form wt-groups" onSubmit={(event) => {
      event.preventDefault();
      void save("/director", "PUT", draft);
    }}>
      <div className="wt-groups-head">
        <h3>Director</h3>
        <p className="muted">
          The Director is this world's game master. It never speaks as a character. It picks who answers in the channel,
          and on each heartbeat it checks the world against your scenario and decides whether anything needs doing.
        </p>
      </div>

      <div className="wt-group">
        <div className="wt-group-label"><h4>Story</h4><p className="muted">What this world is about.</p></div>
        <div className="wt-group-fields">
          <label htmlFor="director-scenario">Scenario</label>
          <textarea id="director-scenario" rows={5} maxLength={2000} value={scenario}
            placeholder="Keep the house safe: check the sensors and send someone to look when something seems wrong."
            onChange={(event) => setScenario(event.target.value)} />
        </div>
      </div>

      <div className="wt-group">
        <div className="wt-group-label">
          <h4>Mode</h4>
          <p className="muted">Anything you ask a Mate to do in the channel runs right away, in either mode.</p>
        </div>
        <fieldset className="wt-group-fields">
          <legend className="visually-hidden">Mode</legend>
          <div className="wt-choices">
            <label className="wt-choice">
              <input type="radio" name="director-mode" checked={mode === "setup"} onChange={() => setMode("setup")} />
              <span><strong>Setting up</strong><br /><span className="muted">Mates ask before they move, and you approve each time.</span></span>
            </label>
            <label className="wt-choice">
              <input type="radio" name="director-mode" checked={mode === "live"} onChange={() => setMode("live")} />
              <span><strong>Live</strong><br /><span className="muted">Mates do things you've already tested with Try it, on their own.</span></span>
            </label>
          </div>
        </fieldset>
      </div>

      <div className="wt-group">
        <div className="wt-group-label"><h4>Rhythm</h4><p className="muted">How often the Director checks in, and when.</p></div>
        <div className="wt-group-fields">
          <div className="wt-field-row">
            <div className="wt-field">
              <label htmlFor="director-heartbeat">Heartbeat</label>
              <select id="director-heartbeat" value={minutes === null ? "" : String(minutes)}
                onChange={(event) => setMinutes(event.target.value === "" ? null : Number(event.target.value))}>
                {HEARTBEATS.map((option) => (
                  <option key={option.label} value={option.minutes === null ? "" : String(option.minutes)}>{option.label}</option>
                ))}
              </select>
            </div>
            <div className="wt-field">
              <span className="wt-field-label">Hours</span>
              <label className="choice">
                <input type="checkbox" checked={limited} onChange={(event) => setLimited(event.target.checked)} />
                <span>Only run between certain hours</span>
              </label>
            </div>
          </div>
          {limited && (
            <div className="hours-row">
              <label htmlFor="director-from">From</label>
              <input id="director-from" type="time" value={from} onChange={(event) => setFrom(event.target.value)} />
              <label htmlFor="director-to">to</label>
              <input id="director-to" type="time" value={to} onChange={(event) => setTo(event.target.value)} />
            </div>
          )}
          {limited && (
            <p className="muted">
              In the world's time zone, {zone.replaceAll("_", " ")}, where it's {clockIn(zone)} now
              {zone !== yours ? ` (${clockIn(yours)} where you are)` : ""}. Change it under Details.
            </p>
          )}
          <p className="muted">
            Heartbeats only happen in these hours, and a live world acts on its own only then.
          </p>
        </div>
      </div>

      <div className="wt-group">
        <div className="wt-group-label"><h4>Limits</h4><p className="muted">Keeps searches short and warns you about model use.</p></div>
        <div className="wt-group-fields">
          <div className="wt-field-row">
            <div className="wt-field">
              <label htmlFor="director-move-budget">Moves in one search</label>
              <input id="director-move-budget" type="number" min={1} max={20} step={1} required value={budget}
                onChange={(event) => setBudget(event.target.value)} />
              <p className="muted">The most short moves a Mate may make in one search before it has to stop and come home, from 1 to 20.</p>
            </div>
            <div className="wt-field">
              <label htmlFor="director-spend-alarm">Daily model-use alarm (tokens)</label>
              <input id="director-spend-alarm" type="number" min={1} step={1} value={alarm} placeholder="No alarm"
                onChange={(event) => setAlarm(event.target.value)} />
              <p className="muted">
                When the Mates and the Director use more than this many tokens (read and written) in one day of the world's time,
                you are warned on the World page for the rest of that day. It stops nothing and slows nothing. Leave it empty for no alarm.
              </p>
            </div>
          </div>
        </div>
      </div>

      <SaveButton state={state} dirty={JSON.stringify(draft) !== JSON.stringify(saved)}>Save director</SaveButton>
    </form>
  );
}

/** How much a Mate speaks up: 0.5 quiet to 1.5 chatty, 1.0 in the middle (the same range the server accepts). */
const TALKATIVENESS = { min: 0.5, max: 1.5, step: 0.1, middle: 1 } as const;

type MateDraft = { name: string; identitySummary: string; traits: string; talkativeness: number };
export const EMPTY_MATE: MateDraft = { name: "", identitySummary: "", traits: "", talkativeness: TALKATIVENESS.middle };

type Mate = MemberWorldView["smallWorld"]["mates"][number];
type Device = MemberWorldView["smallWorld"]["devices"][number];
type DeviceDraft = { model: string; parts: string[]; alias: string; placement: string; gatewayId?: string };

function mateBody(draft: MateDraft) {
  return {
    name: draft.name,
    identitySummary: draft.identitySummary,
    traits: draft.traits.split(",").map((trait) => trait.trim()).filter(Boolean),
    talkativeness: draft.talkativeness,
  };
}

const modelName = (model: Pick<DeviceModel, "manufacturer" | "model">) => `${model.manufacturer} ${model.model}`;

/** A Mate's name and personality. */
function MateFields({ id, value, onChange }: Readonly<{ id: string; value: MateDraft; onChange: (value: MateDraft) => void }>) {
  return (
    <>
      <label htmlFor={`${id}-name`}>Name</label>
      <input id={`${id}-name`} required maxLength={40} value={value.name}
        onChange={(event) => onChange({ ...value, name: event.target.value })} />
      <label htmlFor={`${id}-identity`}>Who they are</label>
      <textarea id={`${id}-identity`} rows={5} required maxLength={300} value={value.identitySummary}
        placeholder="A fussy perfectionist who watches the printer and narrates every layer."
        onChange={(event) => onChange({ ...value, identitySummary: event.target.value })} />
      <label htmlFor={`${id}-traits`}>Traits, separated by commas</label>
      <input id={`${id}-traits`} value={value.traits} placeholder="meticulous, dramatic"
        onChange={(event) => onChange({ ...value, traits: event.target.value })} />
      <label htmlFor={`${id}-talkativeness`}>Talkativeness: {value.talkativeness.toFixed(1)}</label>
      <input id={`${id}-talkativeness`} type="range" min={TALKATIVENESS.min} max={TALKATIVENESS.max} step={TALKATIVENESS.step}
        value={value.talkativeness} aria-valuetext={`${value.talkativeness.toFixed(1)}, from quiet to chatty`}
        onChange={(event) => onChange({ ...value, talkativeness: Number(event.target.value) })} />
      <p className="muted">From 0.5, quiet, to 1.5, chatty. It scales how much this Mate wants to speak; 1.0 is the middle.</p>
    </>
  );
}

/** What a device is: its main registry model, its further parts as removable chips, its name and place. */
function DeviceFields({ id, registry, gateways, value, onChange }: Readonly<{
  id: string;
  registry: readonly DeviceModel[];
  /** The World's Gateways, for a model that is reached through one; undefined while they load. */
  gateways?: readonly GatewaySummary[] | undefined;
  value: DeviceDraft;
  onChange: (value: DeviceDraft) => void;
}>) {
  const [search, setSearch] = useState("");
  const byId = new Map(registry.map((model) => [model.id, model]));
  const addable = registry.filter((model) => model.id !== value.model && model.id !== BUILT_MODEL && !value.parts.includes(model.id));
  const addPart = (text: string) => {
    const match = addable.find((model) => modelName(model).toLowerCase() === text.trim().toLowerCase());
    setSearch(match ? "" : text);
    if (match) onChange({ ...value, parts: [...value.parts, match.id] });
  };
  const partName = (part: string) => (byId.has(part) ? modelName(byId.get(part)!) : "Unknown part");
  return (
    <>
      <label htmlFor={`${id}-model`}>What it is</label>
      <select id={`${id}-model`} value={value.model}
        onChange={(event) => {
          const next = { ...value, model: event.target.value, parts: value.parts.filter((part) => part !== event.target.value) };
          // A model that isn't reached through a gateway lets go of the one it had; otherwise nothing is sent.
          if (!reachedByGateway(byId.get(next.model)) && value.gatewayId) next.gatewayId = "";
          onChange(next);
        }}>
        {[...registry].sort((a, b) => Number(b.id === BUILT_MODEL) - Number(a.id === BUILT_MODEL)).map((model) => (
          <option key={model.id} value={model.id}>
            {model.id === BUILT_MODEL ? "Something I built, on a Raspberry Pi or other board" : modelName(model)}
          </option>
        ))}
      </select>
      {reachedByGateway(byId.get(value.model)) && (
        <ReachedThrough id={id} gateways={gateways} value={value.gatewayId ?? ""}
          onChange={(gatewayId) => onChange({ ...value, gatewayId })} />
      )}
      <label htmlFor={`${id}-part`}>Other parts it is built from</label>
      {value.parts.length > 0 && (
        <ul className="part-chips">
          {value.parts.map((part) => (
            <li key={part}>
              {partName(part)}
              <button type="button" aria-label={`Take off ${partName(part)}`}
                onClick={() => onChange({ ...value, parts: value.parts.filter((item) => item !== part) })}>×</button>
            </li>
          ))}
        </ul>
      )}
      <input id={`${id}-part`} list={`${id}-part-options`} value={search} autoComplete="off"
        placeholder="Add a part, such as a Raspberry Pi riding on a robot"
        onChange={(event) => addPart(event.target.value)} />
      <datalist id={`${id}-part-options`}>
        {addable.map((model) => <option key={model.id} value={modelName(model)} />)}
      </datalist>
      <label htmlFor={`${id}-alias`}>Name in this world</label>
      <input id={`${id}-alias`} required maxLength={60} value={value.alias} placeholder="Bench robot"
        onChange={(event) => onChange({ ...value, alias: event.target.value })} />
      <label htmlFor={`${id}-placement`}>Where it is</label>
      <input id={`${id}-placement`} maxLength={120} value={value.placement} placeholder="On the workbench"
        onChange={(event) => onChange({ ...value, placement: event.target.value })} />
    </>
  );
}

/** A new Mate, or an edit of one waiting for a device. */
export function MateForm({ id, initial, submitLabel, onSubmit, onCancel }: Readonly<{
  id: string;
  initial: MateDraft;
  submitLabel: string;
  onSubmit: (draft: MateDraft) => Promise<boolean>;
  onCancel: () => void;
}>) {
  const [mate, setMate] = useState<MateDraft>(initial);
  return (
    <form className="setup-form inline-form" onSubmit={async (event) => {
      event.preventDefault();
      if (await onSubmit(mate)) onCancel();
    }}>
      <MateFields id={id} value={mate} onChange={setMate} />
      <div className="form-buttons">
        <button type="submit">{submitLabel}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** Adds a device, or edits one together with its Mate's character, saved as one change. */
export function DeviceForm({ id, registry, gateways, initial, mate, submitLabel, onSubmit, onCancel }: Readonly<{
  id: string;
  registry: readonly DeviceModel[];
  gateways?: readonly GatewaySummary[] | undefined;
  initial: DeviceDraft;
  /** When the device has a Mate, its character is edited here too. */
  mate?: Readonly<{ name: string; initial: MateDraft }>;
  submitLabel: string;
  onSubmit: (device: DeviceDraft, mate: MateDraft | null) => Promise<boolean>;
  onCancel: () => void;
}>) {
  const [device, setDevice] = useState<DeviceDraft>(initial);
  const [character, setCharacter] = useState<MateDraft | null>(mate?.initial ?? null);
  return (
    <form className="setup-form inline-form" onSubmit={async (event) => {
      event.preventDefault();
      if (await onSubmit(device, character)) onCancel();
    }}>
      {mate !== undefined && <h4 className="form-section">The device</h4>}
      <DeviceFields id={id} registry={registry} gateways={gateways} value={device} onChange={setDevice} />
      {mate !== undefined && character !== null && (
        <>
          <h4 className="form-section">Its character</h4>
          <MateFields id={`${id}-mate`} value={character} onChange={setCharacter} />
        </>
      )}
      <div className="form-buttons">
        <button type="submit">{submitLabel}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** True when the device runs from a board that can pair and report its parts. */
function runsFromBoard(device: Device, registry: readonly DeviceModel[]): boolean {
  const byId = new Map(registry.map((model) => [model.id, model]));
  return device.board != null
    || [device.model.id, ...device.parts.map((part) => part.id)].some((id) =>
      (byId.get(id)?.connections ?? []).some((way) => way.via === "board"));
}

/** How often the card checks for the board while a connect line is open, and for how long. */
const CONNECT_POLL_MS = 3_000;
const CONNECT_WAIT_MS = 15 * 60_000;

/** The line that opens a board's terminal from the owner's computer, once the board has said where it is. */
export function sshLine(reach: Readonly<{ host: string; login: string | null }>): string {
  return `ssh ${reach.login === null ? "" : `${reach.login}@`}${reach.host}.local`;
}

/** A command with a Copy button. */
export function CopyCommand({ command }: Readonly<{ command: string }>) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="connect-command">
      <code>{command}</code>
      <button type="button" className="small-button" onClick={() => {
        void navigator.clipboard?.writeText(command).then(() => setCopied(true), () => undefined);
      }}>{copied ? "Copied" : "Copy"}</button>
    </div>
  );
}

/** The one line to paste on the board, shown once after Connect, with how to get to the board's terminal first. */
export function ConnectLine({ command, waiting, reach, onDone }: Readonly<{
  command: string;
  waiting: boolean;
  reach: Readonly<{ host: string; login: string | null }> | null;
  onDone: () => void;
}>) {
  return (
    <div className="connect-line">
      {reach === null ? (
        <p>
          1. Open a terminal on the board: on the board itself, or from your computer
          with <code>ssh &lt;user&gt;@&lt;board name&gt;.local</code>.
        </p>
      ) : (
        <>
          <p>1. On your computer, open the board&apos;s terminal:</p>
          <CopyCommand command={sshLine(reach)} />
        </>
      )}
      <p>2. Paste this there, in the board&apos;s terminal, not your computer&apos;s:</p>
      <CopyCommand command={command} />
      <p className="muted">
        The line works once, for 15 minutes. The board looks for everything wired to it, tries each part, and this card fills in.
      </p>
      {waiting && <p className="muted" role="status">Waiting for the board…</p>}
      <button type="button" className="link-button" onClick={onDone}>Hide</button>
    </div>
  );
}

type TryCapability = Device["capabilities"][number];
type ActionSetting = NonNullable<NonNullable<TryCapability["action"]>["settings"]>[string];

/** An action's name, from its registry entry with each setting at its default, else its summary. */
function actionName(capability: Readonly<{ summary: string; action?: TryCapability["action"] }>): string {
  const entry = capability.action;
  if (entry === undefined) return capability.summary;
  return entry.label.replace(/\{([^{}]*)\}/gu, (whole: string, name: string) => String(entry.settings?.[name]?.default ?? whole));
}

/** Where an action marks itself as the one that sends a device home (its registry verb is `dock`). */
const isSendHome = (capability: Readonly<{ action?: TryCapability["action"] }>) => capability.action?.do === "dock";

/** Try it: one bounded action, run once by the device's board. Its fields are the ones its registry entry gives. */
export function TryPanel({ device, capabilities, change, onDone }: Readonly<{
  device: Device;
  capabilities: readonly Pick<TryCapability, "name" | "summary" | "action">[];
  change: Change;
  onDone: () => void;
}>) {
  const [chosen, setChosen] = useState(capabilities[0]?.name ?? "");
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const capability = capabilities.find((item) => item.name === chosen) ?? capabilities[0];
  if (capability === undefined) return null;
  const settings = Object.entries(capability.action?.settings ?? {});
  const valueOf = (name: string, setting: ActionSetting) => typed[`${capability.name}:${name}`] ?? String(setting.default);
  return (
    <form className="found-panel" onSubmit={(event) => {
      event.preventDefault();
      const given = Object.fromEntries(settings.map(([name, setting]) =>
        [name, setting.type === "number" ? Number(valueOf(name, setting)) : valueOf(name, setting)]));
      void change(`/devices/${device.id}/try`, "POST", { capability: capability.name, settings: given }).then((ok) => { if (ok) onDone(); });
    }}>
      <h5>Try it{capabilities.length === 1 ? `: ${actionName(capability)}` : ""}</h5>
      {capabilities.length > 1 && (
        <div className="try-choices" role="radiogroup" aria-label="Which action">
          {capabilities.map((item) => (
            <label key={item.name} className="choice">
              <input type="radio" name={`try-${device.id}`} checked={item.name === capability.name}
                onChange={() => setChosen(item.name)} />
              <span>{actionName(item)}</span>
            </label>
          ))}
        </div>
      )}
      <p>{capability.action?.does ?? capability.summary}</p>
      {settings.map(([name, setting]) => (
        <label key={name} className="inline-field">
          {setting.label ?? name}{" "}
          {setting.type === "number" ? (
            <input type="number" min={setting.min} max={setting.max} step={setting.step ?? "any"} value={valueOf(name, setting)}
              onChange={(event) => setTyped({ ...typed, [`${capability.name}:${name}`]: event.target.value })} aria-label={setting.label ?? name} />
          ) : (
            <select value={valueOf(name, setting)} aria-label={setting.label ?? name}
              onChange={(event) => setTyped({ ...typed, [`${capability.name}:${name}`]: event.target.value })}>
              {setting.choices.map((choice) => <option key={choice} value={choice}>{choice}</option>)}
            </select>
          )}
          {setting.type === "number" && ` ${setting.unit ?? ""} (${setting.min} to ${setting.max})`}
        </label>
      ))}
      <p className="muted">{device.gateway == null
        ? "It runs once, as soon as the board picks it up. Make sure the floor around it is clear."
        : "It runs once, as soon as its gateway picks it up, and only if the device itself shows it happened."}</p>
      <div className="found-actions">
        <button type="submit" className="small-button">Start</button>
        <button type="button" onClick={onDone}>Cancel</button>
      </div>
    </form>
  );
}

const ACTION_STATE_LABELS: Readonly<Record<DeviceActionView["state"], string>> = {
  waiting: "Waiting for the board",
  running: "Running",
  done: "Done",
  lapsed: "Didn't run",
};

/** Where the device's latest action stands. */
export function ActionStatus({ action }: Readonly<{ action: DeviceActionView }>) {
  const label = action.state === "done" && action.outcome !== null
    ? { successful: "Worked", failed: "Didn't work", inconclusive: "Not sure it worked" }[action.outcome]
    : ACTION_STATE_LABELS[action.state];
  return (
    <p className={`muted action-status action-${action.state}${action.outcome ? ` action-${action.outcome}` : ""}`}
      role={action.state === "waiting" || action.state === "running" ? "status" : undefined}>
      <strong>{action.requestedBy === "owner" ? "Try it" : "Last action"}: {label}.</strong>{" "}
      {action.summary} <span className="muted">{formatWhen(action.at)}</span>
    </p>
  );
}

/** The board connected and found the parts already confirmed: say so, with what each check returned. */
export function ConnectedNote({ found, onDone }: Readonly<{ found: FoundParts; onDone: () => void }>) {
  return (
    <div className="found-panel" role="status">
      <h5>Connected</h5>
      <p>The board found the same parts as before, so there&apos;s nothing to confirm:</p>
      <ul className="found-list">
        {found.parts.map((part, index) => (
          <li key={`connected-${index}`}>
            <strong>{part.model === null ? part.description : modelName(part.model)}</strong>{" "}
            {part.model !== null && <span className="muted found-detail">{part.description}</span>}
            {part.checks.map((item) => (
              <span key={item.summary} className={`found-check ${item.ok ? "found-ok" : "found-failed"}`}>
                {item.ok ? "✓" : "✗"} {item.result}
              </span>
            ))}
          </li>
        ))}
      </ul>
      <button type="button" className="small-button" onClick={onDone}>OK</button>
    </div>
  );
}

/** A different board paired while the device's board was online: the owner chooses which one runs it. */
export function HeldBoardPanel({ device, change }: Readonly<{ device: Device; change: Change }>) {
  const board = device.board;
  const held = board?.held;
  if (!board || !held) return null;
  const named = (name: string | null, host: string | null | undefined) =>
    [name ?? "A board", host ? `(${host})` : null].filter(Boolean).join(" ");
  const decide = (replace: boolean) => { void change(`/devices/${device.id}/held-board`, "POST", { replace }); };
  return (
    <div className="found-panel" role="alert">
      <h5>Another board wants to run {device.alias}</h5>
      <p>
        {named(held.name, held.host)} used the connect line while {named(board.name, board.reach?.host)} is
        {board.online ? " online" : " paired"}. Which one should run it?
      </p>
      <div className="found-actions">
        <button type="button" className="small-button" onClick={() => decide(true)}>
          Switch to {held.host ?? "the new board"}
        </button>
        <button type="button" className="small-button" onClick={() => decide(false)}>
          Keep {board.reach?.host ?? "the current board"}
        </button>
      </div>
    </div>
  );
}

/** What the board found, for the owner to confirm with one press. */
export function FoundPanel({ device, found, change }: Readonly<{ device: Device; found: FoundParts; change: Change }>) {
  const [chosen, setChosen] = useState<(string | null)[]>(() => found.parts.map((part) => part.model?.id ?? null));
  const picks = chosen.filter((pick): pick is string => pick !== null);
  const firstTime = device.model.id === BUILT_MODEL;
  return (
    <div className="found-panel">
      <h5>{firstTime ? "Found on this device" : "The board found a different set of parts"}</h5>
      <ul className="found-list">
        {found.parts.map((part, index) => {
          const key = `${device.id}-found-${index}`;
          const set = (value: string | null) => setChosen(chosen.map((item, at) => (at === index ? value : item)));
          return (
            <li key={key} className={part.model === null && part.candidates.length === 0 ? "found-unknown" : undefined}>
              {part.model !== null ? (
                <label htmlFor={key}>
                  <input id={key} type="checkbox" checked={chosen[index] !== null}
                    onChange={(event) => set(event.target.checked ? part.model!.id : null)} />
                  <strong>{part.model.manufacturer} {part.model.model}</strong>
                </label>
              ) : part.candidates.length > 0 ? (
                <label htmlFor={key}>
                  <span className="found-mark">?</span>
                  <select id={key} value={chosen[index] ?? ""} onChange={(event) => set(event.target.value || null)}>
                    <option value="">Which one is it?</option>
                    {part.candidates.map((candidate) => (
                      <option key={candidate.id} value={candidate.id}>{candidate.manufacturer} {candidate.model}</option>
                    ))}
                  </select>
                </label>
              ) : (
                <span><span className="found-mark">?</span> Animates doesn't know this one yet.{" "}
                  <a href={`/registry?found=${encodeURIComponent(part.description)}`}>Add it to the registry</a>
                </span>
              )}
              <span className="muted found-detail">{part.description}</span>
              {part.checks.map((item) => (
                <span key={item.summary} className={`found-check ${item.ok ? "found-ok" : "found-failed"}`}>
                  {item.ok ? "✓" : "✗"} {item.result || item.summary}
                </span>
              ))}
            </li>
          );
        })}
      </ul>
      <p className="muted device-note">
        Sensors on a plain GPIO pin, such as a DHT22, can't be found by the board. Add them with Edit.
      </p>
      <button type="button" className="small-button" disabled={picks.length === 0}
        onClick={() => { void change(`/devices/${device.id}/found`, "POST", { parts: picks }); }}>
        Looks right
      </button>
    </div>
  );
}

const draftOfMate = (mate: Mate): MateDraft =>
  ({ name: mate.name, identitySummary: mate.identitySummary, traits: mate.traits.join(", "), talkativeness: mate.talkativeness ?? TALKATIVENESS.middle });

/**
 * One device in setup: what it is, its Mate or that it is a shared tool, its
 * abilities, and one row of actions: Try it, Edit, Pause, Detach, Remove.
 */
/** A simple line drawing for the kind of device, from its registry category. */
function DeviceIcon({ category }: Readonly<{ category: string }>) {
  const kind = /camera/iu.test(category) ? "camera" : /vacuum|robot|mop/iu.test(category) ? "robot"
    : /light|bulb|lamp/iu.test(category) ? "light" : "sensor";
  return (
    <svg width="30" height="30" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
      {kind === "camera" && <><rect x="4" y="9" width="24" height="17" rx="5" /><circle cx="16" cy="17.5" r="5" /><path d="M12 9 V5 H20 V9" /></>}
      {kind === "robot" && <><circle cx="16" cy="17" r="12" /><path d="M6.5 12 A11 11 0 0 1 25.5 12" /><circle cx="12" cy="18" r="1.6" fill="currentColor" /><circle cx="20" cy="18" r="1.6" fill="currentColor" /></>}
      {kind === "light" && <><path d="M11 21 a8 8 0 1 1 10 0 V24 H11 Z" /><path d="M12 28 H20" /></>}
      {kind === "sensor" && <><path d="M16 4 C16 4 7 15 7 20 a9 9 0 0 0 18 0 C25 15 16 4 16 4 Z" /></>}
    </svg>
  );
}

/**
 * What a device can do, as its card lists it: plain rows, one row per group of related senses, the senses
 * its registry entry puts under More, and the senses the owner hid. A sense can be hidden; a Control has its switch.
 */
function DeviceAbilities({ device, tuya, change }: Readonly<{ device: Device; tuya: boolean; change: Change }>) {
  const { rows, more, hidden } = cardRows(device.capabilities);
  const capabilityPath = (capability: CardCapability, what: string) =>
    `/devices/${device.id}/capabilities/${encodeURIComponent(capability.name)}/${what}`;
  const hide = (capability: CardCapability, hiddenNow: boolean) => {
    void change(capabilityPath(capability, "hidden"), "PUT", { hidden: hiddenNow });
  };
  const hideButton = (capability: CardCapability, label = "Hide") => (
    <button type="button" className="link-button" aria-label={`Hide ${capability.card?.method ?? capability.summary}`}
      title="This unit has no such sense: take it off the card, and no Mate is told of it"
      onClick={() => hide(capability, true)}>
      {label}
    </button>
  );
  const ability = (capability: CardCapability) => {
    const age = tuya && capability.kind === "sense" && capability.readingAt
      ? readingAge(capability.readingAt, capability.reports === "event", new Date(), capability.readingTimeUnknown === true) : null;
    const on = capability.enabled !== false;
    return (
      <li key={capability.name}>
        <span className="wt-kind">{capability.kind === "action" ? "Action" : "Sense"}</span>
        <span>{capability.kind === "action" ? "Can " : "Senses "}{capability.summary.charAt(0).toLowerCase() + capability.summary.slice(1)}</span>
        {age !== null && (
          <span className="muted reading-age">Reported {age.text}{age.old && <strong> · old reading</strong>}</span>
        )}
        {capability.kind === "action" && (
          <button type="button" className="small-button control-switch" aria-pressed={on}
            title={on ? "Switch this off: it can't be tried or asked for" : "Switch this on"}
            onClick={() => {
              void change(capabilityPath(capability, "switch"), "PUT", { enabled: !on });
            }}>
            {on ? "On" : "Off"}
          </button>
        )}
        {capability.kind === "sense" && hideButton(capability)}
        <span className={`cap-status cap-${capability.status}`}>{STATUS_LABELS[capability.status]}</span>
      </li>
    );
  };
  return (
    <>
      <ul className="device-abilities" aria-label={`What ${device.alias} can do`}>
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
              <details className="wt-more">
                <summary>Hide one</summary>
                <div className="wt-more-menu">
                  {row.members.map((member) => (
                    <span key={member.name}>{hideButton(member, `Hide ${member.card?.method ?? member.summary}`)}</span>
                  ))}
                </div>
              </details>
              {status !== null && <span className={`cap-status cap-${status}`}>{STATUS_LABELS[status]}</span>}
            </li>
          );
        })}
      </ul>
      {more.length > 0 && (
        <details className="device-more">
          <summary>More ({more.length})</summary>
          <ul className="device-abilities" aria-label={`More that ${device.alias} senses`}>{more.map(ability)}</ul>
        </details>
      )}
      {hidden.length > 0 && (
        <details className="device-hidden">
          <summary>Hidden senses ({hidden.length})</summary>
          <ul className="device-abilities" aria-label={`Senses hidden on ${device.alias}`}>
            {hidden.map((capability) => (
              <li key={capability.name}>
                <span>{capability.summary}</span>
                <button type="button" className="link-button" aria-label={`Show ${capability.card?.method ?? capability.summary}`}
                  onClick={() => hide(capability, false)}>Show</button>
              </li>
            ))}
          </ul>
        </details>
      )}
    </>
  );
}

function DeviceCard({ worldId, device, mate, waiting, registry, gateways, change }: Readonly<{
  worldId: string;
  gateways?: readonly GatewaySummary[] | undefined;
  device: Device;
  mate: Mate | undefined;
  waiting: readonly Mate[];
  registry: readonly DeviceModel[];
  change: Change;
}>) {
  const [mode, setMode] = useState<"view" | "edit" | "new-mate" | "try">("view");
  const [confirming, setConfirming] = useState<"remove" | "detach" | null>(null);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string>();
  // While a connect line is open: what the card showed before, so a fresh report from the board stands out.
  const [waitingFor, setWaitingFor] = useState<Readonly<{ reported: string; held: string; started: number }> | null>(null);
  const reported = device.found?.reportedAt ?? "";
  const held = device.board?.held?.since ?? "";
  // A new report, or a different board now waiting for the owner's choice.
  const heard = waitingFor !== null && (reported !== waitingFor.reported || held !== waitingFor.held);
  // Try it: the device's actions this site knows how to run, and why they can't run right now.
  // A Tuya Control is tried from the capability's own summary, not from a list here.
  const tuya = isTuyaModel(registry.find((model) => model.id === device.model.id));
  const behindGateway = device.gateway != null;
  const actions = device.capabilities.filter((capability) => capability.kind === "action" && (tuya || capability.action !== undefined));
  const tryables = actions.filter((capability) => capability.enabled !== false);
  const busy = device.lastAction?.state === "waiting" || device.lastAction?.state === "running";
  const unreachable = device.paused ? "Paused: nothing acts through it."
    : behindGateway ? (device.gateway?.online === true ? null : "Its gateway is offline.")
      : !device.board ? "Connect its board first."
        : !device.board.online ? "Its board is offline." : null;
  const tryBlocked = tryables.length === 0
    ? (actions.length > 0 ? "Switched off. Turn it on to try it." : "Nothing on this device can be tried from here yet.")
    : unreachable ?? (busy ? (behindGateway ? "It's still doing the last one." : "It's still doing the last one. Send home stops it.") : null);
  // Send home works even mid-action: it's how to stop the device.
  const sendHome = tryables.find(isSendHome);
  const canGoHome = sendHome !== undefined;
  const homeBlocked = unreachable ?? (busy && device.lastAction?.capability === sendHome?.name ? "It's already on its way home." : null);
  // After the board answers with nothing new to confirm, say so instead of closing quietly.
  const [connected, setConnected] = useState(false);
  const refresh = useRef(change);
  refresh.current = change;
  // While an action is waiting or running, follow it every few seconds.
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => { void refresh.current("", "GET"); }, CONNECT_POLL_MS);
    return () => { window.clearInterval(timer); };
  }, [busy]);
  useEffect(() => {
    if (waitingFor === null) return;
    if (heard) {
      // The board answered: show what it found in place of the line.
      setCommand(null);
      setWaitingFor(null);
      setConnected(true);
      return;
    }
    const timer = window.setInterval(() => {
      if (Date.now() - waitingFor.started > CONNECT_WAIT_MS) {
        setWaitingFor(null);
        return;
      }
      void refresh.current("", "GET");
    }, CONNECT_POLL_MS);
    return () => { window.clearInterval(timer); };
  }, [waitingFor, heard]);
  const close = () => setMode("view");
  const built = device.model.id === BUILT_MODEL && device.parts.length === 0
    ? "Something I built"
    : [device.model, ...device.parts].filter((part) => part.id !== BUILT_MODEL).map(modelName).join(" + ");
  const hasBoard = runsFromBoard(device, registry);
  const connect = async () => {
    setConnectError(undefined);
    try {
      const line = await apiRequest<{ command: string }>(`/api/worlds/${worldId}/devices/${device.id}/connect`, { method: "POST" });
      setCommand(line.command);
      setWaitingFor({ reported, held, started: Date.now() });
      setConnected(false);
    } catch (failure) {
      setConnectError(messageOf(failure));
    }
  };

  if (mode === "edit") {
    return (
      <li className="device-row">
        <DeviceForm
          id={`edit-${device.id}`}
          registry={registry}
          gateways={gateways}
          initial={{
            model: device.model.id, parts: device.parts.map((part) => part.id), alias: device.alias, placement: device.placement,
            ...(device.gateway ? { gatewayId: device.gateway.id } : {}),
          }}
          {...(mate ? { mate: { name: mate.name, initial: draftOfMate(mate) } } : {})}
          submitLabel="Save"
          onSubmit={async (draft, character) => {
            if (!await change(`/devices/${device.id}`, "PATCH", draft)) return false;
            return mate === undefined || character === null || change(`/mates/${mate.id}`, "PATCH", mateBody(character));
          }}
          onCancel={close}
        />
      </li>
    );
  }

  const status = device.paused ? { tone: "", label: "Paused" }
    : device.gateway ? (device.gateway.online ? { tone: " ok", label: "Gateway online" } : { tone: " warn", label: "Gateway offline" })
      : device.board ? (device.board.online ? { tone: " ok", label: "Board online" } : { tone: " warn", label: "Board offline" })
        : device.lastReportedAt !== null ? { tone: " ok", label: "Reporting" } : { tone: "", label: "Not reporting yet" };
  return (
    <li className={`device-row${device.paused ? " device-paused" : ""}`}>
      <div className="device-row-head">
        <span className="wt-device-icon" aria-hidden="true"><DeviceIcon category={device.model.category} /></span>
        <div>
          <h4>{device.alias}</h4>
          <p className="muted">{built}{device.placement ? ` · ${device.placement}` : ""}</p>
        </div>
        <span className={`wt-status${status.tone}`}>{status.label}</span>
      </div>
      {device.board && <p className={`muted board-line${device.board.online ? " board-online" : ""}`}>{boardLine(device.board)}</p>}
      <GatewayReach device={device} reachedByModel={!device.board && reachedByGateway(registry.find((model) => model.id === device.model.id))} />
      {tuya && needsLogin(device) && <TuyaSteps />}

      {command !== null ? (
        <ConnectLine command={command} waiting={waitingFor !== null} reach={device.board?.reach ?? null}
          onDone={() => { setCommand(null); setWaitingFor(null); }} />
      ) : hasBoard && !device.board && !device.gateway ? (
        <div className="connect-line">
          <p>Connect the board this runs from, and it tells Animates everything wired to it.</p>
          <button type="button" className="small-button" onClick={() => { void connect(); }}>Connect its board</button>
        </div>
      ) : null}
      {connectError !== undefined && <p className="form-error" role="alert">{connectError}</p>}
      {device.board?.held && waitingFor === null && <HeldBoardPanel device={device} change={change} />}
      {connected && !device.board?.held && device.found && !device.found.needsConfirming && (
        <ConnectedNote found={device.found} onDone={() => setConnected(false)} />
      )}
      {device.found?.needsConfirming && !behindGateway && waitingFor === null && (
        <FoundPanel key={device.found.reportedAt} device={device} found={device.found} change={change} />
      )}

      {mode === "new-mate" ? (
        <MateForm id={`new-mate-${device.id}`} initial={EMPTY_MATE} submitLabel={`Make it ${device.alias}`}
          onSubmit={(draft) => change("/mates", "POST", { ...mateBody(draft), deviceId: device.id })} onCancel={close} />
      ) : mate ? (
        <div className="wt-mate-strip">
          <Avatar name={mate.name} portraitUrl={mate.portraitUrl} />
          <p>
            This is <strong>{mate.name}</strong>. <span className="muted">{mate.identitySummary}</span>
            {device.paused && <span className="muted"> {mate.name} is asleep while the device is paused.</span>}
          </p>
          <button type="button" className="link-button" onClick={() => setPortraitOpen(true)}>
            {mate.portraitUrl ? "Change portrait" : "Make a portrait"}
          </button>
          <PortraitDialog worldId={worldId} mate={mate} change={change} open={portraitOpen} onClose={() => setPortraitOpen(false)} />
        </div>
      ) : (
        <div className="wt-mate-strip shared">
          <span className="muted">Shared tool. Every Mate in this world can read it.</span>
          <button type="button" className="small-button" onClick={() => setMode("new-mate")}>Give it a character</button>
          {waiting.length > 0 && (
            <select aria-label={`Move a waiting Mate into ${device.alias}`} value=""
              onChange={(event) => {
                if (event.target.value) void change(`/mates/${event.target.value}/body`, "PUT", { deviceId: device.id });
              }}>
              <option value="">Or move in a waiting Mate…</option>
              {waiting.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          )}
        </div>
      )}

      {device.capabilities.length > 0 && (
        <DeviceAbilities device={device} tuya={tuya} change={change} />
      )}
      {device.capabilities.some((capability) => capability.name === REMOTE_UNLOCK) && <RemoteUnlockNote />}
      <p className="muted device-reported">
        {device.lastReportedAt === null ? "Has not reported yet." : `Last reported ${formatWhen(device.lastReportedAt)}.`}
      </p>

      {/* Before the movement controls, so a missed-return alert is the first thing read; then bounded movement. */}
      <DeviceSafety worldId={worldId} deviceId={device.id} alias={device.alias} owner />

      {mode === "try" && tryables.length > 0 && (
        <TryPanel device={device} capabilities={tryables} change={change} onDone={close} />
      )}
      {device.lastAction && mode !== "try" && <ActionStatus action={device.lastAction} />}

      <div className="device-actions">
        <button type="button" disabled={tryBlocked !== null} title={tryBlocked ?? "Run one of its actions once and see what happens."}
          onClick={() => setMode("try")}>
          Try it
        </button>
        {canGoHome && (
          <button type="button" disabled={homeBlocked !== null} title={homeBlocked ?? "Stop and go back to the dock, now."}
            onClick={() => { void change(`/devices/${device.id}/try`, "POST", { capability: sendHome?.name, settings: {} }); }}>
            Send home
          </button>
        )}
        <button type="button" onClick={() => setMode("edit")}
          title={mate ? `Change the device and ${mate.name}'s character` : "Change what the device is, its name, and where it is"}>
          Edit
        </button>
        <button type="button" onClick={() => { void change(`/devices/${device.id}/paused`, "PUT", { paused: !device.paused }); }}
          title={device.paused
            ? "Wake it up again"
            : `Keep it but switch it off in this world: it wakes no one and nothing acts through it${mate ? `, and ${mate.name} sleeps` : ""}`}>
          {device.paused ? "Resume" : "Pause"}
        </button>
        {(device.board || mate) && (
          <details className="wt-more">
            <summary>More</summary>
            <div className="wt-more-menu">
              {device.board && (
                <button type="button" title="Pair a new or reinstalled board. The Mate and its memories stay." onClick={() => { void connect(); }}>
                  Reconnect board
                </button>
              )}
              {mate && (
                <button type="button" title={`${mate.name} keeps their memories and waits for a device`} onClick={() => setConfirming("detach")}>
                  Detach {mate.name}
                </button>
              )}
            </div>
          </details>
        )}
        <button type="button" className="danger" title="Take this device out of the world" onClick={() => setConfirming("remove")}>
          Remove
        </button>
      </div>
      <ConfirmDialog open={confirming === "remove"} onClose={() => setConfirming(null)}
        title={`Remove ${device.alias}?`} confirmLabel={`Remove ${device.alias}`}
        body={`${device.alias} leaves this world.${mate ? ` ${mate.name} stays, waiting for a device, and keeps their memories.` : ""}`}
        onConfirm={() => { void change(`/devices/${device.id}`, "DELETE"); }} />
      {mate && (
        <ConfirmDialog open={confirming === "detach"} onClose={() => setConfirming(null)}
          title={`Detach ${mate.name}?`} confirmLabel={`Detach ${mate.name}`}
          body={`${mate.name} keeps their memories and waits for a device; you can put them back or in another one later. ${device.alias} becomes a shared tool.`}
          onConfirm={() => { void change(`/mates/${mate.id}/body`, "PUT", { deviceId: null }); }} />
      )}
      {tryBlocked !== null && tryables.length > 0 && <p className="muted device-note">{tryBlocked}</p>}
    </li>
  );
}

type SetupDevice = MemberWorldView["smallWorld"]["devices"][number];

/**
 * Roughly how tall a device's card is: one line per capability and part, and a board's
 * parts check and safety settings. Cards side by side share a row, so the setup lists
 * the fullest first and similar cards end up next to each other.
 */
export function cardWeight(device: SetupDevice): number {
  return device.capabilities.length + device.parts.length + (device.board ? 12 : 0) + (device.found ? 4 : 0);
}

/** The devices, fullest card first; equal ones keep their order. */
export function byWeight(devices: readonly SetupDevice[]): SetupDevice[] {
  return devices.map((device, index) => ({ device, index, weight: cardWeight(device) }))
    .sort((a, b) => b.weight - a.weight || a.index - b.index)
    .map((entry) => entry.device);
}

/**
 * Owner setup of the crew: one list of the World's devices, each with its
 * Mate or as a shared tool, then the Mates waiting for a device.
 */
export function WorldSetup({ view, change }: Readonly<{ view: MemberWorldView; change: Change }>) {
  const { smallWorld } = view;
  const [adding, setAdding] = useState<"device" | "mate" | null>(null);
  const [editingMate, setEditingMate] = useState<string | null>(null);
  const waiting = smallWorld.mates.filter((item) => item.bodyDeviceId === null);
  const mates = new Map(smallWorld.mates.map((item) => [item.id, item]));
  const freeDevices = smallWorld.devices.filter((item) => item.mateId === null);
  // Reload the Gateways when a device is assigned to one or taken off.
  const gateways = useGateways(view.world.id, smallWorld.devices.map((item) => `${item.id}:${item.gateway?.id ?? ""}`).join());

  const editing = waiting.find((mate) => mate.id === editingMate);
  const [portraitFor, setPortraitFor] = useState<string | null>(null);
  const portraitMate = waiting.find((mate) => mate.id === portraitFor);
  // The new-device form opens at the end of the list, so take the owner there and put them in its first field.
  const newDevice = useRef<HTMLLIElement>(null);
  const showNewDevice = () => {
    const node = newDevice.current;
    node?.scrollIntoView?.({ behavior: "smooth", block: "start" });
    node?.querySelector<HTMLElement>("input, select, textarea")?.focus({ preventScroll: true });
  };
  useEffect(() => { if (adding === "device") showNewDevice(); }, [adding]);
  return (
    <section aria-label="Mates and devices" className="setup">
      <div className="devices-head">
        <div>
          <h3>Devices and Mates</h3>
          <p>Give a device a character and it becomes a Mate. A device without one is a shared tool the whole crew can use.</p>
        </div>
        <button type="button" className="small-button" onClick={() => { if (adding === "device") showNewDevice(); else setAdding("device"); }}>
          Add a device
        </button>
      </div>
      <ul className="setup-list">
        {byWeight(smallWorld.devices).map((device) => (
          <DeviceCard key={device.id} worldId={view.world.id} device={device}
            mate={device.mateId === null ? undefined : mates.get(device.mateId)}
            waiting={waiting} registry={view.registry} gateways={gateways.gateways} change={change} />
        ))}
        {adding === "device" ? (
          <li className="device-row" ref={newDevice}>
            <DeviceForm id="new-device" registry={view.registry} gateways={gateways.gateways}
              initial={{
                model: view.registry.some((model) => model.id === BUILT_MODEL) ? BUILT_MODEL : view.registry[0]?.id ?? "",
                parts: [], alias: "", placement: "",
              }}
              submitLabel="Add device" onSubmit={(draft) => change("/devices", "POST", draft)} onCancel={() => setAdding(null)} />
          </li>
        ) : (
          <li>
            <button type="button" className="wt-add-card" onClick={() => setAdding("device")}>
              <span className="wt-add-icon" aria-hidden="true">
                <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3" strokeLinecap="round"><path d="M12 5 V19 M5 12 H19" /></svg>
              </span>
              <strong>{smallWorld.devices.length === 0 ? "Add your first device" : "Add another device"}</strong>
              <span>A camera, a robot, a sensor, or something you built yourself.</span>
            </button>
          </li>
        )}
      </ul>

      <div className="wt-pair">
        <section className="wt-panel" aria-labelledby="waiting-title">
          <header>
            <h3 id="waiting-title">Waiting for a device</h3>
            <p>These Mates can talk with the others but can't sense or do anything until they have a device.</p>
          </header>
          {waiting.length > 0 && (
            <ul className="wt-list">
              {waiting.map((mate) => (
                <li className="wt-row" key={mate.id}>
                  <Avatar name={mate.name} portraitUrl={mate.portraitUrl} size="small" />
                  <p><strong>{mate.name}</strong>. <span className="muted">{mate.identitySummary}</span></p>
                  <button type="button" className="link-button" onClick={() => setEditingMate(mate.id)}>Edit {mate.name}</button>
                  <button type="button" className="link-button" onClick={() => setPortraitFor(mate.id)}>
                    {mate.portraitUrl ? "Change portrait" : "Make a portrait"}
                  </button>
                  {freeDevices.length > 0 && (
                    <select aria-label={`Put ${mate.name} in a device`} value=""
                      onChange={(event) => {
                        if (event.target.value) void change(`/mates/${mate.id}/body`, "PUT", { deviceId: event.target.value });
                      }}>
                      <option value="">Put {mate.name} in a device…</option>
                      {freeDevices.map((device) => <option key={device.id} value={device.id}>{device.alias}</option>)}
                    </select>
                  )}
                </li>
              ))}
            </ul>
          )}
          <button type="button" className="small-button secondary" onClick={() => setAdding("mate")}>Add a Mate with no device yet</button>
        </section>

        <GatewaysPanel gateways={gateways.gateways} error={gateways.error} line={gateways.line}
          onAdd={(name) => { void gateways.add(name); }} onReconnect={(gateway) => { void gateways.reconnect(gateway); }}
          onRemove={(gateway) => { void gateways.remove(gateway).then(() => change("", "GET")); }} onHideLine={gateways.hideLine} />
      </div>

      <Dialog title={editing ? `Edit ${editing.name}` : "Edit Mate"} open={editing !== undefined} onClose={() => setEditingMate(null)}>
        {editing && (
          <MateForm id={`edit-mate-${editing.id}`} initial={draftOfMate(editing)} submitLabel={`Save ${editing.name}`}
            onSubmit={(draft) => change(`/mates/${editing.id}`, "PATCH", mateBody(draft))} onCancel={() => setEditingMate(null)} />
        )}
      </Dialog>
      {portraitMate && (
        <PortraitDialog worldId={view.world.id} mate={portraitMate} change={change} open onClose={() => setPortraitFor(null)} />
      )}
      <Dialog title="Add a Mate" open={adding === "mate"} onClose={() => setAdding(null)}>
        {adding === "mate" && (
          <MateForm id="new-mate" initial={EMPTY_MATE} submitLabel="Add Mate"
            onSubmit={(draft) => change("/mates", "POST", { ...mateBody(draft), deviceId: null })} onCancel={() => setAdding(null)} />
        )}
      </Dialog>
    </section>
  );
}

type CapabilityDraft = {
  name: string; kind: "read" | "physical_action"; summary: string;
  /** For a read reached through a gateway: a moment the device records, not a state. */
  event?: boolean;
  /** For an action reached through a gateway: the one command code and fixed value it sends, and whether it starts Off. */
  commandCode?: string; commandValue?: string; sensitive?: boolean;
  /** What it does, up to three of the registry's verbs; none for a battery or status reading. */
  verbs?: readonly string[];
};
const EMPTY_CAPABILITY: CapabilityDraft = { name: "", kind: "read", summary: "", verbs: [] };

/** A command's fixed value as the registry holds it: true or false, a number, or short text. */
function commandValue(text: string): boolean | number | string {
  const value = text.trim();
  return value === "true" ? true : value === "false" ? false : value !== "" && Number.isFinite(Number(value)) ? Number(value) : value;
}

/** What a capability sends to the registry: the extras (a command, sensitive, an event) only when set. */
export function capabilityBody(capability: CapabilityDraft) {
  const { name, kind, summary } = capability;
  const code = capability.commandCode?.trim() ?? "";
  return {
    name, kind, summary,
    ...((capability.verbs ?? []).length > 0 ? { verbs: capability.verbs } : {}),
    ...(kind === "physical_action" && code !== "" ? { command: { code, value: commandValue(capability.commandValue ?? "") } } : {}),
    ...(kind === "physical_action" && capability.sensitive === true ? { sensitive: true } : {}),
    ...(kind === "read" && capability.event === true ? { reports: "event" } : {}),
  };
}

/** Lets a signed-in maker add a Device Model to the shared registry. */
export function ProposeModel({ session, navigate, onProposed, protocols = [], startName }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  onProposed: () => void;
  /** What a gateway can speak, from the registry, for a model reached through one. */
  protocols?: readonly ConnectionProtocol[];
  /** What the registry search had typed when "Add a device model" was chosen; it names the model only while that field is empty. */
  startName?: string | undefined;
}>) {
  // A part a board found but the registry doesn't know arrives as ?found=<what the board saw>.
  const [draft, setDraft] = useState(() => {
    const found = typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("found");
    return {
      manufacturer: "", type: "", model: found?.replace(/\s*\([0-9a-f]{4}:[0-9a-f]{4}\)$/iu, "").slice(0, 80) ?? "", category: "",
      connectionType: found ? "direct" : "local_bridge", connectionDetail: found ? "Wired to a board." : "",
      notes: found ? `Found by a board as: ${found}`.slice(0, 500) : "",
    };
  });
  const [capabilities, setCapabilities] = useState<CapabilityDraft[]>([{ ...EMPTY_CAPABILITY }]);
  const [gateway, setGateway] = useState<GatewayDraft>(EMPTY_GATEWAY_DRAFT);
  const [error, setError] = useState<string>();
  const [sending, setSending] = useState(false);

  // shortcut: pressing it again with the same words after emptying the field does nothing; fix if makers ask.
  useEffect(() => {
    if (startName !== undefined && startName !== "") setDraft((current) => ({ ...current, model: startingModel(current.model, startName) }));
  }, [startName]);

  if (session.kind !== "signed_in") {
    return (
      <section aria-labelledby="propose-title">
        <div className="pp-section-head"><h2 id="propose-title">Add a device model</h2></div>
        <div className="surface pp-signed-out">
          <p>Know a device that isn't here? Sign in to add it, so everyone's Mates can use it.</p>
          <a className="button-link" href="/sign-in" onClick={navigate("/sign-in")}>Sign in</a>
        </div>
      </section>
    );
  }

  const setCapability = (index: number, patch: Partial<CapabilityDraft>) =>
    setCapabilities(capabilities.map((item, at) => (at === index ? { ...item, ...patch } : item)));

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (capabilities.some((capability) => (capability.verbs ?? []).length > 3)) {
      setError("Choose at most three things for each capability.");
      return;
    }
    if (capabilities.every((capability) => (capability.verbs ?? []).length === 0)) {
      setError("Say what the device does: choose at least one thing for one capability.");
      return;
    }
    setSending(true);
    setError(undefined);
    try {
      // "Through a gateway at home" is a way to connect of its own, kept apart from the three kinds the registry already knows.
      const body = draft.connectionType === "gateway"
        ? { ...draft, connectionType: "local_bridge", capabilities: capabilities.map(capabilityBody), gateway: gatewayBody(gateway, protocols) }
        : { ...draft, capabilities: capabilities.map(({ name, kind, summary, verbs }) => ({ name, kind, summary, ...((verbs ?? []).length > 0 ? { verbs } : {}) })) };
      await apiRequest("/api/registry/proposals", { method: "POST", body });
      onProposed();
    } catch (failure) {
      setError(messageOf(failure));
    } finally {
      setSending(false);
    }
  }

  return (
    <section aria-labelledby="propose-title">
      <div className="pp-section-head">
        <h2 id="propose-title">Add a device model</h2>
        <p>
          Describe what this kind of device can do and how it connects. Leave out anything about your own unit: no
          addresses, accounts, or serial numbers. It shows as not yet proven until a real device of this model passes a test.
        </p>
      </div>
      <form className="setup-form wt-groups pp-propose" onSubmit={submit}>
        <div className="wt-group">
          <div className="wt-group-label"><h4>What it is</h4><p className="muted">The maker and model, as printed on the device.</p></div>
          <div className="wt-group-fields">
            <label htmlFor="proposal-manufacturer">Manufacturer</label>
            <input id="proposal-manufacturer" required maxLength={60} value={draft.manufacturer}
              onChange={(event) => setDraft({ ...draft, manufacturer: event.target.value })} />
            <label htmlFor="proposal-model">Model</label>
            <input id="proposal-model" required maxLength={80} value={draft.model}
              onChange={(event) => setDraft({ ...draft, model: event.target.value })} />
            <label htmlFor="proposal-type">Type</label>
            <select id="proposal-type" required value={draft.type} onChange={(event) => setDraft({ ...draft, type: event.target.value })}>
              <option value="">Choose a type</option>
              {DEVICE_TYPES.map((type) => <option key={type.slug} value={type.slug}>{type.label}</option>)}
            </select>
            <label htmlFor="proposal-category">Exact kind (optional detail)</label>
            <input id="proposal-category" maxLength={40} value={draft.category} placeholder="Camera"
              onChange={(event) => setDraft({ ...draft, category: event.target.value })} />
          </div>
        </div>
        <div className="wt-group">
          <div className="wt-group-label"><h4>How it connects</h4><p className="muted">How Animates reaches this kind of device.</p></div>
          <div className="wt-group-fields">
            <label htmlFor="proposal-connection">Connection</label>
            <select id="proposal-connection" value={draft.connectionType}
              onChange={(event) => setDraft({ ...draft, connectionType: event.target.value })}>
              <option value="local_bridge">Local, via a bridge on the home network</option>
              <option value="gateway">Through a gateway at home</option>
              <option value="vendor_cloud">Through the vendor's cloud</option>
              <option value="direct">Directly</option>
            </select>
            <label htmlFor="proposal-detail">Connection notes</label>
            <input id="proposal-detail" maxLength={300} value={draft.connectionDetail} placeholder="RTSP stream and ONVIF on the LAN."
              onChange={(event) => setDraft({ ...draft, connectionDetail: event.target.value })} />
          </div>
        </div>
        <div className="wt-group">
          <div className="wt-group-label"><h4>What it can do</h4><p className="muted">Each thing it senses or does, up to twelve.</p></div>
          <div className="wt-group-fields">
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
                <fieldset className="pp-verb-choice">
                  <legend>What it does (leave empty for battery or status)</legend>
                  {VERBS.map((verb) => (
                    <label className="choice" key={verb.slug}>
                      <input type="checkbox" checked={(capability.verbs ?? []).includes(verb.slug)}
                        onChange={() => setCapability(index, { verbs: (capability.verbs ?? []).includes(verb.slug)
                          ? (capability.verbs ?? []).filter((held) => held !== verb.slug) : [...(capability.verbs ?? []), verb.slug] })} />
                      <span>{verb.label}</span>
                    </label>
                  ))}
                </fieldset>
                {draft.connectionType === "gateway" && capability.kind === "read" && (
                  <label className="choice">
                    <input type="checkbox" checked={capability.event === true}
                      onChange={() => setCapability(index, { event: capability.event !== true })} />
                    <span>A moment the device records (an unlock, a doorbell), not a state</span>
                  </label>
                )}
                {draft.connectionType === "gateway" && capability.kind === "physical_action" && (
                  <>
                    <label htmlFor={`cap-code-${index}`}>Command code (leave empty for a fixed operation)</label>
                    <input id={`cap-code-${index}`} maxLength={60} value={capability.commandCode ?? ""} placeholder="switch_1"
                      onChange={(event) => setCapability(index, { commandCode: event.target.value })} />
                    <label htmlFor={`cap-value-${index}`}>Value it sends</label>
                    <input id={`cap-value-${index}`} maxLength={40} value={capability.commandValue ?? ""} placeholder="true"
                      onChange={(event) => setCapability(index, { commandValue: event.target.value })} />
                    <label className="choice">
                      <input type="checkbox" checked={capability.sensitive === true}
                        onChange={() => setCapability(index, { sensitive: capability.sensitive !== true })} />
                      <span>Sensitive: it starts switched off until the owner turns it on</span>
                    </label>
                  </>
                )}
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
            {draft.connectionType === "gateway" && (
              <GatewayMapping protocols={protocols} capabilities={capabilities} value={gateway} onChange={setGateway} />
            )}
            <label htmlFor="proposal-notes">Notes</label>
            <textarea id="proposal-notes" maxLength={500} value={draft.notes}
              onChange={(event) => setDraft({ ...draft, notes: event.target.value })} />
          </div>
        </div>
        <div className="save-row">
          <button type="submit" disabled={sending}>{sending ? "Adding…" : "Add to the registry"}</button>
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
        </div>
      </form>
    </section>
  );
}

function SignedOutPrompt({ navigate }: Readonly<{ navigate: Navigate }>) {
  return (
    <div className="pp-card pp-prompt">
      <h1>This page needs an account</h1>
      <p>Sign in to see your worlds and set them up. New here? Signing in creates your account.</p>
      <a className="button-link" href="/sign-in" onClick={navigate("/sign-in")}>Sign in</a>
    </div>
  );
}

function PageHead({ title, children }: Readonly<{ title: string; children?: ReactNode }>) {
  return (
    <header className="page-head">
      <h1>{title}</h1>
      {children}
    </header>
  );
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : "Something went wrong.";
}
