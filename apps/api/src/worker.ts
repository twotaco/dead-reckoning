import { randomUUID } from "node:crypto";

import type {
  ClaimedWork,
  PendingWorkKind,
  PendingWorkQueue,
  VerifiedPrincipalContext,
  WorkLane,
} from "@dead-reckoning/postgres";

/**
 * Runs one claimed job. `as(operation)` gives the RLS context of the job's
 * World character agent for that operation.
 */
export type WorkHandler = (
  job: ClaimedWork,
  as: (operation: string) => VerifiedPrincipalContext,
) => Promise<void>;

export type WorkerOptions = Readonly<{
  workerId?: string;
  /** Which jobs this worker takes; "all" unless given (A quick Channel, Requirement 3). */
  lane?: WorkLane;
  /** How long to wait before looking again when there is nothing to do. */
  idleMs?: number;
  /** Runs when the queue is empty, at most once per `idleTaskMs`; queues due Heartbeats. */
  idleTask?: () => Promise<unknown>;
  idleTaskMs?: number;
  log?: (message: string) => void;
  /** The current time, in milliseconds; the real clock unless a test gives one. */
  now?: () => number;
}>;

/** A job that waited or ran at least this long is logged with its timings (A quick Channel, Requirement 1). */
export const SLOW_JOB_MS = 3_000;
/** A job that failed only because no database connection came free is tried again this soon, not after the usual backoff. */
export const CONNECTION_RETRY_SECONDS = 2;

/** True when a job failed only because the database pool had no connection free in time, or one was dropped. */
export function isConnectionWait(message: string): boolean {
  return /timeout exceeded when trying to connect|Connection terminated unexpectedly/u.test(message);
}

/**
 * The worker's timing line for one job (A quick Channel, Requirement 1): its kind and id, how long it waited after it
 * was ready, and how long it ran. Never its payload, which can carry words.
 */
export function jobTimingLine(job: Pick<ClaimedWork, "kind" | "id">, waitedMs: number | null, ranMs: number, outcome: "done" | "failed"): string {
  return `job timing: ${job.kind} ${job.id} waited ${waitedMs === null ? "?" : `${Math.max(0, Math.round(waitedMs))}ms`}, ran ${Math.round(ranMs)}ms, ${outcome}`;
}

/**
 * The web service's worker. It claims one job at a time from PostgreSQL,
 * runs it as the World's character agent, and records the outcome before
 * taking the next, so a replaced container loses nothing: an unfinished job is
 * claimed again after its lease, and a failed one is retried with backoff.
 */
export class PendingWorkWorker {
  readonly workerId: string;
  readonly #lane: WorkLane;
  readonly #now: () => number;
  readonly #idleMs: number;
  readonly #log: (message: string) => void;
  readonly #idleTask: (() => Promise<unknown>) | undefined;
  readonly #idleTaskMs: number;
  #idleTaskAt = 0;
  #timer: NodeJS.Timeout | undefined;
  #current: Promise<unknown> | undefined;
  #stopped = true;

  constructor(
    private readonly queue: PendingWorkQueue,
    private readonly handlers: Readonly<Partial<Record<PendingWorkKind, WorkHandler>>>,
    options: WorkerOptions = {},
  ) {
    this.workerId = options.workerId ?? `web-${randomUUID().slice(0, 8)}`;
    this.#lane = options.lane ?? "all";
    this.#now = options.now ?? Date.now;
    this.#idleMs = options.idleMs ?? 2_000;
    this.#log = options.log ?? (() => undefined);
    this.#idleTask = options.idleTask;
    this.#idleTaskMs = options.idleTaskMs ?? 60_000;
  }

  start(): void {
    if (!this.#stopped) return;
    this.#stopped = false;
    this.#schedule(0);
  }

  /** Stops looking for work and waits for the job in hand to finish. */
  async stop(): Promise<void> {
    this.#stopped = true;
    if (this.#timer !== undefined) clearTimeout(this.#timer);
    await this.#current?.catch(() => undefined);
  }

  /** Claims and runs one job; returns whether there was one. */
  async runOnce(): Promise<boolean> {
    const job = await this.queue.claim(this.workerId, this.#lane);
    if (job === null) {
      if (this.#idleTask !== undefined && Date.now() - this.#idleTaskAt >= this.#idleTaskMs) {
        this.#idleTaskAt = Date.now();
        await this.#idleTask().catch((error: unknown) =>
          this.#log(`idle task failed: ${error instanceof Error ? error.message : String(error)}`));
      }
      return false;
    }
    const handler = this.handlers[job.kind];
    if (handler === undefined || job.agentPrincipalId === null) {
      const reason = handler === undefined
        ? `No handler for ${job.kind} work.`
        : "This World has no character agent to run its work.";
      await this.queue.finish(job.id, this.workerId, { succeeded: false, error: reason });
      this.#log(`${job.kind} ${job.id}: ${reason}`);
      return true;
    }
    const agent = job.agentPrincipalId;
    const as = (operation: string): VerifiedPrincipalContext => ({
      principalId: agent,
      principalType: "background_agent",
      organizationId: job.organizationId,
      environmentIds: [job.environmentId],
      operation,
    });
    const started = this.#now();
    const waited = job.readyAt === undefined ? null : started - Date.parse(job.readyAt);
    const timing = (outcome: "done" | "failed") => {
      const ran = this.#now() - started;
      // Every Perception, and any other job that waited or ran long, so the logs show where a reply's time went.
      if (job.kind === "perceive" || ran >= SLOW_JOB_MS || (waited ?? 0) >= SLOW_JOB_MS) this.#log(jobTimingLine(job, waited, ran, outcome));
    };
    try {
      await handler(job, as);
      timing("done");
      await this.queue.finish(job.id, this.workerId, { succeeded: true });
    } catch (error) {
      timing("failed");
      const message = error instanceof Error ? error.message : String(error);
      const outcome = await this.queue.finish(job.id, this.workerId, {
        succeeded: false,
        error: message,
        // A busy pool clears in moments; anything else, such as a model that failed, backs off as before.
        retrySeconds: isConnectionWait(message) ? CONNECTION_RETRY_SECONDS : 30 * job.attempts,
      });
      this.#log(`${job.kind} ${job.id} attempt ${job.attempts} ${outcome === "failed" ? "failed for good" : "will retry"}: ${message}`);
    }
    return true;
  }

  #schedule(delayMs: number): void {
    if (this.#stopped) return;
    this.#timer = setTimeout(() => {
      const run = this.runOnce().then(
        (didWork) => didWork,
        (error: unknown) => {
          this.#log(`worker error: ${error instanceof Error ? error.message : String(error)}`);
          return false;
        },
      );
      this.#current = run;
      void run.then((didWork) => this.#schedule(didWork ? 0 : this.#idleMs));
    }, delayMs);
    this.#timer.unref?.();
  }
}
