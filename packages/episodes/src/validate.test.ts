import { describe, expect, it } from "vitest";

import { fixtureMaterial, fixturePlan } from "./day.fixture.js";
import type { EpisodePlan, Shot } from "./types.js";
import { numbersIn, sentenceCount, validateDayStory, validateEpisodePlan } from "./validate.js";

const material = fixtureMaterial();
/** The fixture plan with shot `index` changed. */
const withShot = (index: number, change: Partial<Shot>): EpisodePlan => {
  const plan = fixturePlan();
  return { ...plan, shots: plan.shots.map((shot, at) => (at === index ? { ...shot, ...change } : shot)) };
};
const problemsOf = (plan: EpisodePlan) => validateEpisodePlan(plan, material);

describe("validateEpisodePlan (Requirement 7.1)", () => {
  it("passes a plan that keeps every rule", () => {
    expect(problemsOf(fixturePlan())).toEqual([]);
  });

  it("rejects a shot that shows anything but what Requirement 3.4 allows", () => {
    expect(problemsOf(withShot(1, { captureKey: "c1" })).join()).toMatch(/title or end card shows no capture/u);
    expect(problemsOf(withShot(3, { captureKey: "" })).join()).toMatch(/must show a still, clip or reading/u);
    expect(problemsOf(withShot(3, { captureKey: "l1" })).join()).toMatch(/must show a still, clip or reading/u);
    expect(problemsOf(withShot(2, { captureKey: "c1", sources: ["e1"] })).join()).toMatch(/"previously" shows an earlier episode's cover/u);
    expect(problemsOf(withShot(3, { captureKey: "c9" })).join()).toMatch(/cover belongs only in "previously"/u);
  });

  it("rejects parts out of the Episode_Shape's order", () => {
    expect(problemsOf(withShot(6, { part: "hook" })).join()).toMatch(/parts must follow the episode's order/u);
  });

  it("rejects a speaker who is not in the Crew", () => {
    expect(problemsOf(withShot(0, { speaker: "m9" })).join()).toMatch(/m9 is not a Mate of the Crew/u);
    expect(problemsOf(withShot(0, { speaker: "" })).join()).toMatch(/is not a Mate of the Crew/u);
  });

  it("rejects a line with no Line_Source, or one not the speaker's own or not in the Day_Material", () => {
    expect(problemsOf(withShot(0, { sources: [] })).join()).toMatch(/cites no Line_Source/u);
    expect(problemsOf(withShot(0, { sources: ["t2"] })).join()).toMatch(/t2 is not one of m1's own/u);
    expect(problemsOf(withShot(0, { sources: ["l99"] })).join()).toMatch(/l99 is not in the day's material/u);
    // A Director's card, a Memory not kept today and a Belief that did not change today are not Line_Sources.
    expect(problemsOf(withShot(0, { sources: ["l4"] })).join()).toMatch(/l4 is not one of m1's own/u);
    expect(problemsOf(withShot(6, { sources: ["e2"] })).join()).toMatch(/e2 is not one of m2's own/u);
    expect(problemsOf(withShot(5, { sources: ["b2"] })).join()).toMatch(/b2 is not one of m1's own/u);
  });

  it("shows a line citing any Thought, said or not, as a thought, and a said line cites the line itself", () => {
    expect(problemsOf(withShot(3, { kind: "said" })).join()).toMatch(/cites a Thought, so it is shown as a thought/u);
    // t1 was said: a said line cites l1, the line it became, not t1.
    expect(problemsOf(withShot(0, { sources: ["t1"] })).join()).toMatch(/cites a Thought, so it is shown as a thought/u);
    expect(problemsOf(withShot(0, { kind: "thought", sources: ["t1"], line: "A deer, right at the gate." }))).toEqual([]);
  });

  it("shows a member's words only as they wrote them, trimmed at the ends", () => {
    expect(problemsOf(withShot(4, { line: "Follow it" }))).toEqual([]);
    expect(problemsOf(withShot(4, { line: "Please follow it!" })).join()).toMatch(/not reworded/u);
    expect(problemsOf(withShot(4, { line: "Go after it!" })).join()).toMatch(/not reworded/u);
  });

  it("rejects a number its sources do not hold, in digits or in words, and a line sharing no word with them", () => {
    // l3 says sixty-one; the line may say 61 or sixty one, never sixty-two or 40.
    expect(problemsOf(withShot(6, { line: "Battery's at 61." }))).toEqual([]);
    expect(problemsOf(withShot(6, { line: "Battery's at sixty one." }))).toEqual([]);
    expect(problemsOf(withShot(6, { line: "Battery's at sixty-two." })).join()).toMatch(/states 62, which its sources do not/u);
    expect(problemsOf(withShot(6, { line: "Battery's at 61, down 40." })).join()).toMatch(/states 40/u);
    expect(problemsOf(withShot(0, { line: "Something strange is happening tonight." })).join()).toMatch(/shares no word with its sources/u);
    // Rewording passes.
    expect(problemsOf(withShot(0, { line: "Look, a deer at our gate." }))).toEqual([]);
  });

  it("reads numbers in digits and in words", () => {
    expect([...numbersIn("At 06:40, a hundred and twenty-five deer; 7.5 metres; zero left; Ninety nine.")].sort((a, b) => a - b))
      .toEqual([0, 6, 7.5, 25, 40, 99, 100]);
  });

  it("rejects a clock time in a voiced or thought line", () => {
    expect(problemsOf(withShot(0, { line: "At 09:02, a deer by the gate." })).join()).toMatch(/says a clock time/u);
    expect(problemsOf(withShot(3, { line: "I would chase it, 9:15 or not." })).join()).toMatch(/says a clock time/u);
  });

  it("rejects an opinion or fiction label", () => {
    expect(problemsOf(withShot(0, { line: "Opinion: a deer by the gate." })).join()).toMatch(/opinion or fiction label/u);
    expect(problemsOf(withShot(0, { line: "A deer by the gate (just a story)." })).join()).toMatch(/opinion or fiction label/u);
    expect(problemsOf(withShot(0, { line: "[Fiction] A deer by the gate." })).join()).toMatch(/opinion or fiction label/u);
  });

  it("rejects a line shown over a capture of another Moment than its sources'", () => {
    // l3 is about the battery (k2): it is never shown over the deer (k1), and the deer line never over the battery card.
    expect(problemsOf(withShot(6, { captureKey: "c1" })).join()).toMatch(/Moment that shows c3, not c1/u);
    expect(problemsOf(withShot(0, { captureKey: "c3" })).join()).toMatch(/Moment that shows c1 or c2, not c3/u);
    // A Belief or Memory leaves the capture open.
    expect(problemsOf(withShot(5, { captureKey: "c3" }))).toEqual([]);
  });

  it("requires exactly one title card and one end card, at most one hook, and the end card last", () => {
    const plan = fixturePlan();
    const without = (part: string) => ({ ...plan, shots: plan.shots.filter((shot) => shot.part !== part) });
    expect(problemsOf(without("title")).join()).toMatch(/0 title cards/u);
    expect(problemsOf(without("end_card")).join()).toMatch(/0 end cards[\s\S]*end card is the last shot/u);
    const twoHooks = { ...plan, shots: [plan.shots[0]!, plan.shots[0]!, ...plan.shots.slice(1)] };
    expect(problemsOf(twoHooks).join()).toMatch(/2 hooks/u);
  });

  it("rejects a member's words given a voice, or member text that is not that member's own line", () => {
    expect(problemsOf(withShot(4, { kind: "said" })).join()).toMatch(/member's words are never voiced/u);
    expect(problemsOf(withShot(4, { sources: ["l2", "l1"] })).join()).toMatch(/exactly one line, that member's own/u);
    expect(problemsOf(withShot(4, { sources: ["l1"] })).join()).toMatch(/exactly one line, that member's own/u);
    expect(problemsOf(withShot(4, { speaker: "m1" })).join()).toMatch(/member text belongs to a member/u);
  });

  it("rejects a capture or a cite from outside the Moments the Day_Story chose", () => {
    const plan = fixturePlan();
    const onlyDeer = { ...plan, story: { ...plan.story, moments: [plan.story.moments[0]!] } };
    const problems = problemsOf(onlyDeer).join();
    // The close shows c3 and cites l3, both of k2, which this story did not choose.
    expect(problems).toMatch(/c3 is not a capture of the Moments the Day_Story chose/u);
    expect(problems).toMatch(/l3 is not a line or Thought of the Moments the Day_Story chose/u);
    // Earlier covers, Memories and Beliefs stay open: no other problem.
    expect(problemsOf(onlyDeer)).toHaveLength(2);
  });

  it("rejects a line about a picture shown over a different picture", () => {
    expect(problemsOf(withShot(0, { captureKey: "c2" })).join()).toMatch(/about c1, so the shot shows that picture, not c2/u);
    // A Thought whose Moment began with a picture is about that picture too.
    expect(problemsOf(withShot(3, { captureKey: "c2" })).join()).toMatch(/about c1/u);
  });

  it("rejects a line over the Line_Limit or longer than two sentences", () => {
    const long = Array.from({ length: 25 }, () => "deer").join(" ");
    expect(problemsOf(withShot(0, { line: long })).join()).toMatch(/25 words/u);
    expect(problemsOf(withShot(0, { line: "A deer. Right here. Look!" })).join()).toMatch(/more than 2 sentences/u);
    expect(sentenceCount("A deer… at the gate.")).toBe(2);
    expect(sentenceCount("It's 7.5 metres away.")).toBe(1);
  });

  it("rejects a Day_Story or Open_Question that cites nothing in the Day_Material", () => {
    const plan = fixturePlan();
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: [{ momentKey: "k1", why: "", cites: [] }] } }).join()).toMatch(/Story moment 1 \(k1\) cites nothing/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: [] } }).join()).toMatch(/one to three Moments/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, throughline: "" } }).join()).toMatch(/needs a throughline/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: [{ momentKey: "c1", why: "", cites: ["l1"] }] } }).join()).toMatch(/c1 is not a Moment/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, changed: [{ text: "x", cites: [] }] } }).join()).toMatch(/What changed 1 cites nothing/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, open: [{ text: "x", cites: ["t99"] }] } }).join()).toMatch(/t99, which is not a record/u);
    expect(problemsOf({ ...plan, openQuestions: [{ text: "x", cites: [] }] }).join()).toMatch(/Open question 1 cites nothing/u);
    expect(problemsOf({ ...plan, openQuestions: [{ text: "x", cites: ["c9"] }] }).join()).toMatch(/c9, which is not a record of the day/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, centre: ["y1"] } }).join()).toMatch(/y1, which is not a Mate/u);
    const four = Array.from({ length: 4 }, () => ({ momentKey: "k1", why: "", cites: ["l1"] }));
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: four } }).join()).toMatch(/at most 3/u);
  });

  it("rejects a Day_Story whose chosen Moments hold no capture when the day has one", () => {
    const plan = fixturePlan();
    const bare = { ...plan.story, moments: [{ momentKey: "k3", why: "The card.", cites: ["l4"] }] };
    expect(validateDayStory(bare, material).join()).toMatch(/None of the chosen Moments has a capture to show; choose at least one of k1, k2/u);
    expect(validateDayStory({ ...bare, moments: [...bare.moments, plan.story.moments[0]!] }, material)).toEqual([]);
  });

  it("passes a Day_Story that says the day has no throughline, citing nothing", () => {
    const story = { throughline: "", noThroughline: true, moments: [], centre: [], changed: [], open: [], tone: "account" as const };
    expect(validateDayStory(story, material)).toEqual([]);
    expect(problemsOf({ ...fixturePlan(), story })).toEqual([]);
  });

  it("times the episode as the render will, not by the model's seconds, and rejects one under 20 or over 60", () => {
    const plan = fixturePlan();
    // The model's own seconds do not count for a voiced line: claiming 1 second each changes nothing.
    expect(problemsOf({ ...plan, shots: plan.shots.map((shot) => (shot.kind === "said" ? { ...shot, seconds: 1 } : shot)) })).toEqual([]);
    // Too short: the cards and one line.
    const short = { ...plan, shots: [plan.shots[0]!, plan.shots[1]!, plan.shots.at(-1)!] };
    expect(problemsOf(short).join()).toMatch(/about \d+(\.\d)?s as rendered; keep the episode between 20 and 60s/u);
    // Too long: the same lines many times over, though the model says 2 seconds each.
    const moments = Array.from({ length: 30 }, () => ({ ...plan.shots[6]!, part: "close" as const, seconds: 2 }));
    expect(problemsOf({ ...plan, shots: [...plan.shots.slice(0, -1), ...moments, plan.shots.at(-1)!] }).join()).toMatch(/keep the episode between 20 and 60s/u);
  });

  it("shows a line as a thought only when it cites one of the Mate's Thoughts", () => {
    expect(problemsOf(withShot(0, { kind: "thought" })).join()).toMatch(/shown as a thought cites at least one of the Mate's Thoughts/u);
  });

  it("rejects a shot with no speaker that has a line", () => {
    expect(problemsOf(withShot(1, { line: "Hello." })).join()).toMatch(/no line has no speaker and no sources/u);
  });
});
