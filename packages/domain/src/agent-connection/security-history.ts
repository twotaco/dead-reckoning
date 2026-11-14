/**
 * Security Event history and lifecycle restoration (task 5.2).
 *
 * Requirements: 5.2, 5.3, 5.7, 5.8, 7.19, 7.20, 8.1-8.22
 *
 * Pure functions. They decide what a history means and whether it can be
 * trusted; they never read or write storage. Every unknown or inconsistent
 * value is a failure, never a fallback.
 */

import {
  CONNECTION_STATES,
  LIFECYCLE_EVENT_KINDS,
  type ConnectionState,
  type LifecycleEventKind,
  type SecurityEvent,
} from "./index.js";

/** The three event kinds that establish Active, Revoked or Expired. */
export const STATE_BEARING_EVENT_KINDS = Object.freeze([
  "connection_activated",
  "connection_revoked",
  "connection_expired",
] as const);

export type StateBearingEventKind = (typeof STATE_BEARING_EVENT_KINDS)[number];

const STATE_FOR_EVENT: Readonly<Record<StateBearingEventKind, ConnectionState>> = Object.freeze({
  connection_activated: "active",
  connection_revoked: "revoked",
  connection_expired: "expired",
});

export function isStateBearingEventKind(value: unknown): value is StateBearingEventKind {
  return (
    typeof value === "string"
    && (STATE_BEARING_EVENT_KINDS as readonly string[]).includes(value)
  );
}

/** Deterministic key for a lifecycle transition: one event per (version, kind). */
export function lifecycleIdempotencyKey(
  lifecycleVersion: number,
  kind: LifecycleEventKind,
): string {
  return `lifecycle:${lifecycleVersion}:${kind}`;
}

/**
 * Presentation order: ascending event time, then ascending sequence.
 * Returns a new array; the input is not changed.
 */
export function orderSecurityEvents(events: readonly SecurityEvent[]): readonly SecurityEvent[] {
  return Object.freeze(
    [...events].sort((a, b) => {
      const byTime = Date.parse(a.eventTime) - Date.parse(b.eventTime);
      return byTime !== 0 ? byTime : a.sequence - b.sequence;
    }),
  );
}

/**
 * The next per-connection sequence: one more than the greatest committed one.
 * Fails on an unusable history so no event is appended onto a broken one.
 */
export function nextEventSequence(events: readonly Pick<SecurityEvent, "sequence">[]): number {
  let greatest = 0;
  for (const event of events) {
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
      throw new RangeError("Security Event history has an invalid sequence");
    }
    greatest = Math.max(greatest, event.sequence);
  }
  return greatest + 1;
}

export type HistoryScope = Readonly<{
  connectionId: string;
  organizationId: string;
  environmentId: string;
}>;

export type HistoryFailure =
  | "unknown_event_kind"
  | "wrong_scope"
  | "invalid_sequence"
  | "duplicate_sequence"
  | "duplicate_idempotency_key"
  | "invalid_event_time"
  | "unknown_state"
  | "state_mismatch"
  | "no_state_event"
  | "revoked_not_absorbing"
  | "invalid_expiry";

export type HistoryResult<T> =
  | Readonly<{ ok: true; value: T }>
  | Readonly<{ ok: false; reason: HistoryFailure }>;

const fail = (reason: HistoryFailure): HistoryResult<never> =>
  Object.freeze({ ok: false, reason });

/**
 * Checks that every event belongs to the one connection, Organization and
 * World, that kinds are known, event times are real, and that sequences and
 * idempotency keys are unique. Sequences must be strictly increasing once
 * ordered by sequence; gaps are allowed because a failed append rolls back
 * and a later one may reuse a number, but a repeat never is.
 */
export function validateSecurityHistory(
  scope: HistoryScope,
  events: readonly SecurityEvent[],
): HistoryResult<readonly SecurityEvent[]> {
  const sequences = new Set<number>();
  const keys = new Set<string>();
  for (const event of events) {
    if (!(LIFECYCLE_EVENT_KINDS as readonly string[]).includes(event.eventKind)) {
      return fail("unknown_event_kind");
    }
    if (
      event.connectionId !== scope.connectionId
      || event.organizationId !== scope.organizationId
      || event.environmentId !== scope.environmentId
    ) {
      return fail("wrong_scope");
    }
    if (!Number.isSafeInteger(event.sequence) || event.sequence < 1) {
      return fail("invalid_sequence");
    }
    if (Number.isNaN(Date.parse(event.eventTime))) {
      return fail("invalid_event_time");
    }
    if (sequences.has(event.sequence)) {
      return fail("duplicate_sequence");
    }
    if (keys.has(event.idempotencyKey)) {
      return fail("duplicate_idempotency_key");
    }
    sequences.add(event.sequence);
    keys.add(event.idempotencyKey);
  }
  const bySequence = [...events].sort((a, b) => a.sequence - b.sequence);
  return Object.freeze({ ok: true, value: Object.freeze(bySequence) });
}

export type RestorationInput = Readonly<{
  /** The state stored on the connection row. */
  storedState: unknown;
  /** The connection's current credential expiry. */
  expiresAt: Date;
  /** Kind of the state-bearing event with the greatest sequence; null when there is none. */
  latestStateEvent: unknown;
  now: Date;
}>;

/**
 * Derives the current state: the greatest state-bearing event must agree with
 * the stored state, Revoked and Expired never come back to Active, and an
 * Active connection at or past its expiry is Expired before any request is
 * authorized (the timestamp guard). Unknown or disagreeing values fail.
 */
export function restoreConnectionState(input: RestorationInput): HistoryResult<ConnectionState> {
  const stored = input.storedState;
  if (typeof stored !== "string" || !(CONNECTION_STATES as readonly string[]).includes(stored)) {
    return fail("unknown_state");
  }
  if (!(input.expiresAt instanceof Date) || Number.isNaN(input.expiresAt.getTime())) {
    return fail("invalid_expiry");
  }
  if (input.latestStateEvent === null || input.latestStateEvent === undefined) {
    return fail("no_state_event");
  }
  if (!isStateBearingEventKind(input.latestStateEvent)) {
    return fail("unknown_event_kind");
  }
  const fromEvent = STATE_FOR_EVENT[input.latestStateEvent];
  if (fromEvent !== stored) {
    return fail("state_mismatch");
  }
  if (fromEvent === "active" && input.now.getTime() >= input.expiresAt.getTime()) {
    return Object.freeze({ ok: true, value: "expired" as const });
  }
  return Object.freeze({ ok: true, value: fromEvent });
}

/**
 * Restoration from a full history: validates it, finds the state-bearing event
 * with the greatest sequence, and requires Revoked to be absorbing (nothing
 * state-bearing may follow it that is not itself Revoked or Expired history).
 */
export function restoreFromHistory(
  scope: HistoryScope,
  events: readonly SecurityEvent[],
  storedState: unknown,
  expiresAt: Date,
  now: Date,
): HistoryResult<ConnectionState> {
  const valid = validateSecurityHistory(scope, events);
  if (!valid.ok) {
    return valid;
  }
  const stateEvents = valid.value.filter((event) => isStateBearingEventKind(event.eventKind));
  const latest = stateEvents[stateEvents.length - 1];

  const revokedAt = stateEvents.findIndex((event) => event.eventKind === "connection_revoked");
  if (revokedAt !== -1 && stateEvents.slice(revokedAt + 1).some(
    (event) => event.eventKind === "connection_activated",
  )) {
    return fail("revoked_not_absorbing");
  }

  return restoreConnectionState({
    storedState,
    expiresAt,
    latestStateEvent: latest === undefined ? null : latest.eventKind,
    now,
  });
}
