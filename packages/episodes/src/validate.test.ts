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
    expect(problemsOf(withShot(1, { captureKey: "c1" })).join()).toMatch(/a title or end card shows no capture/u);
    expect(problemsOf(withShot(3, { captureKey: "" })).join()).toMatch(/every shot but the title and end cards shows a capture/u);
    expect(problemsOf(withShot(3, { captureKey: "l1" })).join()).toMatch(/every shot but the title and end cards shows a capture/u);
    expect(problemsOf(withShot(2, { captureKey: "c1", sources: ["e1"] })).join()).toMatch(/but a "previously" shot shows an earlier episode's cover/u);
    expect(problemsOf(withShot(3, { captureKey: "c9" })).join()).toMatch(/only a "previously" shot shows one/u);
  });

  it("rejects parts out of the Episode_Shape's order", () => {
    expect(problemsOf(withShot(6, { part: "hook" })).join()).toMatch(/comes after a later part; put the shots in the episode's order/u);
  });

  it("rejects a speaker who is not in the Crew", () => {
    expect(problemsOf(withShot(0, { speaker: "m9" })).join()).toMatch(/spoken by m9, who is not a Mate of the Crew/u);
    expect(problemsOf(withShot(0, { speaker: "" })).join()).toMatch(/who is not a Mate of the Crew/u);
  });

  it("rejects a line with no Line_Source, or one not the speaker's own or not in the Day_Material", () => {
    expect(problemsOf(withShot(0, { sources: [] })).join()).toMatch(/cites no source/u);
    expect(problemsOf(withShot(0, { sources: ["t2"] })).join()).toMatch(/cites t2, which is not m1's own/u);
    expect(problemsOf(withShot(0, { sources: ["l99"] })).join()).toMatch(/cites l99, which is not in the day's material/u);
    // A Director's card, a Memory not kept today and a Belief that did not change today are not Line_Sources.
    expect(problemsOf(withShot(0, { sources: ["l4"] })).join()).toMatch(/cites l4, which is not m1's own/u);
    expect(problemsOf(withShot(6, { sources: ["e2"] })).join()).toMatch(/cites e2, which is not m2's own/u);
    expect(problemsOf(withShot(5, { sources: ["b2"] })).join()).toMatch(/cites b2, which is not m1's own/u);
  });

  it("shows a line citing any Thought, said or not, as a thought, and a said line cites the line itself", () => {
    expect(problemsOf(withShot(3, { kind: "said" })).join()).toMatch(/is marked said but cites a Thought; mark it thought/u);
    // t1 was said: a said line cites l1, the line it became, not t1.
    expect(problemsOf(withShot(0, { sources: ["t1"] })).join()).toMatch(/is marked said but cites a Thought; mark it thought/u);
    expect(problemsOf(withShot(0, { kind: "thought", sources: ["t1"], line: "A deer, right at the gate." }))).toEqual([]);
  });

  it("shows a member's words only as they wrote them, trimmed at the ends", () => {
    expect(problemsOf(withShot(4, { line: "Follow it" }))).toEqual([]);
    expect(problemsOf(withShot(4, { line: "Please follow it!" })).join()).toMatch(/rewords the member's line/u);
    expect(problemsOf(withShot(4, { line: "Go after it!" })).join()).toMatch(/rewords the member's line/u);
  });

  it("rejects a number its sources do not hold, in digits or in words, and a line sharing no word with them", () => {
    // l3 says sixty-one; the line may say 61 or sixty one, never sixty-two or 40.
    expect(problemsOf(withShot(6, { line: "Battery's at 61." }))).toEqual([]);
    expect(problemsOf(withShot(6, { line: "Battery's at sixty one." }))).toEqual([]);
    expect(problemsOf(withShot(6, { line: "Battery's at sixty-two." })).join()).toMatch(/says 62, which its sources do not/u);
    expect(problemsOf(withShot(6, { line: "Battery's at 61, down 40." })).join()).toMatch(/says 40/u);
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
    expect(problemsOf(withShot(0, { line: "Opinion: a deer by the gate." })).join()).toMatch(/label such as opinion or fiction/u);
    expect(problemsOf(withShot(0, { line: "A deer by the gate (just a story)." })).join()).toMatch(/label such as opinion or fiction/u);
    expect(problemsOf(withShot(0, { line: "[Fiction] A deer by the gate." })).join()).toMatch(/label such as opinion or fiction/u);
  });

  it("rejects a line shown over a capture of another Moment than its sources'", () => {
    // l3 is about the battery (k2): it is never shown over the deer (k1), and the deer line never over the battery card.
    expect(problemsOf(withShot(6, { captureKey: "c1" })).join()).toMatch(/shows c1, but its sources are of a Moment that shows c3/u);
    expect(problemsOf(withShot(0, { captureKey: "c3" })).join()).toMatch(/shows c3, but its sources are of a Moment that shows c1 or c2/u);
    // A Belief or Memory leaves the capture open.
    expect(problemsOf(withShot(5, { captureKey: "c3" }))).toEqual([]);
  });

  it("requires exactly one title card and one end card, at most one hook, and the end card last", () => {
    const plan = fixturePlan();
    const without = (part: string) => ({ ...plan, shots: plan.shots.filter((shot) => shot.part !== part) });
    expect(problemsOf(without("title")).join()).toMatch(/0 title cards/u);
    expect(problemsOf(without("end_card")).join()).toMatch(/0 end cards[\s\S]*last shot is not the end card/u);
    const twoHooks = { ...plan, shots: [plan.shots[0]!, plan.shots[0]!, ...plan.shots.slice(1)] };
    expect(problemsOf(twoHooks).join()).toMatch(/2 hooks/u);
  });

  it("rejects a member's words given a voice, or member text that is not that member's own line", () => {
    expect(problemsOf(withShot(4, { kind: "said" })).join()).toMatch(/gives a member's words a voice; make it member_text/u);
    expect(problemsOf(withShot(4, { sources: ["l2", "l1"] })).join()).toMatch(/does not cite exactly one line of that member/u);
    expect(problemsOf(withShot(4, { sources: ["l1"] })).join()).toMatch(/does not cite exactly one line of that member/u);
    expect(problemsOf(withShot(4, { speaker: "m1" })).join()).toMatch(/member_text from m1, who is not a member/u);
  });

  it("rejects a capture or a cite from outside the Moments the Day_Story chose", () => {
    const plan = fixturePlan();
    const onlyDeer = { ...plan, story: { ...plan.story, moments: [plan.story.moments[0]!] } };
    const problems = problemsOf(onlyDeer).join();
    // The close shows c3 and cites l3, both of k2, which this story did not choose.
    expect(problems).toMatch(/shows c3, which is not a capture of the Moments the Day_Story chose/u);
    expect(problems).toMatch(/cites l3, which is not a line or Thought of the Moments the Day_Story chose/u);
    // Earlier covers, Memories and Beliefs stay open: no other problem.
    expect(problemsOf(onlyDeer)).toHaveLength(2);
  });

  it("lets the settled and close shots use what the story's changed and open items cite, and no other part", () => {
    const plan = fixturePlan();
    // The story chose only k1, but what changed cites l3, of k2: the close may show c3 and cite l3.
    const story = { ...plan.story, moments: [plan.story.moments[0]!], changed: [{ text: "The battery fell.", cites: ["l3"] }] };
    expect(problemsOf({ ...plan, story })).toEqual([]);
    // A moment shot may not.
    const asMoment = { ...plan, story, shots: plan.shots.map((shot, index) => (index === 6 ? { ...shot, part: "moment" as const } : shot)) };
    const problems = problemsOf(asMoment).join();
    expect(problems).toMatch(/Shot 7 \(moment\) shows c3, which is not a capture of the Moments the Day_Story chose; show one of those/u);
    expect(problems).toMatch(/Shot 7 \(moment\) cites l3, which is not a line or Thought of the Moments the Day_Story chose; cite one of those/u);
  });

  it("rejects a line about a picture shown over a different picture", () => {
    expect(problemsOf(withShot(0, { captureKey: "c2" })).join()).toMatch(/shows c2, but its line is about c1; show that picture/u);
    // A Thought whose Moment began with a picture is about that picture too.
    expect(problemsOf(withShot(3, { captureKey: "c2" })).join()).toMatch(/about c1/u);
  });

  it("rejects a line over the Line_Limit or longer than two sentences", () => {
    const long = Array.from({ length: 25 }, () => "deer").join(" ");
    expect(problemsOf(withShot(0, { line: long })).join()).toMatch(/25 words/u);
    expect(problemsOf(withShot(0, { line: "A deer. Right here. Look!" })).join()).toMatch(/more than 2 sentences; cut it/u);
    expect(sentenceCount("A deer… at the gate.")).toBe(2);
    expect(sentenceCount("It's 7.5 metres away.")).toBe(1);
  });

  it("rejects a Day_Story or Open_Question that cites nothing in the Day_Material", () => {
    const plan = fixturePlan();
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: [{ momentKey: "k1", why: "", cites: [] }] } }).join()).toMatch(/Story moment 1 \(k1\) cites nothing/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: [] } }).join()).toMatch(/names no Moment; name one to three Moments/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, throughline: "" } }).join()).toMatch(/throughline is empty; write one/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: [{ momentKey: "c1", why: "", cites: ["l1"] }] } }).join()).toMatch(/names c1, which is not a Moment/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, changed: [{ text: "x", cites: [] }] } }).join()).toMatch(/What changed 1 cites nothing/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, open: [{ text: "x", cites: ["t99"] }] } }).join()).toMatch(/t99, which is not in the day's material/u);
    expect(problemsOf({ ...plan, openQuestions: [{ text: "x", cites: [] }] }).join()).toMatch(/Open question 1 cites nothing/u);
    expect(problemsOf({ ...plan, openQuestions: [{ text: "x", cites: ["c9"] }] }).join()).toMatch(/c9, which is not in the day's material/u);
    expect(problemsOf({ ...plan, story: { ...plan.story, centre: ["y1"] } }).join()).toMatch(/y1, which is not a Mate/u);
    const four = Array.from({ length: 4 }, () => ({ momentKey: "k1", why: "", cites: ["l1"] }));
    expect(problemsOf({ ...plan, story: { ...plan.story, moments: four } }).join()).toMatch(/names 4 Moments; keep the 3/u);
  });

  it("rejects a Day_Story whose chosen Moments hold no capture when the day has one", () => {
    const plan = fixturePlan();
    const bare = { ...plan.story, moments: [{ momentKey: "k3", why: "The card.", cites: ["l4"] }] };
    expect(validateDayStory(bare, material).join()).toMatch(/None of the chosen Moments has a capture to show, so no shot could show anything; choose at least one of k1, k2/u);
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
    expect(problemsOf(short).join()).toMatch(/about \d+(\.\d)?s as rendered; add shots or lines to land between 20 and 60s/u);
    // Too long: the same lines many times over, though the model says 2 seconds each.
    const moments = Array.from({ length: 30 }, () => ({ ...plan.shots[6]!, part: "close" as const, seconds: 2 }));
    expect(problemsOf({ ...plan, shots: [...plan.shots.slice(0, -1), ...moments, plan.shots.at(-1)!] }).join()).toMatch(/to land between 20 and 60s/u);
  });

  it("shows a line as a thought only when it cites one of the Mate's Thoughts", () => {
    expect(problemsOf(withShot(0, { kind: "thought" })).join()).toMatch(/is marked thought but cites no Thought; cite the Mate's Thought \(t…\), or mark it said and cite their line/u);
  });

  it("rejects a shot with no speaker that has a line", () => {
    expect(problemsOf(withShot(1, { line: "Hello." })).join()).toMatch(/kind none but a line, speaker or sources/u);
  });
});
