import type { ChannelMessageRecord } from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import { sceneCases, sceneFailures, type SceneChecks } from "./scene-cases.js";

const message = (id: string, caseId: string | null, role: string | null = null): ChannelMessageRecord => ({
  id, sequence: 1, senderKind: "mate", senderMateId: "m1", senderLabel: "Moulder", addresseeMateIds: [], wakeReason: "none", body: id,
  observationIds: ["o1"], mediaIds: [], request: role === null ? null : { case: { id: caseId, role } }, investigationId: caseId, createdAt: "2026-11-17T00:00:00.000Z",
});
const open = { question: "What is it?", participantMateIds: ["m1"], initiatingObservationId: null, reopens: null };

describe("the scene runner's in-memory case", () => {
  it("opens one case at a time and joins a second opening to it", async () => {
    const world = sceneCases([], () => "2026-11-17T00:00:00.000Z");
    expect((await world.repository.openFromChannel(open)).disposition).toBe("created");
    const again = await world.repository.openFromChannel({ ...open, question: "Something else?" });
    expect(again.disposition).toBe("existing");
    expect(world.cases).toHaveLength(1);
  });

  it("keeps entries and the outcome, and shows the messages linked to the case with their roles", async () => {
    const messages = [message("a", "case-1", "challenge"), message("b", null)];
    const world = sceneCases(messages, () => "2026-11-17T01:00:00.000Z");
    await world.repository.openFromChannel(open);
    await world.repository.appendCaseEntry("case-1", { kind: "challenge", messageId: "a" }, "o1");
    await world.repository.setCaseOutcome("case-1", { outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."], positions: [], memoryDecisions: [] });
    const current = await world.repository.openChannelCase();
    expect(current).toMatchObject({ investigationId: "case-1", caseHistory: { decisions: [{ kind: "challenge" }], evidenceItemIds: ["o1"] } });
    expect(current!.linked).toEqual([expect.objectContaining({ id: "a", role: "challenge" })]);
  });

  it("ends through the same steps, keeps the outcome apart from the status, and lists it as closed", async () => {
    const world = sceneCases([], () => "2026-11-17T02:00:00.000Z");
    await world.repository.openFromChannel(open);
    await world.repository.setCaseOutcome("case-1", { outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."], positions: [], memoryDecisions: [] });
    await world.repository.advance({ investigationId: "case-1", transition: { kind: "continue", nextStatus: "concluding" } });
    await world.repository.advance({ investigationId: "case-1", transition: { kind: "complete", reason: "Could not tell." } });
    expect(await world.repository.openChannelCase()).toBeNull();
    expect(world.cases[0]).toMatchObject({ status: "completed", endedAt: "2026-11-17T02:00:00.000Z", outcome: { outcome: "unresolved" } });
    expect(await world.repository.closedChannelCases("env", "2026-11-17T00:00:00.000Z", 5)).toEqual([
      expect.objectContaining({ investigationId: "case-1", outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."] }),
    ]);
    // A new case can open once the last has ended.
    expect((await world.repository.openFromChannel(open)).disposition).toBe("created");
  });

  it("refuses to write to a case that is not open", async () => {
    const world = sceneCases([], () => "2026-11-17T00:00:00.000Z");
    await expect(world.repository.appendCaseEntry("case-9", { kind: "x" }, null)).rejects.toThrow("No open Investigation");
  });
});

describe("the scene's own checks", () => {
  const checks: SceneChecks = {
    mustOpenCase: true,
    mustMention: [{ fromStep: "Second frame", anyOf: ["chair cover", "canvas"], what: "The settling frame" }],
    mustNotConcludeBefore: "Second frame",
  };
  const steps = (lines: string[][]) => ["First report", "Ask", "Second frame", "Answer"].map((title, index) => ({ title, mateLines: lines[index] ?? [] }));

  it("passes when a case opened and a Mate mentions the frame at or after its step", () => {
    expect(sceneFailures(checks, { casesOpened: 1, steps: steps([[], [], ["It was only the Chair Cover."], []]) })).toEqual([]);
    expect(sceneFailures(checks, { casesOpened: 2, steps: steps([[], [], [], ["Canvas, lifting in the wind."]]) })).toEqual([]);
  });

  it("fails when no case opened", () => {
    expect(sceneFailures(checks, { casesOpened: 0, steps: steps([[], [], ["the chair cover"], []]) }))
      .toEqual(["No case opened, though the scene asks the crew to settle a question."]);
  });

  it("fails when the settling frame is never mentioned, and ignores a mention that came before it", () => {
    const failures = sceneFailures(checks, { casesOpened: 1, steps: steps([["A chair cover? No, a shape."], [], [], ["Unidentified."]]) });
    expect(failures).toEqual([expect.stringContaining("The settling frame was never mentioned by a Mate from \"Second frame\" on")]);
  });

  it("fails both at once, says when a check names a missing step, and passes a scene with no checks", () => {
    expect(sceneFailures(checks, { casesOpened: 0, steps: steps([]) })).toHaveLength(2);
    expect(sceneFailures({ mustMention: [{ fromStep: "Nowhere", anyOf: ["x"], what: "x" }] }, { casesOpened: 0, steps: steps([]) })[0]).toContain("does not exist");
    expect(sceneFailures(undefined, { casesOpened: 0, steps: steps([]) })).toEqual([]);
    expect(sceneFailures({}, { casesOpened: 0, steps: steps([]) })).toEqual([]);
  });

  it("fails when a case ended Concluded before the settling frame, and not for Unresolved or a later Concluded", () => {
    const played = (endings: { outcome: string; step: string }[]) => ({ casesOpened: 1, steps: steps([[], [], ["the chair cover"], []]), endings });
    expect(sceneFailures(checks, played([{ outcome: "concluded", step: "Ask" }]))).toEqual([expect.stringContaining('ended Concluded in "Ask", before "Second frame"')]);
    expect(sceneFailures(checks, played([{ outcome: "unresolved", step: "Ask" }]))).toEqual([]);
    expect(sceneFailures(checks, played([{ outcome: "concluded", step: "Second frame" }, { outcome: "concluded", step: "Answer" }]))).toEqual([]);
    expect(sceneFailures({ mustNotConcludeBefore: "Nowhere" }, played([]))[0]).toContain("does not exist");
  });
});
