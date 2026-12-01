import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import fastifyStatic from "@fastify/static";
import pg from "pg";

import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import {
  BedrockChannelModel,
  createBedrockCharacterModelFromEnvironment,
  generateBackdropImage,
  generateWorldTheme,
  matchPaletteToImage,
  speechEngineOf,
} from "@dead-reckoning/application";
import { createSelectedObservationAdapter } from "@dead-reckoning/environment-gateway";
import { environmentId, organizationId } from "@dead-reckoning/domain";
import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgPendingWorkQueue,
  PgTenantTransactionRunner,
  createCredentialPepper,
} from "@dead-reckoning/postgres";

import { createApi } from "./app.js";
import { FIXTURE_MODE_LOG_LINE, fixtureModeFromEnvironment } from "./fixture-mode.js";
import { GATEWAY_ONLINE_MS, PgWorldService, publicViewerFromEnvironment, type WorldService } from "./animates-world.js";
import { ReadTools } from "./mcp/read-tools.js";
import { SetupTools } from "./mcp/setup-tools.js";
import { LocalMissionControlService } from "./mission-control.js";
import { characterAgentFromEnvironment, PgMissionControlRepository } from "./mission-control-store.js";
import { SignedTokenVerifier } from "./auth.js";
import { PgWorldDirectory, UserWorldsService } from "./user-worlds.js";
import { episodeServicesFromEnvironment, S3EpisodeMedia } from "./episodes.js";
import { S3SkinImageStore } from "./skin-images.js";
import { styleReferencesFrom, VertexPortraitPainter } from "./vertex-portraits.js";
import { isGeminiModel, VertexChannelClient } from "./vertex-channel.js";
import { VertexMateDrafter } from "./vertex-mate-drafter.js";
import { PendingWorkWorker } from "./worker.js";
import { channelWorkHandlers } from "./channel-work.js";
import { socialServicesFromEnvironment } from "./social-services.js";
import { ControllerService, type BoardVoice } from "./controllers.js";
import { WorldSpeechService } from "./speech-service.js";
import { GatewayService } from "./gateways.js";
import { AgentAccessManagement } from "./agent-access.js";
import { AgentReviewManagement } from "./agent-review.js";
import { servesWebApp } from "./web-fallback.js";

const host = process.env.HOST ?? "0.0.0.0";
/** How many days a Mate's turn facts are kept; never under 7, which the database also refuses. */
const turnInputRetentionDays = () => Math.max(7, Number.parseInt(process.env.TURN_INPUT_RECORD_RETENTION_DAYS ?? "", 10) || 30);
const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const selectionUrl = new URL(
  "../../../artifacts/capability-manifest/selection.json",
  import.meta.url,
);
const selection = JSON.parse(await readFile(selectionUrl, "utf8")) as unknown;
// One pool for the platform views and Mission Control. Both read the workspace
// named by the deploy settings, each as its own principal under RLS.
const databaseUrl = process.env.SUPABASE_RUNTIME_DATABASE_URL;
const pool = databaseUrl
  ? new pg.Pool({
      connectionString: databaseUrl,
      // A quick Channel: two workers and the site share this pool. DATABASE_POOL_MAX overrides it; keep it inside the
      // Supabase pooler's limit for every running task together.
      max: Math.max(2, Number.parseInt(process.env.DATABASE_POOL_MAX ?? "", 10) || 8),
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      application_name: "animates-web",
    })
  : undefined;
const runner = pool ? new PgTenantTransactionRunner(pool) : undefined;

const publicViewer = publicViewerFromEnvironment(process.env);
const episodeServices = episodeServicesFromEnvironment(process.env);
const socialServices = socialServicesFromEnvironment(process.env, (message) => console.error(`[social] ${message}`));
const awsRegion = process.env.AWS_REGION ?? "us-east-1";
const skinImages = process.env.EVIDENCE_BUCKET
  ? new S3SkinImageStore(new S3Client({ region: awsRegion }), process.env.EVIDENCE_BUCKET)
  : undefined;
const world: WorldService | undefined = runner && publicViewer
  ? new PgWorldService(runner, publicViewer.viewer, publicViewer.environmentId, episodeServices?.media, skinImages)
  : undefined;

// Mission Control keeps Mates and turns in PostgreSQL when a character agent
// is configured; otherwise it falls back to process memory for local runs.
const characterAgent = characterAgentFromEnvironment(process.env);
const missionControl = new LocalMissionControlService({
  liveObservationSource: createSelectedObservationAdapter(selection),
  // Live characters on Bedrock when a model is configured; otherwise the
  // offline deterministic model keeps local runs free and predictable.
  ...(process.env.BEDROCK_MODEL_ID
    ? { characterModel: createBedrockCharacterModelFromEnvironment() }
    : {}),
  ...(runner && characterAgent
    ? {
        durable: new PgMissionControlRepository(runner, characterAgent),
        scope: {
          organizationId: organizationId(characterAgent.organizationId),
          environmentId: environmentId(characterAgent.environmentId),
        },
      }
    : {}),
});

// Signed-in makers: Supabase Auth tokens verified against the project's JWKS.
const supabaseUrl = process.env.SUPABASE_URL;
const supabaseIssuer = process.env.SUPABASE_AUTH_ISSUER;
const supabasePublishableKey = process.env.SUPABASE_PUBLISHABLE_KEY;
// Public Cloudflare Turnstile key; set it when Supabase Auth has captcha protection on.
const captchaSiteKey = process.env.TURNSTILE_SITE_KEY;
const users = pool && runner && supabaseUrl && supabaseIssuer && supabasePublishableKey
  ? new UserWorldsService(
      SignedTokenVerifier.fromRemoteJwks({
        issuer: supabaseIssuer,
        audience: process.env.SUPABASE_AUTH_AUDIENCE ?? "authenticated",
        algorithms: ["ES256", "RS256"],
        clockToleranceSeconds: 30,
      }, new URL("auth/v1/.well-known/jwks.json", supabaseUrl.endsWith("/") ? supabaseUrl : `${supabaseUrl}/`).href),
      new PgWorldDirectory(pool),
      runner,
      episodeServices ?? {},
      skinImages
        ? {
            // Fast models throughout: a whole design returns inside one web request.
            design: (request) => generateWorldTheme(request, {
              region: awsRegion,
              modelId: process.env.THEME_MODEL_ID ?? "qwen.qwen3-next-80b-a3b",
            }),
            paint: (imagePrompt) => generateBackdropImage(imagePrompt, {
              region: process.env.SKIN_IMAGE_REGION ?? "us-west-2",
              modelId: process.env.SKIN_IMAGE_MODEL_ID ?? "stability.sd3-5-large-v1:0",
            }),
            matchPalette: (theme, jpeg) => matchPaletteToImage(theme, jpeg, {
              region: awsRegion,
              modelId: process.env.SKIN_PALETTE_MODEL_ID ?? "qwen.qwen3-vl-235b-a22b",
            }),
            images: skinImages,
            // Mate portraits: Nano Banana on Vertex AI, styled like the homepage art the web app ships.
            ...(process.env.PORTRAIT_GCP_PROJECT
              ? {
                  portraits: {
                    painter: new VertexPortraitPainter({
                      project: process.env.PORTRAIT_GCP_PROJECT,
                      model: process.env.PORTRAIT_IMAGE_MODEL ?? "gemini-3-pro-image",
                    }),
                    styleReferences: styleReferencesFrom(["focus.jpg", "sprout.jpg"].map((name) =>
                      fileURLToPath(new URL(`../../mission-control/dist/art/${name}`, import.meta.url)))),
                  },
                }
              : {}),
          }
        : undefined,
      { services: socialServices, ...(process.env.ANIMATES_PUBLIC_ORIGIN ? { publicOrigin: process.env.ANIMATES_PUBLIC_ORIGIN } : {}) },
      // Mates and Scenarios drafted from a brief: Gemini on Vertex AI, in the Channel's project and with the Channel's Mate model.
      process.env.GEMINI_GCP_PROJECT
        ? new VertexMateDrafter({
            project: process.env.GEMINI_GCP_PROJECT,
            model: process.env.MATE_DRAFT_MODEL_ID ?? (isGeminiModel(process.env.MATE_MODEL_ID ?? "") ? process.env.MATE_MODEL_ID! : "gemini-3.8-flash"),
          })
        : undefined,
    )
  : undefined;

// Stills boards send from their cameras, kept with the World's evidence.
const boardStills = new S3Client({ region: awsRegion });

// The device agent a board downloads when its owner pastes the line from the device card.
const deviceAgentDir = new URL("../../../packages/device-agent/", import.meta.url);
// The agent's Safe Return Home, bounded movement, and voice and motion modules, served by name from this fixed list only.
const DEVICE_AGENT_MODULES = ["device_driver.py", "return_home.py", "roomba_960_driver.py", "bounded_movement.py", "movement_loop.py",
  "voice_and_motion.py"] as const;
const deviceAgent = existsSync(new URL("animates_agent.py", deviceAgentDir))
  ? {
      installer: await readFile(new URL("install.sh", deviceAgentDir), "utf8"),
      agent: await readFile(new URL("animates_agent.py", deviceAgentDir), "utf8"),
      modules: Object.fromEntries(await Promise.all(DEVICE_AGENT_MODULES
        .filter((name) => existsSync(new URL(name, deviceAgentDir)))
        .map(async (name) => [name, await readFile(new URL(name, deviceAgentDir), "utf8")] as const))),
    }
  : undefined;

// The gateway program a computer at home downloads when its owner pastes the line from Mission Control.
const gatewayProgramDir = new URL("../../../packages/gateway/", import.meta.url);
const gatewayProgram = existsSync(new URL("animates_gateway.py", gatewayProgramDir))
  ? {
      installer: await readFile(new URL("gateway-install.sh", gatewayProgramDir), "utf8"),
      program: await readFile(new URL("animates_gateway.py", gatewayProgramDir), "utf8"),
    }
  : undefined;

// Agent Client MCP resource: on only when the public origin and the credential
// pepper are both configured, so an unconfigured deploy has no /mcp route.
const agentServices = pool && runner && process.env.ANIMATES_PUBLIC_ORIGIN && process.env.AGENT_CREDENTIAL_PEPPER
  ? (() => {
      const pepper = createCredentialPepper(process.env.AGENT_CREDENTIAL_PEPPER);
      const connections = new AgentConnectionService({ runner, pepper });
      const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
      const access = new AgentAccessService({ runner, agentRunner, connections });
      // The read tools sign picture links with the same store the pictures live in.
      const pictureBucket = process.env.EVIDENCE_BUCKET;
      const reads = new ReadTools({
        runner: agentRunner,
        gatewayOnlineMs: GATEWAY_ONLINE_MS,
        ...(pictureBucket ? {
          pictures: {
            sign: (objectKey: string, expiresIn: number, contentType?: string) => getSignedUrl(boardStills, new GetObjectCommand({
              Bucket: pictureBucket, Key: objectKey, ...(contentType === undefined ? {} : { ResponseContentType: contentType }),
            }), { expiresIn }),
          },
        } : {}),
      });
      const setup = new SetupTools({ runner: agentRunner, gatewayOnlineMs: GATEWAY_ONLINE_MS });
      return { access, connections, reads, setup };
    })()
  : undefined;
const mcpAccess = agentServices?.access;
// The maker-facing management routes use the same two services as /mcp.
const agentAccess = agentServices && users
  ? new AgentAccessManagement((token, environmentId) => users.membershipOf(token, environmentId), agentServices.connections, agentServices.access)
  : undefined;
const agentReview = agentServices && users && runner
  ? new AgentReviewManagement((token, environmentId) => users.membershipOf(token, environmentId), runner)
  : undefined;

// A board's voice and sense of motion: the World's speech service (Polly makes a line's audio; Gemini on Vertex, in
// GEMINI_GCP_PROJECT with TRANSCRIPTION_MODEL_ID, transcribes what a board heard), and the evidence bucket, where a
// line's audio waits until its action ends and a recording the owner chose to keep is stored. Never logs text or audio.
const speech = new WorldSpeechService({
  region: awsRegion,
  // A Mate knows its Body: the engine a line is made with; neural unless SPEECH_ENGINE says generative.
  engine: speechEngineOf(process.env.SPEECH_ENGINE),
  ...(process.env.GEMINI_GCP_PROJECT ? { project: process.env.GEMINI_GCP_PROJECT } : {}),
  ...(process.env.TRANSCRIPTION_MODEL_ID ? { transcriptionModel: process.env.TRANSCRIPTION_MODEL_ID } : {}),
  log: (message) => console.log(`[speech] ${message}`),
});
const speechBucket = process.env.EVIDENCE_BUCKET;
const speechAudio = speechBucket ? {
  put: async (objectKey: string, audio: Uint8Array) => {
    await boardStills.send(new PutObjectCommand({ Bucket: speechBucket, Key: objectKey, Body: audio, ContentType: "audio/L16" }));
  },
  read: async (objectKey: string) => {
    try {
      const object = await boardStills.send(new GetObjectCommand({ Bucket: speechBucket, Key: objectKey }));
      return object.Body ? new Uint8Array(await object.Body.transformToByteArray()) : null;
    } catch (error) {
      if ((error as { name?: string }).name === "NoSuchKey") return null;
      throw error;
    }
  },
  delete: async (objectKey: string) => {
    await boardStills.send(new DeleteObjectCommand({ Bucket: speechBucket, Key: objectKey }));
  },
} : undefined;
const boardVoice: BoardVoice | undefined = speechAudio
  ? { audio: speechAudio, speech, log: (message) => console.log(`[speech] ${message}`) }
  : undefined;

// One service for boards and Gateways, so a picture or an Observation is handled the same either way.
const boardService = pool && runner
  ? new ControllerService(pool, runner, process.env.EVIDENCE_BUCKET ? {
      put: async (objectKey, bytes, contentType = "image/jpeg") => {
        await boardStills.send(new PutObjectCommand({
          Bucket: process.env.EVIDENCE_BUCKET, Key: objectKey, Body: bytes, ContentType: contentType,
        }));
      },
    } : undefined, boardVoice)
  : undefined;

const alsoAcceptedOrigins = (process.env.ANIMATES_ALSO_ACCEPTED_ORIGINS ?? "")
  .split(",").map((origin) => origin.trim()).filter((origin) => origin !== "");

// Fixture data only when asked for, and said out loud: never a silent fallback.
const { fixtureMode, warning: fixtureModeWarning } = fixtureModeFromEnvironment(process.env);
if (fixtureModeWarning !== undefined) console.warn(fixtureModeWarning);
if (fixtureMode) console.warn(FIXTURE_MODE_LOG_LINE);

const api = createApi({
  missionControl,
  ...(fixtureMode ? { fixtureMode } : {}),
  ...(pool ? { databaseCheck: async () => { await pool.query("SELECT 1"); } } : {}),
  ...(mcpAccess && process.env.ANIMATES_PUBLIC_ORIGIN ? {
    mcp: {
      access: mcpAccess,
      ...(agentServices?.reads ? { reads: agentServices.reads } : {}),
      ...(agentServices?.setup ? { setup: agentServices.setup } : {}),
      publicOrigin: process.env.ANIMATES_PUBLIC_ORIGIN,
      // Other addresses the service answers on (comma separated), so an old connection keeps working.
      ...(alsoAcceptedOrigins.length > 0 ? { alsoAcceptedOrigins } : {}),
      // Only behind the load balancer that sets X-Forwarded-Proto.
      trustForwardedProto: process.env.ANIMATES_TRUST_FORWARDED_PROTO === "1",
    },
  } : {}),
  ...(boardService ? { controllers: boardService } : {}),
  ...(pool && boardService ? { gateways: new GatewayService(pool, boardService) } : {}),
  ...(gatewayProgram ? { gatewayProgram } : {}),
  ...(agentAccess ? { agentAccess } : {}),
  ...(agentReview ? { agentReview } : {}),
  ...(deviceAgent ? { deviceAgent } : {}),
  ...(process.env.ANIMATES_PUBLIC_ORIGIN ? { publicOrigin: process.env.ANIMATES_PUBLIC_ORIGIN } : {}),
  ...(world ? { world } : {}),
  // Page views and a few product steps go to CloudWatch RUM only where a monitor is set, so local runs send nothing.
  ...(process.env.ANIMATES_RUM_APP_MONITOR_ID
    ? { analytics: { appMonitorId: process.env.ANIMATES_RUM_APP_MONITOR_ID, region: process.env.ANIMATES_RUM_REGION ?? "us-east-1" } }
    : {}),
  ...(users && supabaseUrl && supabasePublishableKey
    ? {
        users,
        publicConfig: { supabaseUrl, supabasePublishableKey, ...(captchaSiteKey ? { captchaSiteKey } : {}) },
        ...(publicViewer ? { showcaseEnvironmentId: publicViewer.environmentId } : {}),
      }
    : {}),
});

// Serve the built Mission Control from the same origin when it is present,
// as in the container. Unknown non-API paths fall back to the single page.
const missionControlDist = fileURLToPath(
  new URL("../../mission-control/dist/", import.meta.url),
);
if (existsSync(missionControlDist)) {
  await api.register(fastifyStatic, { root: missionControlDist });
  api.setNotFoundHandler((request, reply) =>
    servesWebApp(request.method, request.url)
      ? reply.sendFile("index.html")
      : reply.code(404).send({ status: "error", message: "Not found." }),
  );
}

/**
 * The Channel's model. Gemini model ids ("gemini-…") are asked on Vertex AI in GEMINI_GCP_PROJECT,
 * signed in as the portraits are; any other id is asked on Bedrock. Mates and the Director use one
 * provider, never a mix.
 */
function channelModel(): BedrockChannelModel {
  // Mates see their devices' pictures, so their model must take images.
  const mateModelId = process.env.MATE_MODEL_ID ?? process.env.BEDROCK_MODEL_ID ?? "";
  const directorModelId = process.env.DIRECTOR_MODEL_ID ?? process.env.THEME_MODEL_ID ?? "qwen.qwen3-next-80b-a3b";
  if (!isGeminiModel(mateModelId) && !isGeminiModel(directorModelId)) {
    return new BedrockChannelModel({ region: awsRegion, mateModelId, directorModelId });
  }
  const project = process.env.GEMINI_GCP_PROJECT;
  if (!isGeminiModel(mateModelId) || !isGeminiModel(directorModelId) || !project) {
    throw new Error("Gemini for the Channel needs MATE_MODEL_ID and DIRECTOR_MODEL_ID both Gemini models, and GEMINI_GCP_PROJECT set.");
  }
  return new BedrockChannelModel({
    region: awsRegion,
    mateModelId,
    directorModelId,
    client: new VertexChannelClient({
      project,
      ...(process.env.GEMINI_THINKING_LEVEL ? { thinkingLevel: process.env.GEMINI_THINKING_LEVEL } : {}),
      log: (message) => console.log(`[worker] ${message}`),
    }),
  });
}

// The worker carries every World's unattended work forward from PostgreSQL:
// routing new Observations, Mate turns, the Director, and each World's Heartbeat.
const s3 = new S3Client({ region: awsRegion });
const evidenceBucket = process.env.EVIDENCE_BUCKET;
const queue = pool ? new PgPendingWorkQueue(pool) : undefined;
const handlers = queue && runner && process.env.ANIMATES_WORKER !== "off"
  ? channelWorkHandlers({
      runner,
      model: channelModel(),
      social: {
        services: socialServices,
        media: episodeServices?.media instanceof S3EpisodeMedia ? episodeServices.media : undefined,
      },
      ...(speechAudio ? { speech, speechAudio } : {}),
      ...(evidenceBucket ? {
        stills: {
          read: async (objectKey: string) => {
            const object = await s3.send(new GetObjectCommand({ Bucket: evidenceBucket, Key: objectKey }));
            return object.Body ? new Uint8Array(await object.Body.transformToByteArray()) : null;
          },
        },
      } : {}),
      log: (message) => console.log(`[worker] ${message}`),
    })
  : undefined;
// A quick Channel, Requirement 3: one worker takes only the work a conversation waits on, looking for it often; the
// other takes background work (wrap-ups, consolidation, Heartbeats, social posts) and runs the upkeep, so a reply never
// waits behind a wrap-up.
const conversationWorker = queue && handlers
  ? new PendingWorkWorker(queue, handlers, { lane: "conversation", idleMs: 500, log: (message) => console.log(`[worker] ${message}`) })
  : undefined;
const worker = queue && handlers
  ? new PendingWorkWorker(queue, handlers, {
      lane: "background",
      idleTask: async () => {
        await queue.queueDueHeartbeats();
        // Each upkeep step runs even if another failed.
        const upkeep = await Promise.allSettled([
          pool!.query("SELECT app.record_gateway_offline_events($1)", [GATEWAY_ONLINE_MS]),
          pool!.query("SELECT app.soft_delete_expired_turn_input_records($1)", [turnInputRetentionDays()]),
          // Social posting: renew logins that are due, fail posts whose job is gone, clear old sign-ins. None sends anything.
          pool!.query("SELECT app.social_refresh_due()"),
          pool!.query("SELECT app.fail_interrupted_posts()"),
          pool!.query("SELECT app.clean_social_connect_states()"),
        ]);
        for (const step of upkeep) {
          if (step.status === "rejected") console.error(`[worker] upkeep failed: ${String(step.reason)}`);
        }
      },
      log: (message) => console.log(`[worker] ${message}`),
    })
  : undefined;

try {
  await api.listen({ host, port });
  conversationWorker?.start();
  worker?.start();
} catch (error: unknown) {
  console.error(`[api] could not start: ${error instanceof Error ? `${error.name}: ${error.message}` : String(error)}`);
  process.exitCode = 1;
}

for (const signal of ["SIGTERM", "SIGINT"] as const) {
  process.once(signal, () => {
    void (async () => {
      await Promise.all([conversationWorker?.stop(), worker?.stop()]);
      await api.close();
      await pool?.end();
      process.exit(0);
    })();
  });
}
