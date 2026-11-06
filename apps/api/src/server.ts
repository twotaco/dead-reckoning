import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";

import fastifyStatic from "@fastify/static";

import { createBedrockCharacterModelFromEnvironment } from "@dead-reckoning/application";
import { createSelectedObservationAdapter } from "@dead-reckoning/environment-gateway";

import { createApi } from "./app.js";
import { LocalMissionControlService } from "./mission-control.js";

const host = process.env.HOST ?? "0.0.0.0";
const port = Number.parseInt(process.env.PORT ?? "3000", 10);
const selectionUrl = new URL(
  "../../../artifacts/capability-manifest/selection.json",
  import.meta.url,
);
const selection = JSON.parse(await readFile(selectionUrl, "utf8")) as unknown;
const api = createApi({
  missionControl: new LocalMissionControlService({
    liveObservationSource: createSelectedObservationAdapter(selection),
    // Live characters on Bedrock when a model is configured; otherwise the
    // offline deterministic model keeps local runs free and predictable.
    ...(process.env.BEDROCK_MODEL_ID
      ? { characterModel: createBedrockCharacterModelFromEnvironment() }
      : {}),
  }),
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
