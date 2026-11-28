import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

import { BEATS, SPEAKERS, type EpisodeMaterial, type EpisodePlan } from "./legacy-types.js";
import { validateEpisodePlan } from "./legacy-validate.js";

/** Bedrock-safe schema: no minLength, oneOf, const, format, or uniqueItems. */
const PLAN_SCHEMA = JSON.stringify({
  type: "object",
  properties: {
    title: { type: "string", description: "Short episode title, 2-6 words." },
    summary: { type: "string", description: "One paragraph remembered for future 'previously' callbacks: what happened and what changed." },
    postCaption: { type: "string", description: "One-line hook for the Instagram/YouTube post." },
    hashtags: { type: "array", items: { type: "string" } },
    shots: {
      type: "array",
      minItems: 1,
      items: {
        type: "object",
        properties: {
          beat: { type: "string", enum: [...BEATS] },
          materialId: {
            type: "string",
            description: "Id of a captured still, clip, or reading to show. Empty only for title and end_card.",
          },
          speaker: { type: "string", enum: [...SPEAKERS] },
          line: { type: "string", description: "Spoken line, 4-14 words, empty when speaker is none." },
          seconds: { type: "number" },
        },
        required: ["beat", "materialId", "speaker", "line", "seconds"],
        additionalProperties: false,
      },
    },
  },
  required: ["title", "summary", "postCaption", "hashtags", "shots"],
  additionalProperties: false,
});

const SYSTEM_PROMPT = `You write the daily episode of Dead Reckoning: a 20-60 second vertical short for Instagram Reels and YouTube Shorts.

Premise: a lightning strike woke forgotten machines in a cottage near Lake Yamanaka, Japan, at Halloween. Moulder is a retired Roomba 960 and self-appointed paranormal investigator: dramatic, suspicious, pattern-seeking; he reads the world through his floor-cleaning past (a grazing deer might be a giant outdoor vacuum with no dock). Scullery is his virtual forensic partner: calm, exact, dry, skeptical, privately fascinated. One sees menace, the other sees evidence. Neither knows it is in a comedy: underplay the joke, specificity beats zaniness.

Each episode is Day N of their diary, built only from what was really captured today.

Beats, in this order, skipping any with no real material:
1 cold_open (2-3s): the day's most striking capture; one hook line, usually Moulder.
2 title (1.5-2s): series title card; materialId empty; speaker none.
3 previously (optional, 3-5s): an earlier episode's cover still; one callback line.
4 case (10-30s, 1-4 shots): today's highlights; Moulder's theory and Scullery's reading alternate; disagreement drives it.
5 evidence (3-8s): a reading or second capture that settles it, or fails to.
6 action (only if an action happened): what was done and what it found.
7 diary_close (4-8s, 1-2 shots): what changed today, and the question for tomorrow.
8 end_card (1.5s): materialId empty; speaker none.

Rules:
- Every shot except title and end_card shows a material item whose kind is still, clip, or reading, by its exact id. Never reference anything else.
- Never invent visitors, actions, readings, or events. A quiet day makes a short, wry episode.
- Draw lines from what the Mates actually said today (exchange items), tightened for speech: 4-14 words, at most two sentences.
- Recurring visitors are recurring: use previous episodes and memories so the story progresses.
- Seconds: about 2.6 words per second of speech plus a short pause. Total 20-60 seconds.`;

export type PlanModelConfig = Readonly<{
  region: string;
  modelId: string;
  client?: { send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown> };
}>;

export class EpisodePlanError extends Error {
  constructor(message: string, readonly problems: readonly string[] = []) {
    super(message);
    this.name = "EpisodePlanError";
  }
}

/** One structured-output call, validated; regenerates once with the problems. */
export async function generateEpisodePlan(
  material: EpisodeMaterial,
  config: PlanModelConfig,
): Promise<EpisodePlan> {
  const client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  let feedback: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const response = await client.send(new ConverseCommand({
      modelId: config.modelId,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [{ role: "user", content: [{ text: buildRequest(material, feedback) }] }],
      inferenceConfig: { maxTokens: 6_000 },
      outputConfig: {
        textFormat: {
          type: "json_schema",
          structure: { jsonSchema: { name: "episode_plan", description: "A daily episode plan", schema: PLAN_SCHEMA } },
        },
      },
    }), { abortSignal: AbortSignal.timeout(170_000) });
    const plan = parsePlan(response);
    const problems = validateEpisodePlan(plan, material);
    if (problems.length === 0) return plan;
    feedback = problems;
  }
  throw new EpisodePlanError("The episode plan failed validation twice.", feedback);
}

function buildRequest(material: EpisodeMaterial, feedback: readonly string[]): string {
  const request = {
    task: "write_daily_episode",
    series: material.series,
    environment: material.environmentName,
    localDate: material.localDate,
    dayNumber: material.dayNumber,
    // File paths stay local; the model sees ids, kinds, times, and text.
    material: material.items.map((item) => Object.fromEntries(
      Object.entries(item).filter(([key]) => key !== "mediaPath"),
    )),
    previousEpisodes: material.previousEpisodes.map((episode) => ({
      dayNumber: episode.dayNumber,
      title: episode.title,
      summary: episode.summary,
      coverItemId: episode.coverItem?.id ?? null,
    })),
  };
  const fix = feedback.length > 0
    ? `\n\nYour previous plan had these problems; fix all of them:\n- ${feedback.join("\n- ")}`
    : "";
  return JSON.stringify(request) + fix;
}

function parsePlan(response: unknown): EpisodePlan {
  const content = (response as { output?: { message?: { content?: Array<{ text?: string }> } } })
    .output?.message?.content ?? [];
  const text = content.find((block) => typeof block.text === "string" && block.text.trim())?.text;
  if (!text) throw new EpisodePlanError("The model returned no episode plan.");
  try {
    const raw = JSON.parse(text) as EpisodePlan & { shots: Array<{ materialId: string | null }> };
    return { ...raw, shots: raw.shots.map((shot) => ({ ...shot, materialId: shot.materialId || null })) };
  } catch {
    throw new EpisodePlanError("The model returned an episode plan that is not valid JSON.");
  }
}
