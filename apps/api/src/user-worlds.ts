import { randomUUID } from "node:crypto";
import { DeviceActionError, MovementCapabilityError, ReturnPolicyError } from "@dead-reckoning/postgres";
import { parseOwnerReturnRequest, returnPolicyFor, returnPolicyView, ReturnPolicyInputError, type ReturnPolicyView } from "./return-policy.js";
import type {
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorldSetupRepository,
  WorldMode,
  OperatingHours,
} from "@dead-reckoning/postgres";

import {
  matePortraitPrompt, mentionedMates, parseWorldTheme, PortraitError, validateWorldTheme, WorldThemeError,
  type PortraitPainter, type WorldTheme, type WorldThemeDesign,
} from "@dead-reckoning/application";

import { deviceActionView, GATEWAY_ONLINE_MS, projectWorld, proposalView, type WorldView } from "./animates-world.js";
import { installCommand, newPairingCode } from "./controllers.js";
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
import { isImageId, memberImagePath, memberStillPath, themeView, type SkinImage, type SkinImageStore, type ThemeView } from "./skin-images.js";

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

export type ModelProposal = Readonly<{
  manufacturer: string;
  model: string;
  category: string;
  /** One of the registry's device types; the database refuses any other. */
  type: string;
  connectionType: "direct" | "vendor_cloud" | "local_bridge" | null;
  connectionDetail: string;
  capabilities: readonly Readonly<{ name: string; kind: "read" | "physical_action"; summary: string; command?: unknown; sensitive?: unknown; reports?: unknown; action?: unknown; verbs?: unknown }>[];
  notes: string;
  /** Ways to connect the model, only ever reached through a gateway; none for most proposals. */
  connections: readonly Readonly<Record<string, unknown>>[];
}>;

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
  proposeModel(subject: string, proposal: ModelProposal): Promise<Readonly<{ id: string }>>;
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

  async proposeModel(subject: string, proposal: ModelProposal): Promise<Readonly<{ id: string }>> {
    const result = await makerQuery(() => this.database.query<{ id: string }>(
      "SELECT catalog.propose_device_model($1, $2, $3, $4, $5, $6, $7::jsonb, $8, $9::jsonb, $10) AS id",
      [subject, proposal.manufacturer, proposal.model, proposal.category, proposal.connectionType,
        proposal.connectionDetail, JSON.stringify(proposal.capabilities), proposal.notes, JSON.stringify(proposal.connections), proposal.type],
    ));
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Proposal returned no model");
    return { id };
  }
}

export type UserWorldsErrorCode = "unauthenticated" | "not_found" | "forbidden" | "invalid_input";

const DEVICE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
/** The longest capability name the switch route accepts; the registry's names are far shorter. */
const MAX_CAPABILITY_NAME = 100;

export class UserWorldsError extends Error {
  constructor(readonly code: UserWorldsErrorCode, message: string) {
    super(message);
    this.name = "UserWorldsError";
  }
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
  }>;
}>;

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

  async proposeModel(accessToken: string | undefined, input: Readonly<Record<string, unknown>>): Promise<Readonly<{ id: string }>> {
    const subject = await this.#subject(accessToken);
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const connection = text(input.connectionType);
    const capabilities = Array.isArray(input.capabilities) ? input.capabilities : [];
    return this.directory.proposeModel(subject, {
      manufacturer: text(input.manufacturer),
      model: text(input.model),
      category: text(input.category),
      // No type means Other, as the nine-argument registry function gives; the database refuses any other unknown value.
      type: typeof input.type === "string" ? input.type : "other",
      connectionType: connection === "direct" || connection === "vendor_cloud" || connection === "local_bridge" ? connection : null,
      connectionDetail: text(input.connectionDetail),
      capabilities: capabilities.map((item) => {
        const capability = (item ?? {}) as Record<string, unknown>;
        // A Control's command, its sensitive mark and an event's mark pass through; the registry check refuses a bad one.
        return {
          name: text(capability.name).trim(),
          kind: capability.kind === "physical_action" ? "physical_action" as const : "read" as const,
          summary: text(capability.summary).trim(),
          ...(capability.command === undefined ? {} : { command: capability.command }),
          ...(capability.sensitive === undefined ? {} : { sensitive: capability.sensitive }),
          ...(capability.reports === undefined ? {} : { reports: capability.reports }),
          // An action's entry passes through as it does a command; the registry check refuses a bad one.
          ...(capability.action === undefined ? {} : { action: capability.action }),
          // What it does passes through the same way; the registry check refuses a bad list.
          ...(capability.verbs === undefined ? {} : { verbs: capability.verbs }),
        };
      }),
      notes: text(input.notes),
      connections: gatewayWay(input.gateway),
    });
  }

  async getWorld(accessToken: string | undefined, environmentId: string): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    const { snapshot, actions, proposals } = await this.runner.run(contextFor(membership, "tenant_read"), async (repositories) => ({
      snapshot: await repositories.world.loadWorkspace(environmentId),
      actions: await repositories.deviceActions.latest(environmentId),
      proposals: await repositories.deviceActions.proposals(environmentId),
    }));
    if (snapshot === null) throw new UserWorldsError("not_found", "World not found.");
    // The warning is for members who may edit the setup, and shown on every load for the rest of the local day.
    const spendWarning = membership.role === "administrator" && typeof snapshot.environment.spendAlarm === "number"
      ? await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) => repositories.worldSetup.spendWarning(environmentId))
      : null;
    const world = projectWorld(snapshot, memberImagePath(environmentId), new Date(), memberStillPath(environmentId));
    const lastActions = new Map(actions.map((action) => [action.providerId, deviceActionView(action)]));
    const byMessage = new Map(proposals.flatMap((action) => (action.channelMessageId === null ? [] : [[action.channelMessageId, proposalView(action, memberStillPath(environmentId))] as const])));
    return {
      ...world,
      smallWorld: {
        ...world.smallWorld,
        channel: world.smallWorld.channel.map((entry) => ({ ...entry, proposal: byMessage.get(entry.id) ?? null })),
        devices: world.smallWorld.devices.map((device) => ({ ...device, lastAction: lastActions.get(device.id) ?? null })),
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
      },
    };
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

  /** The owner hides one read capability of a device from its card and from the Mates, or shows it again. */
  async setCapabilityHidden(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    capability: string,
    hidden: unknown,
  ): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    if (!DEVICE_ID.test(providerId) || capability.length > MAX_CAPABILITY_NAME) {
      throw new UserWorldsError("invalid_input", "That is not a device and capability of this world.");
    }
    if (typeof hidden !== "boolean") throw new UserWorldsError("invalid_input", "Say whether to hide it or show it.");
    await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
      repositories.worldSetup.setCapabilityHidden(environmentId, providerId, capability, hidden));
    return this.getWorld(accessToken, environmentId);
  }

  /** The owner turns one physical capability On or Off. Off expires its waiting actions; approval is not touched. */
  async setCapabilitySwitch(
    accessToken: string | undefined,
    environmentId: string,
    providerId: string,
    capability: string,
    enabled: unknown,
  ): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    // A malformed id or name is the caller's mistake (400), not a database error (500).
    if (!DEVICE_ID.test(providerId) || capability.length > MAX_CAPABILITY_NAME) {
      throw new UserWorldsError("invalid_input", "That is not a device and capability of this world.");
    }
    if (typeof enabled !== "boolean") throw new UserWorldsError("invalid_input", "Say whether to switch it on or off.");
    try {
      await this.runner.run(contextFor(membership, "action_approval"), (repositories) =>
        repositories.deviceActions.setSwitch(environmentId, providerId, capability, enabled));
    } catch (error) {
      if (error instanceof DeviceActionError) {
        throw new UserWorldsError(error.code === "not_allowed" ? "forbidden" : error.code === "not_found" ? "not_found" : "invalid_input", sentence(error.message));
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

  /** Saves a drafted portrait as the Mate's, or removes it with null; the replaced picture is deleted. */
  async saveMatePortrait(accessToken: string | undefined, environmentId: string, mateId: string, imageId: unknown): Promise<MemberWorldView> {
    const membership = await this.#owner(accessToken, environmentId);
    if (this.skins === undefined) throw new UserWorldsError("forbidden", "Portraits aren't set up on this server.");
    const next = imageId === null ? null : typeof imageId === "string" && isImageId(imageId) ? imageId : undefined;
    if (next === undefined) throw new UserWorldsError("invalid_input", "That picture isn't one of this world's.");
    const picture = (id: string) => ({ organizationId: membership.organizationId, environmentId, imageId: id });
    // Keeping it moves the draft into the World's pictures, and fails for anyone else's id.
    if (next !== null && !(await this.skins.images.keep(picture(next)))) {
      throw new UserWorldsError("invalid_input", "That picture isn't one of this world's.");
    }
    let previous: string | null;
    try {
      previous = await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) =>
        repositories.worldSetup.setMatePortrait(environmentId, mateId, next));
    } catch (failure) {
      if (next !== null) await this.skins.images.remove(picture(next)).catch(() => undefined);
      throw failure;
    }
    if (previous !== null && previous !== next) await this.skins.images.remove(picture(previous)).catch(() => undefined);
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
    if (next !== null && !(await this.skins?.images.keep(picture(next)))) {
      throw new UserWorldsError("invalid_input", "That background picture isn't one of this world's.");
    }
    const prompt = input !== null && typeof input.prompt === "string" ? input.prompt.trim() : null;
    let view: MemberWorldView;
    try {
      view = await this.setup(accessToken, environmentId, (setup) => setup.setTheme(environmentId, theme, theme === null ? null : prompt));
    } catch (failure) {
      if (next !== null && next !== previous) await this.skins?.images.remove(picture(next)).catch(() => undefined);
      throw failure;
    }
    // The replaced picture is no longer shown anywhere.
    if (previous !== null && previous !== next) await this.skins?.images.remove(picture(previous)).catch(() => undefined);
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

  /** A skin picture for members of the world; drafts only for its owner, who designed them. */
  async skinImage(accessToken: string | undefined, environmentId: string, imageId: string): Promise<SkinImage | null> {
    const membership = await this.#membership(accessToken, environmentId);
    if (this.skins === undefined || !isImageId(imageId)) return null;
    return this.skins.images.read(
      { organizationId: membership.organizationId, environmentId, imageId },
      { includeDraft: membership.role === "administrator" },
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
    const records = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.episodes.list(environmentId));
    return records.map(projectEpisode);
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
  async speak(accessToken: string | undefined, environmentId: string, input: unknown): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role === "observer") {
      throw new UserWorldsError("forbidden", "Observers can watch this world but not speak in it.");
    }
    const words = typeof input === "string" ? input.trim() : "";
    if (words.length === 0 || words.length > 1_000) {
      throw new UserWorldsError("invalid_input", "Say something in 1 to 1000 characters.");
    }
    await this.runner.run(contextFor(membership, "channel_speak"), async (repositories) => {
      const crew = await repositories.channel.crew(environmentId);
      await postMemberMessage(repositories, {
        environmentId,
        userId: membership.userId,
        label: membership.role === "administrator" ? "Owner" : "Member",
        text: words,
        mentionedMateIds: mentionedMates(words, crew),
      });
    });
    return this.getWorld(accessToken, environmentId);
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
  operation: "tenant_read" | "tenant_admin" | "episode_review" | "channel_speak" | "action_approval",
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

/**
 * The one way to connect a proposal may carry: through a gateway, by a protocol,
 * with each protocol feature mapped to one of the model's capabilities. The
 * names are the protocol's own, never ones fixed here; the registry checks them.
 */
function gatewayWay(value: unknown): readonly Readonly<Record<string, unknown>>[] {
  if (value === undefined || value === null) return [];
  const { protocol, features, defaults } = value as { protocol?: unknown; features?: unknown; defaults?: unknown };
  const entries = (object: unknown) => (object !== null && typeof object === "object" && !Array.isArray(object)
    ? Object.entries(object as Record<string, unknown>) : []);
  const mapped = Object.fromEntries(entries(features).filter(([, capability]) => typeof capability === "string" && capability !== ""));
  if (typeof protocol !== "string" || protocol === "") throw new UserWorldsError("invalid_input", "Choose the protocol the gateway uses.");
  if (Object.keys(mapped).length === 0) throw new UserWorldsError("invalid_input", "Map at least one of the protocol's features to a capability.");
  const given = Object.fromEntries(entries(defaults).filter(([, item]) => typeof item === "string" || typeof item === "number"));
  return [{
    via: "wifi", reachedBy: ["gateway"], protocol, summary: "Over Wi-Fi, through a gateway at home.",
    features: mapped, ...(Object.keys(given).length === 0 ? {} : { defaults: given }),
  }];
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
