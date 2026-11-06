import type {
  TenantTransactionRunner,
  TimelineRecord,
  VerifiedPrincipalContext,
  WorkspaceSnapshot,
} from "@dead-reckoning/postgres";

import { parseWorldTheme } from "@dead-reckoning/application";
import { publicImagePath, themeView, type SkinImage, type SkinImageStore, type ThemeView } from "./skin-images.js";

import type { MissionControlView } from "./mission-control.js";
import type { EpisodeMedia } from "./episodes.js";

export type ConnectionType = "direct" | "vendor_cloud" | "local_bridge";
export type CapabilityStatus = "available" | "unverified" | "unavailable" | "not_connected";
type Kind = "sense" | "action";

export type WorldView = Readonly<{
  platform: Readonly<{ name: string; tagline: string }>;
  /** The world's skin, or null for the default look. */
  theme: ThemeView | null;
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
      embodimentLabel: string;
      deviceIds: readonly string[];
    }>[];
    devices: readonly Readonly<{
      id: string;
      alias: string;
      placement: string;
      model: Readonly<{ id: string; manufacturer: string; model: string; category: string; connection: ConnectionType | null }>;
      capabilities: readonly Readonly<{ name: string; kind: Kind; summary: string; status: CapabilityStatus; detail: string }>[];
      /** When the device last sent an Observation, or null if it never has. */
      lastReportedAt: string | null;
    }>[];
    timeline: readonly TimelineEntry[];
    grants: readonly Readonly<{ mateId: string; deviceId: string; capability: string }>[];
    episodes: readonly PublicEpisode[];
  }>;
  registry: readonly Readonly<{
    id: string;
    manufacturer: string;
    model: string;
    category: string;
    connection: ConnectionType | null;
    connectionDetail: string;
    capabilities: readonly Readonly<{ name: string; kind: Kind; summary: string }>[];
    notes: string;
    origin: "curated" | "proposed";
    /** Capabilities that passed a test on at least one real device. */
    provenCapabilities: number;
  }>[];
}>;

export type PublicEpisode = Readonly<{
  id: string;
  dayNumber: number;
  title: string;
  summary: string;
  status: string;
  localDate: string;
  seconds: number | null;
}>;

export type TimelineEntry = Readonly<{
  id: string;
  at: string;
  /** A device report, or one typed into Mission Control. */
  genuine: boolean;
  source: string;
  summary: string;
  lines: readonly Readonly<{ mateName: string; text: string }>[];
}>;

/**
 * Experiences are product features shipped with Animates, so they are code.
 * Which one a workspace runs is workspace data (environment.experience).
 */
const EXPERIENCES = [
  {
    id: "dead_reckoning",
    name: "Dead Reckoning",
    route: "/dead-reckoning",
    summary: "A lightning strike wakes forgotten machines in a forest cottage at Halloween. Moulder and Scullery try to understand the world through real cameras and sensors.",
  },
  {
    id: "cottage_guardian",
    name: "Cottage Guardian",
    route: null,
    summary: "The same crew and devices turn an external alert into a plain, useful assessment of the empty cottage.",
  },
] as const;

export interface WorldService {
  getWorld(authentication: MissionControlView["authentication"]): Promise<WorldView>;
  /** A short-lived link to an approved episode of the public world. */
  episodeVideo?(episodeId: string, download: boolean): Promise<Readonly<{ url: string; expiresInSeconds: number }>>;
  /** The public world's saved skin picture, and nothing else. */
  skinImage?(imageId: string): Promise<SkinImage | null>;
}

export class WorkspaceUnavailableError extends Error {
  constructor() {
    super("The workspace is not available to this viewer.");
    this.name = "WorkspaceUnavailableError";
  }
}

/** Reads one workspace from PostgreSQL under row-level security. */
export class PgWorldService implements WorldService {
  constructor(
    private readonly runner: TenantTransactionRunner,
    private readonly viewer: VerifiedPrincipalContext,
    private readonly environmentId: string,
    private readonly media?: EpisodeMedia,
    private readonly images?: SkinImageStore,
  ) {}

  async getWorld(): Promise<WorldView> {
    const { snapshot, episodes } = await this.runner.run(this.viewer, async (repositories) => ({
      snapshot: await repositories.world.loadWorkspace(this.environmentId),
      // The public only sees episodes the owner approved.
      episodes: await repositories.episodes.list(this.environmentId, { approvedOnly: true }),
    }));
    if (snapshot === null) throw new WorkspaceUnavailableError();
    const world = projectWorld(snapshot, publicImagePath);
    return {
      ...world,
      smallWorld: {
        ...world.smallWorld,
        episodes: episodes.flatMap((episode) => (episode.dayNumber === null || episode.title === null ? [] : [{
          id: episode.id,
          dayNumber: episode.dayNumber,
          title: episode.title,
          summary: episode.summary ?? "",
          status: episode.status,
          localDate: episode.localDate,
          seconds: episode.seconds,
        }])),
      },
    };
  }

  async skinImage(imageId: string): Promise<SkinImage | null> {
    if (this.images === undefined) return null;
    const snapshot = await this.runner.run(this.viewer, (repositories) => repositories.world.loadWorkspace(this.environmentId));
    const theme = parseWorldTheme(snapshot?.environment.theme ?? null);
    // Only the picture the owner saved; previews never become public.
    if (theme?.backdrop?.imageId !== imageId) return null;
    return this.images.read(
      { organizationId: this.viewer.organizationId, environmentId: this.environmentId, imageId },
      { includeDraft: false },
    );
  }

  async episodeVideo(episodeId: string, download: boolean): Promise<Readonly<{ url: string; expiresInSeconds: number }>> {
    const record = await this.runner.run(this.viewer, (repositories) =>
      repositories.episodes.find(this.environmentId, episodeId));
    if (record === null || record.status !== "approved" || record.videoKey === null || this.media === undefined) {
      throw new WorkspaceUnavailableError();
    }
    return { url: await this.media.videoUrl(record.videoKey, download), expiresInSeconds: 300 };
  }
}

/** Builds a read-only viewer context for a public workspace from configuration. */
export function publicViewerFromEnvironment(environment: NodeJS.ProcessEnv): Readonly<{
  viewer: VerifiedPrincipalContext;
  environmentId: string;
}> | undefined {
  const principalId = environment.ANIMATES_VIEWER_USER_ID;
  const organizationId = environment.ANIMATES_ORGANIZATION_ID;
  const environmentId = environment.ANIMATES_ENVIRONMENT_ID;
  if (!principalId || !organizationId || !environmentId) return undefined;
  return {
    environmentId,
    viewer: {
      principalId,
      principalType: "interactive_user",
      organizationRole: "observer",
      organizationId,
      environmentIds: [environmentId],
      operation: "tenant_read",
    },
  };
}

/** Projects a workspace for a page; `imagePath` says where this viewer loads the skin's picture. */
export function projectWorld(snapshot: WorkspaceSnapshot, imagePath: (imageId: string) => string): WorldView {
  const models = new Map(snapshot.registry.map((model) => [model.id, model]));
  const lastReports = new Map(snapshot.deviceReports.map((report) => [report.providerId, report.lastReportedAt]));
  const mateNames = new Map(snapshot.mates.map((mate) => [mate.id, mate.name]));
  const devices = snapshot.devices.map((device) => {
    const model = models.get(device.modelId);
    const summaries = new Map((model?.capabilities ?? []).map((capability) => [capability.name, capability.summary ?? capability.name]));
    return {
      id: device.providerId,
      alias: device.alias,
      placement: device.placement ?? "",
      model: {
        id: model?.slug ?? device.modelId,
        manufacturer: model?.manufacturer ?? "Unknown",
        model: model?.model ?? "Unknown model",
        category: model?.category ?? "",
        connection: model?.connectionType ?? null,
      },
      capabilities: snapshot.capabilities
        .filter((capability) => capability.providerId === device.providerId)
        .map((capability) => ({
          name: capability.name,
          kind: toKind(capability.kind),
          summary: summaries.get(capability.name) ?? capability.name,
          status: device.status === "active" ? capability.status : "not_connected" as CapabilityStatus,
          detail: device.status === "active"
            ? capability.observedResult ?? ""
            : "Not connected to Animates yet.",
        })),
      lastReportedAt: lastReports.get(device.providerId) ?? null,
    };
  });

  const experience = snapshot.environment.experience;
  return {
    theme: themeView(parseWorldTheme(snapshot.environment.theme), imagePath),
    platform: {
      name: "Animates",
      tagline: "Persistent AI characters that share senses, borrow abilities, and remember what happened.",
    },
    worlds: EXPERIENCES.map((item) => ({
      id: item.id,
      name: item.name,
      status: item.route !== null && item.id === experience ? "live" as const : "planned" as const,
      featured: item.id === experience,
      route: item.id === experience ? item.route : null,
      summary: item.summary,
    })),
    smallWorld: {
      name: snapshot.environment.name,
      description: snapshot.environment.description ?? "",
      mates: snapshot.mates.map((mate) => ({
        id: mate.id,
        name: mate.name,
        identitySummary: mate.identitySummary,
        traits: mate.traits,
        embodimentLabel: mate.embodimentLabel ?? "No body yet",
        deviceIds: [...new Set(snapshot.grants.filter((grant) => grant.mateId === mate.id).map((grant) => grant.providerId))],
      })),
      devices,
      timeline: snapshot.timeline.flatMap((item) => toTimelineEntry(item, mateNames)),
      grants: snapshot.grants.map((grant) => ({
        mateId: grant.mateId,
        deviceId: grant.providerId,
        capability: grant.capabilityName,
      })),
      episodes: [],
    },
    registry: snapshot.registry.map((model) => ({
      id: model.slug ?? model.id,
      manufacturer: model.manufacturer,
      model: model.model,
      category: model.category ?? "",
      connection: model.connectionType,
      connectionDetail: model.connectionDetail ?? "",
      capabilities: model.capabilities.map((capability) => ({
        name: capability.name,
        kind: toKind(capability.kind),
        summary: capability.summary ?? capability.name,
      })),
      notes: model.notes ?? "",
      origin: model.origin,
      provenCapabilities: model.provenCapabilities,
    })),
  };
}

function toTimelineEntry(item: TimelineRecord, mateNames: ReadonlyMap<string, string>): TimelineEntry[] {
  if (item.kind === "observation") {
    return [{
      id: item.id,
      at: item.at,
      genuine: true,
      source: item.providerAlias,
      summary: item.summary ?? `${item.observationType.replaceAll("_", " ")} from ${item.providerAlias}`,
      lines: [],
    }];
  }
  // Turn records were validated when written; skip any that no longer parse.
  const record = item.record as {
    observation?: { summary?: unknown; provider?: { displayAlias?: unknown } };
    interpretations?: { mateId?: unknown; content?: { text?: unknown }[] }[];
  } | null;
  const summary = record?.observation?.summary;
  if (typeof summary !== "string") return [];
  const genuine = item.inputKind === "genuine_physical";
  const alias = record?.observation?.provider?.displayAlias;
  return [{
    id: item.id,
    at: item.at,
    genuine,
    source: genuine && typeof alias === "string" ? alias : "Typed in Mission Control",
    summary,
    lines: (record?.interpretations ?? []).flatMap((interpretation) => {
      const text = interpretation.content?.[0]?.text;
      return typeof text === "string"
        ? [{ mateName: mateNames.get(String(interpretation.mateId)) ?? "A Mate", text }]
        : [];
    }),
  }];
}

function toKind(kind: string): Kind {
  return kind === "read" || kind === "query" ? "sense" : "action";
}
