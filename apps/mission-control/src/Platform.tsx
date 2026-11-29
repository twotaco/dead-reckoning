import { OLD_READING_MINUTES } from "@dead-reckoning/domain/reading-age";
import { useCallback, useEffect, useMemo, useRef, useState, type MouseEvent, type ReactNode } from "react";

import {
  actionLine, actionWord, channelRows, clockTime, gapBefore, isShown, mergeLines, ownLines, reachesKept, shownLines, type ActionOutcome, type ActionState,
  type Person,
} from "./channel-lines.js";
import { useChannelScroll, useLoadAtTop } from "./channel-scroll.js";
import { ClipPlayer, type ClipLink } from "./ClipPlayer.js";
import { PublicEpisodes, type PublicEpisode } from "./Episodes.js";
import { SocialCallback } from "./SocialAccounts.js";
import { Home } from "./Home.js";
import { useKiroween } from "./kiroween.js";
import { Avatar } from "./ui/Avatar.js";
import { BrandMark } from "./ui/BrandMark.js";
import { Dialog } from "./ui/Dialog.js";
import { findModels, isFiltered, modelType, modelTypes, modelVerbs, NO_FINDER, toggleVerb, typeLabelOf, verbLabelOf, verbsPresent, type Finder } from "./registry-find.js";
import { MyWorlds, SignIn, WorldPage } from "./MakerPages.js";
import { apiRequest, signOut, useSession, type SessionState } from "./session.js";
import { skinStyle, useBackdrop, useSkinFonts, useStillState, type WorldTheme } from "./skin.js";

export type CapabilityStatus = "available" | "unverified" | "unavailable" | "not_connected";
export type ConnectionType = "direct" | "vendor_cloud" | "local_bridge";

export type DeviceModel = Readonly<{
  id: string;
  manufacturer: string;
  model: string;
  category: string;
  /** The short type the registry filters by; a response from an older server has none, which reads as Other. */
  type?: string;
  connection: ConnectionType | null;
  connectionDetail: string;
  /** Ways to connect, such as Wi-Fi through the gateway or a serial cable from a board. */
  connections?: readonly Readonly<{ via: string; summary: string; reachedBy?: readonly string[]; protocol?: string }>[];
  /** What each capability does is `verbs`; a response from an older server has none. */
  capabilities: readonly Readonly<{ name: string; kind: "sense" | "action"; summary: string; verbs?: readonly string[] }>[];
  notes: string;
  origin: "curated" | "proposed";
  provenCapabilities: number;
}>;

/** A way a Gateway can reach a kind of device, from the shared registry. */
export type ConnectionProtocol = Readonly<{
  slug: string;
  version: number;
  name: string;
  summary: string;
  features: Readonly<Record<string, Readonly<{ kind?: string; picture?: boolean; summary?: string }>>>;
  connectionFields: Readonly<Record<string, Readonly<{ label?: string; required?: boolean; secret?: boolean; default?: unknown }>>>;
  settings: Readonly<Record<string, Readonly<{ label?: string; unit?: string; min?: number; max?: number; default?: number }>>>;
}>;

type ModelLabel = Readonly<{ id: string; manufacturer: string; model: string }>;

/** What a settled outcome rests on (Classify outcomes from post-action evidence, Requirement 7). */
export type OutcomeEvidenceView = Readonly<{
  reason: string;
  missing: string | null;
  cited: readonly Readonly<{ reading: string; at: string; summary: string | null }>[];
}>;

export type DeviceActionView = Readonly<{
  id: string;
  capability: string;
  requestedBy: "mate" | "owner";
  state: "waiting" | "running" | "done" | "lapsed";
  outcome: "successful" | "failed" | "inconclusive" | null;
  summary: string;
  at: string;
  /** What the settled outcome rests on; null or absent until it is settled. */
  evidence?: OutcomeEvidenceView | null;
}>;

/** A sense's place on the device card, from its registry entry. */
export type CardEntry = Readonly<{ group?: string; groupLabel?: string; method?: string; more?: boolean }>;

export type FoundParts = Readonly<{
  reportedAt: string;
  needsConfirming: boolean;
  parts: readonly Readonly<{
    model: ModelLabel | null;
    candidates: readonly ModelLabel[];
    description: string;
    /** reason: why a failed check failed when it was not the capability, as the Gateway said. */
    checks: readonly Readonly<{ summary: string; ok: boolean; result: string; reason?: "unreachable" | "login" }>[];
  }>[];
}>;

export type WorldView = Readonly<{
  /** The World's id and its fixed address name (/worlds/<slug>). */
  worldId: string;
  worldSlug: string;
  platform: Readonly<{ name: string; tagline: string }>;
  /** The world's skin, or null for the default look. */
  theme: WorldTheme | null;
  /** The World's time zone, for the Channel's days and times; null or absent when it has none or from an older server. */
  timeZone?: string | null;
  /** A board's voice: the voices a Mate's lines may be said aloud in; absent from an older server. */
  speechVoices?: readonly string[];
  worlds: readonly Readonly<{
    id: string;
    name: string;
    status: "live" | "planned";
    featured: boolean;
    route: string | null;
    summary: string;
  }>[];
  smallWorld: Readonly<{
    name: string;
    description: string;
    mates: readonly Readonly<{
      id: string;
      name: string;
      identitySummary: string;
      traits: readonly string[];
      /** 0.5 (quiet) to 1.5 (chatty); a Mate with none reads as 1.0. */
      talkativeness?: number;
      /** A board's voice: the voice its lines are said aloud in, or null for the default. */
      speechVoice?: string | null;
      /** Its voice, background and sample lines, for the Mate page; null or absent for the public. */
      character?: Readonly<{ voice: string; background: string; sampleLines: readonly string[] }> | null;
      /** The device this Mate is, or null while its Body is not connected. */
      bodyDeviceId: string | null;
      /** Where the Mate's portrait loads from, or null when it has none. */
      portraitUrl?: string | null;
    }>[];
    devices: readonly Readonly<{
      id: string;
      alias: string;
      placement: string;
      model: Readonly<{ id: string; manufacturer: string; model: string; category: string; connection: ConnectionType | null }>;
      /** Further registry parts the device is built from. */
      parts: readonly Readonly<{ id: string; manufacturer: string; model: string }>[];
      /** The Mate that is this device, or null for a Shared Tool. */
      mateId: string | null;
      /** Paused by the owner: it wakes no one, nothing acts through it, and its Mate sleeps. */
      paused: boolean;
      capabilities: readonly Readonly<{
        name: string;
        kind: "sense" | "action";
        summary: string;
        status: CapabilityStatus;
        detail: string;
        /** The owner's On or Off for an action; absent means On. */
        enabled?: boolean;
        /** The device's own time of its latest Reading, or null if it has none. */
        readingAt?: string | null;
        /** The device gave no time of its own: the age is from when it was read, and is never old. */
        readingTimeUnknown?: boolean;
        /** An event is a moment the device recorded, not a state; only a state can be old. */
        reports?: "state" | "event";
        /** For an action: its registry entry. Its settings are what Try it asks for. */
        action?: Readonly<{
          label: string;
          does?: string;
          do: string;
          settings?: Readonly<Record<string,
            | Readonly<{ type: "number"; label?: string; unit?: string; min: number; max: number; step?: number; default: number; ownerRange?: boolean }>
            | Readonly<{ type: "choice"; label?: string; choices: readonly string[]; default: string }>
            | Readonly<{ type: "view"; label?: string }>>>;
          returns: "picture" | "reading" | "path" | "nothing";
          within?: number;
        }>;
        /** For a sense: its group on the card and whether it sits under More, from the registry entry. */
        card?: CardEntry;
        /** The owner hid this sense: it is listed under Hidden senses and no Mate is given it. */
        hidden?: boolean;
        /** The owner's one choice for it: In use, Not using, or Not on this device. */
        use?: "in_use" | "not_using" | "not_on_device";
        /** What it does, in up to three plain verbs, from its registry entry; none for a battery or status reading. */
        verbs?: readonly string[];
        /** The value of its latest Observation, for a group row. */
        latestValue?: string | null;
      }>[];
      /** A board's device is active, or a Gateway's device is reachable and passed a check. */
      connected?: boolean;
      lastReportedAt: string | null;
      /** The board it runs from, when one is paired. */
      board?: Readonly<{
        name: string | null;
        online: boolean;
        lastSeenAt: string | null;
        /** Where to open its terminal; owners only. */
        reach?: Readonly<{ host: string; login: string | null }> | null;
        /** A different board waiting to replace it; owners only. */
        held?: Readonly<{ name: string | null; host: string | null; since: string }> | null;
      }> | null;
      /** What that board found on it; owners only. */
      found?: FoundParts | null;
      /** The Gateway that reaches it, in place of a board; owners only. */
      gateway?: Readonly<{
        id: string;
        name: string;
        online: boolean;
        lastSeenAt: string | null;
        /** It doesn't speak the protocol, at the version, that this device's model needs. */
        needsUpdate: boolean;
        version: string | null;
        updateAvailable: boolean;
        /** The device turns, and the Gateway's program is older than the first that turns a camera. */
        turnsNeedUpdate?: boolean;
      }> | null;
      /** The latest physical action on it (Try it, or a Mate's); members only. */
      lastAction?: DeviceActionView | null;
      /** What makes it tell the World: each capability on it with a trigger; members only, and absent from an older server. */
      triggers?: readonly DeviceTriggerView[];
      /** Where a camera that turns may look; null or absent for any other device, and for the public. */
      steering?: SteeringView | null;
      /** A board's voice: its speaker and microphones and the owner's settings; null or absent without them, and for the public. */
      voice?: VoiceView | null;
      /** What its Mate has learned about its Body, newest first; null or absent with no Mate, and for the public. */
      bodyKnowledge?: readonly BodyFactView[] | null;
      /** Searches a Mate ran with this device, newest first; null or absent with no Mate, and for the public. */
      bodySearch?: readonly BodySearchView[] | null;
    }>[];
    /**
     * Whether this reader sees the Channel: always for a member; for a visitor, while the owner has made it public
     * (Choose when the Channel is public). Absent from an older server.
     */
    channelPublic?: boolean;
    /** The World's Channel: its newest lines, oldest first. */
    channel: readonly ChannelEntry[];
    /** The World's members with their names and portraits; absent from an older server. */
    people?: readonly Person[];
    timeline: readonly Readonly<{
      id: string;
      at: string;
      genuine: boolean;
      source: string;
      summary: string;
      lines: readonly Readonly<{ mateName: string; text: string }>[];
    }>[];
    episodes: readonly PublicEpisode[];
  }>;
  registry: readonly DeviceModel[];
  /** The protocols a Gateway can speak. */
  protocols?: readonly ConnectionProtocol[];
}>;

type WorldState =
  | Readonly<{ kind: "loading" }>
  | Readonly<{ kind: "error"; message: string }>
  | Readonly<{ kind: "loaded"; world: WorldView }>;

export type Route =
  | "/" | "/world" | "/registry" | "/sign-in" | "/my-worlds" | `/worlds/${string}` | `/social/${string}/callback`;
const ROUTES: readonly Route[] = ["/", "/world", "/registry", "/sign-in", "/my-worlds"];
/** A World's page: /worlds/<slug>, or /worlds/<id> from an older link. A slug is 2 to 40 characters. */
const WORLD_PAGE = /^\/worlds\/([a-z0-9-]{2,40})$/iu;
/** A device's page: /worlds/<slug>/devices/<device id>. */
const DEVICE_PAGE = /^\/worlds\/([a-z0-9-]{2,40})\/devices\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/iu;
/** Where a social Platform sends the owner back after consent: /social/<platform>/callback. */
const SOCIAL_CALLBACK = /^\/social\/([a-z0-9-]{2,20})\/callback$/iu;
const LEGACY_OWNED_WORLD = /^\/my-worlds\/([0-9a-f-]{36})$/iu;
const WORLD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/** A World's id has the shape of a UUID; a slug never does. */
export function isWorldId(value: string): boolean {
  return WORLD_ID.test(value);
}

/** The World an address names, when it is a World page. */
export function worldAddress(route: string): string | null {
  return WORLD_PAGE.exec(route)?.[1] ?? null;
}

/** The address of one device's page. */
export function deviceAddress(slug: string, deviceId: string): Route {
  return `/worlds/${slug}/devices/${deviceId}`;
}

/** The World and device an address names, when it is a device page. */
export function deviceOf(route: string): Readonly<{ slug: string; deviceId: string }> | null {
  const match = DEVICE_PAGE.exec(route);
  return match === null ? null : { slug: match[1]!, deviceId: match[2]!.toLowerCase() };
}

/** The Platform a social callback address names. */
export function socialCallbackOf(route: string): string | null {
  return SOCIAL_CALLBACK.exec(route)?.[1]?.toLowerCase() ?? null;
}

export function routeFor(pathname: string): Route {
  const trimmed = pathname.replace(/\/+$/, "") || "/";
  // /dead-reckoning was the cottage's own page; the cottage is now a World like any other.
  if (trimmed === "/dead-reckoning") return "/world";
  const legacy = LEGACY_OWNED_WORLD.exec(trimmed);
  if (legacy?.[1] !== undefined) return `/worlds/${legacy[1].toLowerCase()}`;
  if (WORLD_PAGE.test(trimmed) || DEVICE_PAGE.test(trimmed) || SOCIAL_CALLBACK.test(trimmed)) return trimmed.toLowerCase() as Route;
  return (ROUTES as readonly string[]).includes(trimmed) ? (trimmed as Route) : "/";
}

/**
 * The address a World page should show, or null when it already shows it.
 * `worlds` are the Worlds the viewer has found by id and slug; `publicWorld` is the public World.
 * It never gives the address of a World the viewer has not found.
 */
export function canonicalPath(
  route: Route,
  worlds: readonly Readonly<{ id: string; slug: string }>[],
  publicWorld?: Readonly<{ id: string; slug: string }>,
): string | null {
  if (route === "/world") return publicWorld === undefined ? null : `/worlds/${publicWorld.slug}`;
  const address = worldAddress(route);
  if (address === null || !isWorldId(address)) return null;
  const found = [...worlds, ...(publicWorld === undefined ? [] : [publicWorld])].find((item) => item.id === address);
  return found === undefined ? null : `/worlds/${found.slug}`;
}

/** Pages that read the public showcase world. */
function usesPublicWorld(route: Route): boolean {
  return route === "/" || route === "/world" || route === "/registry";
}

export const CONNECTION_LABELS: Readonly<Record<ConnectionType, string>> = {
  direct: "Direct",
  vendor_cloud: "Vendor cloud",
  local_bridge: "Local, via bridge",
};

export function connectionLabel(connection: ConnectionType | null): string {
  return connection === null ? "Connection unknown" : CONNECTION_LABELS[connection];
}

export const STATUS_LABELS: Readonly<Record<CapabilityStatus, string>> = {
  available: "Tested",
  unverified: "Not yet tested",
  unavailable: "Didn't work",
  not_connected: "Not connected",
};

/** How often world pages re-read the database while open. */
export const WORLD_REFRESH_MS = 30_000;

export function formatWhen(iso: string, now: Date = new Date()): string {
  const at = new Date(iso);
  const minutes = Math.round((now.getTime() - at.getTime()) / 60_000);
  if (minutes < 1) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 24 * 60) return `${Math.round(minutes / 60)} h ago`;
  return at.toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}

/** How long ago a device reported a Reading, in plain words, and whether that makes it old (a State only). */
export function readingAge(iso: string, event: boolean, now: Date = new Date(), timeUnknown = false): { text: string; old: boolean } {
  const minutes = Math.max(0, Math.floor((now.getTime() - new Date(iso).getTime()) / 60_000));
  const count = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"} ago`;
  const text = minutes < 1 ? "just now" : minutes < 60 ? count(minutes, "minute")
    : minutes < 2880 ? count(Math.floor(minutes / 60), "hour") : count(Math.floor(minutes / 1440), "day");
  return { text, old: !event && !timeUnknown && minutes > OLD_READING_MINUTES };
}

export async function loadWorld(fetcher: typeof fetch = fetch): Promise<WorldView> {
  const response = await fetcher("/api/world");
  if (!response.ok) throw new Error("The Animates world is unavailable right now.");
  return response.json() as Promise<WorldView>;
}

/** The Animates web app: platform pages plus the Dead Reckoning world. */
export function Platform({
  initialRoute,
  initialWorld,
  initialSession,
}: Readonly<{ initialRoute?: Route; initialWorld?: WorldView; initialSession?: SessionState }>) {
  const liveSession = useSession();
  const session = initialSession ?? liveSession;
  const [route, setRoute] = useState<Route>(
    initialRoute ?? (typeof window === "undefined" ? "/" : routeFor(window.location.pathname)),
  );
  const [state, setState] = useState<WorldState>(
    initialWorld ? { kind: "loaded", world: initialWorld } : { kind: "loading" },
  );

  useEffect(() => {
    const onPop = () => setRoute(routeFor(window.location.pathname));
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  useEffect(() => {
    if (initialWorld !== undefined || !usesPublicWorld(route)) return;
    if (state.kind === "loaded") return;
    let active = true;
    loadWorld().then(
      (world) => { if (active) setState({ kind: "loaded", world }); },
      (error: unknown) => {
        if (active) setState({ kind: "error", message: error instanceof Error ? error.message : "Unavailable" });
      },
    );
    return () => { active = false; };
  }, [route, initialWorld, state.kind]);

  const replaceAddress = (path: string) => {
    window.history.replaceState(null, "", `${path}${window.location.hash}`);
    setRoute(path as Route);
  };

  // Older addresses lead to the World's own: /world and /dead-reckoning to the public World's slug,
  // and /my-worlds/<id> and trailing slashes to /worlds/<id>.
  useEffect(() => {
    if (initialRoute !== undefined || typeof window === "undefined") return;
    if (route === "/world") {
      const path = state.kind === "loaded" ? canonicalPath(route, [], { id: state.world.worldId, slug: state.world.worldSlug }) : null;
      if (path !== null) replaceAddress(path);
    } else if ((worldAddress(route) !== null || deviceOf(route) !== null) && window.location.pathname !== route) {
      replaceAddress(route);
    }
  }, [route, state]);

  const navigate = (to: Route) => (event: MouseEvent<HTMLAnchorElement>) => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
    event.preventDefault();
    window.history.pushState({}, "", to);
    setRoute(to);
    window.scrollTo(0, 0);
  };

  // The Animates bar is on every page. A World's page wears its own skin below it, so the Kiroween switch is for every other page.
  const device = deviceOf(route);
  const onWorldPage = worldAddress(route) !== null || device !== null;
  return (
    <>
      <PlatformNav route={route} session={session} navigate={navigate} onWorldPage={onWorldPage} />
      {onWorldPage ? (
        <WorldPage session={session} navigate={navigate} address={worldAddress(route) ?? device?.slug ?? ""} initialWorld={initialWorld}
          {...(device === null ? {} : { deviceId: device.deviceId })} />
      ) : !usesPublicWorld(route) ? (
        <PlainPage>
          {route === "/sign-in" && <SignIn session={session} navigate={navigate} />}
          {route === "/my-worlds" && <MyWorlds session={session} navigate={navigate} />}
          {socialCallbackOf(route) !== null && (
            <SocialCallback platform={socialCallbackOf(route)!} search={typeof window === "undefined" ? "" : window.location.search}
              signedIn={session.kind === "signed_in"} signedOut={session.kind === "signed_out"} />
          )}
        </PlainPage>
      ) : route === "/" ? (
        <Home world={state.kind === "loaded" ? state.world : undefined} session={session} navigate={navigate} />
      ) : (
        <PlainPage>
          {(state.kind === "loading" || (state.kind === "loaded" && route === "/world")) && <p className="empty-state">Loading the world…</p>}
          {state.kind === "error" && <p className="empty-state" role="alert">{state.message}</p>}
          {state.kind === "loaded" && route === "/registry" && (
            <Registry world={state.world} />
          )}
        </PlainPage>
      )}
    </>
  );
}

/** A plain page (sign-in, My worlds, the registry) in the Animates look, with the World template's controls. */
export function PlainPage({ children }: Readonly<{ children: ReactNode }>) {
  return <div className="plain-page world-skin"><main className="platform">{children}</main></div>;
}

/** A world page wearing its owner's skin; the platform nav keeps the Animates look. */
export function Skinned({ theme, children }: Readonly<{ theme: WorldTheme | null | undefined; children: ReactNode }>) {
  useSkinFonts(theme);
  const backdrop = useBackdrop(theme);
  return (
    <div className={`world-skin${backdrop === null ? "" : " has-backdrop"}`} style={skinStyle(theme, backdrop)}>
      <main className="platform">{children}</main>
    </div>
  );
}

type Navigate = (to: Route) => (event: MouseEvent<HTMLAnchorElement>) => void;

/**
 * The Animates bar, on every page. On a phone its links fold behind a Menu button, so a World's Channel keeps the
 * screen; the menu opens over the page, below the bar, so nothing under it moves.
 */
export function PlatformNav({ route, session, navigate, onWorldPage }: Readonly<{
  route: Route;
  session: SessionState;
  navigate: Navigate;
  onWorldPage: boolean;
}>) {
  const [open, setOpen] = useState(false);
  const navRef = useRef<HTMLElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  // A link followed closes the menu.
  useEffect(() => setOpen(false), [route]);
  useEffect(() => {
    if (!open) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      setOpen(false);
      buttonRef.current?.focus();
    };
    const onPointer = (event: PointerEvent) => {
      if (navRef.current !== null && !navRef.current.contains(event.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onPointer);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onPointer);
    };
  }, [open]);
  const go: Navigate = (to) => (event) => {
    setOpen(false);
    navigate(to)(event);
  };
  return (
    <nav ref={navRef} className={`platform-nav pl-nav${route === "/" ? " pl-nav-over" : ""}${open ? " is-open" : ""}`} aria-label="Animates">
      <a className="brand" href="/" onClick={go("/")}><BrandMark />animates<span>.world</span></a>
      <button ref={buttonRef} type="button" className="nav-menu-button" aria-expanded={open} aria-controls="platform-nav-links"
        onClick={() => setOpen((value) => !value)}>
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <path d={open ? "M4 4 L14 14 M14 4 L4 14" : "M2 4.5 H16 M2 9 H16 M2 13.5 H16"} stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
        </svg>
        Menu
      </button>
      <div className="nav-links" id="platform-nav-links">
        <NavLink route={route} to="/world" onClick={go}>Dead Reckoning</NavLink>
        <NavLink route={route} to="/registry" onClick={go}>Registry</NavLink>
        {session.kind === "signed_in" && <NavLink route={route} to="/my-worlds" onClick={go}>My worlds</NavLink>}
        {session.kind === "signed_out" && <NavLink route={route} to="/sign-in" onClick={go}>Sign in</NavLink>}
        {session.kind === "signed_in" && (
          <button type="button" className="link-button nav-button" onClick={() => { setOpen(false); void signOut(); }}>Sign out</button>
        )}
        {!onWorldPage && <KiroweenSwitch />}
      </div>
    </nav>
  );
}

/** Turns the lights out: the Animates look's Halloween night, remembered in this browser. */
export function KiroweenSwitch() {
  const [on, toggle] = useKiroween();
  return (
    <button type="button" className="kiroween-switch" aria-pressed={on} onClick={toggle}>
      <svg width="22" height="22" viewBox="0 0 26 26" aria-hidden="true">
        <path d="M4 23 Q4 4 13 3 Q22 4 22 23 L19 20.5 L16 23 L13 20.5 L10 23 L7 20.5 Z" fill="currentColor" opacity=".18"
          stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" />
        <ellipse cx="10" cy="11" rx="1.7" ry="2.4" fill="currentColor" />
        <ellipse cx="16" cy="11" rx="1.7" ry="2.4" fill="currentColor" />
      </svg>
      {on ? "Lights on" : "Kiroween"}
    </button>
  );
}

function NavLink({ route, to, onClick, children }: Readonly<{ route: Route; to: Route; onClick: Navigate; children: ReactNode }>) {
  return (
    <a href={to} onClick={onClick(to)} aria-current={route === to ? "page" : undefined}>{children}</a>
  );
}

export type ChannelEntry = Readonly<{
  id: string;
  at: string;
  kind: "mate" | "member" | "director" | "card";
  speaker: string;
  mateId: string | null;
  text: string;
  addressedTo: readonly string[];
  wake: "trigger" | "mention" | "member" | "heartbeat" | "director" | "none";
  showedPicture: boolean;
  /** The picture it showed, when it showed one: a Mate's, or one a member showed. */
  pictureUrl?: string | null;
  /** The members' route to play the clip it showed, or null when none; absent from an older server and for visitors. */
  clipUrl?: string | null;
  /** Its place in the Channel, for reading the lines before it; absent from an older server. */
  sequence?: number;
  /** The member who sent it; null for anyone else, absent from an older server. */
  senderUserId?: string | null;
  /** The id the reader's browser gave the line: only on the reader's own lines, in their member view. */
  clientId?: string | null;
  /** A Mate's words said aloud through its Body's speaker, for the people near it; absent from an older server. */
  saidAloud?: boolean;
  /** An action this message proposed, and where it stands; members only. */
  proposal?: Readonly<{
    actionId: string;
    what: string;
    state: "waiting_for_approval" | "approved" | "running" | "done" | "declined" | "lapsed";
    outcome: "successful" | "failed" | "inconclusive" | null;
    summary: string;
    /** The picture the device sent back for it, once one is linked. */
    pictureUrl?: string | null;
    /** What the settled outcome rests on; null or absent until it is settled. */
    evidence?: OutcomeEvidenceView | null;
    /** For a look at a saved view: the still that view was saved from. */
    viewPictureUrl?: string | null;
  }> | null;
  /**
   * For a public visitor: the action this Mate's line carries, once it no longer waits for approval, with no
   * diagnostics (A quiet Channel, Requirement 1.1). Members read `proposal` instead.
   */
  action?: Readonly<{
    what: string;
    state: "approved" | "running" | "done" | "declined" | "lapsed";
    outcome: "successful" | "failed" | "inconclusive" | null;
  }> | null;
}>;

/** Steer gateway cameras: a camera's saved views, the owner's ranges, where it points and whether it moves on its own. */
/** A board's voice and sense of motion: a device's speaker and microphones, as the card shows them. */
/**
 * Pass on readings that changed: one capability's trigger. `watches` says in plain words what it watches for with the
 * owner's settings in force; `default` is the registry's; `yours` is the owner's setting, or null while it is the default.
 */
export type DeviceTriggerView = Readonly<{
  capability: string;
  label: string;
  kind: "event" | "threshold" | "value";
  watches: string;
  default: Readonly<{ below?: number; above?: number; values?: readonly string[] }>;
  yours: Readonly<{ enabled?: boolean; below?: number; above?: number; values?: readonly string[] }> | null;
  /** The values the registry lists for a value trigger, to choose from; absent when it lists none. */
  options?: readonly string[];
  enabled: boolean;
}>;

export type VoiceView = Readonly<{
  /** The speak capability's name, or null without a speaker. */
  speaker: string | null;
  /** The listen capability's name, or null without microphones. */
  microphones: string | null;
  /** Off until the owner turns listening on; then while the button is held, or all the time. */
  listening: "off" | "button" | "always";
  mode: "button" | "always";
  keepAudio: boolean;
  quietFrom: string | null;
  quietTo: string | null;
  /** The latest line that wasn't played, and why. */
  lastFailed: Readonly<{ at: string; reason: string }> | null;
}>;

/** One thing a device's Mate has learned about its Body: the capability, its words, when, and a picture it cites. */
export type BodyFactView = Readonly<{
  id: string;
  capability: string;
  label: string;
  fact: string;
  learnedAt: string;
  pictureUrl: string | null;
}>;

export type BodySearchView = Readonly<{
  id: string;
  mateId: string;
  goal: string;
  status: string;
  endedReason: string | null;
  uses: number;
  startedAt: string;
  endedAt: string | null;
}>;

export type SteeringView = Readonly<{
  views: readonly Readonly<{
    id: string; name: string; pan: number; tilt: number; source: "still" | "camera_preset"; presetName: string | null; stillUrl: string | null;
    /** A Mate learns its own Body: the Mate that named it, when a Mate did. */
    namedBy?: string;
  }>[];
  ranges: readonly Readonly<{ capability: string; setting: string; smallest: number; largest: number }>[];
  position: Readonly<{ pan: number; tilt: number }> | null;
  lastOwnMoveAt: string | null;
  movesOnItsOwn: boolean;
  recentStills: readonly Readonly<{ observationId: string; at: string; pan: number; tilt: number; url: string }>[];
}>;

/** A picture shown in the Channel: loaded with the member's session where it isn't public. Opens full size when pressed. */
export function ChannelPicture({ url, speaker, alt }: Readonly<{ url: string; speaker: string; alt?: string }>) {
  const { src, loading } = useStillState(url);
  // Until it arrives, the picture's box is kept, so the lines around it stay where they are.
  if (loading) return <span className="channel-picture is-loading" aria-hidden="true" />;
  if (src === null) return <p className="muted">Showed the channel a picture.</p>;
  return (
    <a href={src} target="_blank" rel="noreferrer" className="channel-picture">
      <img src={src} alt={alt ?? `What ${speaker} saw`} loading="lazy" width={512} height={384} />
    </a>
  );
}

/** Approve or decline a Mate's proposed action; absent for people who can't. */
export type DecideAction = (actionId: string, approve: boolean) => void;

const PROPOSAL_LABELS: Readonly<Record<NonNullable<ChannelEntry["proposal"]>["state"], string>> = {
  waiting_for_approval: "Asks to do",
  approved: "Approved",
  running: "Doing",
  done: "Did",
  declined: "Declined",
  lapsed: "Didn't do",
};

/**
 * What an outcome rests on: what was missing when nobody can say, and each Observation it cites with its reading and
 * time, so the owner can check it (Classify outcomes from post-action evidence, Requirement 7).
 */
export function OutcomeEvidence({ evidence }: Readonly<{ evidence: OutcomeEvidenceView }>) {
  return (
    <div className="outcome-evidence">
      {evidence.missing === null ? null : <p className="muted">What would settle it: {evidence.missing}.</p>}
      {evidence.cited.length === 0 ? null : (
        <ul className="outcome-cited">
          {evidence.cited.map((cited, index) => (
            <li key={`${index}-${cited.reading}-${cited.at}`} className="muted">
              Shown by <code>{cited.reading}</code>, {formatWhen(cited.at)}{cited.summary === null ? "" : `: ${cited.summary}`}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** A Mate's proposed action under its message, with Approve and Decline while it waits. */
export function ProposalBox({ proposal, speaker, decide }: Readonly<{
  proposal: NonNullable<ChannelEntry["proposal"]>;
  speaker: string;
  decide?: DecideAction | undefined;
}>) {
  const outcome = proposal.state === "done" && proposal.outcome !== null
    ? { successful: "worked", failed: "didn't work", inconclusive: "not sure it worked" }[proposal.outcome]
    : null;
  return (
    <div className={`proposal proposal-${proposal.state}`}>
      <p>
        <strong>{PROPOSAL_LABELS[proposal.state]}:</strong> {proposal.what}
        {outcome ? ` (${outcome})` : ""}. <span className="muted">{proposal.evidence ? proposal.evidence.reason : proposal.summary}</span>
      </p>
      {proposal.evidence ? <OutcomeEvidence evidence={proposal.evidence} /> : null}
      {proposal.pictureUrl ? <ChannelPicture url={proposal.pictureUrl} speaker={speaker} />
        : proposal.viewPictureUrl && proposal.state === "waiting_for_approval" ? (
          <>
            <p className="muted">The view it asks to turn to, as it was saved. It turns back afterwards.</p>
            <ChannelPicture url={proposal.viewPictureUrl} speaker={speaker} />
          </>
        ) : null}
      {proposal.state === "waiting_for_approval" && decide && (
        <div className="found-actions">
          <button type="button" className="small-button" onClick={() => decide(proposal.actionId, true)}>
            Approve {speaker}&apos;s run
          </button>
          <button type="button" onClick={() => decide(proposal.actionId, false)}>Decline</button>
        </div>
      )}
    </div>
  );
}

/** What an Action_Chip shows: what the action does, and where it stands. */
export type ChipAction = Readonly<{ what: string; state: ActionState; outcome: ActionOutcome }>;

/**
 * The action a line's chip stands for (A quiet Channel, Requirement 1): a member's from `proposal`, a visitor's from
 * `action`. None while it waits for approval, which stays on the line in full.
 */
export function chipActionOf(entry: ChannelEntry): ChipAction | null {
  if (entry.proposal) return entry.proposal.state === "waiting_for_approval" ? null : entry.proposal;
  return entry.action ?? null;
}

/** A small lightning bolt: the chip's sign that a Mate did something. */
function BoltIcon() {
  return (
    <svg className="wt-chip-icon" viewBox="0 0 16 16" width="14" height="14" aria-hidden="true" focusable="false">
      <path d="M9.2 1 3 9.1h4.3L6.4 15 13 6.6H8.6L9.2 1Z" fill="currentColor" />
    </svg>
  );
}

/**
 * The Action_Chip under a Mate's words: what it did, in a few words, and how it went. It opens the Action_Card
 * (A quiet Channel, Requirements 1.1, 1.2, 1.6).
 */
export function ActionChip({ action, onOpen }: Readonly<{
  action: ChipAction;
  onOpen?: ((chip: HTMLButtonElement) => void) | undefined;
}>) {
  const failed = action.state === "done" && action.outcome === "failed";
  return (
    <button type="button" className={`wt-action-chip is-${action.state}${failed ? " is-failed" : ""}`} aria-haspopup="dialog"
      onClick={(event) => onOpen?.(event.currentTarget)}>
      <BoltIcon />
      <span className="wt-chip-what">{action.what}</span>
      <span className="visually-hidden">, </span>
      <span className="wt-chip-state">
        {failed && <span className="wt-chip-caution" aria-hidden="true" />}
        {actionWord(action.state, action.outcome)}
      </span>
    </button>
  );
}

/**
 * The Action_Card: one plain sentence for everyone, and for a member what the action box showed, the device's own
 * summary, the outcome's reason, the readings it rests on and any picture (A quiet Channel, Requirements 1.3, 1.4).
 */
export function ActionCard({ entry }: Readonly<{ entry: ChannelEntry }>) {
  const action = chipActionOf(entry);
  if (action === null) return null;
  const proposal = entry.proposal;
  return (
    <div className="wt-action-card">
      <p className="wt-action-said">{actionLine(entry.speaker, action.what, action.state, action.outcome)}</p>
      {proposal && (
        <div className="wt-action-details">
          <p className="muted">{proposal.summary}</p>
          {proposal.evidence && proposal.evidence.reason !== proposal.summary ? <p className="muted">{proposal.evidence.reason}</p> : null}
          {proposal.evidence ? <OutcomeEvidence evidence={proposal.evidence} /> : null}
          {proposal.pictureUrl ? <ChannelPicture url={proposal.pictureUrl} speaker={entry.speaker} /> : null}
        </div>
      )}
    </div>
  );
}

const WAKE_LABELS: Readonly<Record<ChannelEntry["wake"], string>> = {
  trigger: "its device sensed something",
  mention: "was named",
  member: "a member spoke",
  heartbeat: "the Director's check-in",
  director: "the Director's pick",
  none: "",
};

/** Lines the Channel reads at a time, as the API pages them. */
export const CHANNEL_PAGE = 60;

/** A page of earlier lines, oldest first. */
export type ChannelPage = Readonly<{ entries: readonly ChannelEntry[]; more: boolean }>;

/** The reader's own line while it is on its way, or after it failed to send. */
export type PendingLine = Readonly<{
  id: string;
  at: string;
  text: string;
  /** The chosen picture, drawn from the browser's memory. */
  pictureUrl: string | null;
  state: "sending" | "failed";
  /** Why it was not sent. */
  error?: string | undefined;
}>;

/** A picture a member showed, in their line's bubble: opens full size when pressed. */
function MemberPicture({ url, speaker }: Readonly<{ url: string; speaker: string }>) {
  return (
    <figure className="wt-figure wt-shown">
      <ChannelPicture url={url} speaker={speaker} alt={`Shown by ${speaker}`} />
      <figcaption className="wt-caption">Shown by {speaker}</figcaption>
    </figure>
  );
}

/** The picture on a line that is still being sent: it is in the browser's memory, not a World address. */
function PendingPicture({ url, speaker }: Readonly<{ url: string; speaker: string }>) {
  return (
    <figure className="wt-figure wt-shown">
      <span className="channel-picture"><img src={url} alt={`Shown by ${speaker}`} /></span>
      <figcaption className="wt-caption">Shown by {speaker}</figcaption>
    </figure>
  );
}

/** "to Moulder, Deep Focus", or nothing. */
const addressed = (entry: ChannelEntry) => (entry.addressedTo.length > 0 ? ` to ${entry.addressedTo.join(", ")}` : "");

/** A line's time of day, with the full date for whoever points at it. */
function LineTime({ at, timeZone }: Readonly<{ at: string; timeZone?: string | undefined }>) {
  return <time dateTime={at} title={new Date(at).toLocaleString(undefined, timeZone === undefined ? {} : { timeZone })}>{clockTime(at, timeZone)}</time>;
}

/** A Mate's line, or another member's: portrait, then a bubble with the name and time on top. */
function SpeakerLine({ entry, continued, face, timeZone, decide, onAction }: Readonly<{
  entry: ChannelEntry;
  continued: boolean;
  face: string | null | undefined;
  timeZone?: string | undefined;
  decide?: DecideAction | undefined;
  /** Opens the Action_Card for this line, from its chip. */
  onAction?: ((entry: ChannelEntry, chip: HTMLButtonElement) => void) | undefined;
}>) {
  const wake = entry.kind === "mate" ? WAKE_LABELS[entry.wake] : "";
  const chip = chipActionOf(entry);
  return (
    <div className="wt-msg">
      {continued ? <span className="wt-avatar-gap" aria-hidden="true" /> : <Avatar name={entry.speaker} portraitUrl={face} />}
      <div className="wt-bubble">
        <p className={continued ? "channel-meta visually-hidden" : "channel-meta"}>
          <strong>{entry.speaker}</strong>
          {addressed(entry)}
          {entry.saidAloud === true && <span className="wt-aloud"> · said aloud</span>}
          <span className="wt-when">{wake ? `${wake} · ` : ""}<LineTime at={entry.at} timeZone={timeZone} /></span>
        </p>
        {entry.text !== "" && <p className={entry.saidAloud === true ? "channel-text wt-said-aloud" : "channel-text"}>{entry.text}</p>}
        {entry.kind === "member" ? (
          entry.pictureUrl ? <MemberPicture url={entry.pictureUrl} speaker={entry.speaker} /> : null
        ) : entry.pictureUrl ? (
          <figure className="wt-figure">
            <ChannelPicture url={entry.pictureUrl} speaker={entry.speaker} />
            <figcaption className="wt-caption">What {entry.speaker} saw</figcaption>
          </figure>
        ) : entry.showedPicture && entry.clipUrl == null && <p className="muted">Showed the channel a picture.</p>}
        {entry.clipUrl != null && <ClipPlayer link={() => apiRequest<ClipLink>(entry.clipUrl!)} />}
        {entry.proposal?.state === "waiting_for_approval" && <ProposalBox proposal={entry.proposal} speaker={entry.speaker} decide={decide} />}
        {chip !== null && <ActionChip action={chip} onOpen={(button) => onAction?.(entry, button)} />}
      </div>
    </div>
  );
}

/** The reader's own line: on the right, in the World's accent colour, with their portrait beside it and no name. */
function OwnLine({ entry, continued, face, pending, timeZone, onRetry, onDiscard }: Readonly<{
  entry: ChannelEntry;
  continued: boolean;
  face: string | null | undefined;
  pending?: PendingLine | undefined;
  timeZone?: string | undefined;
  onRetry?: ((id: string) => void) | undefined;
  onDiscard?: ((id: string) => void) | undefined;
}>) {
  return (
    <div className="wt-msg wt-own">
      <div className="wt-own-body">
      <div className="wt-bubble">
        <p className="channel-meta visually-hidden">You{addressed(entry)}</p>
        {entry.text !== "" && <p className="channel-text">{entry.text}</p>}
        {pending?.pictureUrl ? <PendingPicture url={pending.pictureUrl} speaker={entry.speaker} />
          : entry.pictureUrl ? <MemberPicture url={entry.pictureUrl} speaker={entry.speaker} /> : null}
        {entry.clipUrl != null && <ClipPlayer link={() => apiRequest<ClipLink>(entry.clipUrl!)} />}
      </div>
      <p className={`wt-own-meta${pending === undefined ? " is-time" : pending.state === "sending" ? " wt-sending" : ""}`}>
        {pending === undefined ? (
          <>{entry.addressedTo.length > 0 ? `To ${entry.addressedTo.join(", ")} · ` : ""}<LineTime at={entry.at} timeZone={timeZone} /></>
        ) : pending.state === "sending" ? "Sending…" : (
          <span className="wt-not-sent" role="alert">
            Not sent{pending.error ? `: ${pending.error.replace(/\.$/u, "")}` : ""}.
            {onRetry && <> <button type="button" className="link-button" onClick={() => onRetry(pending.id)}>Try again</button></>}
            {onDiscard && <> <button type="button" className="link-button" onClick={() => onDiscard(pending.id)}>Remove</button></>}
          </span>
        )}
      </p>
      </div>
      {continued ? <span className="wt-avatar-gap" aria-hidden="true" /> : <Avatar name={entry.speaker} portraitUrl={face} />}
    </div>
  );
}

/**
 * Pages read at most in a row: to fill a hole after a long time away, past which the Channel starts again from the newest
 * lines; or while earlier pages bring no line to show, past which Show earlier waits for the reader.
 */
const FILL_PAGES = 5;

/** What a screen reader hears when lines arrive: the line itself, or how many came and the newest. */
export function announceLines(fresh: readonly ChannelEntry[]): string {
  const newest = fresh[fresh.length - 1];
  if (newest === undefined) return "";
  const said = `${newest.speaker}${newest.saidAloud === true ? ", aloud" : ""}: ${newest.text !== "" ? newest.text : "showed a picture."}`;
  return fresh.length === 1 ? said : `${fresh.length} new lines. The newest, ${said}`;
}

/** A pending line drawn as a member's line, so it sits and groups with the reader's sent ones. */
function pendingEntry(line: PendingLine, ownUserId: string | null | undefined, name: string): ChannelEntry {
  return {
    id: line.id, at: line.at, kind: "member", speaker: name, mateId: null, text: line.text, addressedTo: [], wake: "none",
    showedPicture: line.pictureUrl !== null, senderUserId: ownUserId ?? null,
  };
}

/**
 * The World's shared conversation, as a chat: oldest at the top and newest at the bottom, in a pane that scrolls by
 * itself and opens at the newest line, with the Composer pinned under it (People in the Channel, Requirements 2 and 5).
 * Each speaker's words sit in a bubble beside their face, and the reader's own on the right. Device cards and Director
 * notes are shown only with Device activity on, as narrow lines across the middle (A quiet Channel, Requirements 2, 3).
 */
export function Channel({ entries, header, composer, decide, portraits, people, ownUserId, ownName, timeZone, pending, onRetry, onDiscard, loadEarlier, now, deviceActivity = false }: Readonly<{
  entries: readonly ChannelEntry[];
  /** The Owner's Device activity: Cards and Director notes are shown only while it is on. */
  deviceActivity?: boolean | undefined;
  /** The Channel's header line, above its lines. */
  header?: ReactNode;
  /** The box to speak in, for those who may; absent for everyone else. */
  composer?: ReactNode;
  decide?: DecideAction | undefined;
  /** Each Mate's portrait address by Mate id, when it has one. */
  portraits?: ReadonlyMap<string, string | null | undefined> | undefined;
  /** The World's members, for their portraits. */
  people?: readonly Person[] | undefined;
  /** The reader, when they are a member: their lines are drawn as their own. */
  ownUserId?: string | null | undefined;
  /** The reader's name, for their lines still being sent. */
  ownName?: string | undefined;
  /** The World's time zone, for the day dividers and times; the browser's when the view has none. */
  timeZone?: string | undefined;
  /** The reader's lines on their way, newest last. */
  pending?: readonly PendingLine[] | undefined;
  onRetry?: ((id: string) => void) | undefined;
  onDiscard?: ((id: string) => void) | undefined;
  /** Reads the lines before a sequence; absent when there is no way to. */
  loadEarlier?: ((before: number) => Promise<ChannelPage>) | undefined;
  /** For tests: the moment "Today" is measured from. */
  now?: Date | undefined;
}>) {
  // Every line seen while the page is open, so a line never disappears from above the reader when the snapshot moves on.
  const [kept, setKept] = useState<readonly ChannelEntry[]>(entries);
  const [more, setMore] = useState(entries.length >= CHANNEL_PAGE);
  const [loading, setLoading] = useState<"idle" | "loading" | "failed">("idle");
  // While a hole between the kept lines and a new snapshot is being filled, the new lines wait, so none is skipped.
  const [filling, setFilling] = useState(false);
  // Each fill that finishes looks at the newest snapshot again; one arriving while a fill runs doesn't start another.
  const [fills, setFills] = useState(0);
  const keptRef = useRef(kept);
  keptRef.current = kept;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const fillRunning = useRef(false);
  const mounted = useRef(true);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  useEffect(() => {
    // The fill under way takes this snapshot in when it finishes.
    if (fillRunning.current) return;
    const gap = gapBefore(keptRef.current, entries, CHANNEL_PAGE);
    if (gap === null) {
      setKept((previous) => mergeLines(previous, entries));
      setFilling(false);
      return;
    }
    // Starting again from the new lines, with Show earlier above them, is better than a silent hole.
    const startOver = (lines: readonly ChannelEntry[]) => { setKept(lines); setMore(true); };
    if (loadEarlier === undefined) { startOver(entries); return; }
    fillRunning.current = true;
    setFilling(true);
    void (async () => {
      let found: readonly ChannelEntry[] = entries;
      let before = gap;
      try {
        for (let read = 0; read < FILL_PAGES; read += 1) {
          const page = await loadEarlier(before);
          if (!mounted.current) return;
          found = mergeLines(page.entries, found);
          const first = page.entries[0]?.sequence;
          if (!page.more || first === undefined || reachesKept(page.entries, keptRef.current)) {
            setKept((previous) => mergeLines(previous, found));
            return;
          }
          before = first;
        }
        startOver(found);
      } catch {
        if (mounted.current) startOver(entriesRef.current);
      } finally {
        fillRunning.current = false;
        if (mounted.current) {
          setFilling(false);
          setFills((count) => count + 1);
        }
      }
    })();
  }, [entries, loadEarlier, fills]);
  // From the first frame a hole is seen, not only once the filling starts, so the hole is never drawn. The reader's own
  // lines are drawn meanwhile, so a line they just sent never leaves the page while the lines before it are read.
  const holding = filling || gapBefore(kept, entries, CHANNEL_PAGE) !== null;
  const lines = useMemo(() => (holding ? mergeLines(kept, ownLines(entries, ownUserId)) : mergeLines(kept, entries)),
    [holding, kept, entries, ownUserId]);
  // Everything below is worked out from the shown lines, as if the hidden ones weren't there; only the paging reads
  // from the oldest line loaded, shown or not.
  const shown = useMemo(() => shownLines(lines, deviceActivity), [lines, deviceActivity]);
  const waiting = pending ?? [];
  const all = useMemo(
    () => [...shown, ...waiting.map((line) => pendingEntry(line, ownUserId, ownName ?? "You"))],
    [shown, waiting, ownUserId, ownName],
  );
  const pendingById = new Map(waiting.map((line) => [line.id, line]));
  const rows = channelRows(all, { timeZone, ownUserId, now });
  const faces = new Map((people ?? []).map((person) => [person.userId, person.portraitUrl]));

  const paneRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  // Only stored lines count as new; the reader's lines on their way only move the pane when they are sent.
  const idKey = shown.map((line) => line.id).join(" ");
  const ids = useMemo(() => (idKey === "" ? [] : idKey.split(" ")), [idKey]);
  const { unseen, toNewest, markSent } = useChannelScroll(paneRef, ids, waiting.map((line) => `${line.id}:${line.state}`).join(" "),
    deviceActivity ? "all" : "talk");
  // The reader's own new line always scrolls into view.
  const sendingCount = waiting.filter((line) => line.state === "sending").length;
  const lastSending = useRef(sendingCount);
  if (sendingCount > lastSending.current) markSent();
  lastSending.current = sendingCount;

  // New lines from others are read out once, briefly. The list itself isn't live, so a page of earlier lines,
  // or the reader's own line turning from sending to sent, isn't read out at all.
  const [announcement, setAnnouncement] = useState("");
  const heard = useRef<string | null>(shown.at(-1)?.id ?? null);
  const heardWith = useRef(deviceActivity);
  useEffect(() => {
    const previous = heard.current;
    heard.current = shown.at(-1)?.id ?? null;
    // Switching Device activity shows or hides lines that were already there: nothing to read out.
    if (heardWith.current !== deviceActivity) {
      heardWith.current = deviceActivity;
      return;
    }
    if (previous === null || heard.current === previous) return;
    const from = shown.findIndex((line) => line.id === previous);
    if (from === -1) return;
    const fresh = shown.slice(from + 1).filter((line) => !(line.kind === "member" && ownUserId != null && line.senderUserId === ownUserId));
    if (fresh.length > 0) setAnnouncement(announceLines(fresh));
  }, [shown, ownUserId, deviceActivity]);

  // Pages are read before the oldest line loaded, shown or not, so reading goes on past hidden lines.
  const oldest = lines[0];
  const canLoad = loadEarlier !== undefined && more && oldest?.sequence !== undefined && loading !== "loading";
  const earlier = useCallback(() => {
    const read = loadEarlier;
    if (!canLoad || read === undefined || oldest?.sequence === undefined) return;
    setLoading("loading");
    let before = oldest.sequence;
    void (async () => {
      let found: readonly ChannelEntry[] = [];
      let further = true;
      try {
        // A page that brings no shown line is followed by the next, up to FILL_PAGES in a row (A quiet Channel,
        // Requirement 2.3). If the reader is still at the top, the next round follows, until a line shows or none are left.
        for (let pages = 0; pages < FILL_PAGES; pages += 1) {
          const page = await read(before);
          found = mergeLines(page.entries, found);
          further = page.more && page.entries.length > 0;
          const first = page.entries[0]?.sequence;
          if (!further || first === undefined || page.entries.some((line) => isShown(line, deviceActivity))) break;
          before = first;
        }
      } catch {
        if (!mounted.current) return;
        setKept((previous) => mergeLines(found, previous));
        setLoading("failed");
        return;
      }
      if (!mounted.current) return;
      setKept((previous) => mergeLines(found, previous));
      setMore(further);
      setLoading("idle");
    })();
  }, [canLoad, loadEarlier, oldest?.sequence, deviceActivity]);
  useLoadAtTop(paneRef, sentinelRef, canLoad && loading === "idle" ? earlier : undefined, oldest?.id ?? null);
  // When every line loaded is hidden, the pane has nothing to scroll up to, so the earlier pages are read once by
  // themselves; the empty Channel's invitation shows only when none of them has a line to show either.
  const shownStored = shown.length > 0;
  // Tried once for each setting of Device activity: switching it off can leave every loaded line hidden.
  const fillTried = useRef<boolean | null>(null);
  useEffect(() => {
    if (shownStored || fillTried.current === deviceActivity || !canLoad || loading !== "idle" || lines.length === 0) return;
    fillTried.current = deviceActivity;
    earlier();
  }, [shownStored, canLoad, loading, lines.length, earlier, deviceActivity]);
  // The empty Channel's invitation is for a Channel with nothing to show at all, not one whose talk is further back.
  const onlyHidden = all.length === 0 && lines.length > 0 && more;

  // The Action_Card open from a chip, by line, so it follows the line's latest state; focus goes back to the chip.
  const [openAction, setOpenAction] = useState<string | null>(null);
  const chipRef = useRef<HTMLButtonElement | null>(null);
  const openEntry = openAction === null ? undefined : lines.find((line) => line.id === openAction);
  const onAction = useCallback((entry: ChannelEntry, chip: HTMLButtonElement) => {
    chipRef.current = chip;
    setOpenAction(entry.id);
  }, []);
  const closeAction = useCallback(() => {
    setOpenAction(null);
    if (chipRef.current?.isConnected) chipRef.current.focus();
  }, []);

  return (
    <section aria-label="Channel" className="wt-channel">
      {header}
      <div className="wt-channel-view">
        <div className="wt-channel-pane" ref={paneRef} tabIndex={0} role="region" aria-label="Channel lines"
          aria-busy={loading === "loading" || filling ? true : undefined}>
          <div className="wt-channel-lines">
            {loadEarlier !== undefined && more && oldest?.sequence !== undefined ? (
              <div className="wt-channel-top" ref={sentinelRef}>
                <button type="button" className="btn-quiet" onClick={earlier} disabled={loading === "loading"} aria-busy={loading === "loading"}>
                  {loading === "loading" ? "Loading earlier lines…" : loading === "failed" ? "Couldn't load earlier lines. Try again" : "Show earlier"}
                </button>
              </div>
            ) : all.length > 0 && entries.length > 0 && !more ? <p className="wt-channel-top muted">The start of the Channel</p> : null}
            {onlyHidden ? (
              <p className="wt-channel-empty muted">{loading === "loading" ? "Looking further back for the conversation…" : "Only device activity in the latest lines."}</p>
            ) : all.length === 0 ? (
              <div className="wt-channel-empty">
                <p>The channel is quiet. Mates speak here when their devices sense something, when they are named, or when the Director sends them.</p>
                {composer !== undefined && (
                  <p><button type="button" className="btn-filled" onClick={() => document.getElementById("speak-text")?.focus()}>Say hello</button></p>
                )}
              </div>
            ) : (
              <ol className="channel">
                {rows.map((row) => {
                  if (row.type === "day") return <li key={`day-${row.key}`} className="channel-day"><span>{row.label}</span></li>;
                  const { line: entry, continued, own } = row;
                  const className = `channel-${entry.kind}${own ? " is-own" : ""}${continued ? " is-continued" : ""}`;
                  return (
                    <li key={entry.id} className={className} data-line={entry.id}>
                      {entry.kind === "card" ? (
                        <p><span className="card-kicker">{entry.speaker}</span> <span>{entry.text}</span> <span className="wt-when"><LineTime at={entry.at} timeZone={timeZone} /></span></p>
                      ) : entry.kind === "director" ? (
                        <p><span className="channel-meta">Director · <LineTime at={entry.at} timeZone={timeZone} /></span> {entry.text}</p>
                      ) : own ? (
                        <OwnLine entry={entry} continued={continued} face={entry.senderUserId == null ? null : faces.get(entry.senderUserId)} pending={pendingById.get(entry.id)} timeZone={timeZone} onRetry={onRetry} onDiscard={onDiscard} />
                      ) : (
                        <SpeakerLine entry={entry} continued={continued} timeZone={timeZone} decide={decide} onAction={onAction}
                          face={entry.kind === "mate" ? (entry.mateId === null ? null : portraits?.get(entry.mateId))
                            : entry.senderUserId == null ? null : faces.get(entry.senderUserId)} />
                      )}
                    </li>
                  );
                })}
              </ol>
            )}
          </div>
        </div>
        {unseen > 0 && (
          <button type="button" className="wt-new-lines" onClick={toNewest}>
            New lines <span className="wt-new-count">{unseen}</span> <span aria-hidden="true">↓</span>
          </button>
        )}
        <p className="visually-hidden" role="status">{announcement}</p>
      </div>
      {composer}
      {openEntry !== undefined && (
        <Dialog title={`What ${openEntry.speaker} did`} open onClose={closeAction}>
          <ActionCard entry={openEntry} />
        </Dialog>
      )}
    </section>
  );
}

/**
 * Follows a link within the page as its own navigation does: an address with pushState and a popstate event, as
 * opening a device does. A tab's #hash is left to the browser, whose hashchange the World's tabs follow. A press with a
 * modifier key opens it in a new tab, as any link.
 */
function followLink(href: string) {
  return (event: MouseEvent<HTMLAnchorElement>) => {
    if (href.startsWith("#") || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    window.history.pushState({}, "", href);
    window.dispatchEvent(new PopStateEvent("popstate"));
    window.scrollTo(0, 0);
  };
}

/** The World's people and Mates beside the Channel: faces, names, what body each Mate is in, and whether it is awake. */
export function CrewList({ world, portraits, ownUserId, ownEntry, deviceLink, onSelect }: Readonly<{
  world: WorldView;
  portraits?: ReadonlyMap<string, string | null | undefined> | undefined;
  /** The reader, when they are a member. */
  ownUserId?: string | null | undefined;
  /** The reader's own entry, with its controls; in place of their plain one. */
  ownEntry?: ReactNode;
  /**
   * For the Owner: the address of a Mate's device page, or undefined for a Mate with no device, which links to the
   * Mates & devices tab (A quiet Channel, Requirement 5). Absent for everyone else, whose list has no links.
   */
  deviceLink?: ((mate: WorldView["smallWorld"]["mates"][number]) => string | undefined) | undefined;
  /** When given, each Mate row is a button that calls onSelect with the Mate's id (Character continuity views). */
  onSelect?: ((mateId: string) => void) | undefined;
}>) {
  const devices = new Map(world.smallWorld.devices.map((device) => [device.id, device]));
  const people = (world.smallWorld.people ?? []).filter((person) => ownEntry === undefined || person.userId !== ownUserId);
  const hasPeople = people.length > 0 || ownEntry !== undefined;
  if (world.smallWorld.mates.length === 0 && !hasPeople) return null;
  return (
    <section className="wt-panel" aria-labelledby="crew-list-title">
      <header><h3 id="crew-list-title">The crew</h3></header>
      {hasPeople && (
        <>
          <h4 className="wt-crew-heading" id="crew-people">People</h4>
          <ul className="wt-crew-list wt-people" aria-labelledby="crew-people">
            {ownEntry}
            {people.map((person) => (
              <li key={person.userId}>
                <Avatar name={person.displayName} portraitUrl={person.portraitUrl} size="small" />
                <span><strong>{person.displayName}</strong></span>
              </li>
            ))}
          </ul>
        </>
      )}
      {world.smallWorld.mates.length > 0 && (
        <>
          {hasPeople && <h4 className="wt-crew-heading" id="crew-mates">Mates</h4>}
          <ul className="wt-crew-list" {...(hasPeople ? { "aria-labelledby": "crew-mates" } : {})}>
            {world.smallWorld.mates.map((mate) => {
              const device = mate.bodyDeviceId === null ? undefined : devices.get(mate.bodyDeviceId);
              const awake = device !== undefined && !device.paused;
              const href = onSelect !== undefined ? undefined : deviceLink === undefined ? undefined : deviceLink(mate) ?? "#crew";
              const nameNode = onSelect !== undefined
                ? <button type="button" className="wt-crew-select" onClick={() => onSelect(mate.id)}><strong>{mate.name}</strong></button>
                : href === undefined ? <strong>{mate.name}</strong>
                : <a className="wt-crew-link" href={href} onClick={followLink(href)}><strong>{mate.name}</strong></a>;
              return (
                <li key={mate.id}>
                  <Avatar name={mate.name} portraitUrl={portraits?.get(mate.id)} size="small" />
                  <span>
                    {nameNode}
                    <small>{device === undefined ? "Waiting for a device" : device.paused ? `${device.alias}, paused` : device.alias}</small>
                  </span>
                  <span className={`wt-status${awake ? " ok" : ""}`}>{awake ? "Awake" : "Asleep"}</span>
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

/** A World's name and what's there, with room for a status line under it. */
export function WorldHead({ world, children }: Readonly<{ world: WorldView; children?: ReactNode }>) {
  return (
    <header className="page-head">
      <p className="eyebrow">World</p>
      <h1>{world.smallWorld.name}</h1>
      <p className="lede-small">{world.smallWorld.description}</p>
      {children}
    </header>
  );
}

export function EarlierTurns({ world }: Readonly<{ world: WorldView }>) {
  const { timeline } = world.smallWorld;
  if (timeline.length === 0) {
    return <p className="empty-state">Nothing has happened here yet. Observations and the Mates' takes on them appear as they come in.</p>;
  }
  return (
    <ol className="timeline">
      {timeline.map((entry) => (
        <li key={entry.id}>
          <p className="timeline-meta">
            <time dateTime={entry.at}>{formatWhen(entry.at)}</time> · {entry.source}
            {!entry.genuine && <span className="timeline-typed"> · typed, not from a device</span>}
          </p>
          <p className="timeline-summary">{entry.summary}</p>
          {entry.lines.map((line) => (
            <p className="timeline-line" key={line.mateName}><strong>{line.mateName}:</strong> {line.text}</p>
          ))}
        </li>
      ))}
    </ol>
  );
}

export function MateCards({ world }: Readonly<{ world: WorldView }>) {
  const devices = new Map(world.smallWorld.devices.map((device) => [device.id, device]));
  return (
    <div className="mate-grid">
      {world.smallWorld.mates.map((mate) => (
        <article className="mate-card" key={mate.id}>
          <Avatar name={mate.name} portraitUrl={mate.portraitUrl} size="large" />
          <p className="card-kicker">
            {mate.bodyDeviceId === null ? "No device yet" : devices.get(mate.bodyDeviceId)?.alias ?? "Device"}
          </p>
          <h3>{mate.name}</h3>
          <p>{briefly(mate.identitySummary)}</p>
          <p className="muted">{mate.traits.join(" · ")}</p>
          <p className="muted">
            {mate.bodyDeviceId === null
              ? "Can talk with the others, but cannot sense or act yet."
              : "Senses and acts only through its own device; asks the others for the rest."}
          </p>
        </article>
      ))}
    </div>
  );
}

export function DeviceCards({ world }: Readonly<{ world: WorldView }>) {
  const mateNames = new Map(world.smallWorld.mates.map((mate) => [mate.id, mate.name]));
  return (
    <div className="device-list">
      {world.smallWorld.devices.map((device) => (
        <article className="device-card" key={device.id}>
          <div className="device-head">
            <div>
              <h3>{device.alias}</h3>
              <p className="card-kicker">
                {device.mateId === null ? "Shared tool" : `This is ${mateNames.get(device.mateId) ?? "a Mate"}`}
                {device.paused ? " · Paused" : ""}
              </p>
              <p className="muted">
                {[device.model, ...device.parts].map((part) => `${part.manufacturer} ${part.model}`).join(" + ")}
                {device.placement ? ` · ${device.placement}` : ""}
              </p>
              <p className="muted">{device.lastReportedAt === null ? "Has not reported yet" : `Last reported ${formatWhen(device.lastReportedAt)}`}</p>
              {device.board && <p className="muted">{boardLine(device.board)}</p>}
            </div>
            <span className="connection">{connectionLabel(device.model.connection)}</span>
          </div>
          <ul className="capability-list">
            {device.capabilities.map((capability) => (
              <li key={capability.name}>
                <span className={`cap-status cap-${capability.status}`}>{STATUS_LABELS[capability.status]}</span>
                <span className="cap-kind">{capability.kind === "sense" ? "Sense" : "Action"}</span>
                <span>{capability.summary}</span>
                <small>{capability.detail}</small>
              </li>
            ))}
          </ul>
        </article>
      ))}
    </div>
  );
}

export function WorldEpisodes({ world }: Readonly<{ world: WorldView }>) {
  return (
    <PublicEpisodes
      episodes={world.smallWorld.episodes}
      empty="No episodes yet. The first one is made from real footage once the deck camera is connected."
    />
  );
}

/** The registry's starting model for something built, before its board reports its parts. */
export const BUILT_MODEL = "something-built";

/** Where a device runs from: "Runs from Raspberry Pi Zero W Rev 1.1 · online". */
export function boardLine(board: Readonly<{ name: string | null; online: boolean; lastSeenAt: string | null }>): string {
  const name = board.name ?? "its board";
  if (board.online) return `Runs from ${name} · online`;
  return board.lastSeenAt === null ? `Runs from ${name}` : `Runs from ${name} · offline since ${formatWhen(board.lastSeenAt)}`;
}

export function proofLabel(model: Pick<DeviceModel, "provenCapabilities" | "capabilities">): string {
  if (model.provenCapabilities === 0) return "Not yet proven on a real device";
  return `${model.provenCapabilities} of ${model.capabilities.length} capabilities proven on a real device`;
}

function Registry({ world }: Readonly<{ world: WorldView }>) {
  const [finder, setFinder] = useState<Finder>(NO_FINDER);
  const models = world.registry.filter((model) => model.id !== BUILT_MODEL);
  const found = findModels(models, finder);
  const typed = finder.query.trim();
  const types = modelTypes(models);
  const verbs = verbsPresent(models);

  return (
    <>
      <header className="page-head">
        <h1>Device models</h1>
        <p className="lede-small">
          Shared knowledge of what a kind of device can do and how it connects. Your own devices, addresses, and
          credentials stay in your own Worlds and never appear here.
        </p>
        <p className="lede-small">{ADDED_AT_SETUP}</p>
      </header>
      {models.length > 0 && (
        <section className="pp-find" aria-label="Find a device model">
          <input type="search" aria-label="Search device models" placeholder="A maker, a model, or what it does" value={finder.query}
            onChange={(event) => setFinder({ ...finder, query: event.target.value })} />
          {verbs.length > 0 && (
            <div className="pp-find-verbs" role="group" aria-label="What it can do">
              <span className="pp-find-label">Can</span>
              {verbs.map((verb) => (
                <button type="button" key={verb} className="pp-chip" aria-pressed={finder.verb === verb}
                  onClick={() => setFinder(toggleVerb(finder, verb))}>{verbLabelOf(verb)}</button>
              ))}
            </div>
          )}
          <div className="pp-find-row">
            <label>
              <span className="pp-find-label">Type</span>
              <select value={finder.type ?? ""} onChange={(event) => setFinder({ ...finder, type: event.target.value || null })}>
                <option value="">Any type</option>
                {types.map((type) => <option key={type} value={type}>{typeLabelOf(type)}</option>)}
              </select>
            </label>
            <label>
              <span className="pp-find-label">Connects</span>
              <select value={finder.connection ?? ""}
                onChange={(event) => setFinder({ ...finder, connection: (event.target.value || null) as ConnectionType | null })}>
                <option value="">Any way</option>
                {(Object.keys(CONNECTION_LABELS) as ConnectionType[]).map((kind) => <option key={kind} value={kind}>{CONNECTION_LABELS[kind]}</option>)}
              </select>
            </label>
            <label className="choice">
              <input type="checkbox" checked={finder.proven} onChange={() => setFinder({ ...finder, proven: !finder.proven })} />
              <span>Proven on a real device</span>
            </label>
          </div>
          <p className="pp-count" role="status">
            {found.length} of {models.length} device models
            {isFiltered(finder) && <> <button type="button" className="link-button" onClick={() => setFinder(NO_FINDER)}>Clear</button></>}
          </p>
        </section>
      )}
      {models.length > 0 && found.length === 0 && (
        <NoModelsFound typed={typed} />
      )}
      {found.length > 0 && (
        <div className="pp-model-grid">
          {found.map((model) => <ModelCard key={model.id} model={model} />)}
        </div>
      )}
    </>
  );
}

/** How a model gets into the registry: from a device set up in a World, never typed in here. */
export const ADDED_AT_SETUP = "New devices are added to a World during its setup, and their models then show up in this list.";

/** What the registry says when the search and filters match nothing. */
export function NoModelsFound({ typed }: Readonly<{ typed: string }>) {
  return (
    <div className="surface pp-empty">
      <p>{typed === "" ? "No device models match these filters." : `No device models match “${typed}”.`}</p>
      <p className="muted">{ADDED_AT_SETUP}</p>
    </div>
  );
}

/** One device model: short by default, open to show everything. A native <details>, so the keyboard and screen readers work. */
export function ModelCard({ model }: Readonly<{ model: DeviceModel }>) {
  const type = typeLabelOf(modelType(model));
  const verbs = modelVerbs(model);
  return (
    <article className="device-card pp-model">
      <details>
        <summary>
          <span className="pp-model-top">
            <span className="card-kicker">{type}{model.origin === "proposed" && <span className="pp-by-maker">Proposed by a maker</span>}</span>
            <span className="connection">{connectionLabel(model.connection)}</span>
          </span>
          <h3>{model.manufacturer} {model.model}</h3>
          {model.category !== "" && model.category.toLowerCase() !== type.toLowerCase() && <span className="pp-category">{model.category}</span>}
          {verbs.length > 0 && <ul className="pp-verbs" aria-label="What it can do">{verbs.map((verb) => <li key={verb}>{verbLabelOf(verb)}</li>)}</ul>}
          {model.provenCapabilities > 0 && <span className="pp-proven">Proven on a real device</span>}
        </summary>
        <div className="pp-model-body">
          <p>{model.connectionDetail}</p>
          {(model.connections ?? []).length > 1 && (
            <ul className="connection-ways" aria-label={`Ways to connect a ${model.model}`}>
              {(model.connections ?? []).map((way) => <li key={way.via}>{way.summary}</li>)}
            </ul>
          )}
          <ul className="capability-list">
            {model.capabilities.map((capability) => (
              <li key={capability.name}>
                <span className="cap-kind">{capability.kind === "sense" ? "Sense" : "Action"}</span>
                <span>{capability.summary}</span>
                <small><code>{capability.name}</code></small>
              </li>
            ))}
          </ul>
          {model.notes && <p>{model.notes}</p>}
          <p className={`proof ${model.provenCapabilities > 0 ? "proof-yes" : "proof-no"}`}>{proofLabel(model)}</p>
        </div>
      </details>
    </article>
  );
}

/** The start of a long text for a card or a list: whole words, up to about two lines, then an ellipsis. */
export function briefly(text: string, max = 220): string {
  const trimmed = text.trim();
  if (trimmed.length <= max) return trimmed;
  const cut = trimmed.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(" ") > max / 2 ? cut.lastIndexOf(" ") : max).replace(/[\s,;:.]+$/u, "")}…`;
}
