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
