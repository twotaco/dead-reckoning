import { describe, expect, it } from "vitest";

import { generateEpisodePlan } from "./legacy-plan.js";
import { wrap } from "./render.js";
import type { EpisodeMaterial, EpisodePlan, Shot } from "./legacy-types.js";
import { validateEpisodePlan } from "./legacy-validate.js";

const material: EpisodeMaterial = {
  series: "Dead Reckoning",
  environmentName: "Test cottage",
  localDate: "2026-11-02",
  dayNumber: 3,
  items: [
    { id: "clip", kind: "clip", capturedAt: "2026-11-01T22:14:05Z", localTime: "07:14", source: "Deck cam", text: "A deer grazes.", mediaPath: "/x.mp4" },
    { id: "said", kind: "exchange", capturedAt: "2026-11-01T22:15:00Z", localTime: "07:15", source: "Moulder", speaker: "moulder", text: "No dock." },
    { id: "temp", kind: "reading", capturedAt: "2026-11-02T03:00:00Z", localTime: "12:00", source: "Sunroom", text: "Temperature.", reading: { label: "Temperature", value: "9", unit: "°C" } },
  ],
  previousEpisodes: [{
    dayNumber: 2,
    title: "The Web",
    summary: "A web appeared.",
    coverItem: { id: "cover", kind: "still", capturedAt: "2026-10-31T23:05:00Z", localTime: "08:05", source: "Sunroom cam", text: "A web.", mediaPath: "/w.jpg" },
  }],
};

const shot = (beat: Shot["beat"], materialId: string | null, line = "", seconds = 4): Shot => ({
  beat,
  materialId,
  speaker: line ? "moulder" : "none",
  line,
  seconds,
});

const goodPlan: EpisodePlan = {
  title: "No Dock",
  summary: "A deer came.",
  postCaption: "It has no dock.",
  hashtags: ["DeadReckoning"],
  shots: [
    shot("cold_open", "clip", "It is consuming the ground itself.", 3),
    shot("title", null, "", 2),
    shot("previously", "cover", "Yesterday's web is still unexplained.", 4),
    shot("case", "clip", "No dock. No supervisor.", 6),
    shot("evidence", "temp", "Nine degrees. It does not care.", 4),
    shot("diary_close", "clip", "Where does it go when it leaves?", 4),
    shot("end_card", null, "", 2),
  ],
};

describe("validateEpisodePlan", () => {
  it("accepts a plan built from captured material and earlier covers", () => {
    expect(validateEpisodePlan(goodPlan, material)).toEqual([]);
  });

  it("rejects shots that show anything other than a captured still, clip, or reading", () => {
    const plan = { ...goodPlan, shots: goodPlan.shots.map((s) => (s.beat === "case" ? { ...s, materialId: "said" } : s)) };
    const invented = { ...goodPlan, shots: goodPlan.shots.map((s) => (s.beat === "case" ? { ...s, materialId: "owl-photo" } : s)) };
    expect(validateEpisodePlan(plan, material).join()).toContain("must show a captured");
    expect(validateEpisodePlan(invented, material).join()).toContain("owl-photo");
  });

  it("enforces template order, speakers, line length, and total length", () => {
    const reordered = { ...goodPlan, shots: [goodPlan.shots[3]!, goodPlan.shots[0]!, ...goodPlan.shots.slice(4)] };
    expect(validateEpisodePlan(reordered, material).join()).toContain("template order");
    const silent = { ...goodPlan, shots: [{ ...goodPlan.shots[0]!, line: "" }, ...goodPlan.shots.slice(1)] };
    expect(validateEpisodePlan(silent, material).join()).toContain("no line");
    const long = { ...goodPlan, shots: [{ ...goodPlan.shots[0]!, line: "word ".repeat(30) }, ...goodPlan.shots.slice(1)] };
    expect(validateEpisodePlan(long, material).join()).toContain("30 words");
    const short = { ...goodPlan, shots: goodPlan.shots.slice(0, 2) };
    expect(validateEpisodePlan(short, material).join()).toContain("between 20 and 60");
  });
});

describe("generateEpisodePlan", () => {
  it("regenerates once with the problems, then returns a valid plan", async () => {
    const requests: string[] = [];
    const bad = { ...goodPlan, shots: goodPlan.shots.map((s) => (s.beat === "case" ? { ...s, materialId: "owl-photo" } : s)) };
    const replies = [bad, { ...goodPlan, shots: goodPlan.shots.map((s) => ({ ...s, materialId: s.materialId ?? "" })) }];
    const plan = await generateEpisodePlan(material, {
      region: "us-east-1",
      modelId: "example.model",
      client: {
        send: async (command) => {
          requests.push(String(command.input.messages?.[0]?.content?.[0]?.text));
          return { output: { message: { content: [{ text: JSON.stringify(replies.shift()) }] } } };
        },
      },
    });
    expect(plan.shots[1]?.materialId).toBeNull();
    expect(requests).toHaveLength(2);
    expect(requests[0]).not.toContain("/x.mp4");
    expect(requests[1]).toContain("owl-photo");
  });
});

describe("wrap", () => {
  it("wraps captions at word boundaries", () => {
    expect(wrap("It is consuming the ground itself and the hedge", 18)).toBe("It is consuming\nthe ground itself\nand the hedge");
  });
});
