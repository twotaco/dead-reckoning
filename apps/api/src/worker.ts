import { randomUUID } from "node:crypto";

import type {
  ClaimedWork,
  PendingWorkKind,
  PendingWorkQueue,
  VerifiedPrincipalContext,
  WorkOutcome,
} from "@dead-reckoning/postgres";

/**
 * Runs one claimed job. `as(operation)` gives the RLS context of the job's
 * World character agent for that operation.
 */
export type WorkHandler = (
  job: ClaimedWork,
  as: (operation: string) => VerifiedPrincipalContext,
) => Promise<void>;

/** Told once after each failed attempt of a job, with what the queue made of it ("pending" to retry, "failed" for good). */
export type FailureHook = (
  job: ClaimedWork,
  as: (operation: string) => VerifiedPrincipalContext,
  message: string,
  outcome: WorkOutcome,
) => Promise<void>;

export type WorkerOptions = Readonly<{
  /** Runs once after a failed attempt. A hook that fails is logged and never stops the worker. */
  onFailure?: FailureHook;
  workerId?: string;
  /** How long to wait before looking again when there is nothing to do. */
  idleMs?: number;
  /** Runs when the queue is empty, at most once per `idleTaskMs`; queues due Heartbeats. */
  idleTask?: () => Promise<unknown>;
  idleTaskMs?: number;
  log?: (message: string) => void;
}>;

/**
 * The web service's worker. It claims one job at a time from PostgreSQL,
 * runs it as the World's character agent, and records the outcome before
 * taking the next, so a replaced container loses nothing: an unfinished job is
 * claimed again after its lease, and a failed one is retried with backoff.
 */
export class PendingWorkWorker {
  readonly workerId: string;
  readonly #idleMs: number;
  readonly #log: (message: string) => void;
  readonly #idleTask: (() => Promise<unknown>) | undefined;
  readonly #onFailure: FailureHook | undefined;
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
    this.#idleMs = options.idleMs ?? 2_000;
    this.#log = options.log ?? (() => undefined);
    this.#idleTask = options.idleTask;
    this.#onFailure = options.onFailure;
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
    const job = await this.queue.claim(this.workerId);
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
    try {
      await handler(job, as);
      await this.queue.finish(job.id, this.workerId, { succeeded: true });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      const outcome = await this.queue.finish(job.id, this.workerId, {
        succeeded: false,
        error: message,
        retrySeconds: 30 * job.attempts,
      });
      this.#log(`${job.kind} ${job.id} attempt ${job.attempts} ${outcome === "failed" ? "failed for good" : "will retry"}: ${message}`);
      try {
        await this.#onFailure?.(job, as, message, outcome);
      } catch (hookError) {
        this.#log(`failure hook for ${job.kind} ${job.id} failed: ${hookError instanceof Error ? hookError.message : String(hookError)}`);
      }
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
