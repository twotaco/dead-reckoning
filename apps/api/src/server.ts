import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import fastifyStatic from "@fastify/static";
import pg from "pg";

import { createBedrockCharacterModelFromEnvironment } from "@dead-reckoning/application";
import { createSelectedObservationAdapter } from "@dead-reckoning/environment-gateway";
import { environmentId, organizationId } from "@dead-reckoning/domain";
import { PgTenantTransactionRunner } from "@dead-reckoning/postgres";

import { createApi } from "./app.js";
import { PgWorldService, publicViewerFromEnvironment, type WorldService } from "./animates-world.js";
import { LocalMissionControlService } from "./mission-control.js";
import { characterAgentFromEnvironment, PgMissionControlRepository } from "./mission-control-store.js";
import { SignedTokenVerifier } from "./auth.js";
import { PgWorldDirectory, UserWorldsService } from "./user-worlds.js";

const host = process.env.HOST ?? "0.0.0.0";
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
      max: 6,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      application_name: "animates-web",
    })
  : undefined;
const runner = pool ? new PgTenantTransactionRunner(pool) : undefined;

const publicViewer = publicViewerFromEnvironment(process.env);
const world: WorldService | undefined = runner && publicViewer
  ? new PgWorldService(runner, publicViewer.viewer, publicViewer.environmentId)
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
    )
  : undefined;

const api = createApi({
  missionControl,
  ...(world ? { world } : {}),
  ...(users && supabaseUrl && supabasePublishableKey
    ? {
        users,
        publicConfig: { supabaseUrl, supabasePublishableKey },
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
    request.method === "GET" && !request.url.startsWith("/api/")
      ? reply.sendFile("index.html")
      : reply.code(404).send({ status: "error", message: "Not found." }),
  );
}

try {
  await api.listen({ host, port });
} catch (error: unknown) {
  api.log.error(error);
  process.exitCode = 1;
}
