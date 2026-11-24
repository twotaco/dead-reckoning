import { createHash, randomUUID } from "node:crypto";

import type { ChannelMessageRecord, PerceivePayload, TenantRepositories } from "@dead-reckoning/postgres";

type Perception = PerceivePayload["perception"];

/** What a Perception comes from, for deciding who receives it. */
export type PerceptionSource =
  | Readonly<{ kind: "reading"; /** The Mate whose Body sensed it, or null for a Shared Tool. */ mateId: string | null }>
  | Readonly<{ kind: "message"; message: Pick<ChannelMessageRecord, "senderKind" | "senderMateId" | "addresseeMateIds" | "request"> }>;

/** A refused proposal's note, which tells the Mate it names what became of its own action. */
const isRefusal = (request: ChannelMessageRecord["request"]): boolean =>
  typeof request?.refused === "object" && request.refused !== null;

/**
 * Who receives a Perception. A reading goes only to the Mate whose Body sensed it. A line from a member, a Mate, or a
 * card goes to every Mate except its sender. The Director's "didn't go ahead" note goes to the Mate it names, and
 * every other Direction line goes to no one: it is for the owner to read.
 */
export function receiversOf(source: PerceptionSource, crewIds: readonly string[]): string[] {
  if (source.kind === "reading") return source.mateId !== null && crewIds.includes(source.mateId) ? [source.mateId] : [];
  const { senderKind, senderMateId, addresseeMateIds, request } = source.message;
  if (senderKind === "director") return isRefusal(request) ? crewIds.filter((id) => addresseeMateIds.includes(id)) : [];
  return crewIds.filter((id) => id !== senderMateId);
}

/**
 * A line's words as the Mates are told them. A member's line that only shows a picture says so, under the member's
 * name: "<name> showed a picture".
 */
export function lineText(message: Pick<ChannelMessageRecord, "senderKind" | "senderLabel" | "body" | "mediaIds">): string {
  // A line read back from older records may carry no media list at all.
  const pictures: readonly string[] | undefined = message.mediaIds;
  return message.senderKind === "member" && message.body.trim() === "" && (pictures?.length ?? 0) > 0
    ? `${message.senderLabel} showed a picture` : message.body;
}

/** A line in the Channel as a Perception: the result of its own action for a "didn't go ahead" note, otherwise something told. */
export function perceptionOfMessage(message: ChannelMessageRecord): Perception {
  return {
    id: message.id,
    kind: message.senderKind === "director" && isRefusal(message.request) ? "result" : "told",
    source: message.senderLabel,
    summary: lineText(message),
    at: message.createdAt,
    from: message.senderKind,
  };
}

/**
 * Enqueues one `perceive` job for a Perception, once (a repeat collapses by its dedupe key). Without receivers nothing
 * is queued. A Perception from outside starts a new Moment; a Mate's own line continues the one it came from.
 */
export async function deliver(
  repositories: TenantRepositories,
  environmentId: string,
  perception: Perception,
  receiverMateIds: readonly string[],
  moment: Readonly<{ momentId: string; mateLines: number }> = { momentId: randomUUID(), mateLines: 0 },
  heartbeat = false,
): Promise<void> {
  if (receiverMateIds.length === 0) return;
  const payload: PerceivePayload = { perception, receiverMateIds, ...moment, ...(heartbeat ? { heartbeat } : {}) };
  await repositories.pendingWork.enqueue({
    environmentId, kind: "perceive", payload, dedupeKey: `perceive:${perception.id}`,
  });
}

/**
 * The id of a Perception the platform gives a Mate privately, worked out from what it is for (such as the job and the
 * Mate), so a retried job delivers it once: its dedupe key is perceive:<id>. A UUID in form, from a SHA-256 of the parts.
 */
export function platformPerceptionId(...parts: readonly string[]): string {
  const hex = createHash("sha256").update(parts.join("\u0000"), "utf8").digest("hex");
  // Version 5 and the RFC 4122 variant, so it reads as any other UUID.
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-5${hex.slice(13, 16)}-${((parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/** Delivers a Channel line to whoever receives it. */
export async function deliverMessage(
  repositories: TenantRepositories,
  environmentId: string,
  message: ChannelMessageRecord,
  moment?: Readonly<{ momentId: string; mateLines: number }>,
): Promise<void> {
  const crew = await repositories.channel.crew(environmentId);
  const receivers = receiversOf({ kind: "message", message }, crew.map((mate) => mate.id));
  await deliver(repositories, environmentId, perceptionOfMessage(message), receivers, moment);
}

/**
 * The readings a member has not been told: those no Channel line after their previous message cites. A card cites the
 * reading it was posted for, so a reading posted as a card is told as well. What is left is what the Mates who
 * perceived it can say.
 */
export function untoldReadings<T extends Readonly<{ id: string }>>(
  readings: readonly T[],
  linesAfter: readonly Readonly<{ observationIds?: readonly string[] }>[],
): T[] {
  const told = new Set(linesAfter.flatMap((line) => line.observationIds ?? []));
  return readings.filter((reading) => !told.has(reading.id));
}

/**
 * The readings the told-check can judge when it only saw the newest `limit` lines of the Channel (a member with no earlier
 * message). A line cites a reading only after the reading arrived, so a reading at or after the oldest line seen cannot have
 * been cited by a line before it. An older reading might have been, so it is left out and never shown as untold.
 * With fewer than `limit` lines the whole Channel was seen and every reading is judged.
 */
export function readingsTheLinesCover<T extends Readonly<{ at: string }>>(
  readings: readonly T[],
  newestLines: readonly Readonly<{ createdAt: string }>[],
  limit: number,
): T[] {
  if (newestLines.length < limit) return [...readings];
  const from = Date.parse(newestLines[0]!.createdAt);
  return readings.filter((reading) => Date.parse(reading.at) >= from);
}

/**
 * The Observation ids a Mate's line may cite: the reading it sensed, and what its Thought cites among the Observation ids it
 * was given. A citation of anything else (a line, a memory, an id it was never given) is dropped.
 */
export function citedObservations(sensedId: string | null, thoughtCites: readonly string[], given: readonly string[]): string[] {
  const allowed = new Set([...(sensedId === null ? [] : [sensedId]), ...given]);
  return [...new Set([...(sensedId === null ? [] : [sensedId]), ...thoughtCites.filter((id) => allowed.has(id))])];
}
