import type { ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import { describe, expect, it } from "vitest";

import { judgePlan, scorecardRow, SCORECARD_HEADER, type RunResult } from "../scripts/episode-judge.js";

const verdict = (score: number, added: string[] = []) => ({
  scores: { story: score, fitsWorld: score, inCharacter: score, grounded: score, newcomer: score }, added, notes: "",
});

describe("the Episode_Eval's Judge and Scorecard (Requirements 8.3, 8.4)", () => {
  it("asks the Judge about the material and the plan, and reads its verdict", async () => {
    const asked: ConverseCommand[] = [];
    const client = { send: async (command: ConverseCommand) => {
      asked.push(command);
      return { output: { message: { content: [{ text: JSON.stringify(verdict(4, ["A ghost drove the robot."])) }] } }, usage: { inputTokens: 10, outputTokens: 5 } };
    } };
    const judged = await judgePlan(client, "judge-model", { moments: [] }, { title: "T" });
    expect(judged.verdict).toEqual(verdict(4, ["A ghost drove the robot."]));
    expect(judged).toMatchObject({ inputTokens: 10, outputTokens: 5 });
    const text = String(asked[0]!.input.messages?.[0]?.content?.[0]?.text);
    expect(JSON.parse(text)).toEqual({ material: { moments: [] }, plan: { title: "T" } });
  });

  it("averages the Judge over the plans that passed, counts the lines that add, and prices what it can", () => {
    const runs: RunResult[] = [
      { passed: true, verdict: verdict(4, ["one"]), seconds: 30, inputTokens: 1_000_000, outputTokens: 100_000, problems: [] },
      { passed: true, verdict: verdict(2), seconds: 50, inputTokens: 1_000_000, outputTokens: 100_000, problems: [] },
      { passed: false, verdict: null, seconds: 10, inputTokens: 1_000_000, outputTokens: 100_000, problems: ["too long"] },
    ];
    expect(scorecardRow("gemini-3.8-flash", "gemini-3.8-flash", runs))
      .toBe("| gemini-3.8-flash | 2 of 3 | 3.0 | 3.0 | 3.0 | 3.0 | 3.0 | 1 | 30.0 s | 1000000 in, 100000 out ($1.125) |");
    expect(scorecardRow("Before", "kimi", [{ ...runs[2]!, inputTokens: 0, outputTokens: 0 }]))
      .toContain("| 0 of 1 | – | – | – | – | – | 0 | 10.0 s | not recorded |");
    expect(SCORECARD_HEADER.split("\n")[0]!.split("|").length).toBe(scorecardRow("x", "x", runs).split("|").length);
  });
});
