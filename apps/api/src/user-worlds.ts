import { createHash, randomBytes, randomUUID } from "node:crypto";
import {
  DeviceActionError, MAX_CLIENT_LINE_ID, MovementCapabilityError, PeopleError, ReturnPolicyError, VoiceError, WorldSetupError, displayNameOf,
  type MemberStillStanding, type VoiceSettings,
} from "@dead-reckoning/postgres";
import { parseOwnerReturnRequest, returnPolicyFor, returnPolicyView, ReturnPolicyInputError, type ReturnPolicyView } from "./return-policy.js";
import type {
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorldSetupRepository,
  WorldMode,
  OperatingHours,
} from "@dead-reckoning/postgres";

import {
  isRetired, MATE_BRIEF_MAX, MateDraftError, SCENARIO_BRIEF_MAX, SCENARIO_MAX, type MateDraft, type MateDrafter, type ScenarioDrafter,
  matePortraitPrompt, MAX_MEMBER_PORTRAIT_DESCRIPTION, memberPortraitPrompt, mentionedMates, parseWorldTheme, PortraitError, seal, signState, validateWorldTheme, verifyState, WorldThemeError,
  type PortraitPainter, type WorldTheme, type WorldThemeDesign,
} from "@dead-reckoning/application";
import { draftPost, fitsLimit, PLATFORMS, PLATFORM_NAMES, PostError, type PlatformName } from "@dead-reckoning/episodes";
import type { ChannelMessageRecord, PostMode } from "@dead-reckoning/postgres";

import {
  CHANNEL_PAGE, channelEntry, deviceActionView, deviceConnected, entryMedia, GATEWAY_ONLINE_MS, projectWorld, proposalView, viewPicture,
  type ChannelPageView, type ClipMedia, type MateContinuityView, type ProposalView, type WorldView,
} from "./animates-world.js";
import { installCommand, MAX_STILL_BYTES, newPairingCode } from "./controllers.js";
import {
  movementCapabilityView,
  movementPolicyFor,
  MovementCapabilityInputError,
  parseOwnerMovementRequest,
  resolveOwnerMovementRequest,
  type MovementCapabilityView,
} from "./movement-capability.js";
import { gatewayInstallCommand } from "./gateways.js";
import { postMemberMessage } from "./channel-work.js";
import { loopFor } from "./movement-loop-view.js";
import { projectEpisode, type EpisodeLauncher, type EpisodeMedia, type EpisodeView } from "./episodes.js";
import { charsLeft, projectPost, type SocialPlatformView } from "./social-posts.js";
import type { SocialServices } from "./social-services.js";
import {
  isImageId, memberImagePath, memberStillPath, stillKey, themeView, type SkinImage, type SkinImageStore, type ThemeView,
} from "./skin-images.js";

export type OrganizationRole = "administrator" | "operator" | "observer";

export type MemberWorld = Readonly<{
  userId: string;
  organizationId: string;
  environmentId: string;
  slug: string;
  name: string;
  description: string | null;
  experience: string | null;
  role: OrganizationRole;
  personal: boolean;
  /** The World's painted picture for this member, or null when its skin has none. */
  backdropUrl?: string | null;
}>;

export interface SessionVerifier {
  /** Verifies a Supabase access token and returns its subject (the auth user id). */
  verify(accessToken: string): Promise<Readonly<{ subject: string }>>;
}

/** One of a World's Gateways as its owner sees it. Never a token, a hash or a pairing code. */
export type GatewayView = Readonly<{
  id: string;
  name: string;
  computer: string | null;
  online: boolean;
  lastSeenAt: string | null;
  /** Protocols, with versions, its program says it speaks. */
  speaks: readonly Readonly<{ protocol: string; version: number }>[];
  devices: readonly Readonly<{ id: string; name: string }>[];
}>;

export interface WorldDirectory {
  listWorlds(subject: string): Promise<readonly MemberWorld[]>;
  createWorld(subject: string, name: string, description: string, slug?: string | null): Promise<Readonly<{ environmentId: string }>>;
}

type QueryExecutor = {
  query<Row extends object>(sql: string, values: readonly unknown[]): Promise<{ rows: Row[] }>;
};

type MemberWorldRow = {
  user_id: string;
  organization_id: string;
  environment_id: string;
  slug: string;
  name: string;
  description: string | null;
  experience: string | null;
  organization_role: OrganizationRole;
  personal: boolean | null;
};

/** Calls the narrow definer functions that resolve a verified subject's worlds. */
export class PgWorldDirectory implements WorldDirectory {
  constructor(private readonly database: QueryExecutor) {}

  async listWorlds(subject: string): Promise<readonly MemberWorld[]> {
    const result = await this.database.query<MemberWorldRow>(
      `SELECT user_id, organization_id, environment_id, slug, name, description, experience, organization_role, personal
       FROM app.list_user_worlds($1)`,
      [subject],
    );
    return result.rows.map((row) => ({
      userId: row.user_id,
      organizationId: row.organization_id,
      environmentId: row.environment_id,
      slug: row.slug,
      name: row.name,
      description: row.description,
      experience: row.experience,
      role: row.organization_role,
      personal: row.personal === true,
    }));
  }

  async createWorld(subject: string, name: string, description: string, slug: string | null = null): Promise<Readonly<{ environmentId: string }>> {
    const result = await makerQuery(() => this.database.query<{ environment_id: string }>(
      "SELECT environment_id FROM app.create_owned_world($1, $2, $3, $4)",
      [subject, name, description, slug],
    ));
    const environmentId = result.rows[0]?.environment_id;
    if (environmentId === undefined) throw new Error("World creation returned no world");
    return { environmentId };
  }
}

export type UserWorldsErrorCode = "unauthenticated" | "not_found" | "forbidden" | "invalid_input";

const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** The longest capability name the switch route accepts; the registry's names are far shorter. */
const MAX_CAPABILITY_NAME = 100;

/**
 * Pass on readings that changed: an owner's trigger setting, checked for shape only: an object with no keys but
 * `enabled` (true or false), `below` and `above` (numbers) and `values` (a list of text). `{}` puts it back.
 */
function triggerSettingOf(input: unknown): Readonly<Record<string, unknown>> {
  const refuse = (message: string): never => { throw new UserWorldsError("invalid_input", message); };
  if (input === undefined || input === null) return {};
  if (typeof input !== "object" || Array.isArray(input)) return refuse("A trigger setting is on or off, limits, or values to watch for.");
  const setting = input as Record<string, unknown>;
  for (const key of Object.keys(setting)) {
    if (!["enabled", "below", "above", "values"].includes(key)) refuse(`A trigger setting has no ${key.slice(0, 40)}.`);
  }
  if (setting.enabled !== undefined && typeof setting.enabled !== "boolean") refuse("A trigger is turned on or off.");
  for (const key of ["below", "above"] as const) {
    if (setting[key] !== undefined && (typeof setting[key] !== "number" || !Number.isFinite(setting[key]))) refuse("A limit must be a number.");
  }
  if (setting.values !== undefined && (!Array.isArray(setting.values) || setting.values.length > 50
    || !setting.values.every((value) => typeof value === "string" && value.length <= 100))) {
    refuse("The values to watch for are a list of words.");
  }
  return setting;
}

export class UserWorldsError extends Error {
  constructor(readonly code: UserWorldsErrorCode, message: string) {
    super(message);
    this.name = "UserWorldsError";
  }
}

/**
 * The browser's id for a line the reader sent (kept as `request.clientId` when it was posted), so the page knows its
 * own line once stored; null when it gave none. Nothing on anyone else's line, or on a line that isn't a member's.
 */
export function ownClientId(message: ChannelMessageRecord | undefined, userId: string): Readonly<{ clientId?: string | null }> {
  if (message === undefined || message.senderKind !== "member" || message.senderUserId !== userId) return {};
  const clientId = message.request?.["clientId"];
  return { clientId: typeof clientId === "string" ? clientId : null };
}

export type MemberWorldView = WorldView & Readonly<{
  world: Readonly<{
    id: string;
    role: OrganizationRole;
    canEdit: boolean;
    /** Members who may operate the World can speak in its Channel. */
    canSpeak: boolean;
    /** Owners and operators approve or decline Mates' proposed actions. */
    canApprove: boolean;
    themePrompt: string | null;
    scenario: string;
    heartbeatMinutes: number | null;
    moveBudget: number;
    /** Input plus output tokens a day before the owner is warned; null when none is set. */
    spendAlarm: number | null;
    /** Shown for the rest of the local day, only to members who may edit the setup, when today's tokens pass the alarm; the Spend_Alarm stops nothing. */
    spendWarning: Readonly<{ tokens: number; alarm: number }> | null;
    mode: WorldMode;
    hours: OperatingHours;
    /** The World's own time zone (IANA); its operating hours are in it. */
    timeZone: string;
    /** The time from which visitors see the Channel, or null while it is private (Choose when the Channel is public). */
    channelPublicFrom: string | null;
    /** When the World was created: where the owner's "Show lines from" starts. */
    createdAt: string;
  }>;
  /**
   * The signed-in member in this World: their lines are the ones with this `senderUserId`. `displayName` is null
   * until they choose what the Mates call them, and they speak only after that.
   */
  me: Readonly<{ userId: string; displayName: string | null; portraitUrl: string | null }>;
}>;

/** What a member is told when they try to speak before choosing a name. */
export const NAME_FIRST = "Choose what the Mates call you first.";

/** Turns a maker's description into a validated skin and a prompt for its picture. */
export type ThemeDesigner = (request: Readonly<{
  prompt: string;
  worldName: string;
  worldDescription: string;
}>) => Promise<WorldThemeDesign>;

/** The skin designer: the AI that designs, the one that paints, and where pictures are kept. */
export type SkinStudio = Readonly<{
  design: ThemeDesigner;
  paint: (imagePrompt: string) => Promise<Uint8Array>;
  /** Re-picks the colors by looking at the painted picture. */
  matchPalette?: (theme: WorldTheme, jpeg: Uint8Array) => Promise<WorldTheme>;
  images: SkinImageStore;
  /** Paints Mate portraits; absent when the server has no portrait painter set up. */
  portraits?: Readonly<{
    painter: PortraitPainter;
    /** Pictures that show the style to match, not subjects to copy. */
    styleReferences: () => Promise<readonly Uint8Array[]>;
  }>;
}>;

export type PortraitDraft = Readonly<{ imageId: string; url: string }> | Readonly<{ notice: string }>;

export type SkinDesignResult = Readonly<{ theme: ThemeView; notice?: string }>;

const THEME_DESIGNS_PER_HOUR = 20;

/** A device's Cards in the Channel, newest first. */
export type DeviceActivityView = Readonly<{ entries: readonly Readonly<{ id: string; at: string; text: string }>[] }>;

/** The device's latest detections with a clip, newest first. */
export type DeviceClipsView = Readonly<{ clips: readonly DeviceClipView[] }>;

/** A detection with its clip, for the device page: its still, when it has one, with the clip below it. */
export type DeviceClipView = Readonly<{
  id: string;
  observationId: string;
  at: string;
  summary: string;
  pictureUrl: string | null;
  /** The members' route that gives a short-lived link to play it. */
  clipUrl: string;
  /** Seconds from the detection to the clip's first frame, when recorded. */
  startsAfterSeconds: number | null;
}>;

/** How many of a device's clips its page lists. */
export const DEVICE_CLIPS = 10;

/**
 * Which of the lines' media are clips, and the clip of each detection a Mate's line cites, so the line plays it once it
 * has arrived (Camera detections with clips, Requirement 5.5); nothing to look up for lines that carry or cite nothing.
 */
async function clipsOf(repositories: TenantRepositories, environmentId: string, lines: readonly ChannelMessageRecord[]): Promise<Readonly<{
  ids: ReadonlySet<string>; ofDetection: NonNullable<ClipMedia["ofDetection"]>;
}>> {
  const mediaIds = lines.flatMap((line) => line.mediaIds);
  const cited = lines.filter((line) => line.senderKind === "mate").flatMap((line) => line.observationIds);
  return {
    ids: mediaIds.length === 0 ? new Set() : await repositories.channel.clipIds(environmentId, mediaIds),
    ofDetection: cited.length === 0 ? new Map() : await repositories.channel.detectionClips(environmentId, cited),
  };
}

/** The members' route that gives a short-lived link to play a clip. */
export function memberClipPath(environmentId: string): (mediaId: string) => string {
  return (mediaId) => `/api/worlds/${environmentId}/clips/${mediaId}`;
}

/** How many of a device's Cards its page lists. */
export const DEVICE_ACTIVITY = 20;

/**
 * Signed-in makers: their worlds, creating one, and owner setup. Identity comes
 * from a verified Supabase token; every read and write then runs under RLS as
 * that user, so the database is the final word on what they may touch.
 */
export class UserWorldsService {
  constructor(
    private readonly verifier: SessionVerifier,
    private readonly directory: WorldDirectory,
    private readonly runner: TenantTransactionRunner,
    private readonly episodes: Readonly<{ media?: EpisodeMedia; launcher?: EpisodeLauncher }> = {},
    private readonly skins?: SkinStudio,
    private readonly social?: Readonly<{ services: SocialServices; publicOrigin?: string }>,
    /** Drafts a Mate or the World's Scenario from a brief; absent when the server has no model for it. */
    private readonly mateDrafter?: MateDrafter & ScenarioDrafter,
  ) {}

  readonly #designsByUser = new Map<string, number[]>();

  async listWorlds(accessToken: string | undefined): Promise<readonly MemberWorld[]> {
    const worlds = await this.directory.listWorlds(await this.#subject(accessToken));
    return Promise.all(worlds.map(async (world) => ({ ...world, backdropUrl: await this.#backdropOf(world) })));
  }

  /** A World's painted picture, read in the member's own context; a World whose theme can't be read shows none. */
  async #backdropOf(world: MemberWorld): Promise<string | null> {
    try {
      const stored = await this.runner.run(contextFor(world, "tenant_read"), (repositories) =>
        repositories.world.readTheme(world.environmentId));
      const imageId = parseWorldTheme(stored)?.backdrop?.imageId ?? null;
      return imageId === null ? null : memberImagePath(world.environmentId)(imageId);
    } catch {
      return null;
    }
  }

  async createWorld(
    accessToken: string | undefined,
    input: Readonly<{ name?: unknown; description?: unknown; timeZone?: unknown; slug?: unknown }>,
  ): Promise<MemberWorld> {
    const subject = await this.#subject(accessToken);
    const name = typeof input.name === "string" ? input.name : "";
    const description = typeof input.description === "string" ? input.description : "";
    const slug = typeof input.slug === "string" && input.slug.trim() !== "" ? input.slug.trim() : null;
    const { environmentId } = await this.directory.createWorld(subject, name, description, slug);
    const world = (await this.directory.listWorlds(subject)).find((item) => item.environmentId === environmentId);
    if (world === undefined) throw new Error("The new world is not visible to its owner");
    // The browser's time zone sets when the world's day starts and ends.
    if (typeof input.timeZone === "string" && input.timeZone.length > 0) {
      await this.runner.run(contextFor(world, "tenant_admin"), (repositories) =>
        repositories.worldSetup.updateWorld(environmentId, { name: world.name, description, timeZone: String(input.timeZone) }))
        .catch(() => undefined);
    }
    return world;
  }

  async getWorld(accessToken: string | undefined, environmentId: string): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    const { snapshot, actions, proposals, me, clipMedia } = await this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => {
      const snapshot = await repositories.world.loadWorkspace(environmentId);
      return {
        snapshot,
        actions: await repositories.deviceActions.latest(environmentId),
        proposals: await repositories.deviceActions.proposals(environmentId),
        me: await repositories.people.own(environmentId),
        // Camera detections with clips: which of the lines' media are clips, so members can play them.
        clipMedia: await clipsOf(repositories, environmentId, snapshot?.channel ?? []),
      };
    });
    if (snapshot === null) throw new UserWorldsError("not_found", "World not found.");
    // The warning is for members who may edit the setup, and shown on every load for the rest of the local day.
    const spendWarning = membership.role === "administrator" && typeof snapshot.environment.spendAlarm === "number"
      ? await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) => repositories.worldSetup.spendWarning(environmentId))
      : null;
    const world = projectWorld(snapshot, memberImagePath(environmentId), new Date(), memberStillPath(environmentId));
    const lastActions = new Map(actions.map((action) => [action.providerId, deviceActionView(action)]));
    const triggersOf = new Map(snapshot.devices.map((device) => [device.providerId, device.triggers ?? []]));
    const steeringOf = new Map(world.smallWorld.devices.map((device) => [device.id, device.steering ?? null]));
    const byMessage = proposalsByMessage(proposals, environmentId, steeringOf);
    const messages = new Map(snapshot.channel.map((message) => [message.id, message]));
    const clips: ClipMedia = { ...clipMedia, path: memberClipPath(environmentId) };
    return {
      ...world,
      smallWorld: {
        ...world.smallWorld,
        channel: world.smallWorld.channel.map((entry) => {
          const message = messages.get(entry.id);
          return {
            ...entry,
            ...(message === undefined ? {} : entryMedia(message.mediaIds, memberStillPath(environmentId), clips, message.senderKind === "mate" ? message : undefined)),
            proposal: byMessage.get(entry.id) ?? null,
            ...ownClientId(message, membership.userId),
          };
        }),
        // Pass on readings that changed: what makes each device tell the World is for its members only.
        devices: world.smallWorld.devices.map((device) => ({
          ...device, lastAction: lastActions.get(device.id) ?? null, triggers: triggersOf.get(device.id) ?? [],
        })),
      },
      world: {
        id: environmentId,
        role: membership.role,
        canEdit: membership.role === "administrator",
        canSpeak: membership.role !== "observer",
        canApprove: membership.role !== "observer",
        themePrompt: snapshot.environment.themePrompt,
        scenario: snapshot.environment.scenario,
        heartbeatMinutes: snapshot.environment.heartbeatMinutes,
        moveBudget: snapshot.environment.moveBudget,
        spendAlarm: snapshot.environment.spendAlarm,
        spendWarning,
        mode: snapshot.environment.mode,
        hours: snapshot.environment.hours,
        timeZone: snapshot.environment.timeZone,
        channelPublicFrom: snapshot.environment.channelPublicFrom,
        createdAt: snapshot.environment.createdAt,
      },
      me: {
        userId: membership.userId,
        displayName: me?.displayName ?? null,
        portraitUrl: me?.portraitImageId == null ? null : memberImagePath(environmentId)(me.portraitImageId),
      },
    };
  }

  /** Up to 60 Channel lines before a sequence, oldest first, with their proposals, for any member of the World. */
  async channelBefore(accessToken: string | undefined, environmentId: string, before: number): Promise<ChannelPageView> {
    const membership = await this.#membership(accessToken, environmentId);
    return this.#channelPage(membership, environmentId, (channel) => channel.channelBefore(environmentId, before, CHANNEL_PAGE));
  }

  /**
   * Up to 60 Channel lines after a sequence, oldest first, with their proposals, for any member of the World: how the
   * Channel shows the Mates' replies as they come, without loading the whole World again (A quick Channel, Requirement 5).
   */
  async channelAfter(accessToken: string | undefined, environmentId: string, after: number): Promise<ChannelPageView> {
    const membership = await this.#membership(accessToken, environmentId);
    return this.#channelPage(membership, environmentId, (channel) => channel.channelAfter(environmentId, after, CHANNEL_PAGE));
  }

  async #channelPage(
    membership: MemberWorld, environmentId: string,
    read: (channel: TenantRepositories["channel"]) => Promise<Readonly<{ lines: readonly ChannelMessageRecord[]; more: boolean }>>,
  ): Promise<ChannelPageView> {
    const { page, mates, proposals, views, clipMedia } = await this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => {
      const page = await read(repositories.channel);
      return {
        page,
        mates: await repositories.channel.crew(environmentId),
        // Only the proposals made on this page's lines, and each camera's Saved_Views so a look shows where it points.
        proposals: page.lines.length === 0 ? [] : await repositories.deviceActions.proposals(environmentId, page.lines.map((line) => line.id)),
        views: await repositories.deviceActions.savedViews(environmentId),
        clipMedia: await clipsOf(repositories, environmentId, page.lines),
      };
    });
    const mateNames = new Map(mates.map((mate) => [mate.id, mate.name]));
    const stillPath = memberStillPath(environmentId);
    const viewsOf = new Map<string, { views: { name: string; stillUrl: string | null }[] }>();
    for (const view of views) {
      const device = viewsOf.get(view.providerId) ?? { views: [] };
      device.views.push({ name: view.name, stillUrl: view.stillMediaId === null ? null : stillPath(view.stillMediaId) });
      viewsOf.set(view.providerId, device);
    }
    const byMessage = proposalsByMessage(proposals, environmentId, viewsOf);
    const clips: ClipMedia = { ...clipMedia, path: memberClipPath(environmentId) };
    return {
      entries: page.lines.map((message) => ({
        ...channelEntry(message, mateNames, stillPath, clips),
        proposal: byMessage.get(message.id) ?? null,
        ...ownClientId(message, membership.userId),
      })),
      more: page.more,
    };
  }

  /** A device's Cards from the Channel, newest first, the latest 20, for any member of the World. */
  async deviceActivity(accessToken: string | undefined, environmentId: string, deviceId: string): Promise<DeviceActivityView> {
    const membership = await this.#membership(accessToken, environmentId);
    const cards = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.channel.deviceCards(environmentId, deviceId, DEVICE_ACTIVITY));
    if (cards === null) throw new UserWorldsError("not_found", "Device not found.");
    return { entries: cards.map((card) => ({ id: card.id, at: card.createdAt, text: card.body })) };
  }

  /**
   * A device's latest detections that carry a clip, newest first, each with its still, for any member of the World
   * (Camera detections with clips, Requirement 4.3). Its own route, so a clip that can't be read leaves its Cards be.
   */
  async deviceClips(accessToken: string | undefined, environmentId: string, deviceId: string): Promise<DeviceClipsView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (!DEVICE_ID.test(deviceId)) throw new UserWorldsError("not_found", "Device not found.");
    const clips = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.channel.deviceClips(environmentId, deviceId, DEVICE_CLIPS));
    const stillPath = memberStillPath(environmentId);
    const clipPath = memberClipPath(environmentId);
    return {
      clips: clips.map((clip) => ({
        id: clip.id,
        observationId: clip.observationId,
        at: clip.at,
        summary: clip.summary,
        pictureUrl: clip.stillId === null ? null : stillPath(clip.stillId),
        clipUrl: clipPath(clip.id),
        startsAfterSeconds: clip.startsAfterSeconds,
      })),
    };
  }

  /** A Mate's inner life: its thoughts, beliefs, relationships, people, memories, embodiment, and recent actions. */
  async getMateInnerLife(accessToken: string | undefined, environmentId: string, mateId: string): Promise<MateContinuityView> {
    const membership = await this.#membership(accessToken, environmentId);
    return this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => {
      const [mate, crew, thoughts, actionRows, snapshot] = await Promise.all([
        repositories.channel.mateById(environmentId, mateId),
        repositories.channel.crew(environmentId),
        repositories.channel.recentThoughtsFor(environmentId, mateId, 10),
        repositories.deviceActions.recentActionsForMate(environmentId, mateId, 5),
        repositories.world.loadWorkspace(environmentId),
      ]);
      if (mate === null) throw new UserWorldsError("not_found", "Mate not found.");

      const continuity = mate.continuity as Record<string, unknown>;
      const rawBeliefs = Array.isArray(continuity.beliefs) ? (continuity.beliefs as unknown[]) : [];
      const rawRelationships = Array.isArray(continuity.relationships) ? (continuity.relationships as unknown[]) : [];
      const rawPeople = Array.isArray(continuity.people) ? (continuity.people as unknown[]) : [];
      const rawMemories = Array.isArray(continuity.memories) ? (continuity.memories as unknown[]) : [];

      function isRec(v: unknown): v is Record<string, unknown> {
        return typeof v === "object" && v !== null && !Array.isArray(v);
      }

      const beliefs = rawBeliefs
        .filter((b) => isRec(b) && !isRetired(b))
        .map((b) => {
          const belief = b as Record<string, unknown>;
          return {
            summary: typeof belief.summary === "string" ? belief.summary : "",
            disposition: typeof belief.disposition === "string" ? belief.disposition : "unresolved",
            reason: typeof belief.reason === "string" ? belief.reason : "",
          };
        });

      const relationships = rawRelationships
        .filter((r) => isRec(r) && !isRetired(r))
        .map((r) => {
          const rel = r as Record<string, unknown>;
          const other = crew.find((m) => m.id === rel.otherMateId);
          return {
            otherName: other?.name ?? "A Mate",
            summary: typeof rel.summary === "string" ? rel.summary : "",
            reason: typeof rel.reason === "string" ? rel.reason : "",
          };
        });

      const people = rawPeople
        .filter(isRec)
        .map((p) => ({
          name: typeof p.name === "string" ? p.name : "",
          learned: Array.isArray(p.learned)
            ? (p.learned as unknown[]).slice(-3).map((e) => (isRec(e) && typeof e.text === "string" ? e.text : String(e)))
            : [],
        }));

      const memories = rawMemories
        .filter((m) => isRec(m) && !isRetired(m))
        .sort((a, b) => {
          const ta = typeof (a as Record<string, unknown>).createdAt === "string" ? Date.parse((a as Record<string, unknown>).createdAt as string) : 0;
          const tb = typeof (b as Record<string, unknown>).createdAt === "string" ? Date.parse((b as Record<string, unknown>).createdAt as string) : 0;
          return tb - ta;
        })
        .slice(0, 20)
        .map((m) => {
          const mem = m as Record<string, unknown>;
          return {
            title: typeof mem.title === "string" ? mem.title : "",
            createdAt: typeof mem.createdAt === "string" ? mem.createdAt : "",
          };
        });

      const embodiment: MateContinuityView["embodiment"] = mate.body === null
        ? { label: "No device", status: "unavailable", reason: "This Mate has no Body yet." }
        : (() => {
            const device = snapshot?.devices.find((d) => d.providerId === mate.body!.providerId);
            if (device === undefined) {
              return { label: mate.body!.alias, status: "unverified" as const, reason: "Device status could not be determined." };
            }
            const connected = deviceConnected(device, new Date());
            if (connected) {
              return { label: mate.body!.alias, status: "available" as const, reason: "Device is online." };
            }
            const reason = (device.gateway != null)
              ? "Device is offline or not responding."
              : "Board is not paired or active.";
            return { label: mate.body!.alias, status: "unavailable" as const, reason };
          })();

      const actions = actionRows.map((a) => {
        const view = deviceActionView(a);
        return { capability: view.capability, state: view.state, outcome: view.outcome, summary: view.summary, at: view.at };
      });

      return { thoughts: thoughts.map((t) => ({ text: t.text, reason: t.reason, spoke: t.spoke, at: t.createdAt })), beliefs, relationships, people, memories, embodiment, actions };
    });
  }

  // ── The signed-in member's name, portrait and pictures ─────────────────────

  /** Saves what the Mates call the signed-in member in this World. Any member may, observers too. */
  async saveMyName(accessToken: string | undefined, environmentId: string, displayName: unknown): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    const name = displayNameOf(displayName);
    if (name === null) throw new UserWorldsError("invalid_input", "A name is 1 to 40 characters.");
    await peopleQuery(() => this.runner.run(contextFor(membership, "member_profile"), (repositories) =>
      repositories.people.saveProfile(environmentId, name)));
    return this.getWorld(accessToken, environmentId);
  }

  /** Paints a draft portrait of the signed-in member in the World's look, from their description, as a Mate's is painted. */
  async designMyPortrait(accessToken: string | undefined, environmentId: string, description: unknown): Promise<PortraitDraft> {
    const membership = await this.#membership(accessToken, environmentId);
    const portraits = this.skins?.portraits;
    if (this.skins === undefined || portraits === undefined) throw new UserWorldsError("forbidden", "Portraits aren't set up on this server.");
    const text = typeof description === "string" ? description.trim() : "";
    if (text.length === 0 || text.length > MAX_MEMBER_PORTRAIT_DESCRIPTION) {
      throw new UserWorldsError("invalid_input", `Describe yourself in 1 to ${MAX_MEMBER_PORTRAIT_DESCRIPTION} characters.`);
    }
    const { snapshot, me } = await this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => ({
      snapshot: await repositories.world.loadWorkspace(environmentId),
      me: await repositories.people.own(environmentId),
    }));
    if (snapshot === null) throw new UserWorldsError("not_found", "World not found.");
    if (me === null) throw new UserWorldsError("invalid_input", NAME_FIRST);
    this.#countDesign(membership.userId);
    const theme = parseWorldTheme(snapshot.environment.theme);
    const prompt = memberPortraitPrompt({
      name: me.displayName, description: text, accent: theme?.colors.accent ?? null, background: theme?.colors.background ?? null,
    });
    let jpeg: Uint8Array;
    try {
      jpeg = await portraits.painter.paint(prompt, await portraits.styleReferences());
    } catch (failure) {
      return { notice: failure instanceof PortraitError ? failure.message : "The portrait didn't come out this time. Try again, or describe it another way." };
    }
    const imageId = randomUUID();
    // A draft until saved, painted for this member only; storage expires unsaved drafts after a day, as for a Mate's.
    await this.skins.images.putDraft({ organizationId: membership.organizationId, environmentId, imageId }, jpeg, membership.userId);
    return { imageId, url: memberImagePath(environmentId)(imageId) };
  }

  /** Saves a painted draft as the signed-in member's portrait, or removes it with null; the replaced picture is deleted. */
  async saveMyPortrait(accessToken: string | undefined, environmentId: string, imageId: unknown): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (this.skins === undefined) throw new UserWorldsError("forbidden", "Portraits aren't set up on this server.");
    const next = imageId === null ? null : typeof imageId === "string" && isImageId(imageId) ? imageId : undefined;
    if (next === undefined) throw new UserWorldsError("invalid_input", "That picture isn't one of this world's.");
    // Only a fresh draft painted for this member: keeping it moves it into the World's pictures, and fails for a
    // picture already kept (a Mate's, the backdrop, anyone's portrait) or a draft painted for someone else.
    if (next !== null && !(await this.skins.images.keepDraft(this.#picture(membership, next), membership.userId))) {
      throw new UserWorldsError("invalid_input", "That picture isn't one of this world's.");
    }
    await this.#setMyPortrait(membership, next);
    return this.getWorld(accessToken, environmentId);
  }

  /** Saves a photo as the signed-in member's portrait: a JPEG the browser cropped square, at most 1024 pixels. */
  async saveMyPortraitPhoto(accessToken: string | undefined, environmentId: string, jpeg: unknown): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (this.skins === undefined) throw new UserWorldsError("forbidden", "Portraits aren't set up on this server.");
    const photo = jpegOf(jpeg);
    const imageId = randomUUID();
    const picture = this.#picture(membership, imageId);
    await this.skins.images.putDraft(picture, photo, membership.userId);
    if (!(await this.skins.images.keepDraft(picture, membership.userId))) throw new Error("A portrait photo could not be kept");
    await this.#setMyPortrait(membership, imageId);
    return this.getWorld(accessToken, environmentId);
  }

  #picture(membership: MemberWorld, imageId: string) {
    return { organizationId: membership.organizationId, environmentId: membership.environmentId, imageId };
  }

  /** Sets the member's portrait; on failure the new picture goes, and on success the one it replaced. */
  async #setMyPortrait(membership: MemberWorld, next: string | null): Promise<void> {
    let previous: string | null;
    try {
      previous = await peopleQuery(() => this.runner.run(contextFor(membership, "member_profile"), (repositories) =>
        repositories.people.setPortrait(membership.environmentId, next)));
    } catch (failure) {
      if (next !== null) await this.skins?.images.remove(this.#picture(membership, next)).catch(() => undefined);
      throw failure;
    }
    if (previous !== null && previous !== next) await this.#removeUnshown(membership, previous);
  }

  /**
   * Deletes a picture that was just replaced, unless anything in the World still shows it: a Mate's portrait, the
   * skin's backdrop, or a member's portrait. A guard behind the checks on saving, so no save can delete what another
   * shows.
   */
  async #removeUnshown(membership: MemberWorld, imageId: string): Promise<void> {
    if (this.skins === undefined) return;
    try {
      const snapshot = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
        repositories.world.loadWorkspace(membership.environmentId));
      if (snapshot === null) return;
      const shown = parseWorldTheme(snapshot.environment.theme)?.backdrop?.imageId === imageId
        || snapshot.mates.some((mate) => mate.portraitImageId === imageId)
        || (snapshot.people ?? []).some((person) => person.portraitImageId === imageId);
      if (shown) return;
      await this.skins.images.remove(this.#picture(membership, imageId));
    } catch {
      // Left in storage: a picture kept by mistake costs little; one deleted by mistake is gone.
    }
  }

  /**
   * Keeps a picture a member is about to show in the Channel, in the World's own store like a device's still, and
   * returns its id to send with the line. Members who may speak only.
   */
  async addChannelPicture(accessToken: string | undefined, environmentId: string, jpeg: unknown): Promise<Readonly<{ mediaId: string }>> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role === "observer") throw new UserWorldsError("forbidden", "Observers can watch this world but not speak in it.");
    const images = this.skins?.images;
    if (images?.putStill === undefined) throw new UserWorldsError("forbidden", "This server doesn't keep pictures.");
    const picture = jpegOf(jpeg);
    const mediaId = randomUUID();
    const objectKey = stillKey(membership.organizationId, environmentId, mediaId);
    await images.putStill(objectKey, picture);
    await this.runner.run(contextFor(membership, "channel_speak"), (repositories) => repositories.people.addMemberStill({
      environmentId, mediaId, objectKey, byteSize: picture.length, sha256: createHash("sha256").update(picture).digest("hex"),
    }));
    return { mediaId };
  }

  /**
   * The owner tries one of a device's physical actions, within its bounds.
   * Asking is the approval; the device's board picks it up and runs it once.
   */
  async tryAction(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    input: Readonly<{ capability?: unknown; settings?: unknown }>,
  ): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    const capability = typeof input.capability === "string" ? input.capability : "";
    // The settings are the owner's, as the entry names them; the database checks every one.
    const requested = typeof input.settings === "object" && input.settings !== null && !Array.isArray(input.settings)
      ? input.settings as Record<string, unknown> : {};
    try {
      await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
        repositories.deviceActions.tryAction(environmentId, providerId, capability, requested));
    } catch (error) {
      if (error instanceof DeviceActionError) {
        throw new UserWorldsError(error.code === "not_allowed" ? "forbidden" : "invalid_input", sentence(error.message));
      }
      throw error;
    }
    return this.getWorld(accessToken, environmentId);
  }

  /**
   * Steer gateway cameras: the owner saves a view of a camera from one of its stills that carries a position
   * (`{ name, observationId }`), renames one (`{ name }`), or removes one. Removing a view taken from the camera's
   * own preset leaves the preset on the camera.
   */
  async saveDeviceView(accessToken: string | undefined, environmentId: string, providerId: string,
    input: Readonly<{ name?: unknown; observationId?: unknown }>): Promise<MemberWorldView> {
    const name = typeof input.name === "string" ? input.name : "";
    const observationId = typeof input.observationId === "string" ? input.observationId : "";
    if (!DEVICE_ID.test(providerId) || !DEVICE_ID.test(observationId)) {
      throw new UserWorldsError("invalid_input", "Choose a still of this device to save as a view.");
    }
    return this.#steer(accessToken, environmentId, (actions) => actions.saveView(environmentId, providerId, name, observationId));
  }

  async renameDeviceView(accessToken: string | undefined, environmentId: string, viewId: string, input: Readonly<{ name?: unknown }>): Promise<MemberWorldView> {
    if (!DEVICE_ID.test(viewId)) throw new UserWorldsError("not_found", "That view isn't in this world.");
    const name = typeof input.name === "string" ? input.name : "";
    return this.#steer(accessToken, environmentId, (actions) => actions.renameView(environmentId, viewId, name));
  }

  async removeDeviceView(accessToken: string | undefined, environmentId: string, viewId: string): Promise<MemberWorldView> {
    if (!DEVICE_ID.test(viewId)) throw new UserWorldsError("not_found", "That view isn't in this world.");
    return this.#steer(accessToken, environmentId, (actions) => actions.removeView(environmentId, viewId));
  }

  /** A Mate learns its own Body: the owner removes one thing a device's Mate learned about its Body. */
  async removeBodyFact(accessToken: string | undefined, environmentId: string, factId: string): Promise<MemberWorldView> {
    if (!DEVICE_ID.test(factId)) throw new UserWorldsError("not_found", "That isn't something a Mate in this world still holds.");
    return this.#steer(accessToken, environmentId, (actions) => actions.removeBodyFact(environmentId, factId));
  }

  /** The owner sets where a free look may point for one setting (`{ smallest, largest }`), or clears it with two nulls. */
  async setSettingRange(accessToken: string | undefined, environmentId: string, providerId: string, capability: string, setting: string,
    input: Readonly<{ smallest?: unknown; largest?: unknown }>): Promise<MemberWorldView> {
    const amount = (value: unknown) => value === null || value === undefined ? null
      : typeof value === "number" && Number.isFinite(value) ? value : Number.NaN;
    const [smallest, largest] = [amount(input.smallest), amount(input.largest)];
    if (!DEVICE_ID.test(providerId) || capability.length > MAX_CAPABILITY_NAME || setting.length > 30
      || Number.isNaN(smallest) || Number.isNaN(largest)) {
      throw new UserWorldsError("invalid_input", "A range is a smallest and a largest number, or neither.");
    }
    return this.#steer(accessToken, environmentId, (actions) => actions.setRange(environmentId, providerId, capability, setting, smallest, largest));
  }

  /** Runs one change to where a device may look as the owner, mapping the database's refusal to the owner's words. */
  async #steer(accessToken: string | undefined, environmentId: string,
    change: (actions: TenantRepositories["deviceActions"]) => Promise<unknown>): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    try {
      await this.runner.run(contextFor(membership, "action_approval"), (repositories) => change(repositories.deviceActions));
    } catch (error) {
      if (error instanceof DeviceActionError) {
        const code = error.code === "not_allowed" ? "forbidden" : error.code === "not_found" ? "not_found" : "invalid_input";
        throw new UserWorldsError(code, sentence(error.message));
      }
      throw error;
    }
    return this.getWorld(accessToken, environmentId);
  }

  /** The owner sets one capability In use, Not using or Not on this device; one control for what the switch and the hide link did. */
  async setCapabilityUse(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    capability: string,
    use: unknown,
  ): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    if (!DEVICE_ID.test(providerId) || capability.length > MAX_CAPABILITY_NAME) {
      throw new UserWorldsError("invalid_input", "That is not a device and capability of this world.");
    }
    if (use !== "in_use" && use !== "not_using" && use !== "not_on_device") {
      throw new UserWorldsError("invalid_input", "Say whether it is in use, not using, or not on this device.");
    }
    await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
      repositories.worldSetup.setCapabilityUse(environmentId, providerId, capability, use));
    return this.getWorld(accessToken, environmentId);
  }

  /**
   * Pass on readings that changed: the owner changes when one capability of a device tells the World (`enabled`,
   * `below`, `above`, `values`), or puts it back to the registry's default with `{}`. Only the shape is checked here;
   * the database checks the rest against the trigger and refuses in its own words.
   */
  async setTriggerSetting(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    capability: string,
    input: unknown,
  ): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    if (!DEVICE_ID.test(providerId) || capability.length === 0 || capability.length > MAX_CAPABILITY_NAME) {
      throw new UserWorldsError("invalid_input", "That is not a device and capability of this world.");
    }
    const setting = triggerSettingOf(input);
    try {
      await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
        repositories.worldSetup.setTriggerSetting(environmentId, providerId, capability, setting));
    } catch (error) {
      if (error instanceof WorldSetupError) {
        // The repository already made the database's words a sentence, keeping a capability's name as it is.
        throw new UserWorldsError(error.code === "not_authorized" ? "forbidden" : error.code === "not_found" ? "not_found" : "invalid_input",
          error.message);
      }
      throw error;
    }
    return this.getWorld(accessToken, environmentId);
  }

  /**
   * A board's voice: the owner replaces a device's quiet hours (`quietFrom` and `quietTo`, HH:MM, both or neither; null
   * or "" for none), listening mode (`button` or `always`) and whether recordings are kept (`keepAudio`). The database
   * checks every value and that the device is the owner's.
   */
  async setVoiceSettings(accessToken: string | undefined, environmentId: string, providerId: string,
    input: Readonly<Record<string, unknown>>): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    if (!DEVICE_ID.test(providerId)) throw new UserWorldsError("invalid_input", "That is not a device of this world.");
    const none = (value: unknown) => value === undefined || value === null || value === "";
    const settings: Record<string, unknown> = {};
    if (!none(input.quietFrom) || !none(input.quietTo)) {
      settings.quietFrom = input.quietFrom;
      settings.quietTo = input.quietTo;
    }
    if (!none(input.listening)) settings.listening = input.listening;
    if (input.keepAudio !== undefined) settings.keepAudio = input.keepAudio;
    try {
      await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
        repositories.voice.setSettings(environmentId, providerId, settings as VoiceSettings));
    } catch (error) {
      if (error instanceof VoiceError) {
        throw new UserWorldsError(error.code === "not_allowed" ? "forbidden" : error.code === "not_found" ? "not_found" : "invalid_input",
          sentence(error.message));
      }
      throw error;
    }
    return this.getWorld(accessToken, environmentId);
  }

  /** A Body's bounded movement settings, readiness and last movement, for any member of its World. */
  async getMovementCapability(accessToken: string | undefined, environmentId: string, providerId: string): Promise<MovementCapabilityView> {
    const membership = await this.#membership(accessToken, environmentId);
    return this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => {
      const state = await repositories.movementCapability.state(environmentId, providerId);
      if (state === null) throw new UserWorldsError("not_found", "That device isn't in this world.");
      return { ...movementCapabilityView(state), loop: await loopFor(repositories, environmentId, providerId) };
    });
  }

  /**
   * The owner enables or disables bounded movement for one Body and chooses its limits. The
   * choices are resolved against the registry first; a refused or failed change leaves the last
   * accepted settings as they were. Enabling takes effect only once the board reports it applied.
   */
  async setMovementCapability(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    body: unknown,
  ): Promise<MovementCapabilityView> {
    const membership = await this.#owner(accessToken, environmentId);
    try {
      return await this.runner.run(contextFor(membership, "tenant_admin"), async (repositories) => {
        const before = await repositories.movementCapability.state(environmentId, providerId);
        if (before === null) throw new UserWorldsError("not_found", "That device isn't in this world.");
        const policy = movementPolicyFor(before.modelSlug);
        if (policy === null) throw new UserWorldsError("invalid_input", "This device model has no bounded movement.");
        const request = parseOwnerMovementRequest(body, policy);
        const resolved = resolveOwnerMovementRequest(policy, request, before.config?.requestedSettings ?? null);
        await repositories.movementCapability.requestChange({
          environmentId, providerId, requestId: request.requestId, enabled: request.enabled,
          selected: request.selections, resolved,
        });
        const after = await repositories.movementCapability.state(environmentId, providerId);
        return { ...movementCapabilityView(after!), loop: await loopFor(repositories, environmentId, providerId) };
      });
    } catch (error) {
      if (error instanceof MovementCapabilityInputError) throw new UserWorldsError("invalid_input", error.message);
      if (error instanceof MovementCapabilityError) {
        throw new UserWorldsError(error.code === "not_allowed" ? "forbidden" : error.code === "not_found" ? "not_found" : "invalid_input",
          sentence(error.message));
      }
      throw error;
    }
  }

  /** An owner or operator approves or declines a Mate's proposed action in the Channel. */
  async decideAction(accessToken: string | undefined, environmentId: string, actionId: string, approve: unknown): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role === "observer") throw new UserWorldsError("forbidden", "Observers can't approve actions.");
    if (typeof approve !== "boolean") throw new UserWorldsError("invalid_input", "Say whether to approve it.");
    try {
      await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
        repositories.deviceActions.decide(environmentId, actionId, approve));
    } catch (error) {
      if (error instanceof DeviceActionError) {
        throw new UserWorldsError(error.code === "not_allowed" ? "forbidden" : "invalid_input", sentence(error.message));
      }
      throw error;
    }
    return this.getWorld(accessToken, environmentId);
  }

  /** Runs one owner setup change, then returns the updated world. */
  async setup(
    accessToken: string | undefined,
    environmentId: string,
    change: (setup: WorldSetupRepository) => Promise<unknown>,
  ): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role !== "administrator") {
      throw new UserWorldsError("forbidden", "Only the world's owner can change its setup.");
    }
    await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) => change(repositories.worldSetup));
    return this.getWorld(accessToken, environmentId);
  }

  /**
   * Starts connecting a device's board: a one-time code, shown once inside the
   * line the owner pastes on the board. Pressing it again replaces the code.
   */
  async connectDevice(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    origin: string,
  ): Promise<Readonly<{ command: string; expiresAt: string }>> {
    const pairing = newPairingCode();
    const membership = await this.#owner(accessToken, environmentId);
    await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) =>
      repositories.worldSetup.createPairing(environmentId, providerId, pairing.codeHash, pairing.expiresAt));
    return { command: installCommand(origin, pairing.code), expiresAt: pairing.expiresAt.toISOString() };
  }

  /** A World's Gateways with their devices, for its owner. */
  async listGateways(accessToken: string | undefined, environmentId: string): Promise<Readonly<{ gateways: readonly GatewayView[] }>> {
    const membership = await this.#owner(accessToken, environmentId);
    const records = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.gateways.list(environmentId));
    const now = Date.now();
    return {
      gateways: records.map((record) => ({
        id: record.id,
        name: record.name,
        computer: record.computer,
        online: record.lastSeenAt !== null && now - record.lastSeenAt.getTime() < GATEWAY_ONLINE_MS,
        lastSeenAt: record.lastSeenAt === null ? null : record.lastSeenAt.toISOString(),
        speaks: record.speaks.flatMap((item) => {
          const { protocol, version } = (item ?? {}) as { protocol?: unknown; version?: unknown };
          return typeof protocol === "string" && typeof version === "number" ? [{ protocol, version }] : [];
        }),
        devices: record.devices.map((device) => ({ id: device.id, name: device.name })),
      })),
    };
  }

  /** Adds a Gateway to a World: its install line, with a one-time code shown once. */
  async addGateway(
    accessToken: string | undefined,
    environmentId: string,
    name: unknown,
    origin: string,
  ): Promise<Readonly<{ id: string; command: string; expiresAt: string }>> {
    const gatewayName = typeof name === "string" ? name.trim() : "";
    if (gatewayName.length < 1 || gatewayName.length > 60) throw new UserWorldsError("invalid_input", "Name the gateway in 1 to 60 characters.");
    const pairing = newPairingCode();
    const membership = await this.#owner(accessToken, environmentId);
    const id = await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) =>
      repositories.gateways.add(environmentId, gatewayName, pairing.codeHash, pairing.expiresAt));
    return { id, command: gatewayInstallCommand(origin, pairing.code), expiresAt: pairing.expiresAt.toISOString() };
  }

  /** A new line for an existing Gateway. Its current credential keeps working until the new pairing replaces it. */
  async reconnectGateway(
    accessToken: string | undefined,
    environmentId: string,
    gatewayId: string,
    origin: string,
  ): Promise<Readonly<{ command: string; expiresAt: string }>> {
    const pairing = newPairingCode();
    const membership = await this.#owner(accessToken, environmentId);
    await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) =>
      repositories.gateways.reconnect(gatewayId, pairing.codeHash, pairing.expiresAt));
    return { command: gatewayInstallCommand(origin, pairing.code), expiresAt: pairing.expiresAt.toISOString() };
  }

  /** Removes a Gateway: its credential stops at once and its devices are reached by nothing. */
  async removeGateway(accessToken: string | undefined, environmentId: string, gatewayId: string): Promise<void> {
    const membership = await this.#owner(accessToken, environmentId);
    await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) => repositories.gateways.remove(gatewayId));
  }

  /**
   * Designs a skin from a description: the palette, fonts, and a painted
   * background. The picture is stored with the world's media right away so
   * the preview can show it; the skin itself is only saved on request.
   */
  async designWorldTheme(accessToken: string | undefined, environmentId: string, prompt: unknown): Promise<SkinDesignResult> {
    const membership = await this.#owner(accessToken, environmentId);
    if (this.skins === undefined) throw new UserWorldsError("forbidden", "The skin designer isn't set up on this server.");
    const text = typeof prompt === "string" ? prompt.trim() : "";
    if (text.length === 0 || text.length > 300) throw new UserWorldsError("invalid_input", "Describe the look in 1 to 300 characters.");
    // Each design is two model calls: keep accidental loops cheap.
    this.#countDesign(membership.userId);
    const design = await this.skins.design({ prompt: text, worldName: membership.name, worldDescription: membership.description ?? "" });
    const address = { organizationId: membership.organizationId, environmentId, imageId: randomUUID() };
    let designed = design.theme;
    try {
      const jpeg = await this.skins.paint(design.imagePrompt);
      // A draft until saved; storage expires unsaved drafts after a day.
      await this.skins.images.putDraft(address, jpeg);
      if (this.skins.matchPalette) designed = await this.skins.matchPalette(design.theme, jpeg);
    } catch (failure) {
      // The palette and fonts still stand on their own.
      return {
        theme: themeView(design.theme, memberImagePath(environmentId))!,
        notice: failure instanceof WorldThemeError ? failure.message : "The background picture didn't come out this time; here is the rest of the skin.",
      };
    }
    const theme = { ...designed, backdrop: { imageId: address.imageId } };
    return { theme: themeView(theme, memberImagePath(environmentId))! };
  }

  /**
   * Paints a portrait for one of the World's Mates and keeps it as a draft the
   * owner can preview. It counts against the same hourly limit as skin designs.
   */
  async designMatePortrait(accessToken: string | undefined, environmentId: string, mateId: string, note: unknown): Promise<PortraitDraft> {
    const membership = await this.#owner(accessToken, environmentId);
    const portraits = this.skins?.portraits;
    if (this.skins === undefined || portraits === undefined) throw new UserWorldsError("forbidden", "Portraits aren't set up on this server.");
    const extra = typeof note === "string" ? note.trim() : "";
    if (extra.length > 200) throw new UserWorldsError("invalid_input", "Keep the note to 200 characters.");
    this.#countDesign(membership.userId);
    const snapshot = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.world.loadWorkspace(environmentId));
    const mate = snapshot?.mates.find((item) => item.id === mateId);
    if (snapshot === null || mate === undefined) throw new UserWorldsError("not_found", "Mate not found.");
    const device = mate.bodyProviderId === null ? undefined : snapshot.devices.find((item) => item.providerId === mate.bodyProviderId);
    const model = device === undefined ? undefined : snapshot.registry.find((item) => item.id === device.modelId);
    const theme = parseWorldTheme(snapshot.environment.theme);
    const prompt = matePortraitPrompt({
      name: mate.name,
      identitySummary: mate.identitySummary,
      traits: mate.traits,
      deviceModel: model === undefined ? null : `${model.manufacturer} ${model.model}`,
      note: extra === "" ? null : extra,
      accent: theme?.colors.accent ?? null,
      background: theme?.colors.background ?? null,
    });
    let jpeg: Uint8Array;
    try {
      jpeg = await portraits.painter.paint(prompt, await portraits.styleReferences());
    } catch (failure) {
      return { notice: failure instanceof PortraitError ? failure.message : "The portrait didn't come out this time. Try again, or add a note." };
    }
    const imageId = randomUUID();
    // A draft until saved; storage expires unsaved drafts after a day, as for skins.
    await this.skins.images.putDraft({ organizationId: membership.organizationId, environmentId, imageId }, jpeg);
    return { imageId, url: memberImagePath(environmentId)(imageId) };
  }

  /**
   * Drafts every field of a Mate from the owner's brief (one line or a long description), for the owner to edit and
   * save. Nothing is saved. Counted with the World's other designs, so one owner can't run up the bill.
   */
  async draftMate(
    accessToken: string | undefined, environmentId: string, brief: unknown, name: unknown,
    /** The Mate being redrafted, left out of the others it should differ from; and the device it is or will be. */
    about: Readonly<{ mateId?: unknown; deviceId?: unknown }> = {},
  ): Promise<MateDraft | Readonly<{ notice: string }>> {
    const membership = await this.#owner(accessToken, environmentId);
    if (this.mateDrafter === undefined) throw new UserWorldsError("forbidden", "Drafting Mates isn't set up on this server.");
    const text = typeof brief === "string" ? brief.trim() : "";
    if (text.length === 0 || text.length > MATE_BRIEF_MAX) {
      throw new UserWorldsError("invalid_input", `Describe the Mate in 1 to ${MATE_BRIEF_MAX.toLocaleString("en")} characters.`);
    }
    this.#countDesign(membership.userId);
    const snapshot = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) => repositories.world.loadWorkspace(environmentId));
    if (snapshot === null) throw new UserWorldsError("not_found", "World not found.");
    const mateId = typeof about.mateId === "string" ? about.mateId : undefined;
    const bodyId = typeof about.deviceId === "string" ? about.deviceId : snapshot.mates.find((mate) => mate.id === mateId)?.bodyProviderId ?? undefined;
    const body = bodyId === undefined ? undefined : snapshot.devices.find((device) => device.providerId === bodyId);
    const model = body === undefined ? undefined : snapshot.registry.find((item) => item.id === body.modelId);
    try {
      return await this.mateDrafter.draft({
        brief: text,
        ...(typeof name === "string" && name.trim() !== "" ? { name: name.trim() } : {}),
        world: { name: snapshot.environment.name, description: snapshot.environment.description ?? "", scenario: snapshot.environment.scenario },
        ...(model === undefined || body === undefined ? {} : { device: deviceForDraft(body.alias, model) }),
        others: snapshot.mates.filter((mate) => mate.id !== mateId).map((mate) => ({ name: mate.name, identitySummary: mate.identitySummary })),
      });
    } catch (failure) {
      return { notice: failure instanceof MateDraftError ? failure.message : "The draft didn't come out this time. Try again." };
    }
  }

  /**
   * A Scenario drafted from the owner's brief, fitting the World and its Mates; nothing is saved. `current` is the
   * Scenario box as the owner sees it, unsaved edits and drafts included; the saved Scenario stands in without it.
   */
  async draftScenario(accessToken: string | undefined, environmentId: string, brief: unknown, current?: unknown): Promise<Readonly<{ scenario: string } | { notice: string }>> {
    const membership = await this.#owner(accessToken, environmentId);
    if (this.mateDrafter === undefined) throw new UserWorldsError("forbidden", "Drafting isn't set up on this server.");
    const text = typeof brief === "string" ? brief.trim() : "";
    if (text.length === 0 || text.length > SCENARIO_BRIEF_MAX) {
      throw new UserWorldsError("invalid_input", `Describe the World in 1 to ${SCENARIO_BRIEF_MAX.toLocaleString("en")} characters.`);
    }
    this.#countDesign(membership.userId);
    const snapshot = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) => repositories.world.loadWorkspace(environmentId));
    if (snapshot === null) throw new UserWorldsError("not_found", "World not found.");
    try {
      return {
        scenario: await this.mateDrafter.draftScenario({
          brief: text,
          world: { name: snapshot.environment.name, description: snapshot.environment.description ?? "" },
          current: typeof current === "string" && current.length <= SCENARIO_MAX ? current : snapshot.environment.scenario,
          mates: snapshot.mates.map((mate) => ({ name: mate.name, identitySummary: mate.identitySummary })),
        }),
      };
    } catch (failure) {
      return { notice: failure instanceof MateDraftError ? failure.message : "The draft didn't come out this time. Try again." };
    }
  }

  /** Saves a drafted portrait as the Mate's, or removes it with null; the replaced picture is deleted. */
  async saveMatePortrait(accessToken: string | undefined, environmentId: string, mateId: string, imageId: unknown): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    if (this.skins === undefined) throw new UserWorldsError("forbidden", "Portraits aren't set up on this server.");
    const next = imageId === null ? null : typeof imageId === "string" && isImageId(imageId) ? imageId : undefined;
    if (next === undefined) throw new UserWorldsError("invalid_input", "That picture isn't one of this world's.");
    const picture = (id: string) => ({ organizationId: membership.organizationId, environmentId, imageId: id });
    // Keeping it moves the draft into the World's pictures, and fails for anyone else's id.
    const kept = next === null ? null : await this.skins.images.keep(picture(next));
    if (next !== null && kept === null) {
      throw new UserWorldsError("invalid_input", "That picture isn't one of this world's.");
    }
    let previous: string | null;
    try {
      previous = await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) =>
        repositories.worldSetup.setMatePortrait(environmentId, mateId, next));
    } catch (failure) {
      // Only a draft this call moved is removed, and only when nothing shows it: a picture already kept may be on show.
      if (next !== null && kept === "moved") await this.#removeUnshown(membership, next);
      throw failure;
    }
    if (previous !== null && previous !== next) await this.#removeUnshown(membership, previous);
    return this.getWorld(accessToken, environmentId);
  }

  /** Skin designs and portraits share one hourly limit per person: each is a paid model call. */
  #countDesign(userId: string): void {
    const now = Date.now();
    const recent = (this.#designsByUser.get(userId) ?? []).filter((at) => now - at < 3_600_000);
    if (recent.length >= THEME_DESIGNS_PER_HOUR) {
      throw new UserWorldsError("invalid_input", "That's a lot of designs for one hour. Try again a little later.");
    }
    this.#designsByUser.set(userId, [...recent, now]);
  }

  /** Saves a skin (designed or hand-edited), or clears it with null. */
  async saveWorldTheme(
    accessToken: string | undefined,
    environmentId: string,
    input: Readonly<{ theme?: unknown; prompt?: unknown }> | null,
  ): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    const picture = (imageId: string) => ({ organizationId: membership.organizationId, environmentId, imageId });
    let theme: ReturnType<typeof parseWorldTheme> = null;
    if (input !== null) {
      const problems = validateWorldTheme(input.theme);
      if (problems.length > 0) throw new UserWorldsError("invalid_input", `That theme can't be used: ${problems[0]}`);
      theme = parseWorldTheme(input.theme);
    }
    const snapshot = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.world.loadWorkspace(environmentId));
    const previous = parseWorldTheme(snapshot?.environment.theme ?? null)?.backdrop?.imageId ?? null;
    const next = theme?.backdrop?.imageId ?? null;
    // A backdrop must be a picture painted for this world: keeping it moves
    // the draft into the world's media, and fails for anyone else's id.
    const kept = next === null ? null : await this.skins?.images.keep(picture(next)) ?? null;
    if (next !== null && kept === null) {
      throw new UserWorldsError("invalid_input", "That background picture isn't one of this world's.");
    }
    const prompt = input !== null && typeof input.prompt === "string" ? input.prompt.trim() : null;
    let view: MemberWorldView;
    try {
      view = await this.setup(accessToken, environmentId, (setup) => setup.setTheme(environmentId, theme, theme === null ? null : prompt));
    } catch (failure) {
      // Only a draft this call moved is removed, and only when nothing shows it: a picture already kept may be on show.
      if (next !== null && kept === "moved") await this.#removeUnshown(membership, next);
      throw failure;
    }
    // The replaced picture is no longer shown anywhere.
    if (previous !== null && previous !== next) await this.#removeUnshown(membership, previous);
    return view;
  }

  /** A still from one of the world's devices, for its members. */
  async still(accessToken: string | undefined, environmentId: string, mediaId: string): Promise<SkinImage | null> {
    const membership = await this.#membership(accessToken, environmentId);
    if (this.skins?.images.readStill === undefined || !isImageId(mediaId)) return null;
    const key = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.channel.stillKey(environmentId, [mediaId]));
    return key === null ? null : this.skins.images.readStill(key);
  }

  /** A skin picture for members of the world; drafts for its owner, and for the member a draft was painted for. */
  async skinImage(accessToken: string | undefined, environmentId: string, imageId: string): Promise<SkinImage | null> {
    const membership = await this.#membership(accessToken, environmentId);
    if (this.skins === undefined || !isImageId(imageId)) return null;
    return this.skins.images.read(
      { organizationId: membership.organizationId, environmentId, imageId },
      // The owner sees every draft; any member sees a draft painted for them (their portrait before they save it).
      { includeDraft: membership.role === "administrator", draftPaintedBy: membership.userId },
    );
  }

  /** A Body's return settings and the status its board last reported, for any member of the World. */
  async getReturnPolicy(accessToken: string | undefined, environmentId: string, providerId: string): Promise<ReturnPolicyView> {
    const membership = await this.#membership(accessToken, environmentId);
    const state = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.returnPolicy.state(environmentId, providerId));
    if (state === null) throw new UserWorldsError("not_found", "That device isn't in this world.");
    return returnPolicyView(state);
  }

  /**
   * The owner chooses a Body's return settings within the registry's ranges. The board applies
   * them and stays the safety authority; until it reports them applied they show as pending.
   */
  async setReturnPolicy(accessToken: string | undefined, environmentId: string, providerId: string, body: unknown): Promise<ReturnPolicyView> {
    const membership = await this.#owner(accessToken, environmentId);
    try {
      return await this.runner.run(contextFor(membership, "tenant_admin"), async (repositories) => {
        const before = await repositories.returnPolicy.state(environmentId, providerId);
        if (before === null) throw new UserWorldsError("not_found", "That device isn't in this world.");
        const policy = returnPolicyFor(before.modelSlug);
        if (policy === null) throw new UserWorldsError("invalid_input", "This device model has no return policy.");
        const request = parseOwnerReturnRequest(body, policy);
        await repositories.returnPolicy.request({ environmentId, providerId, requestId: request.requestId, selected: request.selected });
        return returnPolicyView((await repositories.returnPolicy.state(environmentId, providerId))!);
      });
    } catch (error) {
      if (error instanceof ReturnPolicyInputError) throw new UserWorldsError("invalid_input", error.message);
      if (error instanceof ReturnPolicyError) {
        throw new UserWorldsError(error.code === "not_allowed" ? "forbidden" : error.code === "not_found" ? "not_found" : "invalid_input",
          sentence(error.message));
      }
      throw error;
    }
  }

  async #owner(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role !== "administrator") {
      throw new UserWorldsError("forbidden", "Only the world's owner can change its setup.");
    }
    return membership;
  }

  async listEpisodes(accessToken: string | undefined, environmentId: string): Promise<readonly EpisodeView[]> {
    const membership = await this.#membership(accessToken, environmentId);
    return this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => {
      const records = await repositories.episodes.list(environmentId);
      const posts = await repositories.social.listPosts(environmentId, records.map((record) => record.id));
      const accounts = new Map((await repositories.social.listAccounts(environmentId)).map((account) => [account.id, account]));
      return records.map((record) => {
        const mine = posts.filter((post) => post.episodeId === record.id)
          .map((post) => projectPost(post, post.accountId === null ? undefined : accounts.get(post.accountId)));
        // The Day_Story is for reviewers: an observer sees the episode without it.
        const reviews = membership.role === "administrator" || membership.role === "operator";
        const view = reviews ? projectEpisode(record) : { ...projectEpisode(record), story: null };
        // An episode with no post shows none, so the list is as it was for a World with no account.
        return mine.length === 0 ? view : { ...view, posts: mine };
      });
    });
  }

  // ── Social accounts and posts ──────────────────────────────────────────────

  /** One row for each Platform: what it needs, whether this server can post to it, and the connected account. Members only. */
  async listSocial(accessToken: string | undefined, environmentId: string): Promise<readonly SocialPlatformView[]> {
    const membership = await this.#membership(accessToken, environmentId);
    const accounts = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) => repositories.social.listAccounts(environmentId));
    return PLATFORM_NAMES.map((name) => {
      const facts = PLATFORMS[name];
      const account = accounts.find((item) => item.platform === name);
      return {
        platform: name, label: facts.label, needs: facts.needs, captionLimit: facts.captionLimit, hashtagLimit: facts.hashtagLimit ?? null,
        available: this.social?.services.platform(name) !== undefined,
        account: account === undefined ? null : { id: account.id, name: account.accountName, mode: account.postMode, status: account.status },
      };
    });
  }

  /** The Platform's consent address for this owner, with a signed state that is good for 10 minutes and once. */
  async socialConnect(accessToken: string | undefined, environmentId: string, platformName: string): Promise<Readonly<{ url: string }>> {
    const membership = await this.#owner(accessToken, environmentId);
    const { platform, name, keys, origin } = this.#socialPlatform(platformName);
    const nonce = randomBytes(18).toString("base64url");
    const expires = Date.now() + 10 * 60_000;
    const state = signState(keys, { environmentId, platform: name, userId: membership.userId, nonce, expires });
    await socialQuery(() => this.runner.run(contextFor(membership, "social_account_manage"), (repositories) =>
      repositories.social.beginConnect(environmentId, name, createHash("sha256").update(nonce).digest(), new Date(expires))));
    return { url: platform.authorizeUrl(state, `${origin}/social/${name}/callback`) };
  }

  /** The Platform sent the owner back. The state must be ours, this owner's, this World's and Platform's, unspent and under 10 minutes old. */
  async socialComplete(
    accessToken: string | undefined, environmentId: string, platformName: string,
    input: Readonly<{ code?: unknown; state?: unknown; error?: unknown; errorDescription?: unknown }>,
  ): Promise<readonly SocialPlatformView[]> {
    const membership = await this.#owner(accessToken, environmentId);
    const { platform, name, keys, origin } = this.#socialPlatform(platformName);
    const invalid = new UserWorldsError("invalid_input", "That sign-in is not valid or has run out. Start again from Connect.");
    const payload = typeof input.state === "string" ? verifyState(keys, input.state) : null;
    if (payload === null || payload.environmentId !== environmentId || payload.platform !== name || payload.userId !== membership.userId
      || typeof payload.expires !== "number" || payload.expires < Date.now() || typeof payload.nonce !== "string") throw invalid;
    const spent = await socialQuery(() => this.runner.run(contextFor(membership, "social_account_manage"), (repositories) =>
      repositories.social.spendConnectState(environmentId, name, createHash("sha256").update(payload.nonce as string).digest())));
    if (!spent) throw invalid;
    if (typeof input.error === "string" && input.error !== "") {
      const why = typeof input.errorDescription === "string" ? input.errorDescription.slice(0, 200) : input.error.slice(0, 200);
      throw new UserWorldsError("invalid_input", `${PLATFORMS[name].label} did not allow it: ${why}`);
    }
    if (typeof input.code !== "string" || input.code === "" || input.code.length > 2_000) throw invalid;
    try {
      const { credential, accountName } = await platform.exchange(input.code, `${origin}/social/${name}/callback`);
      await socialQuery(() => this.runner.run(contextFor(membership, "social_account_manage"), (repositories) => repositories.social.saveAccount({
        environmentId, platform: name, accountName, sealedCredential: seal(keys, { environmentId, platform: name }, JSON.stringify(credential)),
        issuedAt: new Date(credential.issuedAt), expiresAt: credential.expiresAt === null ? null : new Date(credential.expiresAt),
        refreshDueAt: platform.refreshDueAt(credential),
      })));
    } catch (error) {
      if (error instanceof PostError) throw new UserWorldsError("invalid_input", error.reason);
      throw error;
    }
    return this.listSocial(accessToken, environmentId);
  }

  async socialSetMode(accessToken: string | undefined, environmentId: string, accountId: string, mode: unknown): Promise<readonly SocialPlatformView[]> {
    const membership = await this.#owner(accessToken, environmentId);
    if (mode !== "ask" && mode !== "auto") throw new UserWorldsError("invalid_input", "Choose Ask me first or Post automatically.");
    await socialQuery(() => this.runner.run(contextFor(membership, "social_account_manage"), (repositories) =>
      repositories.social.setPostMode(environmentId, accountId, mode as PostMode)));
    return this.listSocial(accessToken, environmentId);
  }

  /**
   * Deletes the login and cancels the account's waiting and queued posts. Posted and failed posts stay with their links.
   * shortcut: no Platform offers a revoke today (Instagram has none), so nothing is revoked at the Platform. Add it when
   * an adapter has `revoke`, which needs the worker's access to read the login.
   */
  async socialDisconnect(accessToken: string | undefined, environmentId: string, accountId: string): Promise<readonly SocialPlatformView[]> {
    const membership = await this.#owner(accessToken, environmentId);
    await socialQuery(() => this.runner.run(contextFor(membership, "social_account_manage"), (repositories) =>
      repositories.social.deleteAccount(environmentId, accountId)));
    return this.listSocial(accessToken, environmentId);
  }

  /** "Post this episode": one waiting post for one account, for a draft or approved episode. A Reviewer only. */
  async createPost(accessToken: string | undefined, environmentId: string, episodeId: string, accountId: unknown): Promise<readonly EpisodeView[]> {
    const membership = await this.#reviewer(accessToken, environmentId);
    if (typeof accountId !== "string") throw new UserWorldsError("invalid_input", "Choose an account.");
    await socialQuery(() => this.runner.run(contextFor(membership, "episode_review"), async (repositories) => {
      const episode = await repositories.episodes.find(environmentId, episodeId);
      const account = await repositories.social.findAccount(environmentId, accountId);
      if (episode === null || account === null) throw new UserWorldsError("not_found", "That episode or account was not found.");
      await repositories.social.createPost(environmentId, episodeId, accountId, draftPost(episode.postText ?? "", PLATFORMS[account.platform]));
    }));
    return this.listEpisodes(accessToken, environmentId);
  }

  /** Edits a waiting or failed post, refusing a caption over the Platform's limit. */
  async editPost(
    accessToken: string | undefined, environmentId: string, episodeId: string, postId: string,
    input: Readonly<{ caption?: unknown; hashtags?: unknown }>,
  ): Promise<readonly EpisodeView[]> {
    const membership = await this.#reviewer(accessToken, environmentId);
    const caption = typeof input.caption === "string" ? input.caption.trim() : "";
    const hashtags = Array.isArray(input.hashtags) ? input.hashtags.map((tag) => (typeof tag === "string" ? tag.trim() : "")) : [];
    if (caption === "" || caption.length > 10_000) throw new UserWorldsError("invalid_input", "Write a caption.");
    if (hashtags.length > 200 || hashtags.some((tag) => !/^#\S+$/u.test(tag))) {
      throw new UserWorldsError("invalid_input", "Each hashtag starts with # and has no spaces.");
    }
    await socialQuery(() => this.runner.run(contextFor(membership, "episode_review"), async (repositories) => {
      const post = await repositories.social.findPost(environmentId, postId);
      if (post === null || post.episodeId !== episodeId) throw new UserWorldsError("not_found", "That post was not found.");
      const rules = PLATFORMS[post.platform];
      if (!fitsLimit(caption, hashtags, rules)) {
        const over = -charsLeft(caption, hashtags, post.platform);
        throw new UserWorldsError("invalid_input", rules.hashtagLimit !== undefined && hashtags.length > rules.hashtagLimit
          ? `${rules.label} allows ${rules.hashtagLimit} hashtags.`
          : `That is ${over} character${over === 1 ? "" : "s"} over ${rules.label}'s limit of ${rules.captionLimit}.`);
      }
      await repositories.social.editPost(environmentId, postId, caption, hashtags);
    }));
    return this.listEpisodes(accessToken, environmentId);
  }

  /** Post now, "Approve and post", and Try again. Approving a waiting post on a Draft approves the episode in the same transaction. */
  async approvePost(accessToken: string | undefined, environmentId: string, episodeId: string, postId: string): Promise<readonly EpisodeView[]> {
    const membership = await this.#reviewer(accessToken, environmentId);
    await socialQuery(() => this.runner.run(contextFor(membership, "episode_review"), async (repositories) => {
      const post = await repositories.social.findPost(environmentId, postId);
      if (post === null || post.episodeId !== episodeId) throw new UserWorldsError("not_found", "That post was not found.");
      const episode = await repositories.episodes.find(environmentId, episodeId);
      if (post.state === "waiting" && episode?.status === "draft") await repositories.episodes.review(environmentId, episodeId, "approved");
      await repositories.social.approvePost(environmentId, postId);
    }));
    return this.listEpisodes(accessToken, environmentId);
  }

  async cancelPost(accessToken: string | undefined, environmentId: string, episodeId: string, postId: string): Promise<readonly EpisodeView[]> {
    const membership = await this.#reviewer(accessToken, environmentId);
    await socialQuery(() => this.runner.run(contextFor(membership, "episode_review"), async (repositories) => {
      const post = await repositories.social.findPost(environmentId, postId);
      if (post === null || post.episodeId !== episodeId) throw new UserWorldsError("not_found", "That post was not found.");
      await repositories.social.cancelPost(environmentId, postId);
    }));
    return this.listEpisodes(accessToken, environmentId);
  }

  /** The Platform, its adapter and the keys, or the reason this server cannot connect it. */
  #socialPlatform(platformName: string) {
    const name = PLATFORM_NAMES.find((candidate) => candidate === platformName) as PlatformName | undefined;
    if (name === undefined) throw new UserWorldsError("not_found", "That platform is not supported.");
    const platform = this.social?.services.platform(name);
    const keys = this.social?.services.keys;
    const origin = this.social?.publicOrigin?.replace(/\/+$/u, "");
    if (platform === undefined || keys === undefined || origin === undefined) {
      throw new UserWorldsError("forbidden", `${PLATFORMS[name].label} is not available on this server.`);
    }
    return { platform, name, keys, origin };
  }

  async episodeVideo(
    accessToken: string | undefined,
    environmentId: string,
    episodeId: string,
    download: boolean,
  ): Promise<Readonly<{ url: string; expiresInSeconds: number }>> {
    const membership = await this.#membership(accessToken, environmentId);
    const record = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.episodes.find(environmentId, episodeId));
    if (record === null || record.videoKey === null || this.episodes.media === undefined) {
      throw new UserWorldsError("not_found", "That episode has no video.");
    }
    return { url: await this.episodes.media.videoUrl(record.videoKey, download), expiresInSeconds: 300 };
  }

  async clipVideo(
    accessToken: string | undefined,
    environmentId: string,
    clipId: string,
  ): Promise<Readonly<{ url: string; expiresInSeconds: number; startsAfterSeconds: number | null }>> {
    // A clip is no more public than the Channel it appears in: anyone who is not a member is told the World isn't
    // found, as on every member route (Requirement 4.7).
    const membership = await this.#membership(accessToken, environmentId);
    const clip = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.channel.clip(environmentId, clipId));
    if (clip === null || this.episodes.media === undefined) {
      throw new UserWorldsError("not_found", "That clip isn't available.");
    }
    // The seconds before its first frame go with it, so the player never implies it shows the moment of detection.
    return { url: await this.episodes.media.signedLink(clip.objectKey, 300, "video/mp4"), expiresInSeconds: 300, startsAfterSeconds: clip.startsAfterSeconds };
  }

  async reviewEpisode(
    accessToken: string | undefined,
    environmentId: string,
    episodeId: string,
    status: "approved" | "discarded",
  ): Promise<readonly EpisodeView[]> {
    const membership = await this.#reviewer(accessToken, environmentId);
    await this.runner.run(contextFor(membership, "episode_review"), (repositories) =>
      repositories.episodes.review(environmentId, episodeId, status));
    return this.listEpisodes(accessToken, environmentId);
  }

  /** Starts a render for a date (default yesterday). The task updates the list as it runs. */
  async makeEpisode(accessToken: string | undefined, environmentId: string, localDate: string | undefined): Promise<void> {
    const membership = await this.#reviewer(accessToken, environmentId);
    if (this.episodes.launcher === undefined) {
      throw new UserWorldsError("forbidden", "Making episodes on demand isn't set up on this server.");
    }
    await this.episodes.launcher.start({
      organizationId: membership.organizationId,
      environmentId,
      ...(localDate ? { localDate } : {}),
    });
  }

  async #reviewer(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role !== "administrator" && membership.role !== "operator") {
      throw new UserWorldsError("forbidden", "Only the world's owner or operators can review episodes.");
    }
    return membership;
  }

  /** True when the token belongs to an administrator or operator of the world. */
  async canOperate(accessToken: string | undefined, environmentId: string): Promise<boolean> {
    try {
      const membership = await this.#membership(accessToken, environmentId);
      return membership.role === "administrator" || membership.role === "operator";
    } catch (error) {
      if (error instanceof UserWorldsError) return false;
      throw error;
    }
  }

  async #subject(accessToken: string | undefined): Promise<string> {
    if (accessToken === undefined || accessToken.length === 0) {
      throw new UserWorldsError("unauthenticated", "Sign in to continue.");
    }
    try {
      return (await this.verifier.verify(accessToken)).subject;
    } catch {
      throw new UserWorldsError("unauthenticated", "Your session has expired. Sign in again.");
    }
  }

  /**
   * A member speaks in the World's Channel. Every Mate hears it; Mates named in
   * it answer, and otherwise the Director decides who does.
   */
  async speak(accessToken: string | undefined, environmentId: string,
    input: Readonly<{ text?: unknown; mediaId?: unknown; clientId?: unknown }>): Promise<MemberWorldView> {
    await this.#speak(await this.#membership(accessToken, environmentId), environmentId, input);
    return this.getWorld(accessToken, environmentId);
  }

  /**
   * A member speaks, and is answered with the Channel's lines after `after` (the newest line their page has), their own
   * line among them, instead of the whole World: the line shows as sent as soon as it is stored (A quick Channel,
   * Requirement 4).
   */
  async speakAndRead(accessToken: string | undefined, environmentId: string,
    input: Readonly<{ text?: unknown; mediaId?: unknown; clientId?: unknown }>, after: number): Promise<ChannelPageView> {
    const membership = await this.#membership(accessToken, environmentId);
    await this.#speak(membership, environmentId, input);
    return this.#channelPage(membership, environmentId, (channel) => channel.channelAfter(environmentId, after, CHANNEL_PAGE));
  }

  async #speak(membership: MemberWorld, environmentId: string,
    input: Readonly<{ text?: unknown; mediaId?: unknown; clientId?: unknown }>): Promise<void> {
    if (membership.role === "observer") {
      throw new UserWorldsError("forbidden", "Observers can watch this world but not speak in it.");
    }
    const words = typeof input.text === "string" ? input.text.trim() : "";
    const mediaId = input.mediaId === undefined || input.mediaId === null || input.mediaId === "" ? null : input.mediaId;
    if (mediaId !== null && typeof mediaId !== "string") throw new UserWorldsError("invalid_input", PICTURE_REFUSED.not_found);
    if (words.length > 1_000) throw new UserWorldsError("invalid_input", "Say something in 1 to 1000 characters.");
    if (words.length === 0 && mediaId === null) throw new UserWorldsError("invalid_input", "Say something, or show a picture.");
    // The browser's id for the line: sent again after a failure whose answer never came, it finds the line posted.
    const clientId = input.clientId === undefined || input.clientId === null ? null : input.clientId;
    if (clientId !== null && (typeof clientId !== "string" || clientId.length === 0 || clientId.length > MAX_CLIENT_LINE_ID)) {
      throw new UserWorldsError("invalid_input", "That line's id isn't one this server reads.");
    }
    await this.runner.run(contextFor(membership, "channel_speak"), async (repositories) => {
      // A line goes out under the name its member chose for this World, and a member speaks only after choosing one.
      const me = await repositories.people.own(environmentId);
      if (me === null) throw new UserWorldsError("invalid_input", NAME_FIRST);
      // Already posted within the last ten minutes: the World as it is now is the answer.
      if (clientId !== null && await repositories.people.repeatedLine(environmentId, clientId)) return;
      if (mediaId !== null) {
        const standing = await repositories.people.memberStill(environmentId, mediaId);
        if (standing !== "usable") throw new UserWorldsError("invalid_input", PICTURE_REFUSED[standing]);
      }
      const crew = await repositories.channel.crew(environmentId);
      await postMemberMessage(repositories, {
        environmentId,
        userId: membership.userId,
        label: me.displayName,
        text: words,
        ...(mediaId === null ? {} : { mediaIds: [mediaId] }),
        mentionedMateIds: mentionedMates(words, crew),
        ...(clientId === null ? {} : { clientId }),
      });
    });
  }

  /** The signed-in member's current Membership of one World; not a member looks like no such World. */
  membershipOf(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    return this.#membership(accessToken, environmentId);
  }

  async #membership(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    const worlds = await this.directory.listWorlds(await this.#subject(accessToken));
    const membership = worlds.find((world) => world.environmentId === environmentId);
    // Not a member and no such world look the same from outside.
    if (membership === undefined) throw new UserWorldsError("not_found", "World not found.");
    return membership;
  }
}

function contextFor(
  membership: MemberWorld,
  operation: "tenant_read" | "tenant_admin" | "episode_review" | "channel_speak" | "action_approval" | "social_account_manage" | "member_profile",
): VerifiedPrincipalContext {
  return {
    principalId: membership.userId,
    principalType: "interactive_user",
    organizationRole: membership.role,
    organizationId: membership.organizationId,
    environmentIds: [membership.environmentId],
    operation,
  };
}

/** Why a picture can't go on a line, as the member is told. */
const PICTURE_REFUSED: Readonly<Record<Exclude<MemberStillStanding, "usable">, string>> = {
  not_found: "That picture isn't one you showed in this World. Choose it again.",
  old: "That picture was chosen over an hour ago. Choose it again.",
  used: "That picture is already on a line. Choose it again to show it once more.",
};

/** A picture a member sends: a JPEG within the size limit for stills, or a plain refusal. */
function jpegOf(body: unknown): Uint8Array {
  const jpeg = body instanceof Uint8Array ? body : null;
  if (jpeg === null || jpeg.length < 100 || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
    throw new UserWorldsError("invalid_input", "That picture isn't a JPEG. Try a photo or a screenshot.");
  }
  if (jpeg.length > MAX_STILL_BYTES) throw new UserWorldsError("invalid_input", "That picture is too large. Pictures are at most 1.5 MB.");
  return jpeg;
}

/** A World's proposals by the line that made them, as the Channel shows them. */
function proposalsByMessage(
  proposals: readonly Parameters<typeof proposalView>[0][],
  environmentId: string,
  steeringOf: ReadonlyMap<string, Parameters<typeof viewPicture>[1]>,
): ReadonlyMap<string, ProposalView> {
  return new Map(proposals.flatMap((action) => (action.channelMessageId === null ? [] : [[action.channelMessageId, {
    ...proposalView(action, memberStillPath(environmentId)),
    ...(steeringOf.get(action.providerId) ? { viewPictureUrl: viewPicture(action, steeringOf.get(action.providerId)) } : {}),
  }] as const])));
}

/** The repository's refusals for a member's own profile, as sentences for them. */
async function peopleQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof PeopleError) throw new UserWorldsError("invalid_input", error.message);
    throw error;
  }
}

/** Definer functions raise 22023 with a message written for the maker. */
async function makerQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const pgError = error as { code?: string; message?: string };
    // 22023 is a definer function's own message; 23514 is the registry's check on a way to connect.
    if ((pgError.code === "22023" || pgError.code === "23514") && typeof pgError.message === "string") {
      throw new UserWorldsError("invalid_input", capitalize(pgError.message));
    }
    throw error;
  }
}

/** The database's own refusals for a social account or post, as sentences for the maker. */
async function socialQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await makerQuery(run);
  } catch (error) {
    const pgError = error as { code?: string; message?: string };
    if (pgError.code === "P0002" && typeof pgError.message === "string") throw new UserWorldsError("invalid_input", sentence(pgError.message));
    if (pgError.code === "23505") throw new UserWorldsError("invalid_input", "That episode already has a post for that account.");
    if (pgError.code === "42501") throw new UserWorldsError("forbidden", "You can't do that for this World.");
    throw error;
  }
}

function capitalize(message: string): string {
  const trimmed = message.trim();
  return trimmed.length === 0 ? trimmed : `${trimmed[0]?.toUpperCase()}${trimmed.slice(1)}${trimmed.endsWith(".") ? "" : "."}`;
}

/** A database message as a sentence for the owner. */
function sentence(message: string): string {
  const text = message.trim();
  return text.length === 0 ? "That action can't run." : `${text.charAt(0).toUpperCase()}${text.slice(1)}${/[.!?]$/u.test(text) ? "" : "."}`;
}

/** What a Mate's device is and can do, in a line or two, for drafting its character: its model and its abilities. */
export function deviceForDraft(
  alias: string,
  model: Readonly<{ manufacturer: string; model: string; capabilities: readonly Readonly<{ summary?: string }>[] }>,
): string {
  const abilities = model.capabilities.map((capability) => capability.summary?.trim() ?? "").filter(Boolean);
  return `${alias} (${model.manufacturer} ${model.model}).${abilities.length > 0 ? ` It can: ${abilities.join(" ")}` : ""}`.slice(0, 1_500);
}
