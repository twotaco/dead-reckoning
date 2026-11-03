import { readFile } from "node:fs/promises";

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
  }),
});

try {
  await api.listen({ host, port });
} catch (error: unknown) {
  api.log.error(error);
  process.exitCode = 1;
}
