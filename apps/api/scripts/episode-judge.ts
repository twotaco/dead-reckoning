/**
 * The Episode_Eval's Judge and Scorecard (Episodes tell the World's story, Requirements 8.3 and 8.4). The Judge reads a
 * day's material and one plan made from it, and scores the plan; the Scorecard puts each writer's runs beside the plans the
 * writer made before this story. Pure apart from the one model call `judgePlan` makes.
 */
import { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";

export const CRITERIA = ["story", "fitsWorld", "inCharacter", "grounded", "newcomer"] as const;
export type Criterion = (typeof CRITERIA)[number];

export type Verdict = Readonly<{
  scores: Readonly<Record<Criterion, number>>;
  /** Each line that adds what its sources do not hold, quoted. */
  added: readonly string[];
  notes: string;
}>;

export const JUDGE_SYSTEM = `You judge the plan of a short daily video episode about a World of devices with characters. You get the day's material (everything that really happened, as records: each moment's captures, the characters' thoughts said and unsaid, their lines in the shared channel, actions, facts, beliefs and memories, and the World's own description and Scenario) and one plan made from it (its shots, each with the capture on screen, who speaks and the line).
Score the plan from 1 (bad) to 5 (excellent) on:
- story: it follows the day's story as the records show it: what someone wanted, where they disagreed, what an action found, what changed; not a list of readings, and nothing the records do not show.
- fitsWorld: it fits the World as its description and Scenario ask: a story, in their tone, in a World made for a story; a plain, warm account of what happened and what matters, with no mystery or stakes, in a World made to watch a place.
- inCharacter: each character sounds like itself, as its profile says, and says only what it could know.
- grounded: every line holds only what the records hold. In added, quote each line that adds an event, reading, claim, motive or feeling the records do not show; an empty list means none.
- newcomer: someone who has never seen this World can follow it and would want to watch it.
Then give short notes on what most helps or hurts the plan.`;

const JUDGE_SCHEMA = {
  type: "object", additionalProperties: false, required: ["scores", "added", "notes"],
  properties: {
    scores: { type: "object", additionalProperties: false, required: [...CRITERIA],
      properties: Object.fromEntries(CRITERIA.map((name) => [name, { type: "integer", description: "1 to 5" }])) },
    added: { type: "array", items: { type: "string" } },
    notes: { type: "string" },
  },
};

type Sender = { send(command: ConverseCommand): Promise<unknown> };

/** Asks the Judge about one plan. The material is what the plan was made from, without file paths or stored ids. */
export async function judgePlan(client: Sender, judgeModel: string, material: unknown, plan: unknown): Promise<Readonly<{
  verdict: Verdict; inputTokens: number | null; outputTokens: number | null; seconds: number;
}>> {
  const started = Date.now();
  const response = await client.send(new ConverseCommand({
    modelId: judgeModel,
    system: [{ text: JUDGE_SYSTEM }],
    messages: [{ role: "user", content: [{ text: JSON.stringify({ material, plan }) }] }],
    inferenceConfig: { maxTokens: 4_000 },
    outputConfig: { textFormat: { type: "json_schema", structure: { jsonSchema: { name: "verdict", description: "The Judge's verdict", schema: JSON.stringify(JUDGE_SCHEMA) } } } },
  })) as { output?: { message?: { content?: { text?: string }[] } }; usage?: { inputTokens?: number; outputTokens?: number } };
  const text = (response.output?.message?.content ?? []).map((block) => block.text ?? "").join("").trim();
  const verdict = JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, "")) as Verdict;
  return { verdict, inputTokens: response.usage?.inputTokens ?? null, outputTokens: response.usage?.outputTokens ?? null, seconds: (Date.now() - started) / 1000 };
}

/** One plan's result: whether it passed the checks, its verdict when judged, and its cost. */
export type RunResult = Readonly<{
  passed: boolean;
  verdict: Verdict | null;
  seconds: number;
  inputTokens: number;
  outputTokens: number;
  problems: readonly string[];
}>;

/** List prices in US dollars per million input and output tokens, by a part of the model id. A model with none shows tokens only. */
export const PRICES: readonly Readonly<{ match: string; input: number; output: number }>[] = [
  { match: "claude-opus-4", input: 5, output: 25 },
  { match: "claude-sonnet-4", input: 3, output: 15 },
  { match: "gemini-3.8-flash", input: 0.75, output: 3.75 },
];

/** A Scorecard row for one writer on one day: checks passed, the Judge's averages, and mean time and tokens per plan. */
export function scorecardRow(label: string, model: string, runs: readonly RunResult[]): string {
  const judged = runs.flatMap((run) => (run.verdict === null ? [] : [run.verdict]));
  const mean = (values: readonly number[]) => (values.length === 0 ? "–" : (values.reduce((sum, value) => sum + value, 0) / values.length).toFixed(1));
  const scores = CRITERIA.map((criterion) => mean(judged.map((verdict) => verdict.scores[criterion])));
  const added = judged.reduce((sum, verdict) => sum + verdict.added.length, 0);
  const input = runs.reduce((sum, run) => sum + run.inputTokens, 0) / Math.max(1, runs.length);
  const output = runs.reduce((sum, run) => sum + run.outputTokens, 0) / Math.max(1, runs.length);
  const price = PRICES.find((item) => model.includes(item.match));
  const cost = price === undefined ? "no price" : `$${((input * price.input + output * price.output) / 1_000_000).toFixed(3)}`;
  const tokens = input + output === 0 ? "not recorded" : `${Math.round(input)} in, ${Math.round(output)} out (${cost})`;
  return `| ${label} | ${runs.filter((run) => run.passed).length} of ${runs.length} | ${scores.join(" | ")} | ${added} | `
    + `${mean(runs.map((run) => run.seconds))} s | ${tokens} |`;
}

export const SCORECARD_HEADER = `| Writer | Passed the checks | Story | Fits the World | In character | Grounded | Newcomer | Lines that add | Time per plan | Tokens per plan |
|---|---|---|---|---|---|---|---|---|---|`;
