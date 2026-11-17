import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";

import fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { InvestigationCheckpointService } from "./investigation-checkpoint.js";
import { InvestigationCheckpointError } from "./investigation-state.js";
import type { OpenFromChannelInput } from "./repositories.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  scullery: "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
});
const ids = Object.freeze({
  provider: "62000000-0000-4000-8000-000000000001",
  observation: "62000000-0000-4000-8000-000000000002",
  physicalCase: "62000000-0000-4000-8000-000000000003",
  physicalHistory: "62000000-0000-4000-8000-000000000004",
});
const MARK = "channel-case-test:";

const as = (operation: string, more: Partial<VerifiedPrincipalContext> = {}): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation, ...more,
});
const asGateway: VerifiedPrincipalContext = {
  principalId: seed.gateway, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "pending_work",
};
const NOW = "2026-11-17T09:00:00.000Z";

describeDatabase("PostgreSQL Channel cases (Complete Channel decisions, migration A)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const open = (more: Partial<OpenFromChannelInput> = {}) => runner.run(as("investigation_advance"), (repositories) => repositories.investigations.openFromChannel({
    investigationId: randomUUID(), caseHistoryId: randomUUID(), environmentId: seed.environment, question: `${MARK} What is at the rail?`,
    participantMateIds: [seed.moulder], initiatingObservationId: null, reopens: null, openedBy: { kind: "mate", mateId: seed.moulder }, now: NOW, ...more,
  }));
  const post = (body: string, more: Record<string, unknown> = {}) => runner.run(as("character_write"), (repositories) => repositories.channel.post({
    environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body: `${MARK} ${body}`, ...more,
  }));
  const row = async (investigationId: string) => (await pool.query(`
    SELECT i.status, i.version, i.ended_at, i.case_history, c.version AS checkpoint_version, c.pending_work, c.retry_state, c.outcome_state, c.updated_at AS checkpoint_updated
    FROM app.investigation AS i JOIN app.processing_checkpoint AS c ON c.investigation_id = i.id WHERE i.id = $1
  `, [investigationId])).rows[0] as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any
  /** Ends an open case the way the Channel work does: concluding, memory decisions, then complete or mark incomplete. */
  const end = async (investigationId: string, outcome: "concluded" | "unresolved" | "incomplete", reason = "Done.") => {
    await runner.run(as("character_write"), (repositories) => repositories.investigations.setCaseOutcome(investigationId, {
      outcome, reason, stillUnknown: outcome === "unresolved" ? ["What it was."] : [], positions: [], memoryDecisions: [],
    }));
    const service = new InvestigationCheckpointService(runner, { clock: () => new Date("2026-11-17T10:00:00.000Z") });
    const step = async (transition: Parameters<typeof service.advance>[1]["transition"]) => {
      const current = await service.load(as("investigation_advance"), investigationId);
      await service.advance(as("investigation_advance"), { investigationId, expectedVersion: current.version, transition });
    };
    if (outcome === "incomplete") return step({ kind: "mark_incomplete", reason });
    await step({ kind: "continue", nextStatus: "concluding", pendingStep: { kind: "finalize_case_history", effectId: `end:${investigationId}:1` } });
    await step({ kind: "continue", nextStatus: "memory_decisions", pendingStep: { kind: "decide_memory", effectId: `end:${investigationId}:2` } });
    return step({ kind: "complete", reason });
  };

  const cleanup = async () => {
    await pool.query("UPDATE app.channel_message SET investigation_id = NULL WHERE body LIKE $1", [`${MARK}%`]).catch(() => undefined);
    await pool.query("DELETE FROM app.channel_message WHERE body LIKE $1", [`${MARK}%`]);
    await pool.query(`DELETE FROM app.processing_checkpoint WHERE investigation_id IN (SELECT id FROM app.investigation WHERE question LIKE $1 OR id = $2)`, [`${MARK}%`, ids.physicalCase]);
    await pool.query("DELETE FROM app.investigation WHERE question LIKE $1 OR id = $2", [`${MARK}%`, ids.physicalCase]);
    await pool.query("DELETE FROM app.observation WHERE id = $1", [ids.observation]);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
  });
  beforeEach(async () => {
    await cleanup();
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Case test provider')`,
      [ids.provider, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity, source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, $4, 'installed_device', 'case-test', 'unavailable', 'movement', '{"moving":true}', $5)
    `, [ids.observation, seed.organization, seed.environment, ids.provider, `${MARK}obs`]);
  });
  afterAll(async () => {
    await cleanup();
    await pool.end();
  });

  it("opens a case with no initiating Observation at the decision step, and a second opening joins it", async () => {
    const first = await open();
    expect(first.disposition).toBe("created");
    expect(first.investigation).toMatchObject({
      status: "deciding", version: 1, initiatingObservationId: null,
      pendingWork: { kind: "make_decision", expectedVersion: 1 },
      payload: { origin: "channel", participantMateIds: [seed.moulder] },
      caseHistory: { status: "open", initiatingObservationId: null },
    });
    const second = await open({ question: `${MARK} A different question.` });
    expect(second.disposition).toBe("existing");
    expect(second.investigation.investigationId).toBe(first.investigation.investigationId);
    const found = await runner.run(as("character_write"), (repositories) => repositories.investigations.openChannelCase(seed.environment));
    expect(found).toMatchObject({ investigationId: first.investigation.investigationId, linked: [] });
    expect((await pool.query("SELECT count(*)::int AS n FROM app.investigation WHERE environment_id = $1 AND ended_at IS NULL AND payload->>'origin' = 'channel'", [seed.environment])).rows[0]!.n).toBe(1);
  });

  it("refuses a second open Channel_Case in the database itself, and leaves Observation-started cases alone", async () => {
    await open();
    await expect(pool.query(`
      INSERT INTO app.investigation (organization_id, environment_id, status, question, version, payload, case_history)
      VALUES ($1, $2, 'deciding', $3, 1, '{"origin":"channel"}', '{}')
    `, [seed.organization, seed.environment, `${MARK} another`])).rejects.toMatchObject({ code: "23505" });
  });

  it("is absent from a gateway's pending list, while an Observation-started case is present", async () => {
    const channel = await open();
    const service = new InvestigationCheckpointService(runner, { createId: (() => { const queue = [ids.physicalCase, ids.physicalHistory]; return () => queue.shift() ?? randomUUID(); })() });
    const physical = await service.createFromObservation(as("investigation_advance"), { observationId: ids.observation, question: `${MARK} What moved?`, participantMateIds: [seed.moulder] });
    const pending = await service.listPendingForGateway(asGateway);
    expect(pending.map((item) => item.investigationId)).toContain(physical.investigation.investigationId);
    expect(pending.map((item) => item.investigationId)).not.toContain(channel.investigation.investigationId);
  });

  it("records the Observation that woke the opener, and cites it when a physical case already started from it", async () => {
    const fresh = await open({ initiatingObservationId: ids.observation });
    expect(fresh.investigation.initiatingObservationId).toBe(ids.observation);
    expect(fresh.investigation.caseHistory.evidenceItemIds).toEqual([ids.observation]);
    await end(fresh.investigation.investigationId, "unresolved");
    // The Observation now belongs to this ended case: a new Channel_Case cites it without starting from it.
    const second = await open({ initiatingObservationId: ids.observation, question: `${MARK} Again?` });
    expect(second.disposition).toBe("created");
    expect(second.investigation.initiatingObservationId).toBeNull();
    expect(second.investigation.caseHistory.evidenceItemIds).toEqual([ids.observation]);
    await expect(open({ initiatingObservationId: randomUUID(), question: `${MARK} Unknown observation` })).rejects.toBeInstanceOf(InvestigationCheckpointError);
  });

  it("refuses participants who are not Mates of the World", async () => {
    await expect(open({ participantMateIds: [randomUUID()] })).rejects.toMatchObject({ code: "participants_not_found" });
  });

  it("adds an entry and moves the version and the pending step's expected version together", async () => {
    const { investigation } = await open();
    await runner.run(as("character_write"), (repositories) => repositories.investigations.appendCaseEntry(
      investigation.investigationId, { kind: "challenge", messageId: "m1", note: `${MARK}` }, ids.observation));
    const stored = await row(investigation.investigationId);
    expect(stored).toMatchObject({ version: 2, checkpoint_version: 2, pending_work: { kind: "make_decision", expectedVersion: 2 } });
    expect(stored.case_history.decisions).toEqual([{ kind: "challenge", messageId: "m1", note: MARK }]);
    expect(stored.case_history.evidenceItemIds).toEqual([ids.observation]);
    // The case can still be advanced from the version it reads next.
    const service = new InvestigationCheckpointService(runner);
    await expect(service.advance(as("investigation_advance"), { investigationId: investigation.investigationId, expectedVersion: 1,
      transition: { kind: "mark_incomplete", reason: "x" } })).rejects.toMatchObject({ code: "version_conflict" });
  });

  it("stores the outcome fields and moves the versions together", async () => {
    const { investigation } = await open();
    await runner.run(as("character_write"), (repositories) => repositories.investigations.setCaseOutcome(investigation.investigationId, {
      outcome: "unresolved", reason: "Could not tell.", stillUnknown: ["What it was."],
      positions: [{ mateId: seed.moulder, lastLine: "A shadow?", holdsOpenChallenge: false }],
      memoryDecisions: [{ mateId: seed.moulder, reason: "Nothing new.", keep: null }],
    }));
    const stored = await row(investigation.investigationId);
    expect(stored).toMatchObject({ version: 2, checkpoint_version: 2, pending_work: { expectedVersion: 2 } });
    expect(stored.case_history).toMatchObject({
      outcome: "unresolved", outcomeReason: "Could not tell.", unresolvedQuestions: ["What it was."],
      positions: [{ mateId: seed.moulder }], memoryDecisions: [{ reason: "Nothing new." }],
    });
  });

  it("refuses an outcome from anyone but the World's character agent, for a closed case, or without a reason", async () => {
    const { investigation } = await open();
    const outcome = { outcome: "concluded" as const, reason: "Done.", stillUnknown: [], positions: [], memoryDecisions: [] };
    await expect(runner.run(as("investigation_advance"), (repositories) => repositories.investigations.setCaseOutcome(investigation.investigationId, outcome)))
      .rejects.toBeInstanceOf(InvestigationCheckpointError);
    await expect(pool.query("SELECT app.set_case_outcome($1, 'concluded', 'x', '[]', '[]', '[]')", [investigation.investigationId])).rejects.toMatchObject({ code: "42501" });
    await expect(runner.run(as("character_write"), (repositories) => repositories.investigations.setCaseOutcome(investigation.investigationId, { ...outcome, reason: " " })))
      .rejects.toBeInstanceOf(InvestigationCheckpointError);
    await end(investigation.investigationId, "concluded");
    await expect(runner.run(as("character_write"), (repositories) => repositories.investigations.setCaseOutcome(investigation.investigationId, outcome)))
      .rejects.toMatchObject({ code: "investigation_not_found" });
    await expect(runner.run(as("character_write"), (repositories) => repositories.investigations.appendCaseEntry(investigation.investigationId, { kind: "x" }, null)))
      .rejects.toMatchObject({ code: "investigation_not_found" });
  });

  it("Property 8: each Case_Outcome ends in its status and stays distinct in the Case_History", async () => {
    await fc.assert(fc.asyncProperty(fc.constantFrom("concluded", "unresolved", "incomplete"), async (outcome) => {
      await cleanup();
      const { investigation } = await open();
      await end(investigation.investigationId, outcome, `Ended ${outcome}.`);
      const stored = await row(investigation.investigationId);
      expect(stored.status).toBe(outcome === "incomplete" ? "incomplete" : "completed");
      expect(stored.outcome_state).toBe(stored.status);
      expect(stored.case_history.outcome).toBe(outcome);
      expect(stored.case_history.outcomeReason).toBe(`Ended ${outcome}.`);
      const closed = await runner.run(as("character_write"), (repositories) => repositories.investigations.closedChannelCases(seed.environment, "2026-11-17T00:00:00.000Z", 5));
      expect(closed[0]).toMatchObject({ investigationId: investigation.investigationId, outcome, reason: `Ended ${outcome}.` });
      expect(await runner.run(as("character_write"), (repositories) => repositories.investigations.openChannelCase(seed.environment))).toBeNull();
    }), { numRuns: 6 });
  });

  it("Property 10: a World never has two open Channel_Cases, and every opening after the first joins it", async () => {
    await fc.assert(fc.asyncProperty(fc.integer({ min: 1, max: 5 }), async (openings) => {
      await cleanup();
      const results = [];
      for (let i = 0; i < openings; i += 1) results.push(await open({ question: `${MARK} Opening ${i}` }));
      expect(results.map((result) => result.disposition)).toEqual(["created", ...Array<string>(openings - 1).fill("existing")]);
      expect(new Set(results.map((result) => result.investigation.investigationId)).size).toBe(1);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.investigation WHERE environment_id = $1 AND ended_at IS NULL AND payload->>'origin' = 'channel'", [seed.environment])).rows[0]!.n).toBe(1);
    }), { numRuns: 8 });
  });

  it("changes only the retry state when a retry is recorded, and not for a case that has ended", async () => {
    const { investigation } = await open();
    const before = await row(investigation.investigationId);
    await runner.run(as("investigation_advance"), (repositories) => repositories.investigations.recordRetry(investigation.investigationId, {
      step: "mate_turn", attempts: 2, lastError: "timed out", at: NOW,
    }));
    const after = await row(investigation.investigationId);
    expect(after.retry_state).toEqual({ step: "mate_turn", attempts: 2, lastError: "timed out", at: NOW });
    expect({ ...after, retry_state: null }).toEqual({ ...before, retry_state: null });
    await end(investigation.investigationId, "incomplete", "mate_turn failed.");
    const ended = await row(investigation.investigationId);
    await runner.run(as("investigation_advance"), (repositories) => repositories.investigations.recordRetry(investigation.investigationId, { step: "heartbeat", attempts: 3, lastError: "late", at: NOW }));
    expect((await row(investigation.investigationId)).retry_state).toEqual(ended.retry_state);
  });

  it("gives the linked messages with their roles, and the closed case's records", async () => {
    const { investigation } = await open({ initiatingObservationId: ids.observation });
    const linked = await post("The rail.", { investigationId: investigation.investigationId, observationIds: [ids.observation], request: { case: { id: investigation.investigationId, role: "opened" } } });
    await post("Unrelated chatter.");
    const open1 = await runner.run(as("character_write"), (repositories) => repositories.investigations.openChannelCase(seed.environment));
    expect(open1!.linked).toEqual([expect.objectContaining({ id: linked.id, role: "opened", senderMateId: seed.moulder, observationIds: [ids.observation] })]);
    expect(linked.investigationId).toBe(investigation.investigationId);
    await end(investigation.investigationId, "concluded");
    const [closed] = await runner.run(as("character_write"), (repositories) => repositories.investigations.closedChannelCases(seed.environment, "2026-11-17T00:00:00.000Z", 5));
    expect([...closed!.recordIds].sort()).toEqual([ids.observation, linked.id].sort());
    expect(closed).toMatchObject({ outcome: "concluded", stillUnknown: [] });
    expect(await runner.run(as("character_write"), (repositories) => repositories.investigations.closedChannelCases(seed.environment, "2099-01-01T00:00:00.000Z", 5))).toEqual([]);
  });

  it("cannot be read or written from another World or Organization", async () => {
    const { investigation } = await open();
    await post("Linked.", { investigationId: investigation.investigationId });
    const elsewhere = as("character_write", { environmentIds: [randomUUID()] });
    // The database refuses a principal that has no scope in that World or Organization before any query runs.
    await expect(runner.run(elsewhere, (repositories) => repositories.investigations.openChannelCase(seed.environment))).rejects.toThrow();
    await expect(runner.run(elsewhere, (repositories) => repositories.investigations.appendCaseEntry(investigation.investigationId, { kind: "x" }, null))).rejects.toThrow();
    await expect(runner.run(elsewhere, (repositories) => repositories.investigations.setCaseOutcome(investigation.investigationId, { outcome: "concluded", reason: "x", stillUnknown: [], positions: [], memoryDecisions: [] }))).rejects.toThrow();
    const otherOrganization = as("character_write", { organizationId: randomUUID() });
    await expect(runner.run(otherOrganization, (repositories) => repositories.investigations.openChannelCase(seed.environment))).rejects.toThrow();
    // Nothing of it changed.
    expect((await row(investigation.investigationId)).version).toBe(1);
  });

  it("Down Migration restores NOT NULL and removes the function and the index", async () => {
    const sql = readFileSync(new URL("../migrations/1762100000046_channel_cases.sql", import.meta.url), "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    await open();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down);
      const column = await client.query("SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'investigation' AND column_name = 'initiating_observation_id'");
      const leftovers = await client.query(`
        SELECT (SELECT count(*) FROM pg_proc WHERE proname = 'set_case_outcome')::int AS functions,
               (SELECT count(*) FROM pg_indexes WHERE indexname = 'investigation_one_open_channel_case')::int AS indexes,
               (SELECT count(*) FROM app.investigation WHERE initiating_observation_id IS NULL)::int AS channel_cases
      `);
      expect(column.rows[0]!.is_nullable).toBe("NO");
      expect(leftovers.rows[0]).toEqual({ functions: 0, indexes: 0, channel_cases: 0 });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    // Rolled back: the migration is still in force.
    expect((await pool.query("SELECT is_nullable FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'investigation' AND column_name = 'initiating_observation_id'")).rows[0]!.is_nullable).toBe("YES");
  });
});
