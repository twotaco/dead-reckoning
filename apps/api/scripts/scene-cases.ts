/**
 * An in-memory Channel_Case for the scene runner: the same methods the Channel work calls on the investigation
 * repository, over the scene's own messages. One case is open at a time, as in the database, and an ended case is kept
 * with its outcome so the Code_Checks can read it.
 */
import type { ChannelMessageRecord } from "@dead-reckoning/postgres";

type Entry = Record<string, unknown>;

export type SceneCase = {
  id: string;
  question: string;
  status: string;
  version: number;
  startedAt: string;
  endedAt: string | null;
  entries: Entry[];
  evidence: string[];
  participants: string[];
  reopens: string | null;
  outcome: { outcome: string; reason: string; stillUnknown: string[]; positions: unknown[]; memoryDecisions: unknown[] } | null;
  completionReason: string | null;
};

export function sceneCases(messages: readonly ChannelMessageRecord[], now: () => string) {
  const cases: SceneCase[] = [];
  const open = () => cases.find((item) => item.endedAt === null) ?? null;
  const view = (row: SceneCase) => ({
    investigationId: row.id, organizationId: "org", environmentId: "env", version: row.version, status: row.status, question: row.question,
    initiatingObservationId: null, payload: { origin: "channel" }, startedAt: row.startedAt, endedAt: row.endedAt, updatedAt: row.startedAt,
    pendingWork: { kind: "make_decision", effectId: "e", expectedVersion: row.version }, completedEffectIds: [], retryState: {}, outcomeState: null,
    caseHistory: {
      schemaVersion: 1, id: "history", investigationId: row.id, status: "open", initiatingObservationId: null, participantMateIds: row.participants,
      evidenceItemIds: row.evidence, decisions: row.entries, memoryDecisions: [], continuityEffects: [], preservedStateReasons: [],
      unresolvedQuestions: [], createdAt: row.startedAt, updatedAt: row.startedAt,
    },
    linked: messages.filter((message) => message.investigationId === row.id).map((message) => ({
      id: message.id, senderKind: message.senderKind, senderMateId: message.senderMateId, senderLabel: message.senderLabel, body: message.body,
      observationIds: message.observationIds, createdAt: message.createdAt, role: (message.request?.case as { role?: string } | undefined)?.role ?? null,
    })),
  });
  const repository = {
    openChannelCase: async () => { const row = open(); return row === null ? null : view(row); },
    closedChannelCases: async (_env: string, since: string, limit: number) => cases
      .filter((item) => item.endedAt !== null && item.endedAt >= since).reverse().slice(0, limit).map((item) => {
        const linked = messages.filter((message) => message.investigationId === item.id);
        return {
          investigationId: item.id, question: item.question, outcome: (item.outcome?.outcome ?? "incomplete") as "concluded" | "unresolved" | "incomplete",
          reason: item.outcome?.reason ?? item.completionReason ?? "", stillUnknown: item.outcome?.stillUnknown ?? [], endedAt: item.endedAt!,
          recordIds: [...item.evidence, ...linked.map((message) => message.id), ...linked.flatMap((message) => message.observationIds)],
        };
      }),
    openFromChannel: async (input: { question: string; participantMateIds: readonly string[]; initiatingObservationId: string | null; reopens: string | null }) => {
      const existing = open();
      if (existing !== null) return { disposition: "existing" as const, investigation: view(existing) };
      const row: SceneCase = {
        id: `case-${cases.length + 1}`, question: input.question, status: "deciding", version: 1, startedAt: now(), endedAt: null, entries: [],
        evidence: input.initiatingObservationId === null ? [] : [input.initiatingObservationId], participants: [...input.participantMateIds],
        reopens: input.reopens, outcome: null, completionReason: null,
      };
      cases.push(row);
      return { disposition: "created" as const, investigation: view(row) };
    },
    findById: async (id: string) => { const row = cases.find((item) => item.id === id); return row === undefined ? null : view(row); },
    appendCaseEntry: async (id: string, entry: Entry, evidence: string | null) => {
      const row = open();
      if (row === null || row.id !== id) throw new Error("No open Investigation in the authorized scope");
      row.entries.push(entry);
      if (evidence !== null && !row.evidence.includes(evidence)) row.evidence.push(evidence);
      row.version += 1;
    },
    setCaseOutcome: async (id: string, outcome: NonNullable<SceneCase["outcome"]>) => {
      const row = open();
      if (row === null || row.id !== id) throw new Error("No open Channel_Case in the authorized scope");
      row.outcome = outcome;
      row.version += 1;
    },
    recordRetry: async () => undefined,
    advance: async (input: { investigationId: string; transition: Record<string, unknown> }) => {
      const row = open();
      if (row === null || row.id !== input.investigationId) throw new Error("Investigation is unavailable");
      const transition = input.transition;
      row.version += 1;
      if (transition.kind === "continue") row.status = String(transition.nextStatus);
      else if (transition.kind === "wait_for_approval") row.status = "waiting_for_approval";
      else if (transition.kind === "complete" || transition.kind === "mark_incomplete") {
        row.status = transition.kind === "complete" ? "completed" : "incomplete";
        row.endedAt = now();
        row.completionReason = String(transition.reason);
      }
      return view(row);
    },
  };
  return { repository, cases };
}

/**
 * What a scene says must happen, so a run that does not do it fails instead of passing silently. A scene that asks
 * the crew to settle something must open a case; a scene that feeds in the evidence that settles it must see the
 * evidence in what the Mates say afterwards.
 */
export type SceneChecks = {
  /** At least one Channel_Case must open. */
  mustOpenCase?: boolean;
  /** From the step with this title on, some Mate line must mention one of these words (any case). */
  mustMention?: { fromStep: string; anyOf: string[]; what: string }[];
  /** No case may end Concluded before the step with this title: the evidence that answers the question has not come yet. */
  mustNotConcludeBefore?: string;
};

/** The failures of a played scene, in plain words; none means it did what it said it would. */
export function sceneFailures(
  checks: SceneChecks | undefined,
  played: Readonly<{
    casesOpened: number;
    steps: readonly Readonly<{ title: string; mateLines: readonly string[] }>[];
    /** Each case that ended: its Case_Outcome, and the title of the step it ended in. */
    endings?: readonly Readonly<{ outcome: string; step: string }>[];
  }>,
): string[] {
  if (checks === undefined) return [];
  const failures: string[] = [];
  if (checks.mustOpenCase === true && played.casesOpened === 0) failures.push("No case opened, though the scene asks the crew to settle a question.");
  for (const wanted of checks.mustMention ?? []) {
    const from = played.steps.findIndex((step) => step.title === wanted.fromStep);
    if (from < 0) { failures.push(`The scene check names a step that does not exist: "${wanted.fromStep}".`); continue; }
    const said = played.steps.slice(from).flatMap((step) => step.mateLines).map((line) => line.toLowerCase());
    if (!said.some((line) => wanted.anyOf.some((word) => line.includes(word.toLowerCase())))) {
      failures.push(`${wanted.what} was never mentioned by a Mate from "${wanted.fromStep}" on (looked for ${wanted.anyOf.map((word) => `"${word}"`).join(", ")}).`);
    }
  }
  if (checks.mustNotConcludeBefore !== undefined) {
    const limit = played.steps.findIndex((step) => step.title === checks.mustNotConcludeBefore);
    if (limit < 0) failures.push(`The scene check names a step that does not exist: "${checks.mustNotConcludeBefore}".`);
    for (const ending of played.endings ?? []) {
      const at = played.steps.findIndex((step) => step.title === ending.step);
      if (limit >= 0 && ending.outcome === "concluded" && at < limit) {
        failures.push(`A case ended Concluded in "${ending.step}", before "${checks.mustNotConcludeBefore}" brought the evidence that answers it.`);
      }
    }
  }
  return failures;
}
