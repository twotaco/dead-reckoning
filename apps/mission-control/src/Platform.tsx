import { OLD_READING_MINUTES } from "@dead-reckoning/domain/reading-age";
import { useEffect, useState, type MouseEvent, type ReactNode } from "react";

import { PublicEpisodes, type PublicEpisode } from "./Episodes.js";
import { SocialCallback } from "./SocialAccounts.js";
import { Home } from "./Home.js";
import { useKiroween } from "./kiroween.js";
import { Avatar } from "./ui/Avatar.js";
import { BrandMark } from "./ui/BrandMark.js";
import { findModels, isFiltered, modelType, modelTypes, modelVerbs, NO_FINDER, toggleVerb, typeLabelOf, verbLabelOf, verbsPresent, type Finder } from "./registry-find.js";
import { MyWorlds, SignIn, WorldPage } from "./MakerPages.js";
import { signOut, useSession, type SessionState } from "./session.js";
import { skinStyle, useBackdrop, useSkinFonts, useStill, type WorldTheme } from "./skin.js";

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
      /** Where a camera that turns may look; null or absent for any other device, and for the public. */
      steering?: SteeringView | null;
    }>[];
    /** The World's Channel, oldest first. */
    channel: readonly ChannelEntry[];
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
  const navClass = `platform-nav pl-nav${route === "/" ? " pl-nav-over" : ""}`;
  return (
    <>
      <nav className={navClass} aria-label="Animates">
        <a className="brand" href="/" onClick={navigate("/")}><BrandMark />animates<span>.world</span></a>
        <div className="nav-links">
          <NavLink route={route} to="/world" onClick={navigate}>Dead Reckoning</NavLink>
          <NavLink route={route} to="/registry" onClick={navigate}>Registry</NavLink>
          {session.kind === "signed_in" && <NavLink route={route} to="/my-worlds" onClick={navigate}>My worlds</NavLink>}
          {session.kind === "signed_out" && <NavLink route={route} to="/sign-in" onClick={navigate}>Sign in</NavLink>}
          {session.kind === "signed_in" && (
            <button type="button" className="link-button nav-button" onClick={() => { void signOut(); }}>Sign out</button>
          )}
          {!onWorldPage && <KiroweenSwitch />}
        </div>
      </nav>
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
  /** The picture it showed, when it showed one. */
  pictureUrl?: string | null;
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
}>;

/** Steer gateway cameras: a camera's saved views, the owner's ranges, where it points and whether it moves on its own. */
export type SteeringView = Readonly<{
  views: readonly Readonly<{
    id: string; name: string; pan: number; tilt: number; source: "still" | "camera_preset"; presetName: string | null; stillUrl: string | null;
  }>[];
  ranges: readonly Readonly<{ capability: string; setting: string; smallest: number; largest: number }>[];
  position: Readonly<{ pan: number; tilt: number }> | null;
  lastOwnMoveAt: string | null;
  movesOnItsOwn: boolean;
  recentStills: readonly Readonly<{ observationId: string; at: string; pan: number; tilt: number; url: string }>[];
}>;

/** The picture a Mate showed: loaded with the member's session where it isn't public. */
export function ChannelPicture({ url, speaker }: Readonly<{ url: string; speaker: string }>) {
  const src = useStill(url);
  if (src === null) return <p className="muted">Showed the channel a picture.</p>;
  return (
    <a href={src} target="_blank" rel="noreferrer" className="channel-picture">
      <img src={src} alt={`What ${speaker} saw`} loading="lazy" width={512} height={384} />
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

const WAKE_LABELS: Readonly<Record<ChannelEntry["wake"], string>> = {
  trigger: "its device sensed something",
  mention: "was named",
  member: "a member spoke",
  heartbeat: "the Director's check-in",
  director: "the Director's pick",
  none: "",
};

/**
 * The World's shared conversation: device cards with source and time, and each speaker's words attributed to them.
 * Newest first, under the box to speak in, so what just happened is what you see.
 */
export function Channel({ entries, speak, decide, portraits }: Readonly<{
  entries: readonly ChannelEntry[];
  speak?: ReactNode;
  decide?: DecideAction | undefined;
  /** Each Mate's portrait address by Mate id, when it has one. */
  portraits?: ReadonlyMap<string, string | null | undefined> | undefined;
}>) {
  return (
    <>
      {speak}
      {entries.length === 0 ? (
        <div className="empty-state">
          <p>The channel is quiet. Mates speak here when their devices sense something, when they are named, or when the Director sends them.</p>
          {speak !== undefined && (
            <p><button type="button" className="btn-filled" onClick={() => document.getElementById("speak-text")?.focus()}>Say hello</button></p>
          )}
        </div>
      ) : (
        <ol className="channel">
          {[...entries].reverse().map((entry) => (
            <li key={entry.id} className={`channel-${entry.kind}`}>
              {entry.kind === "card" ? (
                <p><span className="card-kicker">{entry.speaker}</span> <span>{entry.text}</span> <time className="wt-when" dateTime={entry.at}>{formatWhen(entry.at)}</time></p>
              ) : entry.kind === "director" ? (
                <p><span className="channel-meta">Director · <time dateTime={entry.at}>{formatWhen(entry.at)}</time></span> {entry.text}</p>
              ) : entry.kind === "member" ? (
                <>
                  <p className="channel-meta">
                    <strong>{entry.speaker}</strong>
                    {entry.addressedTo.length > 0 ? ` to ${entry.addressedTo.join(", ")}` : ""}
                    {" · "}<time dateTime={entry.at}>{formatWhen(entry.at)}</time>
                  </p>
                  <p className="channel-text">{entry.text}</p>
                </>
              ) : (
                <div className="wt-msg">
                  <Avatar name={entry.speaker} portraitUrl={entry.mateId === null ? null : portraits?.get(entry.mateId)} />
                  <div className="wt-bubble">
                    <p className="channel-meta">
                      <strong>{entry.speaker}</strong>
                      {entry.addressedTo.length > 0 ? ` to ${entry.addressedTo.join(", ")}` : ""}
                      <span className="wt-when">
                        {WAKE_LABELS[entry.wake] ? `${WAKE_LABELS[entry.wake]} · ` : ""}<time dateTime={entry.at}>{formatWhen(entry.at)}</time>
                      </span>
                    </p>
                    <p className="channel-text">{entry.text}</p>
                    {entry.pictureUrl ? (
                      <figure className="wt-figure">
                        <ChannelPicture url={entry.pictureUrl} speaker={entry.speaker} />
                        <figcaption className="wt-caption">What {entry.speaker} saw, {formatWhen(entry.at)}</figcaption>
                      </figure>
                    ) : entry.showedPicture && <p className="muted">Showed the channel a picture.</p>}
                    {entry.proposal && <ProposalBox proposal={entry.proposal} speaker={entry.speaker} decide={decide} />}
                  </div>
                </div>
              )}
            </li>
          ))}
        </ol>
      )}
    </>
  );
}

/** The World's Mates beside the Channel: face, what body they are in, and whether it is awake. */
export function CrewList({ world, portraits }: Readonly<{
  world: WorldView;
  portraits?: ReadonlyMap<string, string | null | undefined> | undefined;
}>) {
  const devices = new Map(world.smallWorld.devices.map((device) => [device.id, device]));
  if (world.smallWorld.mates.length === 0) return null;
  return (
    <section className="wt-panel" aria-labelledby="crew-list-title">
      <header><h3 id="crew-list-title">The crew</h3></header>
      <ul className="wt-crew-list">
        {world.smallWorld.mates.map((mate) => {
          const device = mate.bodyDeviceId === null ? undefined : devices.get(mate.bodyDeviceId);
          const awake = device !== undefined && !device.paused;
          return (
            <li key={mate.id}>
              <Avatar name={mate.name} portraitUrl={portraits?.get(mate.id)} size="small" />
              <span>
                <strong>{mate.name}</strong>
                <small>{device === undefined ? "Waiting for a device" : device.paused ? `${device.alias}, paused` : device.alias}</small>
              </span>
              <span className={`wt-status${awake ? " ok" : ""}`}>{awake ? "Awake" : "Asleep"}</span>
            </li>
          );
        })}
      </ul>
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
          <p>{mate.identitySummary}</p>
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

