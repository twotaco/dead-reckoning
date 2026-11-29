import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { BedrockRuntimeClient, type ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { loadDayReadOnly } from "@dead-reckoning/postgres";
import pg from "pg";

import { assembleDay } from "./assemble.js";
import { EpisodePlanError, writeEpisodePlan } from "./plan.js";

export type PlanOnlyRequest = Readonly<{
  /** An administrator's database URL: the day is read in one READ ONLY transaction, rolled back. */
  databaseUrl: string;
  organizationId: string;
  environmentId: string;
  /** YYYY-MM-DD; the World's today so far when not given. */
  localDate?: string;
  region: string;
  modelId: string;
  outDir: string;
}>;

/**
 * The live day, planned only (Requirement 8.6): reads the day read-only, assembles it, and asks the Episode_Writer for a
 * plan. It writes day.json (the DayRecords and the Day_Material), story.json, plan.json and calls.json (each model call
 * with its answer) to `outDir`, and stores, renders and posts nothing. The files hold a real World's day: they stay on
 * the machine that made them.
 */
export async function runPlanOnly(request: PlanOnlyRequest): Promise<Readonly<{ status: "planned" | "skipped" | "failed"; detail: string }>> {
  await mkdir(request.outDir, { recursive: true });
  const write = (name: string, value: unknown) => writeFile(join(request.outDir, name), `${JSON.stringify(value, null, 2)}\n`);

  const client = new pg.Client({ connectionString: request.databaseUrl, application_name: "animates-episode-plan-only" });
  await client.connect();
  let records;
  try {
    records = await loadDayReadOnly(client, request.organizationId, request.environmentId, request.localDate);
  } finally {
    await client.end();
  }
  if (records === null) throw new Error("No such World in that Organization.");

  const dayNumber = (records.previousEpisodes.at(-1)?.dayNumber ?? 0) + 1;
  // Nothing is fetched or rendered: a capture names its stored object instead of a local file.
  const assembled = await assembleDay(records, { dayNumber, fetchMedia: async (media) => media.objectKey });
  await write("day.json", { records, material: assembled.material });
  if (assembled.kind === "insufficient") {
    await write("plan.json", { skipped: assembled.reason });
    return { status: "skipped", detail: assembled.reason };
  }

  const bedrock = new BedrockRuntimeClient({ region: request.region });
  const calls: unknown[] = [];
  const recording = {
    send: async (command: ConverseCommand, options?: { abortSignal?: AbortSignal }) => {
      const started = Date.now();
      const input = command.input as { outputConfig?: { textFormat?: { structure?: { jsonSchema?: { name?: string } } } } };
      const name = input.outputConfig?.textFormat?.structure?.jsonSchema?.name ?? "call";
      try {
        const response = await bedrock.send(command, options);
        calls.push({ call: name, seconds: (Date.now() - started) / 1000, usage: response.usage ?? null,
          answer: response.output?.message?.content?.find((block) => typeof block.text === "string")?.text ?? null });
        return response;
      } catch (error) {
        calls.push({ call: name, seconds: (Date.now() - started) / 1000, error: error instanceof Error ? `${error.name}: ${error.message}` : String(error) });
        throw error;
      }
    },
  };
  try {
    const plan = await writeEpisodePlan(assembled.material, { region: request.region, modelId: request.modelId, client: recording });
    await write("story.json", plan.story);
    await write("plan.json", { modelId: request.modelId, leftOut: assembled.material.leftOut, ...plan });
    return { status: "planned", detail: plan.title };
  } catch (error) {
    if (!(error instanceof EpisodePlanError)) throw error;
    await write("plan.json", { modelId: request.modelId, failed: error.message, problems: error.problems });
    return { status: "failed", detail: error.message };
  } finally {
    await write("calls.json", calls);
  }
}
