import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";

import {
  EpisodeConflictError,
  ObservationIngestError,
  InvestigationCheckpointError,
  validChannelPublicFrom,
  WorldSetupError,
  type ObservationIngestResult,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import type {
  BoundedAdvanceResult,
} from "./bounded-investigation.js";

import {
  LOCAL_MISSION_CONTROL_SCOPE,
  LocalMissionControlService,
  MissionControlInputError,
  type MissionControlService,
  type MissionControlView,
  type SubmitObservationInput,
} from "./mission-control.js";
import { channelAfterCursor, channelCursor, type WorldService } from "./animates-world.js";
import { UserWorldsError, type UserWorldsService } from "./user-worlds.js";
import { AgentAccessError, type AgentAccessManagement } from "./agent-access.js";
import type { AgentReviewManagement } from "./agent-review.js";
import { ControllerError, MAX_CLIP_BYTES, MAX_STILL_BYTES, type ControllerService } from "./controllers.js";
import { MAX_RECORDING_BYTES } from "@dead-reckoning/application";
import type { GatewayService } from "./gateways.js";
import { episodeDate } from "./episodes.js";
import { isImageId, type SkinImage } from "./skin-images.js";
import { SPEECH_MIME_TYPE, SPEECH_VOICES, WorldThemeError } from "@dead-reckoning/application";
import { registerMcpRoute, type McpRouteOptions } from "./mcp/mcp-route.js";

export interface InteractiveAuthenticationBoundary {
  authenticateInteractive(input: Readonly<{
    accessToken: string;
    organizationId: string;
    environmentIds: readonly string[];
    operation: "tenant_read" | "observation_ingest";
  }>): Promise<unknown>;
}

export interface GatewayAuthenticationBoundary {
  authenticateGateway(input: Readonly<{
    token: string;
    operation: "observation_ingest" | "pending_work";
  }>): Promise<Readonly<{ context: VerifiedPrincipalContext }>>;
  resolveInvestigationPrincipals?(token: string): Promise<Readonly<{
    initiatingGateway: Readonly<{ context: VerifiedPrincipalContext }>;
    effectiveBackgroundAgent: VerifiedPrincipalContext;
  }>>;
}

export interface GatewayObservationIngestBoundary {
  ingest(
    authenticatedGateway: VerifiedPrincipalContext,
    input: unknown,
  ): Promise<ObservationIngestResult>;
}

export interface GatewayInvestigationBoundary {
  listPending(
    authenticatedGateway: VerifiedPrincipalContext,
  ): Promise<readonly Readonly<{
    investigationId: string;
    checkpointVersion: number;
  }>[] >;
  advanceOne(
    backgroundAgent: VerifiedPrincipalContext,
    request: Readonly<{
      investigationId: string;
      expectedCheckpointVersion: number;
    }>,
  ): Promise<BoundedAdvanceResult>;
}

export type CreateApiOptions = Readonly<{
  missionControl?: MissionControlService;
  world?: WorldService;
  /** Signed-in makers and the worlds they own. */
  users?: UserWorldsService;
  /** Public values the browser needs to sign in with Supabase, and the Turnstile site key when sign-in asks for a bot check. */
  publicConfig?: Readonly<{ supabaseUrl: string; supabasePublishableKey: string; captchaSiteKey?: string }>;
  /** The CloudWatch RUM app monitor the browser reports page views and a few product steps to. Absent, the browser sends nothing. */
  analytics?: Readonly<{ appMonitorId: string; region: string }>;
  /** With users configured, only this world's operators may send observations. */
  showcaseEnvironmentId?: string;
  authentication?: InteractiveAuthenticationBoundary;
  gatewayAuthentication?: GatewayAuthenticationBoundary;
  gatewayObservationIngest?: GatewayObservationIngestBoundary;
  gatewayInvestigations?: GatewayInvestigationBoundary;
  /** Boards paired to devices: pairing, recognition rules, and inventories. */
  controllers?: ControllerService;
  /** Gateways paired to a World: pairing, their devices, and what they report for them. */
  gateways?: GatewayService;
  /** The gateway program and its installer, served to a computer at home. */
  gatewayProgram?: Readonly<{ installer: string; program: string }>;
  /** The device agent and its installer, served to boards. */
  deviceAgent?: Readonly<{
    installer: string;
    agent: string;
    /** The agent's companion modules (Safe Return Home), by file name. */
    modules?: Readonly<Record<string, string>>;
  }>;
  /** This site's public origin, for the line an owner pastes on a board; otherwise from the request. */
  publicOrigin?: string;
  /** The Agent Client MCP resource at POST /mcp; absent means the route does not exist. */
  mcp?: McpRouteOptions;
  /** One trivial database query for GET /health/database; absent means no database is configured. */
  databaseCheck?: () => Promise<void>;
  /** Maker-facing Agent access management; needs `users` for the signed-in session. */
  agentAccess?: AgentAccessManagement;
  /** Deciding what an agent proposed; Administrators only, through the signed-in session. */
  agentReview?: AgentReviewManagement;
  /**
   * Local runs and tests only: accept a typed Observation with no sign-in boundary, answered from the
   * fixture flow. Off by default, so a deploy that forgets a setting refuses instead of serving fixture data.
   */
  fixtureMode?: boolean;
}>;

/** A request that took at least this long is logged with its route and time (A quick Channel, Requirement 1). */
export const SLOW_REQUEST_MS = 1_000;

export function createApi(options: CreateApiOptions = {}): FastifyInstance {
  const api = Fastify({
    logger: false,
    bodyLimit: 32 * 1024,
    // Fastify answers 414 to a path part over 100 characters before any handler runs; the switch route's own
    // 400 for an over-long capability name needs it to reach the handler.
    maxParamLength: 300,
  });
  // A quick Channel, Requirement 1: a request that took a second or more is logged with its route (never its ids,
  // words or token) and how long it took. A claim that waits for work on purpose is left out.
  api.addHook("onResponse", (request, reply, done) => {
    const route = request.routeOptions.url ?? "unmatched";
    if (reply.elapsedTime >= SLOW_REQUEST_MS && !route.endsWith("/claim")) {
      console.log(`[api] slow request: ${request.method} ${route} ${reply.statusCode} ${Math.round(reply.elapsedTime)}ms`);
    }
    done();
  });
  const missionControl = options.missionControl ?? new LocalMissionControlService();
  // The typed fixture flow answers without sign-in only with the flag on and no sign-in boundary of any kind configured.
  const fixtureReachable = options.fixtureMode === true
    && options.authentication === undefined
    && !(options.users !== undefined && options.showcaseEnvironmentId !== undefined);

  api.get("/health", async () => ({
    status: "ok",
    service: "dead-reckoning-api",
    execution: "bounded-request",
  }));

  // Deploys call this once the new version runs (infra/aws/cloud-deploy.sh). It is not the
  // container health check, so a short database outage never makes ECS replace healthy tasks.
  api.get("/health/database", async (_request, reply) => {
    reply.header("cache-control", "no-store");
    const check = options.databaseCheck;
    if (check === undefined) {
      return reply.code(503).send({ status: "error", database: "not_configured" });
    }
    let timer: NodeJS.Timeout | undefined;
    try {
      await Promise.race([
        check(),
        new Promise<never>((_resolve, reject) => {
          timer = setTimeout(() => reject(new Error("database check timed out")), 5_000);
        }),
      ]);
      return { status: "ok", database: "reachable" };
    } catch (error) {
      console.error(`[health] database check failed: ${error instanceof Error ? error.message : "unknown"}`);
      return reply.code(503).send({ status: "error", database: "unreachable" });
    } finally {
      clearTimeout(timer);
    }
  });

  api.get("/api/world", async (request, reply) => {
    if (options.world === undefined) {
      return reply.code(503).send({ status: "error", message: "The Animates world view is not configured." });
    }
    // The World view reads real records from PostgreSQL; with no boundary configured it is public, not fixture data.
    const authentication = await authenticateRequest(request, options.authentication, "tenant_read", true);
    if (authentication === undefined) {
      return reply.code(401).send(authenticationError());
    }
    try {
      return await options.world.getWorld(authentication);
    } catch (error) {
      // The response stays generic; the log says what failed.
      console.error(`[api/world] ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
      return reply.code(503).send(serviceError());
    }
  });

  // Earlier lines of the public world's Channel, read the way the World itself is.
  api.get<{ Querystring: { before?: string } }>("/api/world/channel", async (request, reply) => {
    if (options.world?.channelBefore === undefined) {
      return reply.code(503).send({ status: "error", message: "The Animates world view is not configured." });
    }
    const authentication = await authenticateRequest(request, options.authentication, "tenant_read", true);
    if (authentication === undefined) return reply.code(401).send(authenticationError());
    const before = channelCursor(request.query.before);
    if (before === null) return reply.code(400).send({ status: "error", message: "Say which line to read before." });
    try {
      return await options.world.channelBefore(before);
    } catch (error) {
      console.error(`[api/world/channel] ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
      return reply.code(503).send(serviceError());
    }
  });

  api.get<{ Params: { episodeId: string }; Querystring: { download?: string } }>(
    "/api/world/episodes/:episodeId/video",
    async (request, reply) => {
      if (options.world?.episodeVideo === undefined) return reply.code(404).send({ status: "error", message: "Not found." });
      try {
        return await options.world.episodeVideo(request.params.episodeId, request.query.download === "1");
      } catch {
        return reply.code(404).send({ status: "error", message: "That episode isn't available." });
      }
    },
  );


  api.get<{ Params: { file: string } }>("/api/world/skin/:file", async (request, reply) => {
    const imageId = request.params.file.replace(/\.jpg$/u, "");
    const image = options.world?.skinImage !== undefined && isImageId(imageId)
      ? await options.world.skinImage(imageId).catch(() => null)
      : null;
    if (image === null) return reply.code(404).send({ status: "error", message: "Not found." });
    // A picture never changes under its id.
    return sendImage(reply, image, "public, max-age=31536000, immutable");
  });

  // A still a public line of the public world's Channel shows (Choose when the Channel is public, Requirement 3.6).
  api.get<{ Params: { file: string } }>("/api/world/stills/:file", async (request, reply) => {
    const image = options.world?.still !== undefined
      ? await options.world.still(request.params.file.replace(/\.jpg$/u, "")).catch(() => null)
      : null;
    if (image === null) return reply.code(404).send({ status: "error", message: "Not found." });
    // Kept only briefly, so a still stops being served soon after the owner makes the Channel private or moves its time
    // later (Choose when the Channel is public).
    return sendImage(reply, image, "public, max-age=300");
  });

  // A clip a public line of the public world's Channel shows (Camera detections with clips, Requirement 9).
  api.get<{ Params: { clipId: string } }>("/api/world/clips/:clipId", async (request, reply) => {
    const clip = options.world?.clip !== undefined
      ? await options.world.clip(request.params.clipId).catch(() => null)
      : null;
    if (clip === null) return reply.code(404).send({ status: "error", message: "Not found." });
    // The link expires, so the answer is never kept.
    return reply.header("cache-control", "no-store").send(clip);
  });

  api.get("/api/config", async () => ({
    auth: options.publicConfig ?? null,
    ...(options.analytics ? { analytics: options.analytics } : {}),
    // Said only when the fixture flow is reachable, so anyone checking a deploy can see fixture data is being served.
    ...(fixtureReachable ? { fixtureMode: true as const } : {}),
  }));

  if (options.mcp !== undefined) registerMcpRoute(api, options.mcp);
  if (options.users !== undefined) registerUserWorldRoutes(api, options.users, options.publicOrigin);
  if (options.users !== undefined && options.agentAccess !== undefined) {
    registerAgentAccessRoutes(api, options.agentAccess, options.publicOrigin, options.agentReview);
  }
  registerControllerRoutes(api, options);
  registerGatewayRoutes(api, options);

  api.post<{ Body: SubmitObservationInput }>(
    "/api/observations",
    async (request, reply) => {
      let authentication: MissionControlView["authentication"] | undefined;
      if (options.users !== undefined && options.showcaseEnvironmentId !== undefined) {
        // Model calls cost money and write the world's history: members only.
        try {
          authentication = await options.users.canOperate(bearerToken(request), options.showcaseEnvironmentId)
            ? "authenticated"
            : undefined;
        } catch (error) {
          logFailure("observations/sign-in", error);
          return reply.code(503).send(serviceError());
        }
        if (authentication === undefined) {
          return reply.code(401).send({
            status: "error",
            message: "Sign in as a member of this world to send it an observation.",
          });
        }
      } else if (options.authentication === undefined && !fixtureReachable) {
        // No sign-in boundary and no fixture mode: never fall back to fixture data.
        return reply.code(401).send({
          status: "error",
          message: "Typed observations need a signed-in member.",
        });
      } else {
        authentication = await authenticateRequest(
          request,
          options.authentication,
          "observation_ingest",
          fixtureReachable,
        );
      }
      if (authentication === undefined) {
        return reply.code(401).send(authenticationError());
      }

      try {
        return await missionControl.submitObservation(request.body, authentication);
      } catch (error) {
        if (error instanceof MissionControlInputError) {
          return reply.code(400).send({ status: "error", message: error.message });
        }
        logFailure("observations", error);
        return reply.code(503).send(serviceError());
      }
    },
  );

  api.put<{ Body: unknown }>(
    "/api/gateway/observations",
    async (request, reply) => {
      const gateway = await authenticateGatewayRequest(
        request,
        options.gatewayAuthentication,
        "observation_ingest",
      );
      if (gateway === undefined) {
        return reply.code(401).send(authenticationError());
      }
      if (options.gatewayObservationIngest === undefined) {
        return reply.code(503).send(serviceError());
      }

      try {
        const result = await options.gatewayObservationIngest.ingest(
          gateway.context,
          request.body,
        );
        if (
          result.disposition === "created"
          && result.observation.providerKind === "installed_device"
          && missionControl.acceptGenuineObservation !== undefined
        ) {
          await missionControl.acceptGenuineObservation(
            result.observation,
            "authenticated",
          );
        }
        return reply
          .code(result.disposition === "created" ? 201 : 200)
          .send(result);
      } catch (error) {
        if (error instanceof ObservationIngestError) {
          const statusCode = error.code === "invalid_envelope"
            ? 400
            : error.code === "provider_not_found"
              ? 404
              : error.code === "principal_not_authorized"
                ? 403
                : 409;
          return reply.code(statusCode).send({
            status: "error",
            code: error.code,
            message: error.message,
          });
        }
        logFailure("gateway/observations", error);
        return reply.code(503).send(serviceError());
      }
    },
  );

  api.get<{ Params: { environmentId: string } }>(
    "/api/gateway/environments/:environmentId/pending-work",
    async (request, reply) => {
      const gateway = await authenticateGatewayRequest(
        request,
        options.gatewayAuthentication,
        "pending_work",
      );
      if (gateway === undefined) {
        return reply.code(401).send(authenticationError());
      }
      if (
        gateway.context.environmentIds.length !== 1
        || gateway.context.environmentIds[0] !== request.params.environmentId
      ) {
        return reply.code(403).send(authenticationError());
      }
      if (options.gatewayInvestigations === undefined) {
        return reply.code(503).send(serviceError());
      }

      try {
        return await options.gatewayInvestigations.listPending(gateway.context);
      } catch (error) {
        return sendInvestigationError(reply, error);
      }
    },
  );

  api.post<{
    Params: { investigationId: string };
    Body: { expectedCheckpointVersion?: unknown };
  }>(
    "/api/gateway/investigations/:investigationId/advance",
    async (request, reply) => {
      const token = bearerToken(request);
      if (
        token === undefined
        || options.gatewayAuthentication?.resolveInvestigationPrincipals === undefined
      ) {
        return reply.code(401).send(authenticationError());
      }
      if (options.gatewayInvestigations === undefined) {
        return reply.code(503).send(serviceError());
      }

      let principals: Awaited<ReturnType<NonNullable<
        GatewayAuthenticationBoundary["resolveInvestigationPrincipals"]
      >>>;
      try {
        principals = await options.gatewayAuthentication.resolveInvestigationPrincipals(token);
      } catch {
        return reply.code(401).send(authenticationError());
      }

      const expectedCheckpointVersion = request.body?.expectedCheckpointVersion;
      if (!Number.isSafeInteger(expectedCheckpointVersion) || (expectedCheckpointVersion as number) < 1) {
        return reply.code(400).send({
          status: "error",
          message: "expectedCheckpointVersion must be a positive safe integer",
        });
      }

      try {
        const result = await options.gatewayInvestigations.advanceOne(
          principals.effectiveBackgroundAgent,
          {
            investigationId: request.params.investigationId,
            expectedCheckpointVersion: expectedCheckpointVersion as number,
          },
        );
        return reply.code(200).send(result);
      } catch (error) {
        return sendInvestigationError(reply, error);
      }
    },
  );

  return api;
}

type WorldParams = { environmentId: string };

function registerUserWorldRoutes(api: FastifyInstance, users: UserWorldsService, publicOrigin: string | undefined): void {
  const send = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof UserWorldsError) {
        const code = { unauthenticated: 401, not_found: 404, forbidden: 403, invalid_input: 400 }[error.code];
        return reply.code(code).send({ status: "error", message: error.message });
      }
      if (error instanceof WorldThemeError) {
        return reply.code(422).send({ status: "error", message: error.message });
      }
      if (error instanceof EpisodeConflictError) {
        return reply.code(409).send({ status: "error", message: error.message });
      }
      if (error instanceof WorldSetupError) {
        const code = { invalid_input: 400, not_found: 404, conflict: 409, not_authorized: 403 }[error.code];
        return reply.code(code).send({ status: "error", message: error.message });
      }
      logFailure("worlds", error);
      return reply.code(503).send({ status: "error", message: "Animates is temporarily unavailable." });
    }
  };

  api.get("/api/me/worlds", (request, reply) =>
    send(reply, async () => ({ worlds: await users.listWorlds(bearerToken(request)) })));

  api.post<{ Body: { name?: unknown; description?: unknown; slug?: unknown } }>("/api/worlds", (request, reply) =>
    send(reply, async () => reply.code(201).send(await users.createWorld(bearerToken(request), request.body ?? {}))));


  type EpisodeParams = WorldParams & { episodeId: string };

  api.post<{ Params: WorldParams; Body: { prompt?: unknown } }>("/api/worlds/:environmentId/theme/design", (request, reply) =>
    send(reply, () => users.designWorldTheme(bearerToken(request), request.params.environmentId, request.body?.prompt)));

  api.put<{ Params: WorldParams; Body: { theme?: unknown; prompt?: unknown } }>("/api/worlds/:environmentId/theme", (request, reply) =>
    send(reply, () => users.saveWorldTheme(bearerToken(request), request.params.environmentId, request.body ?? {})));

  api.delete<{ Params: WorldParams }>("/api/worlds/:environmentId/theme", (request, reply) =>
    send(reply, () => users.saveWorldTheme(bearerToken(request), request.params.environmentId, null)));

  api.get<{ Params: WorldParams }>("/api/worlds/:environmentId/episodes", (request, reply) =>
    send(reply, async () => ({ episodes: await users.listEpisodes(bearerToken(request), request.params.environmentId) })));

  api.post<{ Params: WorldParams; Body: { localDate?: unknown } }>("/api/worlds/:environmentId/episodes", (request, reply) =>
    send(reply, async () => {
      await users.makeEpisode(bearerToken(request), request.params.environmentId, episodeDate(request.body?.localDate));
      return reply.code(202).send({ status: "started" });
    }));

  api.get<{ Params: WorldParams & { file: string } }>("/api/worlds/:environmentId/stills/:file", (request, reply) =>
    send(reply, async () => {
      const image = await users.still(bearerToken(request), request.params.environmentId, request.params.file.replace(/\.jpg$/u, ""));
      if (image === null) throw new UserWorldsError("not_found", "Not found.");
      return sendImage(reply, image, "private, max-age=86400");
    }));

  api.get<{ Params: WorldParams & { file: string } }>("/api/worlds/:environmentId/skin/:file", (request, reply) =>
    send(reply, async () => {
      const image = await users.skinImage(bearerToken(request), request.params.environmentId, request.params.file.replace(/\.jpg$/u, ""));
      if (image === null) throw new UserWorldsError("not_found", "Not found.");
      // Members only: the browser may keep it, shared caches may not.
      return sendImage(reply, image, "private, max-age=86400");
    }));

  api.get<{ Params: EpisodeParams; Querystring: { download?: string } }>(
    "/api/worlds/:environmentId/episodes/:episodeId/video",
    (request, reply) => send(reply, () => users.episodeVideo(
      bearerToken(request), request.params.environmentId, request.params.episodeId, request.query.download === "1",
    )),
  );

  api.get<{ Params: WorldParams & { clipId: string } }>(
    "/api/worlds/:environmentId/clips/:clipId",
    (request, reply) => send(reply, () => users.clipVideo(
      bearerToken(request), request.params.environmentId, request.params.clipId,
    )),
  );

  for (const [action, status] of [["approve", "approved"], ["discard", "discarded"]] as const) {
    api.post<{ Params: EpisodeParams }>(
      `/api/worlds/:environmentId/episodes/:episodeId/${action}`,
      (request, reply) => send(reply, async () => ({
        episodes: await users.reviewEpisode(bearerToken(request), request.params.environmentId, request.params.episodeId, status),
      })),
    );
  }

  // Social accounts (the owner connects them; members see them) and the posts made for each episode (a Reviewer's).
  type SocialParams = WorldParams & { platform: string };
  type PostParams = EpisodeParams & { postId: string };

  api.get<{ Params: WorldParams }>("/api/worlds/:environmentId/social", (request, reply) =>
    send(reply, async () => ({ platforms: await users.listSocial(bearerToken(request), request.params.environmentId) })));

  api.get<{ Params: SocialParams }>("/api/worlds/:environmentId/social/:platform/connect", (request, reply) =>
    send(reply, () => users.socialConnect(bearerToken(request), request.params.environmentId, request.params.platform)));

  api.post<{ Params: SocialParams; Body: { code?: unknown; state?: unknown; error?: unknown; errorDescription?: unknown } }>(
    "/api/worlds/:environmentId/social/:platform/complete",
    (request, reply) => send(reply, async () => ({
      platforms: await users.socialComplete(bearerToken(request), request.params.environmentId, request.params.platform, request.body ?? {}),
    })),
  );

  api.put<{ Params: WorldParams & { accountId: string }; Body: { mode?: unknown } }>("/api/worlds/:environmentId/social/:accountId/mode", (request, reply) =>
    send(reply, async () => ({
      platforms: await users.socialSetMode(bearerToken(request), request.params.environmentId, request.params.accountId, request.body?.mode),
    })));

  api.delete<{ Params: WorldParams & { accountId: string } }>("/api/worlds/:environmentId/social/:accountId", (request, reply) =>
    send(reply, async () => ({
      platforms: await users.socialDisconnect(bearerToken(request), request.params.environmentId, request.params.accountId),
    })));

  api.post<{ Params: EpisodeParams; Body: { accountId?: unknown } }>("/api/worlds/:environmentId/episodes/:episodeId/posts", (request, reply) =>
    send(reply, async () => ({
      episodes: await users.createPost(bearerToken(request), request.params.environmentId, request.params.episodeId, request.body?.accountId),
    })));

  api.put<{ Params: PostParams; Body: { caption?: unknown; hashtags?: unknown } }>("/api/worlds/:environmentId/episodes/:episodeId/posts/:postId", (request, reply) =>
    send(reply, async () => ({
      episodes: await users.editPost(bearerToken(request), request.params.environmentId, request.params.episodeId, request.params.postId, request.body ?? {}),
    })));

  for (const [action, run] of [
    ["approve", (token: string | undefined, p: PostParams) => users.approvePost(token, p.environmentId, p.episodeId, p.postId)],
    ["cancel", (token: string | undefined, p: PostParams) => users.cancelPost(token, p.environmentId, p.episodeId, p.postId)],
  ] as const) {
    api.post<{ Params: PostParams }>(`/api/worlds/:environmentId/episodes/:episodeId/posts/:postId/${action}`, (request, reply) =>
      send(reply, async () => ({ episodes: await run(bearerToken(request), request.params) })));
  }

  api.get<{ Params: WorldParams }>("/api/worlds/:environmentId", (request, reply) =>
    send(reply, () => users.getWorld(bearerToken(request), request.params.environmentId)));

  api.patch<{ Params: WorldParams; Body: { name?: unknown; description?: unknown; timeZone?: unknown; channelPublicFrom?: unknown } }>(
    "/api/worlds/:environmentId",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, async (setup) => {
      // Choose when the Channel is public: absent leaves it as it is, null makes it private, and a time is checked before
      // anything is saved (Requirement 2.5). Only the owner gets here (Requirement 2.4).
      const publicFrom = request.body?.channelPublicFrom;
      const from = publicFrom === undefined || publicFrom === null ? publicFrom : validChannelPublicFrom(publicFrom);
      await setup.updateWorld(request.params.environmentId, {
        name: stringField(request.body?.name),
        description: stringField(request.body?.description),
        timeZone: stringField(request.body?.timeZone),
      });
      if (from !== undefined) await setup.setChannelPublicFrom(request.params.environmentId, from);
    })),
  );

  api.post<{ Params: WorldParams; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/mates",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.createMate(request.params.environmentId, {
        name: stringField(request.body?.name),
        identitySummary: stringField(request.body?.identitySummary),
        traits: Array.isArray(request.body?.traits) ? request.body.traits.map(stringField) : [],
        providerId: stringField(request.body?.deviceId) || null,
        ...optionalNumber("talkativeness", request.body?.talkativeness),
        ...characterField(request.body),
      }))),
  );

  // A member speaks: words, a picture they showed (its id from the pictures route), or both.
  // `clientId` is the browser's id for the line (at most 64 characters): a retry with it within ten minutes isn't posted again.
  // With `after` (the newest line the page has, 0 for none) the answer is the lines after it, the member's own among them
  // (A quick Channel); without it, the whole World, as a page loaded before this change expects.
  api.post<{ Params: WorldParams; Body: { text?: unknown; mediaId?: unknown; clientId?: unknown; after?: unknown } }>("/api/worlds/:environmentId/channel", (request, reply) =>
    send(reply, () => {
      const body = request.body ?? {};
      if (body.after === undefined) return users.speak(bearerToken(request), request.params.environmentId, body);
      const after = channelAfterCursor(body.after);
      if (after === null) throw new UserWorldsError("invalid_input", "Say which line to read after.");
      return users.speakAndRead(bearerToken(request), request.params.environmentId, body, after);
    }));

  // Lines of the Channel, up to 60, oldest first: before a sequence (earlier lines), or after one (new lines, A quick Channel).
  api.get<{ Params: WorldParams; Querystring: { before?: string; after?: string } }>("/api/worlds/:environmentId/channel", (request, reply) =>
    send(reply, async () => {
      if (request.query.after !== undefined) {
        const after = channelAfterCursor(request.query.after);
        if (after === null) throw new UserWorldsError("invalid_input", "Say which line to read after.");
        return users.channelAfter(bearerToken(request), request.params.environmentId, after);
      }
      const before = channelCursor(request.query.before);
      if (before === null) throw new UserWorldsError("invalid_input", "Say which line to read before.");
      return users.channelBefore(bearerToken(request), request.params.environmentId, before);
    }));

  // The signed-in member in this World: what the Mates call them, and their portrait (painted, a photo, or none).
  api.put<{ Params: WorldParams; Body: { displayName?: unknown } }>("/api/worlds/:environmentId/me", (request, reply) =>
    send(reply, () => users.saveMyName(bearerToken(request), request.params.environmentId, request.body?.displayName)));

  api.post<{ Params: WorldParams; Body: { description?: unknown } }>("/api/worlds/:environmentId/me/portrait/design", (request, reply) =>
    send(reply, () => users.designMyPortrait(bearerToken(request), request.params.environmentId, request.body?.description)));

  api.put<{ Params: WorldParams; Body: { imageId?: unknown } }>("/api/worlds/:environmentId/me/portrait", (request, reply) =>
    send(reply, () => users.saveMyPortrait(bearerToken(request), request.params.environmentId, request.body?.imageId ?? null)));

  // Pictures sent as raw JPEG: a portrait photo, and a picture to show in the Channel. Refusals are plain sentences.
  api.register(async (pictures) => {
    pictures.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: MAX_STILL_BYTES },
      (_request, body, done) => { done(null, body); });
    pictures.setErrorHandler((error, _request, reply) => {
      const code = (error as { code?: unknown }).code;
      if (code === "FST_ERR_CTP_BODY_TOO_LARGE") {
        return reply.code(400).send({ status: "error", message: "That picture is too large. Pictures are at most 1.5 MB." });
      }
      if (code === "FST_ERR_CTP_INVALID_MEDIA_TYPE" || code === "FST_ERR_CTP_EMPTY_JSON_BODY" || code === "FST_ERR_CTP_INVALID_CONTENT_LENGTH") {
        return reply.code(400).send({ status: "error", message: "That picture isn't a JPEG. Try a photo or a screenshot." });
      }
      return reply.send(error);
    });
    const jpeg = (body: unknown) => (Buffer.isBuffer(body) ? new Uint8Array(body) : null);
    pictures.put<{ Params: WorldParams; Body: Buffer }>("/api/worlds/:environmentId/me/portrait/photo", { bodyLimit: MAX_STILL_BYTES }, (request, reply) =>
      send(reply, () => users.saveMyPortraitPhoto(bearerToken(request), request.params.environmentId, jpeg(request.body))));
    pictures.post<{ Params: WorldParams; Body: Buffer }>("/api/worlds/:environmentId/channel/pictures", { bodyLimit: MAX_STILL_BYTES }, (request, reply) =>
      send(reply, () => users.addChannelPicture(bearerToken(request), request.params.environmentId, jpeg(request.body))));
  });

  api.put<{ Params: WorldParams; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/director",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.setDirector(request.params.environmentId, {
        scenario: stringField(request.body?.scenario),
        heartbeatMinutes: typeof request.body?.heartbeatMinutes === "number" ? request.body.heartbeatMinutes : null,
        mode: request.body?.mode === "live" ? "live" : "setup",
        hours: hoursField(request.body?.hours),
        ...(typeof request.body?.moveBudget === "number" ? { moveBudget: request.body.moveBudget } : {}),
        // null removes the alarm; left out keeps it. Anything else is refused by the repository.
        ...(request.body?.spendAlarm === null ? { spendAlarm: null } : optionalNumber("spendAlarm", request.body?.spendAlarm)),
      }))),
  );

  api.patch<{ Params: WorldParams & { mateId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/mates/:mateId",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.updateMate(request.params.environmentId, request.params.mateId, {
        name: stringField(request.body?.name),
        identitySummary: stringField(request.body?.identitySummary),
        traits: Array.isArray(request.body?.traits) ? request.body.traits.map(stringField) : [],
        ...optionalNumber("talkativeness", request.body?.talkativeness),
        ...characterField(request.body),
        // A board's voice: one of the speech service's voices, or null for the default; left out, it stays.
        ...(request.body !== undefined && request.body !== null && "speechVoice" in request.body
          ? { speechVoice: speechVoiceField(request.body.speechVoice) } : {}),
      }))),
  );

  // A Mate drafted from a brief: one line or a long character description in, a draft of every field out. Nothing is saved.
  api.post<{ Params: WorldParams; Body: { brief?: unknown; name?: unknown; mateId?: unknown; deviceId?: unknown } }>(
    "/api/worlds/:environmentId/mates/draft",
    (request, reply) => send(reply, () =>
      users.draftMate(bearerToken(request), request.params.environmentId, request.body?.brief, request.body?.name,
        { mateId: request.body?.mateId, deviceId: request.body?.deviceId })),
  );

  // The World's Scenario drafted from a brief. Nothing is saved: the owner reads it and saves the Director settings.
  api.post<{ Params: WorldParams; Body: { brief?: unknown; current?: unknown } }>(
    "/api/worlds/:environmentId/director/draft",
    (request, reply) => send(reply, () =>
      users.draftScenario(bearerToken(request), request.params.environmentId, request.body?.brief, request.body?.current)),
  );

  // A Mate's portrait: paint a draft to preview, then save it, or remove it with { imageId: null }.
  api.post<{ Params: WorldParams & { mateId: string }; Body: { note?: unknown } }>(
    "/api/worlds/:environmentId/mates/:mateId/portrait/design",
    (request, reply) => send(reply, () =>
      users.designMatePortrait(bearerToken(request), request.params.environmentId, request.params.mateId, request.body?.note)),
  );

  api.put<{ Params: WorldParams & { mateId: string }; Body: { imageId?: unknown } }>(
    "/api/worlds/:environmentId/mates/:mateId/portrait",
    (request, reply) => send(reply, () =>
      users.saveMatePortrait(bearerToken(request), request.params.environmentId, request.params.mateId, request.body?.imageId ?? null)),
  );

  // Puts a Mate in a device, or takes it out with { deviceId: null }.
  api.put<{ Params: WorldParams & { mateId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/mates/:mateId/body",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.setMateBody(request.params.environmentId, request.params.mateId, stringField(request.body?.deviceId) || null))),
  );

  // Takes a Mate out of the World for good; what it said and did stays.
  api.delete<{ Params: WorldParams & { mateId: string } }>(
    "/api/worlds/:environmentId/mates/:mateId",
    (request, reply) => send(reply, () => users.removeMate(bearerToken(request), request.params.environmentId, request.params.mateId)),
  );

  // A Mate's inner life: thoughts, continuity, embodiment, and recent actions.
  api.get<{ Params: WorldParams & { mateId: string } }>(
    "/api/worlds/:environmentId/mates/:mateId/continuity",
    (request, reply) =>
      send(reply, () => users.getMateInnerLife(bearerToken(request), request.params.environmentId, request.params.mateId)),
  );

  // A device's Cards from the Channel, newest first, the latest 20.
  api.get<{ Params: WorldParams & { deviceId: string } }>("/api/worlds/:environmentId/devices/:deviceId/activity", (request, reply) =>
    send(reply, () => users.deviceActivity(bearerToken(request), request.params.environmentId, request.params.deviceId)));
  // Camera detections with clips: the device's latest detections with a clip, for its page (Requirement 4.3).
  api.get<{ Params: WorldParams & { deviceId: string } }>("/api/worlds/:environmentId/devices/:deviceId/clips", (request, reply) =>
    send(reply, () => users.deviceClips(bearerToken(request), request.params.environmentId, request.params.deviceId)));

  api.post<{ Params: WorldParams; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.addDevice(request.params.environmentId, deviceInput(request.body)))),
  );

  api.patch<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.updateDevice(request.params.environmentId, request.params.providerId, deviceInput(request.body)))),
  );

  // Pauses a device with { paused: true }, or resumes it with { paused: false }.
  api.put<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/paused",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.setDevicePaused(request.params.environmentId, request.params.providerId, request.body?.paused === true))),
  );

  // A one-time line to paste on the device's board, which pairs it.
  api.post<{ Params: WorldParams & { providerId: string } }>(
    "/api/worlds/:environmentId/devices/:providerId/connect",
    (request, reply) => send(reply, () => users.connectDevice(
      bearerToken(request), request.params.environmentId, request.params.providerId, publicOrigin ?? requestOrigin(request),
    )),
  );

  // A World's Gateways: list them, add one (its install line is shown once), get a new line, or remove it.
  api.get<{ Params: WorldParams }>("/api/worlds/:environmentId/gateways", (request, reply) =>
    send(reply, () => users.listGateways(bearerToken(request), request.params.environmentId)));
  api.post<{ Params: WorldParams; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/gateways",
    (request, reply) => send(reply, async () => reply.code(201).send(await users.addGateway(
      bearerToken(request), request.params.environmentId, request.body?.name, publicOrigin ?? requestOrigin(request)))),
  );
  api.post<{ Params: WorldParams & { gatewayId: string } }>(
    "/api/worlds/:environmentId/gateways/:gatewayId/connect",
    (request, reply) => send(reply, () => users.reconnectGateway(
      bearerToken(request), request.params.environmentId, request.params.gatewayId, publicOrigin ?? requestOrigin(request))),
  );
  api.delete<{ Params: WorldParams & { gatewayId: string } }>(
    "/api/worlds/:environmentId/gateways/:gatewayId",
    (request, reply) => send(reply, async () => {
      await users.removeGateway(bearerToken(request), request.params.environmentId, request.params.gatewayId);
      return { status: "ok" };
    }),
  );

  // An owner or operator approves or declines a Mate's proposed action in the Channel.
  api.post<{ Params: WorldParams & { actionId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/actions/:actionId/decision",
    (request, reply) => send(reply, () => users.decideAction(bearerToken(request), request.params.environmentId,
      request.params.actionId, request.body?.approve)),
  );

  // The owner tries one of a device's physical actions; its board runs it once.
  api.post<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/try",
    (request, reply) => send(reply, () => users.tryAction(bearerToken(request), request.params.environmentId,
      request.params.providerId, request.body ?? {})),
  );

  // Steer gateway cameras: the owner saves, renames and removes a camera's views, and sets where a free look may point.
  api.post<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/views",
    (request, reply) => send(reply, () => users.saveDeviceView(bearerToken(request), request.params.environmentId,
      request.params.providerId, request.body ?? {})),
  );
  api.patch<{ Params: WorldParams & { providerId: string; viewId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/views/:viewId",
    (request, reply) => send(reply, () => users.renameDeviceView(bearerToken(request), request.params.environmentId,
      request.params.viewId, request.body ?? {})),
  );
  api.delete<{ Params: WorldParams & { providerId: string; viewId: string } }>(
    "/api/worlds/:environmentId/devices/:providerId/views/:viewId",
    (request, reply) => send(reply, () => users.removeDeviceView(bearerToken(request), request.params.environmentId, request.params.viewId)),
  );
  // A Mate learns its own Body: the owner removes one thing a device's Mate learned about it.
  api.delete<{ Params: WorldParams & { providerId: string; factId: string } }>(
    "/api/worlds/:environmentId/devices/:providerId/body-facts/:factId",
    (request, reply) => send(reply, () => users.removeBodyFact(bearerToken(request), request.params.environmentId, request.params.factId)),
  );
  api.put<{ Params: WorldParams & { providerId: string; capability: string; setting: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/ranges/:capability/:setting",
    (request, reply) => send(reply, () => users.setSettingRange(bearerToken(request), request.params.environmentId,
      request.params.providerId, request.params.capability, request.params.setting, request.body ?? {})),
  );

  // A board's voice: the owner sets quiet hours, the listening mode and whether recordings are kept.
  api.put<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/voice-settings",
    (request, reply) => send(reply, () => users.setVoiceSettings(bearerToken(request), request.params.environmentId,
      request.params.providerId, request.body ?? {})),
  );

  // The owner sets one capability In use, Not using or Not on this device.
  api.put<{ Params: WorldParams & { providerId: string; capability: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/capabilities/:capability/use",
    (request, reply) => send(reply, () => users.setCapabilityUse(bearerToken(request), request.params.environmentId,
      request.params.providerId, request.params.capability, request.body?.use)),
  );

  // Pass on readings that changed: the owner changes when one capability tells the World, or puts it back with {}.
  api.put<{ Params: WorldParams & { providerId: string; capability: string }; Body: unknown }>(
    "/api/worlds/:environmentId/devices/:providerId/triggers/:capability",
    (request, reply) => send(reply, () => users.setTriggerSetting(bearerToken(request), request.params.environmentId,
      request.params.providerId, request.params.capability, request.body)),
  );

  // Safe Return Home: the owner reads and requests return settings; the board, not the cloud, applies them.
  api.get<{ Params: WorldParams & { providerId: string } }>(
    "/api/worlds/:environmentId/devices/:providerId/return-policy",
    (request, reply) => send(reply, async () => ({
      returnPolicy: await users.getReturnPolicy(bearerToken(request), request.params.environmentId, request.params.providerId),
    })),
  );
  api.patch<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/return-policy",
    (request, reply) => send(reply, async () => ({
      returnPolicy: await users.setReturnPolicy(bearerToken(request), request.params.environmentId,
        request.params.providerId, request.body ?? {}),
    })),
  );

  // The owner enables or limits bounded movement for one Body; the board applies it and reports back.
  api.get<{ Params: WorldParams & { providerId: string } }>(
    "/api/worlds/:environmentId/devices/:providerId/movement-capability",
    (request, reply) => send(reply, async () => ({
      movementCapability: await users.getMovementCapability(bearerToken(request), request.params.environmentId,
        request.params.providerId),
    })),
  );
  api.patch<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/movement-capability",
    (request, reply) => send(reply, async () => ({
      movementCapability: await users.setMovementCapability(bearerToken(request), request.params.environmentId,
        request.params.providerId, request.body ?? {}),
    })),
  );

  // A different board paired while this one was online: the owner replaces the current board with it, or keeps it.
  api.post<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/held-board",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.decideHeldBoard(request.params.environmentId, request.params.providerId, request.body?.replace === true))),
  );

  // The owner confirms which of the parts the board found belong to the device.
  api.post<{ Params: WorldParams & { providerId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/devices/:providerId/found",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.confirmFound(request.params.environmentId, request.params.providerId,
        Array.isArray(request.body?.parts) ? request.body.parts.map(stringField).filter(Boolean) : []))),
  );

  api.delete<{ Params: WorldParams & { providerId: string } }>(
    "/api/worlds/:environmentId/devices/:providerId",
    (request, reply) => send(reply, () => users.setup(bearerToken(request), request.params.environmentId, (setup) =>
      setup.removeDevice(request.params.environmentId, request.params.providerId))),
  );
}

/**
 * Agent access management for signed-in makers. Every response is no-store,
 * and the only response that can hold a raw credential is the original
 * successful creation or rotation. No path, query or log line carries one.
 */
function registerAgentAccessRoutes(
  api: FastifyInstance,
  agentAccess: AgentAccessManagement,
  publicOrigin: string | undefined,
  agentReview: AgentReviewManagement | undefined,
): void {
  const send = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    reply.header("cache-control", "no-store");
    try {
      return await work();
    } catch (error) {
      if (error instanceof UserWorldsError) {
        const code = { unauthenticated: 401, not_found: 404, forbidden: 403, invalid_input: 400 }[error.code];
        return reply.code(code).send({ status: "error", message: error.message });
      }
      if (error instanceof AgentAccessError) {
        const code = { invalid_input: 400, forbidden: 403, not_found: 404, conflict: 409 }[error.code];
        return reply.code(code).send({ status: "error", message: error.message, ...(error.code === "invalid_input" ? { fields: error.fields } : {}) });
      }
      logFailure("agent-access", error);
      return reply.code(503).send({ status: "error", message: "Animates is temporarily unavailable." });
    }
  };
  const endpointOf = (request: FastifyRequest) => `${publicOrigin ?? requestOrigin(request)}/mcp`;
  type ConnectionParams = WorldParams & { connectionId: string };
  const base = "/api/worlds/:environmentId/agent-connections";

  api.get<{ Params: WorldParams }>(base, (request, reply) =>
    send(reply, async () => ({
      endpoint: endpointOf(request),
      connections: await agentAccess.list(bearerToken(request), request.params.environmentId),
    })));
  api.post<{ Params: WorldParams; Body: Record<string, unknown> }>(`${base}/validate`, (request, reply) =>
    send(reply, () => agentAccess.validateSetup(bearerToken(request), request.params.environmentId, request.body ?? {})));
  api.post<{ Params: WorldParams; Body: Record<string, unknown> }>(base, (request, reply) =>
    send(reply, async () => reply.code(201).send(
      await agentAccess.create(bearerToken(request), request.params.environmentId, request.body ?? {}, endpointOf(request)))));
  api.get<{ Params: ConnectionParams }>(`${base}/:connectionId`, (request, reply) =>
    send(reply, () => agentAccess.view(bearerToken(request), request.params.environmentId, request.params.connectionId)));
  api.post<{ Params: ConnectionParams; Body: Record<string, unknown> }>(`${base}/:connectionId/rotate`, (request, reply) =>
    send(reply, () => agentAccess.rotate(
      bearerToken(request), request.params.environmentId, request.params.connectionId, request.body ?? {}, endpointOf(request))));
  api.post<{ Params: ConnectionParams }>(`${base}/:connectionId/revoke`, (request, reply) =>
    send(reply, () => agentAccess.revoke(bearerToken(request), request.params.environmentId, request.params.connectionId)));
  api.post<{ Params: ConnectionParams; Body: Record<string, unknown> }>(`${base}/:connectionId/permissions`, (request, reply) =>
    send(reply, () => agentAccess.changePermissions(
      bearerToken(request), request.params.environmentId, request.params.connectionId, request.body ?? {})));
  api.post<{ Params: ConnectionParams; Body: Record<string, unknown> }>(`${base}/:connectionId/expiry`, (request, reply) =>
    send(reply, () => agentAccess.changeExpiry(
      bearerToken(request), request.params.environmentId, request.params.connectionId, request.body ?? {})));
  api.delete<{ Params: ConnectionParams }>(`${base}/:connectionId`, (request, reply) =>
    send(reply, () => agentAccess.remove(bearerToken(request), request.params.environmentId, request.params.connectionId)));

  if (agentReview === undefined) return;
  // What agents proposed, for an Administrator to approve or decline. No agent credential reaches these.
  api.get<{ Params: WorldParams }>("/api/worlds/:environmentId/review-requests", (request, reply) =>
    send(reply, () => agentReview.list(bearerToken(request), request.params.environmentId)));
  api.post<{ Params: WorldParams & { reviewRequestId: string }; Body: Record<string, unknown> }>(
    "/api/worlds/:environmentId/review-requests/:reviewRequestId/decision",
    (request, reply) => send(reply, () => agentReview.decide(
      bearerToken(request), request.params.environmentId, request.params.reviewRequestId, request.body ?? {})));
}

function registerControllerRoutes(api: FastifyInstance, options: CreateApiOptions): void {
  const { controllers, deviceAgent } = options;
  if (deviceAgent !== undefined) {
    api.get("/pi", async (request, reply) => reply
      .type("text/x-shellscript; charset=utf-8")
      .header("cache-control", "no-store")
      .send(deviceAgent.installer.replaceAll("__ANIMATES_ORIGIN__", options.publicOrigin ?? requestOrigin(request))));
    api.get("/api/controller/agent.py", async (_request, reply) => reply
      .type("text/x-python; charset=utf-8")
      .header("cache-control", "no-store")
      .send(deviceAgent.agent));
    api.get<{ Params: { name: string } }>("/api/controller/agent/:name", async (request, reply) => {
      const modules = deviceAgent.modules ?? {};
      const source = Object.hasOwn(modules, request.params.name) ? modules[request.params.name] : undefined;
      if (source === undefined) return reply.code(404).send({ status: "error", message: "No such agent file." });
      return reply.type("text/x-python; charset=utf-8").header("cache-control", "no-store").send(source);
    });
  }
  if (controllers === undefined) return;
  const send = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ControllerError) {
        return reply.code(error.code === "unauthenticated" ? 401 : error.code === "busy" ? 429 : error.code === "forbidden" ? 403 : 400)
          .send({ status: "error", message: error.message });
      }
      logFailure("board", error);
      return reply.code(503).send({ status: "error", message: "Animates is temporarily unavailable." });
    }
  };
  api.post<{ Body: Record<string, unknown> }>("/api/controller/pair", (request, reply) =>
    send(reply, () => controllers.pair(request.body ?? {})));
  // A still from the board's camera, sent as raw JPEG; the reply's id goes on an Observation.
  api.register(async (stills) => {
    stills.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: MAX_STILL_BYTES },
      (_request, body, done) => { done(null, body); });
    stills.post<{ Body: Buffer }>("/api/controller/stills", { bodyLimit: MAX_STILL_BYTES }, (request, reply) =>
      send(reply, async () => ({ mediaId: await controllers.addStill(bearerToken(request),
        Buffer.isBuffer(request.body) ? new Uint8Array(request.body) : new Uint8Array()) })));
  });
  // A board's voice: a recording made while the owner allows listening. It is heard after the reply, and kept only if
  // the owner said so; an oversize body is refused before it is read.
  api.register(async (recordings) => {
    recordings.addContentTypeParser(/^audio\/l16/iu, { parseAs: "buffer", bodyLimit: MAX_RECORDING_BYTES },
      (_request, body, done) => { done(null, body); });
    recordings.post<{ Body: Buffer }>("/api/controller/audio", { bodyLimit: MAX_RECORDING_BYTES }, (request, reply) =>
      send(reply, async () => {
        await controllers.hear(bearerToken(request), request.headers["content-type"],
          Buffer.isBuffer(request.body) ? new Uint8Array(request.body) : new Uint8Array());
        return reply.code(202).send({ status: "accepted" });
      }));
  });
  // The board takes the next approved action for its device, and says how it went.
  // A Mate knows its Body: `wait` (seconds, up to 50) makes the claim a long poll, so a queued line is claimed at once.
  // A board that hangs up mid-wait claims nothing: its connection closing before the answer stops the looks.
  api.post("/api/controller/actions/claim", (request, reply) => {
    const gone = new AbortController();
    reply.raw.once("close", () => { if (!reply.raw.writableFinished) gone.abort(); });
    const body = typeof request.body === "object" && request.body !== null ? request.body as { wait?: unknown; only?: unknown } : {};
    return send(reply, async () => ({ action: await controllers.claimAction(bearerToken(request), body.wait, gone.signal, body.only) }));
  });
  api.post<{ Params: { actionId: string } }>("/api/controller/actions/:actionId/result", (request, reply) =>
    send(reply, async () => {
      await controllers.finishAction(bearerToken(request), request.params.actionId, request.body);
      return { status: "ok" };
    }));
  // A board's voice: the board reads its own speak and listen settings, and fetches the audio of a line it has claimed.
  api.get("/api/controller/voice-settings", (request, reply) =>
    send(reply, async () => ({ voiceSettings: await controllers.voiceSettings(bearerToken(request)) })));
  api.get<{ Params: { actionId: string } }>("/api/controller/speech/:actionId", (request, reply) =>
    send(reply, async () => {
      const audio = await controllers.spokenAudio(bearerToken(request), request.params.actionId);
      if (audio === null) return reply.code(404).send({ status: "error", message: "That line isn't waiting to be said any more." });
      return reply.type(SPEECH_MIME_TYPE).header("cache-control", "no-store").send(Buffer.from(audio));
    }));
  // The board reads the movement settings for its own device and reports what it applied.
  api.get("/api/controller/movement-capability", (request, reply) =>
    send(reply, async () => ({ movementCapability: await controllers.movementConfiguration(bearerToken(request)) })));
  api.put("/api/controller/movement-capability/status", (request, reply) =>
    send(reply, async () => {
      await controllers.reportMovementStatus(bearerToken(request), request.body);
      return { status: "ok" };
    }));
  // The board reads its own device's return policy and reports its Safe Return Home status.
  api.get("/api/controller/return-policy", (request, reply) =>
    send(reply, async () => ({ returnPolicy: await controllers.returnPolicyConfiguration(bearerToken(request)) })));
  api.put("/api/controller/return-policy/status", (request, reply) =>
    send(reply, async () => {
      await controllers.reportReturnStatus(bearerToken(request), request.body);
      return { status: "ok" };
    }));
  // A board waiting for the owner asks whether it has been chosen.
  api.get("/api/controller/state", (request, reply) =>
    send(reply, async () => ({ state: await controllers.state(bearerToken(request)) })));
  api.get("/api/controller/recognition", (request, reply) =>
    send(reply, async () => ({ rules: await controllers.recognition(bearerToken(request)) })));
  api.post("/api/controller/inventory", (request, reply) =>
    send(reply, async () => {
      await controllers.report(bearerToken(request), request.body);
      return { status: "ok" };
    }));
  // What the board's own device sensed, such as the Roomba it rides on.
  api.post("/api/controller/observations", (request, reply) =>
    send(reply, async () => {
      const result = await controllers.observe(bearerToken(request), request.body);
      if (result.disposition === "created" && options.missionControl?.acceptGenuineObservation !== undefined) {
        await options.missionControl.acceptGenuineObservation(result.observation, "authenticated");
      }
      reply.code(result.disposition === "created" ? 201 : 200);
      return { status: "ok", observationId: result.observation.id, disposition: result.disposition };
    }));
}

/**
 * What a paired Gateway talks to, beside the controller routes. A device route
 * names one device, and the service refuses it unless the device is assigned
 * to the Gateway that sent the request. A Gateway claims and reports only that one device's actions.
 */
function registerGatewayRoutes(api: FastifyInstance, options: CreateApiOptions): void {
  const { gateways, gatewayProgram } = options;
  if (gatewayProgram !== undefined) {
    api.get("/gateway", async (request, reply) => reply
      .type("text/x-shellscript; charset=utf-8")
      .header("cache-control", "no-store")
      .send(gatewayProgram.installer.replaceAll("__ANIMATES_ORIGIN__", options.publicOrigin ?? requestOrigin(request))));
    api.get("/api/gateway/gateway.py", async (_request, reply) => reply
      .type("text/x-python; charset=utf-8")
      .header("cache-control", "no-store")
      .send(gatewayProgram.program));
  }
  if (gateways === undefined) return;
  const send = async (reply: FastifyReply, work: () => Promise<unknown>) => {
    try {
      return await work();
    } catch (error) {
      if (error instanceof ControllerError) {
        return reply.code(error.code === "unauthenticated" ? 401 : error.code === "forbidden" ? 403 : 400).send({ status: "error", message: error.message });
      }
      logFailure("gateway", error);
      return reply.code(503).send({ status: "error", message: "Animates is temporarily unavailable." });
    }
  };
  type DeviceParams = { Params: { deviceId: string } };
  api.post<{ Body: Record<string, unknown> }>("/api/gateway/pair", (request, reply) =>
    send(reply, () => gateways.pair(request.body ?? {})));
  api.get<{ Querystring: { speaks?: string } }>("/api/gateway/devices", (request, reply) =>
    send(reply, async () => ({ devices: await gateways.devices(bearerToken(request), request.query.speaks) })));
  api.post<DeviceParams>("/api/gateway/devices/:deviceId/checks", (request, reply) =>
    send(reply, async () => {
      await gateways.checks(bearerToken(request), request.params.deviceId, request.body);
      return { status: "ok" };
    }));
  api.post<DeviceParams>("/api/gateway/devices/:deviceId/observations", (request, reply) =>
    send(reply, async () => {
      const result = await gateways.observe(bearerToken(request), request.params.deviceId, request.body);
      if (result.disposition === "created" && options.missionControl?.acceptGenuineObservation !== undefined) {
        await options.missionControl.acceptGenuineObservation(result.observation, "authenticated");
      }
      reply.code(result.disposition === "created" ? 201 : 200);
      return { status: "ok", observationId: result.observation.id, disposition: result.disposition };
    }));
  // A Gateway takes the next approved action for one assigned device, and says how it went.
  api.post<DeviceParams>("/api/gateway/devices/:deviceId/actions/claim", (request, reply) =>
    send(reply, async () => ({ action: await gateways.claim(bearerToken(request), request.params.deviceId) })));
  api.post<{ Params: { deviceId: string; actionId: string } }>("/api/gateway/devices/:deviceId/actions/:actionId/result", (request, reply) =>
    send(reply, async () => {
      await gateways.finish(bearerToken(request), request.params.deviceId, request.params.actionId, request.body);
      return { status: "ok" };
    }));
  api.register(async (stills) => {
    stills.addContentTypeParser("image/jpeg", { parseAs: "buffer", bodyLimit: MAX_STILL_BYTES },
      (_request, body, done) => { done(null, body); });
    stills.post<DeviceParams & { Body: Buffer }>("/api/gateway/devices/:deviceId/stills", { bodyLimit: MAX_STILL_BYTES }, (request, reply) =>
      send(reply, async () => ({ mediaId: await gateways.addStill(bearerToken(request), request.params.deviceId,
        Buffer.isBuffer(request.body) ? new Uint8Array(request.body) : new Uint8Array()) })));
  });
  api.register(async (clips) => {
    clips.addContentTypeParser("video/mp4", { parseAs: "buffer", bodyLimit: MAX_CLIP_BYTES },
      (_request, body, done) => { done(null, body); });
    clips.post<DeviceParams & { Body: Buffer; Querystring: { observationId?: string; capturedOffsetSeconds?: string; sentAfterSeconds?: string } }>(
      "/api/gateway/devices/:deviceId/clips", { bodyLimit: MAX_CLIP_BYTES }, (request, reply) =>
        send(reply, async () => ({ mediaId: await gateways.addClip(bearerToken(request), request.params.deviceId,
          typeof request.query.observationId === "string" ? request.query.observationId : undefined,
          typeof request.query.capturedOffsetSeconds === "string" ? parseFloat(request.query.capturedOffsetSeconds) : undefined,
          Buffer.isBuffer(request.body) ? new Uint8Array(request.body) : new Uint8Array(),
          typeof request.query.sentAfterSeconds === "string" ? parseFloat(request.query.sentAfterSeconds) : undefined) })));
  });
}

/** The origin the browser used, behind the load balancer. */
function requestOrigin(request: FastifyRequest): string {
  const forwarded = request.headers["x-forwarded-proto"];
  const protocol = (Array.isArray(forwarded) ? forwarded[0] : forwarded)?.split(",")[0]?.trim() || request.protocol;
  return `${protocol === "https" ? "https" : "http"}://${request.host}`;
}

function deviceInput(body: Record<string, unknown> | undefined) {
  return {
    alias: stringField(body?.alias),
    model: stringField(body?.model),
    parts: Array.isArray(body?.parts) ? body.parts.map(stringField).filter(Boolean) : [],
    placement: stringField(body?.placement),
    // Omitted leaves it as it is; null or an empty string is none.
    ...(body !== undefined && "gatewayId" in body ? { gatewayId: stringField(body.gatewayId) || null } : {}),
  };
}

/** Operating hours from a request body: {from, to}, or null for all day. */
function hoursField(value: unknown): { from: string; to: string } | null {
  if (typeof value !== "object" || value === null) return null;
  const { from, to } = value as { from?: unknown; to?: unknown };
  return { from: typeof from === "string" ? from : "", to: typeof to === "string" ? to : "" };
}

/** A number the request sent, nothing when it sent none, and NaN for anything else, which the repository refuses. */
function optionalNumber<K extends string>(key: K, value: unknown): { [P in K]?: number } {
  if (value === undefined) return {};
  return { [key]: typeof value === "number" ? value : Number.NaN } as { [P in K]?: number };
}

function stringField(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** A Mate's voice, background and sample lines when the request sent them; the repository checks each one. */
function characterField(body: unknown): { character?: { voice?: unknown; background?: unknown; sampleLines?: unknown } } {
  if (typeof body !== "object" || body === null || !("character" in body)) return {};
  const character = (body as { character?: unknown }).character;
  if (typeof character !== "object" || character === null) return {};
  const { voice, background, sampleLines } = character as Record<string, unknown>;
  return { character: { voice, background, sampleLines } };
}

/** A Mate's voice as an owner chose it: one of the speech service's voices, or null for the platform default. */
function speechVoiceField(value: unknown): string | null {
  if (value === null || value === "") return null;
  if (typeof value === "string" && SPEECH_VOICES.includes(value)) return value;
  throw new WorldSetupError("invalid_input", `A Mate's voice is one of: ${SPEECH_VOICES.join(", ")}.`);
}

async function authenticateRequest(
  request: FastifyRequest,
  boundary: InteractiveAuthenticationBoundary | undefined,
  operation: "tenant_read" | "observation_ingest",
  /** What no boundary means: true answers as the local fixture, false refuses. */
  allowWithoutBoundary: boolean,
): Promise<MissionControlView["authentication"] | undefined> {
  if (boundary === undefined) return allowWithoutBoundary ? "local_fixture" : undefined;

  const authorization = request.headers.authorization;
  if (authorization === undefined || !authorization.startsWith("Bearer ")) {
    return undefined;
  }
  const accessToken = authorization.slice("Bearer ".length).trim();
  if (accessToken.length === 0) return undefined;

  try {
    await boundary.authenticateInteractive({
      accessToken,
      organizationId: LOCAL_MISSION_CONTROL_SCOPE.organizationId,
      environmentIds: [LOCAL_MISSION_CONTROL_SCOPE.environmentId],
      operation,
    });
    return "authenticated";
  } catch {
    return undefined;
  }
}

async function authenticateGatewayRequest(
  request: FastifyRequest,
  boundary: GatewayAuthenticationBoundary | undefined,
  operation: "observation_ingest" | "pending_work",
): Promise<Readonly<{ context: VerifiedPrincipalContext }> | undefined> {
  if (boundary === undefined) return undefined;

  const token = bearerToken(request);
  if (token === undefined) return undefined;

  try {
    return await boundary.authenticateGateway({ token, operation });
  } catch {
    return undefined;
  }
}

function bearerToken(request: FastifyRequest): string | undefined {
  const authorization = request.headers.authorization;
  if (authorization === undefined || !authorization.startsWith("Bearer ")) {
    return undefined;
  }
  const token = authorization.slice("Bearer ".length).trim();
  return token.length === 0 ? undefined : token;
}

function sendImage(reply: FastifyReply, image: SkinImage, cacheControl: string): FastifyReply {
  reply.header("cache-control", cacheControl).type("image/jpeg");
  if (image.length !== undefined) reply.header("content-length", image.length);
  return reply.send(image.body);
}

function sendInvestigationError(
  reply: FastifyReply,
  error: unknown,
) {
  if (error instanceof InvestigationCheckpointError) {
    const statusCode = error.code === "invalid_input"
      ? 400
      : error.code === "investigation_not_found"
        ? 404
        : error.code === "principal_not_authorized"
          ? 403
          : error.code === "version_conflict"
            ? 409
            : error.code === "invalid_transition"
              ? 409
              : 503;
    return reply.code(statusCode).send({
      status: "error",
      code: error.code,
      message: error.message,
    });
  }
  logFailure("investigations", error);
  return reply.code(503).send(serviceError());
}

function authenticationError() {
  return {
    status: "error",
    message: "Authentication or principal authorization failed",
  } as const;
}

/**
 * Every answer of "temporarily unavailable" says in the server's log what failed and where, so a run of them can be
 * traced. Only the error's kind, message and database code: never the request, its ids, words or token.
 */
export function logFailure(where: string, error: unknown): void {
  const code = typeof error === "object" && error !== null && "code" in error ? ` (${String((error as { code: unknown }).code)})` : "";
  const what = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
  console.error(`[api/${where}] ${what}${code}`);
}

function serviceError() {
  return {
    status: "error",
    message: "Animates is temporarily unavailable",
  } as const;
}
