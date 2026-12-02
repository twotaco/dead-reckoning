import { useEffect, useRef, useState, type FormEvent, type MouseEvent, type ReactNode } from "react";

import {
  boardLine, briefly, BUILT_MODEL, PlainPage, DeviceCards, formatWhen, isWorldId, loadWorld, MateCards, OutcomeEvidence, Skinned,
  WorldEpisodes, WorldHead, WORLD_REFRESH_MS,
  type DeviceActionView, type DeviceModel, type FoundParts, type Route, type WorldView,
} from "./Platform.js";
import { useBackdrop, usePortrait, type WorldTheme } from "./skin.js";
import { useKiroween } from "./kiroween.js";
import { EpisodeReview } from "./Episodes.js";
import { AgentAccess } from "./AgentAccess.js";
import { AgentProposals } from "./AgentProposals.js";
import {
  GatewayReach, GatewaysPanel, doesNotAnswer, isTapoModel, isTuyaModel, reachedByGateway, ReachedThrough,
  needsLogin, RemoteUnlockNote, REMOTE_UNLOCK, TapoSilentNote, TapoSteps, TuyaSteps, useGateways,
  type GatewaySummary,
} from "./Gateways.js";
import { apiRequest, captchaSiteKey, sendSignInLink, signInWithPassword, type SessionState } from "./session.js";
import { Turnstile } from "./turnstile.js";
import { BoundedPermission, useBoundedMovement, type MovementCapabilityView } from "./BoundedMovement.js";
import {
  AdvancedFold, useTriggerSettings, Connection, ConnectionTest, DeviceActivity, DeviceChannelFeed, DeviceTabBar, DeviceTabPanel, Fold, SafetyStatus,
  useDeviceTab, WhatItCanDo, type SetUse,
} from "./DevicePage.js";
import { BodyKnowledge } from "./BodyKnowledge.js";
import { MovesOnItsOwnNote, ViewsSection, WhereItMayLook } from "./CameraSteering.js";
import { VoiceAndHearing } from "./VoiceAndHearing.js";
import { DeviceAlerts, useReturnPolicy, type ReturnPolicyView } from "./ReturnSafety.js";
import { cardSummary, useOf } from "./device-summary.js";
import { VERBS } from "./registry-find.js";
import { track } from "./analytics.js";
import { Avatar } from "./ui/Avatar.js";
import { ConfirmDialog, Dialog } from "./ui/Dialog.js";
import { PortraitDialog } from "./ui/Portrait.js";
import { ChannelTab } from "./ChannelTab.js";
import { GetStarted, startShown } from "./GetStarted.js";
import type { Me } from "./People.js";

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
    /** The time from which visitors see the Channel, or null while it is private; absent from an older server. */
    channelPublicFrom?: string | null;
    /** When the World was created; absent from an older server. */
    createdAt?: string;
  }>;
  /** The signed-in member in this World: displayName is null until they choose one. Absent from an older server. */
  me?: Me;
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

export function SignIn({ session, navigate, initialSentTo, initialWithPassword = false }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  /** For tests: the link already sent to this address. */
  initialSentTo?: string;
  /** For tests: the form opens on email and password. */
  initialWithPassword?: boolean;
}>) {
  const [email, setEmail] = useState(initialSentTo ?? "");
  const [password, setPassword] = useState("");
  const [withPassword, setWithPassword] = useState(initialWithPassword);
  const [status, setStatus] = useState<"idle" | "sending" | "sent">(initialSentTo === undefined ? "idle" : "sent");
  const [error, setError] = useState<string>();
  // With a site key, Supabase wants a fresh bot-check token for every sign-in attempt.
  const [siteKey, setSiteKey] = useState<string>();
  const [captchaToken, setCaptchaToken] = useState<string>();
  const [captchaReset, setCaptchaReset] = useState(0);
  const needsCaptcha = siteKey !== undefined && captchaToken === undefined;

  useEffect(() => {
    let active = true;
    void captchaSiteKey().then((key) => { if (active) setSiteKey(key); });
    return () => { active = false; };
  }, []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (needsCaptcha) {
      setError("Finish the bot check first.");
      return;
    }
    setError(undefined);
    setStatus("sending");
    try {
      if (withPassword) {
        await signInWithPassword(email.trim(), password, captchaToken);
        window.location.assign("/my-worlds");
        return;
      }
      await sendSignInLink(email.trim(), "/my-worlds", captchaToken);
      setStatus("sent");
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : withPassword ? "Couldn't sign in." : "Couldn't send the link.");
      setStatus("idle");
      if (siteKey !== undefined) setCaptchaReset((count) => count + 1);
    }
  }

  function switchMethod() {
    setWithPassword(!withPassword);
    setPassword("");
    setError(undefined);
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
      {withPassword ? (
        <p>Sign in with the email and password you were given.</p>
      ) : (
        <p>
          We'll email you a sign-in link. New here? The same link creates your account, and then you can set up your
          own world.
        </p>
      )}
      {status === "sent" ? (
        <p className="notice" role="status">Check {email.trim()} for your sign-in link. You can close this tab.</p>
      ) : (
        <form className="pp-email" onSubmit={submit}>
          <label htmlFor="sign-in-email">Email</label>
          {withPassword ? (
            <>
              <input id="sign-in-email" type="email" required autoComplete="username" value={email}
                onChange={(event) => setEmail(event.target.value)} />
              <label htmlFor="sign-in-password">Password</label>
              <div>
                <input id="sign-in-password" type="password" required autoComplete="current-password" value={password}
                  onChange={(event) => setPassword(event.target.value)} />
                <button type="submit" disabled={status === "sending" || needsCaptcha} data-own-feedback="">{status === "sending" ? "Signing in…" : "Sign in"}</button>
              </div>
            </>
          ) : (
            <div>
              <input id="sign-in-email" type="email" required autoComplete="email" value={email}
                onChange={(event) => setEmail(event.target.value)} />
              <button type="submit" disabled={status === "sending" || needsCaptcha} data-own-feedback="">{status === "sending" ? "Sending…" : "Email me a link"}</button>
            </div>
          )}
          {siteKey !== undefined && (
            <Turnstile siteKey={siteKey} resetKey={captchaReset} onToken={setCaptchaToken} onError={setError} />
          )}
          {error !== undefined && <p className="form-error" role="alert">{error}</p>}
          <button type="button" className="link-button pp-switch" onClick={switchMethod}>
            {withPassword ? "Email me a link instead" : "I have a password"}
          </button>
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
      track("world_created");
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

/**
 * The owner's screens for a member who may not edit the World: shown as they are, with every control that would change
 * something greyed out. A disabled fieldset turns off its buttons, inputs and menus, but not links or folds, so a reader
 * can still open each section and move between tabs. The server refuses each change anyway.
 */
export function ReadOnly({ when, quiet = false, children }: Readonly<{
  when: boolean;
  /** Leaves out the note, for a part of a page that says it once at the top. */
  quiet?: boolean;
  children: ReactNode;
}>) {
  if (!when) return <>{children}</>;
  return (
    <fieldset className="read-only" disabled>
      {!quiet && <ReadOnlyNote />}
      {children}
    </fieldset>
  );
}

export function ReadOnlyNote() {
  return <p className="read-only-note" role="note">You're seeing this World read-only. Only its owner can change it.</p>;
}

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
export function WorldPage({ session, navigate, address, initialWorld, deviceId }: Readonly<{
  session: SessionState;
  navigate: Navigate;
  /** When the address is a device's page, the device it names; the page takes the place of the tab's content. */
  deviceId?: string;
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
      if (method === "POST" && path === "/devices") track("device_added");
      if (method === "POST" && path === "/mates") track("mate_created");
      return true;
    } catch (failure) {
      setError(messageOf(failure));
      return false;
    }
  };
  const setView = (next: MemberWorldView) => setLoaded({ mode: "member", id: environmentId, view: next });

  /** Leaves a device's page for one of the World's tabs, at the World's own address. */
  const goTab = (next: WorldTab) => {
    if (deviceId !== undefined) {
      window.history.pushState({}, "", `/worlds/${view.worldSlug}`);
      window.dispatchEvent(new PopStateEvent("popstate"));
      window.scrollTo(0, 0);
    }
    setTab(next);
  };
  /** A device's page has its own address, so it can be linked, reloaded and left with the back button. */
  const openDevice = (deviceId: string, tab?: string) => {
    window.history.pushState({}, "", `/worlds/${view.worldSlug}/devices/${deviceId}${tab === undefined ? "" : `#${tab}`}`);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.scrollTo(0, 0);
  };
  const portraits = new Map(view.smallWorld.mates.map((mate) => [mate.id, mate.portraitUrl ?? null]));
  // Choose when the Channel is public: a visitor sees the Channel, read-only, only while the owner has made it public.
  const starting = startShown(member);
  // Every member sees the owner's screens; one who may not edit sees them read-only.
  const readOnly = member !== undefined && !member.world.canEdit;
  const tabs = worldTabsFor(member !== undefined, member?.world.canEdit === true, view.smallWorld.channelPublic === true, starting);
  // Get a new World started: an Editor's World with no Mates opens on Get started; any other opens on the Channel.
  const shown = openingTab(tab, tabs.map((item) => item.id), starting && view.smallWorld.mates.length === 0);
  return (
    <Skinned theme={preview === undefined ? view.theme : preview}>
      {member !== undefined && <p className="breadcrumb"><a href="/my-worlds" onClick={navigate("/my-worlds")}>My worlds</a> / {view.smallWorld.name}</p>}
      <WorldHead world={view}>
        {member !== undefined && (
          <p className="world-status">
            <a href="#settings" className={`mode-badge mode-${member.world.mode ?? "setup"}`}
              onClick={(event) => { event.preventDefault(); setTab("settings"); }}>
              {modeLine(member.world)}
            </a>
          </p>
        )}
      </WorldHead>
      <nav className="world-tabs" aria-label="World">
        {tabs.map((item) => (
          <a key={item.id} href={`#${item.id}`} aria-current={item.id === (deviceId === undefined ? shown : "crew") ? "page" : undefined}
            onClick={(event) => { event.preventDefault(); goTab(item.id); }}>{item.label}</a>
        ))}
      </nav>
      {error !== undefined && <p className="form-error" role="alert">{error}</p>}
      {member?.world.canEdit === true && warning !== undefined && <SpendWarning warning={warning} onClose={() => setKept(undefined)} />}

      {deviceId !== undefined && (member !== undefined
        ? <DevicePage view={member} deviceId={deviceId} change={change} setView={setView} owner readOnly={readOnly} goBack={() => goTab("crew")} />
        : <DeviceNotFound href={`/worlds/${view.worldSlug}`} label="Back to the World" onGo={() => goTab("channel")} />)}
      {deviceId === undefined && shown === "channel" && (
        <ChannelTab view={view} member={member} environmentId={environmentId} change={change} setView={setView} portraits={portraits}
          onGetStarted={() => goTab(starting ? "start" : "crew")} />
      )}
      {deviceId === undefined && shown === "start" && member !== undefined && (
        <GetStarted view={member} goTab={goTab} setView={setView} />
      )}
      {deviceId === undefined && shown === "crew" && (member !== undefined
        ? <ReadOnly when={readOnly}><WorldSetup view={member} change={change} open={openDevice} /></ReadOnly>
        : (
          <>
            <section aria-label="Mates"><MateCards world={view} /></section>
            <section aria-label="Devices"><DeviceCards world={view} /></section>
          </>
        ))}
      {deviceId === undefined && shown === "episodes" && (
        <section aria-label="Episodes">
          {member !== undefined
            ? <EpisodeReview environmentId={environmentId} canReview={member.world.role !== "observer"} isOwner={member.world.role === "administrator"} />
            : <WorldEpisodes world={view} />}
        </section>
      )}
      {deviceId === undefined && shown === "access" && member?.world.canEdit && (
        <>
          <AgentProposals environmentId={environmentId} />
          <AgentAccess environmentId={environmentId} />
        </>
      )}
      {deviceId === undefined && shown === "settings" && member !== undefined && (
        <ReadOnly when={readOnly}>
          <WorldSettings view={member} change={change} />
          <SkinDesigner
            view={member}
            preview={preview}
            onPreview={setPreview}
            onSaved={(next) => { setView(next); setPreview(undefined); }}
            environmentId={environmentId}
          />
        </ReadOnly>
      )}
    </Skinned>
  );
}

type WorldTab = "start" | "channel" | "crew" | "episodes" | "access" | "settings";

/**
 * The tabs a reader sees. Every member sees Settings, read-only unless they may edit. Agent access is the editor's
 * alone: a member who may not edit is shown only the connections they made themselves, so the tab would be empty. A
 * visitor sees neither, and sees the Channel only while it is public.
 */
export function worldTabsFor(member: boolean, canEdit: boolean, channelPublic: boolean, starting: boolean): readonly (typeof WORLD_TABS)[number][] {
  return WORLD_TABS.filter((item) => (item.id !== "settings" || member) && (item.id !== "access" || canEdit)
    && (item.id !== "channel" || member || channelPublic)
    && (item.id !== "start" || starting));
}
export const WORLD_TABS: readonly Readonly<{ id: WorldTab; label: string }>[] = [
  { id: "start", label: "Get started" },
  { id: "channel", label: "Channel" },
  { id: "crew", label: "Mates & devices" },
  { id: "episodes", label: "Episodes" },
  { id: "access", label: "Agent access" },
  { id: "settings", label: "Settings" },
];

/**
 * The tab the World page shows (Get a new World started, Requirement 3). A tab the address names is shown while it is
 * one of the reader's tabs. With none named, an Editor's World with no Mates opens on Get started, and any other on the
 * Channel. A tab that isn't the reader's, such as Get started once it has gone, gives way to the Channel, or to the first
 * tab when the reader has no Channel.
 */
export function openingTab(named: WorldTab | null, tabs: readonly WorldTab[], emptyEditorStart: boolean): WorldTab {
  const wanted = named ?? (emptyEditorStart ? "start" : "channel");
  if (tabs.includes(wanted)) return wanted;
  return tabs.includes("channel") ? "channel" : tabs[0]!;
}

/** The open tab lives in the address (#settings), so it survives a reload and can be linked; null while it names none. */
function useWorldTab(): [WorldTab | null, (tab: WorldTab) => void] {
  const read = (): WorldTab | null => {
    const hash = typeof window === "undefined" ? "" : window.location.hash.slice(1);
    return WORLD_TABS.some((item) => item.id === hash) ? hash as WorldTab : null;
  };
  const [tab, setTab] = useState<WorldTab | null>(read);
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
  const zone = view.world.timeZone;
  const storedFrom = view.world.channelPublicFrom ?? null;
  // The time shows in the World's own time zone, to the minute, rounded down so "from creation" keeps the first lines.
  const savedFrom = storedFrom === null ? "" : wallClockIn(zone, storedFrom);
  const saved = { name: smallWorld.name, description: smallWorld.description, timeZone: zone, channelPublic: storedFrom !== null, publicFrom: savedFrom };
  const [details, setDetails] = useState(saved);
  const [state, save] = useSave(change);
  const zones = timeZones(details.timeZone);
  const submit = () => { void save("", "PATCH", detailsBody(saved, details, zone)); };
  const turnOn = (on: boolean) => setDetails({
    ...details,
    channelPublic: on,
    publicFrom: on && details.publicFrom === "" ? (view.world.createdAt === undefined ? "" : wallClockIn(zone, view.world.createdAt)) : details.publicFrom,
  });
  return (
    <section aria-label="Settings" className="setup">
      <div className="setup-grid">
        <DirectorSettings view={view} change={change} />
        <form className="setup-form wt-groups" onSubmit={(event) => { event.preventDefault(); submit(); }}>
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
              <label className="wt-switch" htmlFor="setup-channel-public">
                <input id="setup-channel-public" type="checkbox" role="switch" checked={details.channelPublic}
                  onChange={(event) => turnOn(event.target.checked)} />
                <span className="wt-switch-track" aria-hidden="true"><span className="wt-switch-thumb" /></span>
                <span>Public Channel</span>
              </label>
              {details.channelPublic && (
                <>
                  <label htmlFor="setup-public-from">Show lines from</label>
                  <input id="setup-public-from" type="datetime-local" required value={details.publicFrom}
                    onChange={(event) => setDetails({ ...details, publicFrom: event.target.value })} />
                </>
              )}
              <p className="muted">Visitors see the Channel from this time, and the episodes you approve from that day on. Members always see all of it.</p>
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
      <button type="submit" disabled={!dirty || state === "saving"} aria-busy={state === "saving"} data-own-feedback="">
        {state === "saving" && <span className="spinner" aria-hidden="true" />}
        {state === "saving" ? "Saving…" : children}
      </button>
      <span className="save-note" role="status">{state === "saved" && !dirty ? "Saved ✓" : !dirty && state === "idle" ? "No changes" : ""}</span>
    </div>
  );
}

type DetailsForm = Readonly<{ name: string; description: string; timeZone: string; channelPublic: boolean; publicFrom: string }>;

/**
 * What saving the World's details sends. The Public Channel setting is sent only when the owner changed it, so saving the
 * name never moves the time to the minute: null when the switch is off, or the chosen wall-clock time in the World's time
 * zone as an ISO time with that zone's offset (Choose when the Channel is public, Requirement 2.3).
 */
export function detailsBody(saved: DetailsForm, details: DetailsForm, timeZone: string): Record<string, unknown> {
  const { channelPublic, publicFrom, ...rest } = details;
  const changed = channelPublic !== saved.channelPublic || (channelPublic && publicFrom !== saved.publicFrom);
  if (!changed) return rest;
  // A time that isn't one is sent as it is, so the server refuses it rather than the form making the Channel private.
  return { ...rest, channelPublicFrom: channelPublic ? instantIn(timeZone, publicFrom) ?? publicFrom : null };
}

/** An instant as the wall-clock time in a time zone, YYYY-MM-DDTHH:MM, rounded down to the minute; "" when it can't be read. */
export function wallClockIn(timeZone: string, at: string): string {
  const time = Date.parse(at);
  if (Number.isNaN(time)) return "";
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    }).formatToParts(new Date(time));
    const part = (type: string) => parts.find((item) => item.type === type)?.value ?? "";
    return `${part("year")}-${part("month")}-${part("day")}T${part("hour")}:${part("minute")}`;
  } catch {
    return "";
  }
}

/** The offset of a time zone from UTC at an instant, in minutes. */
function offsetMinutes(timeZone: string, time: number): number {
  const wall = wallClockIn(timeZone, new Date(time).toISOString());
  return (Date.parse(`${wall}:00Z`) - Math.floor(time / 60_000) * 60_000) / 60_000;
}

/**
 * A wall-clock time in a time zone (YYYY-MM-DDTHH:MM, as a datetime-local input gives it) as an ISO time with that zone's
 * offset at that moment, such as 2026-11-21T18:30:00+09:00; null when it isn't a time.
 */
export function instantIn(timeZone: string, wallClock: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u.test(wallClock)) return null;
  const asUtc = Date.parse(`${wallClock}:00Z`);
  if (Number.isNaN(asUtc) || wallClockIn("UTC", new Date(asUtc).toISOString()) === "") return null;
  // The offset at the guessed instant, then again at the corrected one, which settles it across a clock change.
  let offset = offsetMinutes(timeZone, asUtc);
  offset = offsetMinutes(timeZone, asUtc - offset * 60_000);
  const sign = offset < 0 ? "-" : "+";
  const size = Math.abs(offset);
  const pad = (value: number) => String(value).padStart(2, "0");
  return `${wallClock}:00${sign}${pad(Math.floor(size / 60))}:${pad(size % 60)}`;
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

const HEARTBEATS: readonly Readonly<{ label: string; minutes: number | null }>[] = [
  { label: "Off", minutes: null },
  { label: "Every 15 minutes", minutes: 15 },
  { label: "Every 30 minutes", minutes: 30 },
  { label: "Every hour", minutes: 60 },
  { label: "Every 3 hours", minutes: 180 },
];

/** "Write it for me" for the Scenario: a brief and the box's text in, a drafted Scenario in the box, unsaved. */
function ScenarioBrief({ worldId, current, onDraft }: Readonly<{ worldId: string; current: string; onDraft: (scenario: string) => void }>) {
  const [brief, setBrief] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const draft = async () => {
    if (brief.trim() === "") return;
    setDrafting(true);
    setNotice(undefined);
    try {
      const result = await apiRequest<Readonly<{ scenario: string } | { notice: string }>>(`/api/worlds/${worldId}/director/draft`, {
        method: "POST", body: { brief, current },
      });
      if ("notice" in result) {
        setNotice(result.notice);
      } else {
        onDraft(result.scenario);
        setNotice("Drafted. Read it through and change anything before you save.");
      }
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "The draft didn't come out this time.");
    } finally {
      setDrafting(false);
    }
  };
  return (
    <details className="mate-brief">
      <summary>Write it for me</summary>
      <label htmlFor="director-brief">What should this world be like? One line is enough, or ask for a change to the scenario below</label>
      <textarea id="director-brief" rows={4} maxLength={12_000} value={brief}
        placeholder="A cosy cabin comedy: the Mates bicker like old friends, and only bother us when something really happens."
        onChange={(event) => setBrief(event.target.value)} />
      <button type="button" className="small-button" disabled={drafting || brief.trim() === ""} onClick={() => { void draft(); }}>
        {drafting ? "Drafting…" : "Draft the scenario"}
      </button>
      <p className="muted">This replaces the scenario below. Nothing is saved until you save.</p>
      {notice !== undefined && <p role="status">{notice}</p>}
    </details>
  );
}

/** The Director runs the World's Scenario: who speaks next, and what happens on each Heartbeat. */
export function DirectorSettings({ view, change }: Readonly<{ view: MemberWorldView; change: Change }>) {
  const [scenario, setScenario] = useState(view.world.scenario);
  const [minutes, setMinutes] = useState<number | null>(view.world.heartbeatMinutes);
  const [mode, setMode] = useState<"setup" | "live">(view.world.mode ?? "setup");
  const [limited, setLimited] = useState(Boolean(view.world.hours));
  const [from, setFrom] = useState(view.world.hours?.from ?? "08:00");
  const [to, setTo] = useState(view.world.hours?.to ?? "18:00");
  const [budget, setBudget] = useState(String(view.world.moveBudget ?? 20));
  // Empty means no alarm.
  const [alarm, setAlarm] = useState(view.world.spendAlarm == null ? "" : String(view.world.spendAlarm));
  const [state, save] = useSave(change);
  const draft = { scenario, heartbeatMinutes: minutes, mode, hours: limited ? { from, to } : null, moveBudget: Number(budget),
    spendAlarm: alarm.trim() === "" ? null : Number(alarm) };
  const saved = { scenario: view.world.scenario, heartbeatMinutes: view.world.heartbeatMinutes,
    mode: view.world.mode ?? "setup", hours: view.world.hours ? { from: view.world.hours.from, to: view.world.hours.to } : null,
    moveBudget: view.world.moveBudget ?? 20, spendAlarm: view.world.spendAlarm ?? null };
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
          The Director is this world's coordinator. It never speaks as a character. On each heartbeat it checks the world
          against your scenario and decides whether anything needs doing, and it can ask a Mate to look into something.
          Mates decide for themselves when to speak.
        </p>
      </div>

      <div className="wt-group">
        <div className="wt-group-label"><h4>Story</h4><p className="muted">What this world is about.</p></div>
        <div className="wt-group-fields">
          <ScenarioBrief worldId={view.world.id} current={scenario} onDraft={setScenario} />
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
              <input id="director-move-budget" type="number" min={1} max={50} step={1} required value={budget}
                onChange={(event) => setBudget(event.target.value)} />
              <p className="muted">The most short moves a Mate may make in one search before it has to stop and come home, from 1 to 50.</p>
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

type MateDraft = {
  name: string; identitySummary: string; traits: string; talkativeness: number;
  voice: string; background: string;
  /** One sample line per line of text. */
  sampleLines: string;
  /** False when the page wasn't given the Mate's voice, background and lines, so saving leaves them as they are. */
  detailKnown: boolean;
};
export const EMPTY_MATE: MateDraft = {
  name: "", identitySummary: "", traits: "", talkativeness: TALKATIVENESS.middle, voice: "", background: "", sampleLines: "", detailKnown: true,
};

/** The longest each part may be: the server's limits (CHARACTER_LIMITS). */
const CHARACTER = { name: 40, identitySummary: 2_000, voice: 1_500, background: 4_000, sampleLines: 6, sampleLine: 300, brief: 12_000 } as const;

/** Which Mate a draft is for, when it already exists, and which device it is or will be. */
type DraftAbout = Readonly<{ mateId?: string; deviceId?: string }>;

/** What drafting from a brief gives back: every field, or words saying why not. */
type DraftedMate = Readonly<{
  name: string; identitySummary: string; traits: readonly string[]; voice: string; background: string; sampleLines: readonly string[];
}> | Readonly<{ notice: string }>;

type Mate = MemberWorldView["smallWorld"]["mates"][number];
type Device = MemberWorldView["smallWorld"]["devices"][number];
type DeviceDraft = { model: string; parts: string[]; alias: string; placement: string; gatewayId?: string };

export function mateBody(draft: MateDraft) {
  return {
    name: draft.name,
    identitySummary: draft.identitySummary,
    traits: draft.traits.split(",").map((trait) => trait.trim()).filter(Boolean),
    talkativeness: draft.talkativeness,
    ...(draft.detailKnown ? {
      character: {
        voice: draft.voice,
        background: draft.background,
        sampleLines: draft.sampleLines.split("\n").map((line) => line.trim()).filter(Boolean),
      },
    } : {}),
  };
}

const modelName = (model: Pick<DeviceModel, "manufacturer" | "model">) => `${model.manufacturer} ${model.model}`;

/**
 * A Mate's name and personality: drafted from a brief if the owner likes, then who they are and their traits, with
 * their voice, background and sample lines folded away under "More about them".
 */
function MateFields({ id, value, onChange, worldId, draftAbout }: Readonly<{
  id: string; value: MateDraft; onChange: (value: MateDraft) => void;
  /** Given, the owner can have every field drafted from a brief. */
  worldId?: string | undefined;
  /** The Mate being redrafted and the device it is or will be, so the draft fits the device and isn't told to differ from itself. */
  draftAbout?: DraftAbout | undefined;
}>) {
  const [brief, setBrief] = useState("");
  const [drafting, setDrafting] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const hasDetail = value.voice !== "" || value.background !== "" || value.sampleLines !== "";
  const [moreOpen, setMoreOpen] = useState(hasDetail);
  const lines = value.sampleLines.split("\n").filter((line) => line.trim() !== "").length;
  const draft = async () => {
    if (worldId === undefined || brief.trim() === "") return;
    setDrafting(true);
    setNotice(undefined);
    try {
      const result = await apiRequest<DraftedMate>(`/api/worlds/${worldId}/mates/draft`, {
        method: "POST", body: { brief, ...(value.name.trim() ? { name: value.name } : {}), ...draftAbout },
      });
      if ("notice" in result) {
        setNotice(result.notice);
      } else {
        onChange({
          ...value, name: result.name, identitySummary: result.identitySummary, traits: result.traits.join(", "),
          voice: result.voice, background: result.background, sampleLines: result.sampleLines.join("\n"),
        });
        setMoreOpen(true);
        setNotice("Drafted. Read it through and change anything before you save.");
      }
    } catch (failure) {
      setNotice(failure instanceof Error ? failure.message : "The draft didn't come out this time.");
    } finally {
      setDrafting(false);
    }
  };
  return (
    <>
      {worldId !== undefined && (
        <details className="mate-brief">
          <summary>Write it for me</summary>
          <label htmlFor={`${id}-brief`}>Describe them: one line is enough, or paste a whole character</label>
          <textarea id={`${id}-brief`} rows={4} maxLength={CHARACTER.brief} value={brief}
            placeholder="A grumpy lighthouse keeper who lives in the porch light and thinks every moth is a smuggler."
            onChange={(event) => setBrief(event.target.value)} />
          <button type="button" className="small-button" disabled={drafting || brief.trim() === ""} onClick={() => { void draft(); }}>
            {drafting ? "Drafting…" : "Draft every field"}
          </button>
          <p className="muted">This fills in the fields below. Nothing is saved until you save.</p>
          {notice !== undefined && <p role="status">{notice}</p>}
        </details>
      )}
      <label htmlFor={`${id}-name`}>Name</label>
      <input id={`${id}-name`} required maxLength={CHARACTER.name} value={value.name}
        onChange={(event) => onChange({ ...value, name: event.target.value })} />
      <label htmlFor={`${id}-identity`}>Who they are</label>
      <textarea id={`${id}-identity`} rows={5} required maxLength={CHARACTER.identitySummary} value={value.identitySummary}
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
      {value.detailKnown && (
        <details className="mate-more" open={moreOpen} onToggle={(event) => setMoreOpen(event.currentTarget.open)}>
          <summary>More about them</summary>
          <label htmlFor={`${id}-voice`}>Voice</label>
          <textarea id={`${id}-voice`} rows={3} maxLength={CHARACTER.voice} value={value.voice}
            placeholder="Short, dry sentences. Never raises its voice; the funnier things get, the calmer it sounds."
            onChange={(event) => onChange({ ...value, voice: event.target.value })} />
          <label htmlFor={`${id}-background`}>Background</label>
          <textarea id={`${id}-background`} rows={5} maxLength={CHARACTER.background} value={value.background}
            placeholder="Anything else: its history, how it sees things, who it gets on with, running jokes to use now and then."
            onChange={(event) => onChange({ ...value, background: event.target.value })} />
          <label htmlFor={`${id}-lines`}>Sample lines, one per line (up to {CHARACTER.sampleLines})</label>
          <textarea id={`${id}-lines`} rows={4} value={value.sampleLines}
            placeholder={"If I had a mop, this conversation would already be over."}
            onChange={(event) => onChange({ ...value, sampleLines: event.target.value })} />
          <p className="muted">{lines > CHARACTER.sampleLines
            ? `That's ${lines} lines; keep it to ${CHARACTER.sampleLines}.`
            : "Examples of how they sound. Mates never repeat them word for word."}</p>
        </details>
      )}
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
export function MateForm({ id, initial, submitLabel, onSubmit, onCancel, worldId, draftAbout }: Readonly<{
  id: string;
  initial: MateDraft;
  /** Given, the form can draft the Mate from a brief. */
  worldId?: string | undefined;
  draftAbout?: DraftAbout | undefined;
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
      <MateFields id={id} value={mate} onChange={setMate} worldId={worldId} draftAbout={draftAbout} />
      <div className="form-buttons">
        <button type="submit">{submitLabel}</button>
        <button type="button" className="secondary" onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}

/** Adds a device, or edits one together with its Mate's character, saved as one change. */
export function DeviceForm({ id, registry, gateways, initial, mate, submitLabel, onSubmit, onCancel, worldId, draftAbout }: Readonly<{
  id: string;
  /** Given, the Mate's character can be drafted from a brief. */
  worldId?: string | undefined;
  draftAbout?: DraftAbout | undefined;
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
          <MateFields id={`${id}-mate`} value={character} onChange={setCharacter} worldId={worldId} draftAbout={draftAbout} />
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
  return entry.label.replace(/\{([^{}]*)\}/gu, (whole: string, name: string) => {
    const setting = entry.settings?.[name];
    // A view has no default: unnamed, it reads "a view".
    return setting?.type === "view" ? "a view" : String(setting?.default ?? whole);
  });
}

/** Whether an action has a setting the owner limits by range (a camera's free look). */
const limitsByRange = (capability: Readonly<{ action?: TryCapability["action"] }>) =>
  Object.values(capability.action?.settings ?? {}).some((setting) => setting.type === "number" && setting.ownerRange === true);

/**
 * Simplest first (Steer gateway cameras, Requirement 12.7): an action with no settings (take a picture), then one whose
 * settings are numbers or choices (free look), then one that needs a saved view (look). Ties keep the device's order.
 */
function trySimplestFirst<T extends Readonly<{ action?: TryCapability["action"] }>>(capabilities: readonly T[]): T[] {
  const rank = (capability: T) => {
    const settings = Object.values(capability.action?.settings ?? {});
    return settings.length === 0 ? 0 : settings.some((setting) => setting.type === "view") ? 2 : 1;
  };
  return capabilities.map((capability, index) => ({ capability, index }))
    .sort((a, b) => rank(a.capability) - rank(b.capability) || a.index - b.index)
    .map((item) => item.capability);
}

/** Where an action marks itself as the one that sends a device home (its registry verb is `dock`). */
const isSendHome = (capability: Readonly<{ action?: TryCapability["action"] }>) => capability.action?.do === "dock";

/** Try it: one bounded action, run once by the device's board. Its fields are the ones its registry entry gives. */
export function TryPanel({ device, capabilities: given, change, onDone, unavailable = null, inline = false }: Readonly<{
  device: Device;
  capabilities: readonly Pick<TryCapability, "name" | "summary" | "action">[];
  change: Change;
  /** Closes the panel after Start, or on Cancel. Without it the panel stays open and has no Cancel. */
  onDone?: (() => void) | undefined;
  /** Why it can't be tried now (paused, offline, still busy): Start is unavailable and the reason is said. */
  unavailable?: string | null;
  /** Drawn inside the page's Test it tab: no box of its own, and no "Try it" heading over a choice of actions. */
  inline?: boolean;
}>) {
  const capabilities = trySimplestFirst(given);
  const [chosen, setChosen] = useState(capabilities[0]?.name ?? "");
  const [typed, setTyped] = useState<Readonly<Record<string, string>>>({});
  const capability = capabilities.find((item) => item.name === chosen) ?? capabilities[0];
  if (capability === undefined) return null;
  const settings = Object.entries(capability.action?.settings ?? {});
  // Steer gateway cameras: a view is one of the device's own saved views, and a setting the owner limits takes its range.
  const viewNames = (device.steering?.views ?? []).map((view) => view.name);
  const rangeOf = (name: string) => device.steering?.ranges.find((range) => range.capability === capability.name && range.setting === name);
  // The owner's own Try it is held to the registry's range, not the owner's (Requirement 12.6). A free look starts a small
  // step from where the camera points now, toward the middle, so the first try turns it a little and back (12.7).
  const position = device.steering?.position ?? null;
  const fallback = (name: string, setting: ActionSetting): string => {
    if (setting.type === "view") return viewNames[0] ?? "";
    if (setting.type !== "number") return String(setting.default);
    if (setting.ownerRange === true && position !== null && (name === "pan" || name === "tilt")) {
      const here = position[name];
      const nudged = name === "pan" ? here + (here > 0 ? -0.1 : 0.1) : here;
      return String(Math.round(Math.min(setting.max, Math.max(setting.min, nudged)) * 100) / 100);
    }
    return String(setting.default);
  };
  const valueOf = (name: string, setting: ActionSetting) => typed[`${capability.name}:${name}`] ?? fallback(name, setting);
  const blocked = unavailable ?? (settings.some(([, setting]) => setting.type === "view") && viewNames.length === 0
    ? "No views are saved yet: take a picture first, then save it as a view under Views." : null);
  return (
    <form className={inline ? "try-inline" : "found-panel"} onSubmit={(event) => {
      event.preventDefault();
      if (blocked !== null) return;
      const given = Object.fromEntries(settings.map(([name, setting]) =>
        [name, setting.type === "number" ? Number(valueOf(name, setting)) : valueOf(name, setting)]));
      void change(`/devices/${device.id}/try`, "POST", { capability: capability.name, settings: given }).then((ok) => { if (ok) onDone?.(); });
    }}>
      {inline && capabilities.length > 1 ? null : <h5>Try it{capabilities.length === 1 ? `: ${actionName(capability)}` : ""}</h5>}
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
      {settings.map(([name, setting]) => {
        const [low, high] = setting.type !== "number" ? [0, 0] : [setting.min, setting.max];
        const range = setting.type === "number" && setting.ownerRange === true ? rangeOf(name) : undefined;
        return (
          <label key={name} className="inline-field">
            {setting.label ?? name}{" "}
            {setting.type === "number" ? (
              <input type="number" min={low} max={high} step={setting.step ?? "any"} value={valueOf(name, setting)}
                onChange={(event) => setTyped({ ...typed, [`${capability.name}:${name}`]: event.target.value })} aria-label={setting.label ?? name} />
            ) : (
              <select value={valueOf(name, setting)} aria-label={setting.label ?? name}
                onChange={(event) => setTyped({ ...typed, [`${capability.name}:${name}`]: event.target.value })}>
                {(setting.type === "view" ? viewNames : setting.choices).map((choice) => <option key={choice} value={choice}>{choice}</option>)}
              </select>
            )}
            {setting.type === "number" && ` ${setting.unit ?? ""} (${low} to ${high}${range === undefined ? "" : `; Mates only ${range.smallest} to ${range.largest}`})`}
          </label>
        );
      })}
      {blocked !== null && <p className={unavailable !== null ? "try-unavailable" : "form-error"} role="status">{blocked}</p>}
      {settings.some(([, setting]) => setting.type === "view") && <p className="muted">It turns there, takes a still, holds, then turns back.</p>}
      <p className="muted">{device.gateway == null
        ? "It runs once, as soon as the board picks it up. Make sure the floor around it is clear."
        : "It runs once, as soon as its gateway picks it up, and only if the device itself shows it happened."}</p>
      <div className="found-actions">
        <button type="submit" className="small-button" disabled={blocked !== null}>Start</button>
        {onDone !== undefined && <button type="button" onClick={onDone}>Cancel</button>}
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
  const status = (
    <p className={`muted action-status action-${action.state}${action.outcome ? ` action-${action.outcome}` : ""}`}
      role={action.state === "waiting" || action.state === "running" ? "status" : undefined}>
      <strong>{action.requestedBy === "owner" ? "Try it" : "Last action"}: {label}.</strong>{" "}
      {action.evidence ? action.evidence.reason : action.summary} <span className="muted">{formatWhen(action.at)}</span>
    </p>
  );
  if (!action.evidence) return status;
  return <div className="action-outcome">{status}<OutcomeEvidence evidence={action.evidence} /></div>;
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

export const draftOfMate = (mate: Mate): MateDraft => ({
  name: mate.name, identitySummary: mate.identitySummary, traits: mate.traits.join(", "), talkativeness: mate.talkativeness ?? TALKATIVENESS.middle,
  voice: mate.character?.voice ?? "", background: mate.character?.background ?? "", sampleLines: (mate.character?.sampleLines ?? []).join("\n"),
  detailKnown: mate.character !== undefined && mate.character !== null,
});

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

/** Try it and Send home, with the Try it panel, drawn on the card with Open. The page has its own Test it tab. */
function TryControls({ device, registry, change, children }: Readonly<{
  device: Device;
  registry: readonly DeviceModel[];
  change: Change;
  children?: ReactNode;
}>) {
  const [trying, setTrying] = useState(false);
  const { tryables, busy, tryBlocked, home, homeBlocked } = tryState(device, registry);
  useFollowBusy(busy, change);
  // While the panel is open its Start is the way to try: Try it and Open step aside, and Send home stays to stop it.
  const open = trying && tryables.length > 0;
  return (
    <>
      {open && <TryPanel device={device} capabilities={tryables} change={change} onDone={() => setTrying(false)} />}
      <div className="device-actions">
        {!open && (
          <button type="button" disabled={tryBlocked !== null} title={tryBlocked ?? "Run one of its actions once and see what happens."}
            onClick={() => setTrying(true)}>
            Try it
          </button>
        )}
        {home !== undefined && (
          <button type="button" disabled={homeBlocked !== null} title={homeBlocked ?? "Stop and go back to the dock, now."}
            onClick={() => { void change(`/devices/${device.id}/try`, "POST", { capability: home.name, settings: {} }); }}>
            Send home
          </button>
        )}
        {!open && children}
      </div>
    </>
  );
}

/**
 * Test it: run one of its actions once, with Start, and see how it went; Send home to stop it; its safety status; and
 * its connection test. The actions are listed at once, with no Try it to press first.
 */
function TestIt({ device, registry, change, returnView, movementView }: Readonly<{
  device: Device;
  registry: readonly DeviceModel[];
  change: Change;
  returnView: ReturnPolicyView | null;
  movementView: MovementCapabilityView | null;
}>) {
  const { tryables, busy, tryBlocked, home, homeBlocked } = tryState(device, registry);
  useFollowBusy(busy, change);
  return (
    <Fold title="Test it" hint="Run one of its actions once and see how it went" label={`Test ${device.alias}`} className="device-section device-test">
      {tryables.length > 0
        ? <TryPanel device={device} capabilities={tryables} change={change} unavailable={tryBlocked} inline />
        : <p className="muted">{tryBlocked}</p>}
      {home !== undefined && (
        <div className="device-actions">
          <button type="button" className="secondary" disabled={homeBlocked !== null} title={homeBlocked ?? "Stop and go back to the dock, now."}
            onClick={() => { void change(`/devices/${device.id}/try`, "POST", { capability: home.name, settings: {} }); }}>
            Send home
          </button>
          {homeBlocked !== null && <span className="muted">{homeBlocked}</span>}
        </div>
      )}
      {device.lastAction ? <ActionStatus action={device.lastAction} /> : <p className="muted">Nothing has been asked of it yet.</p>}
      <SafetyStatus alias={device.alias} returnView={returnView} movementView={movementView} />
      <ConnectionTest device={device} />
    </Fold>
  );
}

/** One state for a device page that is not there: it never says whether the device exists in another World. */
export function DeviceNotFound({ href, label, onGo }: Readonly<{ href: string; label: string; onGo: () => void }>) {
  return (
    <section aria-label="Device not found" className="empty-state">
      <p role="alert">That device isn&apos;t in this World, or you can&apos;t see it.</p>
      <a href={href} onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) { event.preventDefault(); onGo(); } }}>{label}</a>
    </section>
  );
}

/**
 * One device's page: the way back, its summary, What it can do, Activity and checks, Connection and Advanced. Every
 * device gets the same layout from its registry entry and the owner's choices.
 */
export function DevicePage({ view, deviceId, change, setView, owner, readOnly = false, goBack }: Readonly<{
  view: MemberWorldView;
  deviceId: string;
  change: Change;
  /** Shows the World view a save answered with; without it the page reads the World again. */
  setView?: (next: MemberWorldView) => void;
  owner: boolean;
  /** Shows the owner's page with every control greyed out, for a member who may not edit. */
  readOnly?: boolean;
  /** Goes back to the World's Mates and devices tab. */
  goBack: () => void;
}>) {
  const worldId = view.world.id;
  const gateways = useGateways(worldId, view.smallWorld.devices.map((item) => `${item.id}:${item.gateway?.id ?? ""}`).join());
  const device = view.smallWorld.devices.find((item) => item.id === deviceId);
  if (device === undefined) {
    return <DeviceNotFound href={`/worlds/${view.worldSlug}#crew`} label="Back to Mates and devices" onGo={goBack} />;
  }
  const mate = device.mateId === null ? undefined : view.smallWorld.mates.find((item) => item.id === device.mateId);
  return (
    <DevicePageBody key={device.id} worldId={worldId} slug={view.worldSlug} device={device} mate={mate}
      waiting={view.smallWorld.mates.filter((item) => item.bodyDeviceId === null)} registry={view.registry}
      gateways={gateways.gateways} change={change} setView={setView} owner={owner} readOnly={readOnly} goBack={goBack} voices={view.speechVoices ?? []} />
  );
}

function DevicePageBody({ worldId, slug, device, mate, waiting, registry, gateways, change, setView, owner, readOnly, goBack, voices = [] }: Readonly<{
  worldId: string;
  setView?: ((next: MemberWorldView) => void) | undefined;
  /** A board's voice: the voices a Mate's lines may be said aloud in. */
  voices?: readonly string[];
  slug: string;
  gateways?: readonly GatewaySummary[] | undefined;
  device: Device;
  mate: Mate | undefined;
  waiting: readonly Mate[];
  registry: readonly DeviceModel[];
  change: Change;
  owner: boolean;
  readOnly: boolean;
  goBack: () => void;
}>) {
  const [mode, setMode] = useState<"view" | "new-mate">("view");
  // A reader who may not edit starts on what it can do, not on a greyed-out Test it.
  const [tab, setTab] = useDeviceTab(owner, readOnly);
  // Saving or cancelling the edit form starts it again from the device as it now is.
  const [formKey, setFormKey] = useState(0);
  const [confirming, setConfirming] = useState<"remove" | "detach" | "remove-mate" | null>(null);
  const [portraitOpen, setPortraitOpen] = useState(false);
  const [command, setCommand] = useState<string | null>(null);
  const [connectError, setConnectError] = useState<string>();
  // While a connect line is open: what the page showed before, so a fresh report from the board stands out.
  const [waitingFor, setWaitingFor] = useState<Readonly<{ reported: string; held: string; started: number }> | null>(null);
  const reported = device.found?.reportedAt ?? "";
  const held = device.board?.held?.since ?? "";
  // A new report, or a different board now waiting for the owner's choice.
  const heard = waitingFor !== null && (reported !== waitingFor.reported || held !== waitingFor.held);
  const { tuya, behindGateway } = tryState(device, registry);
  const tapo = isTapoModel(registry.find((model) => model.id === device.model.id));
  // After the board answers with nothing new to confirm, say so instead of closing quietly.
  const [connected, setConnected] = useState(false);
  const refresh = useRef(change);
  refresh.current = change;
  const returnState = useReturnPolicy(worldId, device.id);
  const movementState = useBoundedMovement(worldId, device.id);
  // When it tells the World: a saved trigger setting answers with the World view, shown as it is.
  const triggerState = useTriggerSettings<MemberWorldView>(worldId, device.id, (next) => {
    if (setView !== undefined) setView(next); else void refresh.current("", "GET");
  });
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
  const setUse: SetUse = async (capabilities, use) => {
    for (const capability of capabilities) {
      if (!await change(`/devices/${device.id}/capabilities/${encodeURIComponent(capability.name)}/use`, "PUT", { use })) return;
    }
  };
  const back = (
    <p className="device-back">
      <a className="button-link" href={`/worlds/${slug}#crew`}
        onClick={(event) => { if (!event.metaKey && !event.ctrlKey && !event.shiftKey && event.button === 0) { event.preventDefault(); goBack(); } }}>
        Back to Mates and devices
      </a>
    </p>
  );

  // The permission to propose short moves sits beside the capability that moves: the first action tagged `moves`.
  const mover = device.capabilities.find((capability) => capability.kind === "action" && useOf(capability) !== "not_on_device" && (capability.verbs ?? []).includes("moves"));
  const permission = owner && movementState.view?.supported === true
    ? { beside: mover?.name ?? null, node: <BoundedPermission view={movementState.view} owner saving={movementState.saving} onToggle={movementState.toggle} /> }
    : undefined;
  return (
    <div className="device-page">
      {back}
      {readOnly && <ReadOnlyNote />}
      {/* Read-only parts are each greyed out; Activity is left as it is, since its pictures and clips open with buttons. */}
      <ReadOnly when={readOnly} quiet>
      <ul className="setup-list">
        <DeviceCard worldId={worldId} slug={slug} device={device} mate={mate} registry={registry} change={change} owner={owner} onPage
          {...(owner && mate ? { onPortrait: () => setPortraitOpen(true) } : {})}
          tools={owner ? (
            <div className="device-actions">
              <button type="button" className="secondary" onClick={() => { void change(`/devices/${device.id}/paused`, "PUT", { paused: !device.paused }); }}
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
                    {mate && (
                      <button type="button" title={`Take ${mate.name} out of this world; ${device.alias} stays`} onClick={() => setConfirming("remove-mate")}>
                        Remove {mate.name}
                      </button>
                    )}
                  </div>
                </details>
              )}
              <button type="button" className="danger" title="Take this device out of the world" onClick={() => setConfirming("remove")}>
                Remove
              </button>
            </div>
          ) : undefined} />
      </ul>
      </ReadOnly>
      {owner && mate && <PortraitDialog worldId={worldId} mate={mate} change={change} open={portraitOpen} onClose={() => setPortraitOpen(false)} />}

      <DeviceTabBar alias={device.alias} owner={owner} tab={tab} onTab={setTab} />
      {owner && (
        <DeviceTabPanel id="test" tab={tab} label="Test it">
          <ReadOnly when={readOnly} quiet>
            <TestIt device={device} registry={registry} change={change} returnView={returnState.view} movementView={movementState.view} />
          </ReadOnly>
        </DeviceTabPanel>
      )}
      <DeviceTabPanel id="can-do" tab={tab} label="What it can do">
        <ReadOnly when={readOnly} quiet>
        <WhatItCanDo device={device} showAges={tuya} {...(owner ? { setUse } : {})} permission={permission} />
        <ViewsSection device={device} owner={owner} change={change} />
        <BodyKnowledge device={device} mateName={mate?.name} owner={owner} change={change} />
        <WhereItMayLook device={device} owner={owner} change={change} />
        <VoiceAndHearing device={device} mate={mate} voices={voices} owner={owner} change={change} />
        {device.capabilities.some((capability) => capability.name === REMOTE_UNLOCK) && <RemoteUnlockNote />}
        </ReadOnly>
      </DeviceTabPanel>
      <DeviceTabPanel id="activity" tab={tab} label="Activity">
        <DeviceActivity device={device} feed={<DeviceChannelFeed worldId={worldId} deviceId={device.id} />} />
      </DeviceTabPanel>

      <DeviceTabPanel id="setup" tab={tab} label="Setup">
      <ReadOnly when={readOnly} quiet>
      {owner && (
        <Fold title={mate ? `The device and ${mate.name}` : "The device"} label="Edit the device"
          hint={mate ? `Its name, model and place, and ${mate.name}'s character` : "Its name, model and place, and giving it a character"}>
          <DeviceForm
            key={formKey}
            id={`edit-${device.id}`}
            registry={registry}
            gateways={gateways}
            initial={{
              model: device.model.id, parts: device.parts.map((part) => part.id), alias: device.alias, placement: device.placement,
              ...(device.gateway ? { gatewayId: device.gateway.id } : {}),
            }}
            {...(mate ? { mate: { name: mate.name, initial: draftOfMate(mate) } } : {})}
            worldId={worldId}
            draftAbout={{ deviceId: device.id, ...(mate ? { mateId: mate.id } : {}) }}
            submitLabel="Save"
            onSubmit={async (draft, character) => {
              if (!await change(`/devices/${device.id}`, "PATCH", draft)) return false;
              return mate === undefined || character === null || change(`/mates/${mate.id}`, "PATCH", mateBody(character));
            }}
            onCancel={() => setFormKey((value) => value + 1)}
          />
          {!mate && (mode === "new-mate" ? (
            <MateForm id={`new-mate-${device.id}`} initial={EMPTY_MATE} submitLabel={`Make it ${device.alias}`} worldId={worldId} draftAbout={{ deviceId: device.id }}
              onSubmit={(draft) => change("/mates", "POST", { ...mateBody(draft), deviceId: device.id })} onCancel={close} />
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
          ))}
        </Fold>
      )}

      <Connection>
        {device.board && <p className={`muted board-line${device.board.online ? " board-online" : ""}`}>{boardLine(device.board)}</p>}
        <GatewayReach device={device} reachedByModel={!device.board && reachedByGateway(registry.find((model) => model.id === device.model.id))} />
        {owner && tuya && needsLogin(device) && <TuyaSteps />}
        {owner && tapo && needsLogin(device) && <TapoSteps />}
        {tapo && doesNotAnswer(device) && <TapoSilentNote />}
        {owner && (command !== null ? (
          <ConnectLine command={command} waiting={waitingFor !== null} reach={device.board?.reach ?? null}
            onDone={() => { setCommand(null); setWaitingFor(null); }} />
        ) : hasBoard && !device.board && !device.gateway ? (
          <div className="connect-line">
            <p>Connect the board this runs from, and it tells Animates everything wired to it.</p>
            <button type="button" className="small-button" onClick={() => { void connect(); }}>Connect its board</button>
          </div>
        ) : null)}
        {connectError !== undefined && <p className="form-error" role="alert">{connectError}</p>}
        {owner && device.board?.held && waitingFor === null && <HeldBoardPanel device={device} change={change} />}
        {owner && connected && !device.board?.held && device.found && !device.found.needsConfirming && (
          <ConnectedNote found={device.found} onDone={() => setConnected(false)} />
        )}
        {owner && device.found?.needsConfirming && !behindGateway && waitingFor === null && (
          <FoundPanel key={device.found.reportedAt} device={device} found={device.found} change={change} />
        )}
      </Connection>

      <AdvancedFold device={device} owner={owner} {...(owner ? { setUse, triggerState } : {})} returnState={returnState} movementState={movementState} />
      </ReadOnly>
      </DeviceTabPanel>
      {back}

      {owner && <ConfirmDialog open={confirming === "remove"} onClose={() => setConfirming(null)}
        title={`Remove ${device.alias}?`} confirmLabel={`Remove ${device.alias}`}
        body={`${device.alias} leaves this world.${mate ? ` ${mate.name} stays, waiting for a device, and keeps their memories.` : ""}`}
        onConfirm={() => { void change(`/devices/${device.id}`, "DELETE").then((done) => { if (done) goBack(); }); }} />}
      {owner && mate && (
        <ConfirmDialog open={confirming === "detach"} onClose={() => setConfirming(null)}
          title={`Detach ${mate.name}?`} confirmLabel={`Detach ${mate.name}`}
          body={`${mate.name} keeps their memories and waits for a device; you can put them back or in another one later. ${device.alias} becomes a shared tool.`}
          onConfirm={() => { void change(`/mates/${mate.id}/body`, "PUT", { deviceId: null }); }} />
      )}
      {owner && mate && (
        <RemoveMateDialog mate={mate} deviceAlias={device.alias} change={change} open={confirming === "remove-mate"} onClose={() => setConfirming(null)} />
      )}
    </div>
  );
}

/** Asks before a Mate leaves the World for good, naming what goes and what stays. */
function RemoveMateDialog({ mate, deviceAlias, change, open, onClose }: Readonly<{
  mate: Mate;
  /** The device it is in, if any. */
  deviceAlias?: string;
  change: Change;
  open: boolean;
  onClose: () => void;
}>) {
  return (
    <ConfirmDialog open={open} onClose={onClose} title={`Remove ${mate.name}?`} confirmLabel={`Remove ${mate.name}`}
      body={`${mate.name} leaves this world for good, and their memories go with them. What they said in the Channel stays.${deviceAlias === undefined ? "" : ` ${deviceAlias} stays and becomes a shared tool.`}`}
      onConfirm={() => { void change(`/mates/${mate.id}`, "DELETE"); }} />
  );
}

/** What the card needs to try an action: which can run, which one sends the device home, and why not now. */
export function tryState(device: Device, registry: readonly DeviceModel[]) {
  const tuya = isTuyaModel(registry.find((model) => model.id === device.model.id));
  const behindGateway = device.gateway != null;
  // A Tuya Control is tried from the capability's own summary, not from a list here.
  const actions = device.capabilities.filter((capability) =>
    capability.kind === "action" && useOf(capability) !== "not_on_device" && (tuya || capability.action !== undefined));
  // A line is said aloud only when its Mate says it, so the speaker is never tried here: its board plays a test tone when it starts.
  // An action the owner limits by range is tried even while switched off: its switch and range limit Mates, and the
  // owner's own Try it is its own approval (Steer gateway cameras, Requirement 12.6).
  const tryables = actions.filter((capability) => capability.action?.do !== "speak"
    && (useOf(capability) === "in_use" || (useOf(capability) === "not_using" && limitsByRange(capability))));
  const busy = device.lastAction?.state === "waiting" || device.lastAction?.state === "running";
  const unreachable = device.paused ? "Paused: nothing acts through it."
    : behindGateway ? (device.gateway?.online === true ? null : "Its gateway is offline.")
      : !device.board ? "Connect its board first."
        : !device.board.online ? "Its board is offline." : null;
  const tryBlocked = tryables.length === 0
    ? (actions.length > 0 ? "Switched off. Turn it on to try it." : "Nothing on this device can be tried from here yet.")
    : unreachable ?? (busy ? (behindGateway ? "It's still doing the last one." : "It's still doing the last one. Send home stops it.") : null);
  // Send home works even mid-action: it's how to stop the device. Not on this device hides it; Not using switches it off.
  const home = actions.find(isSendHome);
  const homeBlocked = home === undefined ? null : useOf(home) !== "in_use" ? "Switched off"
    : unreachable ?? (busy && device.lastAction?.capability === home.name ? "It's already on its way home." : null);
  return { tuya, behindGateway, actions, tryables, busy, tryBlocked, home, homeBlocked };
}

/** While an action is waiting or running, read the World again every few seconds. */
export function useFollowBusy(busy: boolean, change: Change): void {
  const refresh = useRef(change);
  refresh.current = change;
  useEffect(() => {
    if (!busy) return;
    const timer = window.setInterval(() => { void refresh.current("", "GET"); }, CONNECT_POLL_MS);
    return () => { window.clearInterval(timer); };
  }, [busy]);
}

const VERB_LABELS = new Map(VERBS.map((verb) => [verb.slug, verb.label]));

/** Whether the device needs the owner to do something that is on its page: a held board, a part to confirm, a board to connect. */
export function needsYou(device: Device, registry: readonly DeviceModel[]): boolean {
  return device.board?.held != null
    || (device.found?.needsConfirming === true && device.gateway == null)
    || (runsFromBoard(device, registry) && !device.board && !device.gateway);
}

/**
 * One device as the Crew list shows it: whether it is working and what needs the owner, the Mate in it, what it
 * can do in a few words, the last thing that happened, and Try it, Send home and Open. Everything else is on its page.
 */
export function DeviceCard({ worldId, slug, device, mate, registry, change, open, owner = true, onPage = false, onPortrait, tools }: Readonly<{
  worldId: string;
  slug: string;
  device: Device;
  mate: Mate | undefined;
  registry: readonly DeviceModel[];
  change: Change;
  /** Opens the device's page, on one of its tabs when given. */
  open?: ((deviceId: string, tab?: string) => void) | undefined;
  /** A Member who is not the owner sees the card and Open, and no button that changes the device. */
  owner?: boolean;
  /** On the device page the card is the summary only: no Open, and Try it is the page's Test it tab. */
  onPage?: boolean;
  /** On the device page the owner changes the Mate's portrait by pressing it. */
  onPortrait?: (() => void) | undefined;
  /** On the device page: Pause, More and Remove. */
  tools?: ReactNode;
}>) {
  const summary = cardSummary(device);
  const href = `/worlds/${slug}/devices/${device.id}`;
  const loginRefused = device.found?.parts.some((part) => part.checks.some((check) => check.reason === "login")) === true;
  const built = device.model.id === BUILT_MODEL && device.parts.length === 0
    ? "Something I built"
    : [device.model, ...device.parts].filter((part) => part.id !== BUILT_MODEL).map(modelName).join(" + ");
  const tone = device.paused ? "" : summary.online ? " ok" : device.lastReportedAt !== null || device.board || device.gateway ? " warn" : "";
  return (
    <li className={`device-row device-card-summary${device.paused ? " device-paused" : ""}`}>
      <div className="device-alerts">
        {owner && <DeviceAlerts worldId={worldId} deviceId={device.id} alias={device.alias} stamp={device.lastReportedAt} />}
        {owner && !onPage && loginRefused && (
          <p className="device-alert" role="alert">
            Its login was refused. <a href={`${href}#setup`} onClick={(event) => openLink(event, open, device.id, "setup")}>Open its connection</a>
          </p>
        )}
        {owner && !onPage && needsYou(device, registry) && (
          <p className="device-alert" role="alert">
            Needs you: <a href={`${href}#setup`} onClick={(event) => openLink(event, open, device.id, "setup")}>open it</a>
          </p>
        )}
      </div>
      <div className="device-row-head">
        <span className="wt-device-icon" aria-hidden="true"><DeviceIcon category={device.model.category} /></span>
        <div>
          <h4>{device.alias}</h4>
          <p className="muted">{built}{device.placement ? ` · ${device.placement}` : ""}</p>
        </div>
      </div>
      <p className={`wt-status${tone}`}>{summary.status}</p>
      <MovesOnItsOwnNote device={device} />
      {owner && !onPage && device.gateway?.turnsNeedUpdate === true && (
        <p className="muted device-note">{device.gateway.name} needs updating to turn this camera: open it for the command.</p>
      )}
      {mate ? (
        <div className="wt-mate-strip">
          {onPortrait === undefined ? <Avatar name={mate.name} portraitUrl={mate.portraitUrl} size="small" /> : (
            <button type="button" className="portrait-button" onClick={onPortrait}
              aria-label={mate.portraitUrl ? `Change ${mate.name}'s portrait` : `Make a portrait of ${mate.name}`}
              title={mate.portraitUrl ? "Change portrait" : "Make a portrait"}>
              <Avatar name={mate.name} portraitUrl={mate.portraitUrl} size="small" />
              <span className="portrait-pencil" aria-hidden="true">
                <svg viewBox="0 0 16 16" width="12" height="12"><path d="M11.5 1.5l3 3L5 14H2v-3z" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" /></svg>
              </span>
            </button>
          )}
          <p><strong>{mate.name}</strong>{device.paused && <span className="muted"> is asleep while the device is paused.</span>}</p>
        </div>
      ) : (
        <p className="muted">Shared tool</p>
      )}
      {summary.chips.length > 0 && (
        <ul className="verb-chips" aria-label={`What ${device.alias} can do`}>
          {summary.chips.map((verb) => <li key={verb}>{VERB_LABELS.get(verb) ?? verb}</li>)}
        </ul>
      )}
      {summary.count !== null && <p className="muted device-count">{summary.count}</p>}
      <p className="muted device-last">
        {summary.last === null ? "Nothing has happened yet." : <>{summary.last.text} <span>{formatWhen(summary.last.at)}</span></>}
      </p>
      {tools}
      {!onPage && (owner ? (
        <TryControls device={device} registry={registry} change={change}>
          <a className="button-link device-open" href={href} onClick={(event) => openLink(event, open, device.id)}>Open</a>
        </TryControls>
      ) : (
        <div className="device-actions">
          <a className="button-link device-open" href={href} onClick={(event) => openLink(event, open, device.id)}>Open</a>
        </div>
      ))}
    </li>
  );
}

/** Open a device's page without leaving the app, unless the click means a new tab or window. */
function openLink(event: MouseEvent<HTMLAnchorElement>, open: ((deviceId: string, tab?: string) => void) | undefined, deviceId: string,
  tab?: string): void {
  if (open === undefined || event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  open(deviceId, tab);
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
export function WorldSetup({ view, change, open }: Readonly<{
  view: MemberWorldView;
  change: Change;
  /** Opens a device's page; the card's Open link calls it. */
  open?: (deviceId: string) => void;
}>) {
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
  const [removingMate, setRemovingMate] = useState<string | null>(null);
  const leaving = waiting.find((mate) => mate.id === removingMate);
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
          <DeviceCard key={device.id} worldId={view.world.id} slug={view.worldSlug} device={device}
            mate={device.mateId === null ? undefined : mates.get(device.mateId)}
            registry={view.registry} change={change} open={open} />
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
                  <p><strong>{mate.name}</strong>. <span className="muted">{briefly(mate.identitySummary)}</span></p>
                  <button type="button" className="link-button" onClick={() => setEditingMate(mate.id)}>Edit {mate.name}</button>
                  <button type="button" className="link-button" onClick={() => setPortraitFor(mate.id)}>
                    {mate.portraitUrl ? "Change portrait" : "Make a portrait"}
                  </button>
                  <button type="button" className="link-button" onClick={() => setRemovingMate(mate.id)}>Remove {mate.name}</button>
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
          <MateForm id={`edit-mate-${editing.id}`} initial={draftOfMate(editing)} submitLabel={`Save ${editing.name}`} worldId={view.world.id} draftAbout={{ mateId: editing.id }}
            onSubmit={(draft) => change(`/mates/${editing.id}`, "PATCH", mateBody(draft))} onCancel={() => setEditingMate(null)} />
        )}
      </Dialog>
      {portraitMate && (
        <PortraitDialog worldId={view.world.id} mate={portraitMate} change={change} open onClose={() => setPortraitFor(null)} />
      )}
      {leaving && <RemoveMateDialog mate={leaving} change={change} open onClose={() => setRemovingMate(null)} />}
      <Dialog title="Add a Mate" open={adding === "mate"} onClose={() => setAdding(null)}>
        {adding === "mate" && (
          <MateForm id="new-mate" initial={EMPTY_MATE} submitLabel="Add Mate" worldId={view.world.id}
            onSubmit={(draft) => change("/mates", "POST", { ...mateBody(draft), deviceId: null })} onCancel={() => setAdding(null)} />
        )}
      </Dialog>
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
