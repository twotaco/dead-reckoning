import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import type { NewMateThought } from "./channel-repository.js";
import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
});
const otherWorld = "7f100000-0000-4000-8000-000000000e02";
const otherMate = "7f100000-0000-4000-8000-000000000e03";

const agent = (operation = "character_write", environmentIds: readonly string[] = [seed.environment]): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds, operation,
});

const thought = (overrides: Partial<NewMateThought> = {}): NewMateThought => ({
  environmentId: seed.environment, mateId: seed.moulder, perceptionId: randomUUID(), perceptionKind: "sensed", momentId: randomUUID(),
  urgeStep: null, urge: 0.4, scaledUrge: 0.48, importance: 3, reason: "Nothing new.", text: "The same shadow again.", cites: [], channelMessageId: null,
  ...overrides,
});

describeDatabase("PostgreSQL Mate Thoughts and the Spend_Alarm", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.mate_thought WHERE environment_id IN ($1, $2)", [seed.environment, otherWorld]);
    await pool.query("DELETE FROM app.world_summary WHERE environment_id = $1", [otherWorld]);
    await pool.query("DELETE FROM app.channel_message WHERE environment_id = $1", [otherWorld]);
    await pool.query("DELETE FROM app.mate WHERE id = $1", [otherMate]);
    await pool.query("DELETE FROM app.channel_message WHERE environment_id = $1 AND body LIKE 'Thought test%'", [seed.environment]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Thought test world') ON CONFLICT DO NOTHING",
      [otherWorld, seed.organization]);
    await pool.query(`
      INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
    `, [seed.organization, seed.agent, otherWorld]);
    await cleanup();
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Elsewhere', '{}'::jsonb, '{}'::jsonb)
    `, [otherMate, seed.organization, otherWorld]);
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = $1", [otherWorld]);
    await pool.query("DELETE FROM app.environment WHERE id = $1", [otherWorld]);
    await pool.end();
  });

  /** Runs one statement as the agent inside a transaction that is rolled back; returns what it threw, or "". */
  async function attempt(sql: string, values: unknown[], context = agent()): Promise<string> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, context);
      await client.query(sql, values);
      return "";
    } catch (error) {
      return (error as Error).message;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  it("saves a Thought and reads it back for its own World only", async () => {
    const own = thought({ cites: ["a-memory", "a-line"], importance: 4, reason: "It matters.", text: "I have seen it twice." });
    expect(await runner.run(agent(), (repositories) => repositories.channel.recordThought(own))).toBe(true);
    const read = await runner.run(agent(), (repositories) => repositories.channel.thoughtsFor(seed.environment, seed.moulder, -1));
    expect(read.find((row) => row.perceptionId === own.perceptionId)).toMatchObject({
      mateId: seed.moulder, perceptionKind: "sensed", momentId: own.momentId, urge: 0.4, scaledUrge: 0.48, importance: 4,
      reason: "It matters.", text: "I have seen it twice.", cites: ["a-memory", "a-line"], spoke: false, channelMessageId: null,
    });

    // A Thought in another World of the same organization is not readable from this one.
    await pool.query(`
      INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
        importance, reason, thought, spoke) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.1, 0.1, 1, 'r', 't', false)
    `, [seed.organization, otherWorld, otherMate, randomUUID()]);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, agent());
      expect((await client.query("SELECT id FROM app.mate_thought WHERE environment_id = $1", [otherWorld])).rows).toEqual([]);
      await expect(client.query(`
        INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
          importance, reason, thought, spoke) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.1, 0.1, 1, 'r', 't', false)
      `, [seed.organization, otherWorld, otherMate, randomUUID()])).rejects.toThrow(/row-level security/u);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    // The repository refuses a World outside the session before it asks the database.
    await expect(runner.run(agent(), (repositories) => repositories.channel.thoughtsFor(otherWorld, otherMate, -1))).rejects.toThrow();
  });

  it("keeps the Urge_Step with the Thought, null for one kept before steps, and refuses a step it does not know", async () => {
    const stepped = thought({ urgeStep: "new", urge: 0.7, scaledUrge: 0.7 });
    const older = thought();
    await runner.run(agent(), async (repositories) => {
      expect(await repositories.channel.recordThought(stepped)).toBe(true);
      expect(await repositories.channel.recordThought(older)).toBe(true);
    });
    const read = await runner.run(agent(), (repositories) => repositories.channel.thoughtsFor(seed.environment, seed.moulder, -1));
    expect(read.find((row) => row.perceptionId === stepped.perceptionId)).toMatchObject({ urgeStep: "new", urge: 0.7 });
    expect(read.find((row) => row.perceptionId === older.perceptionId)).toMatchObject({ urgeStep: null });
    const refused = await attempt(`
      INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
        importance, reason, thought, spoke, urge_step) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.7, 0.7, 1, 'r', 't', false, 'loud')
    `, [seed.organization, seed.environment, seed.moulder, randomUUID()]);
    expect(refused).toMatch(/mate_thought_urge_step_valid/u);
  });

  it("refuses an organization it does not belong to, and a principal that is not the character agent", async () => {
    const foreign = { ...agent(), organizationId: "20000000-0000-4000-8000-000000000002" };
    const message = await attempt("SELECT id FROM app.mate_thought", [], foreign);
    expect(message).not.toBe("");

    const owner: VerifiedPrincipalContext = {
      principalId: seed.owner, principalType: "interactive_user", organizationId: seed.organization,
      environmentIds: [seed.environment], operation: "channel_speak", organizationRole: "administrator",
    };
    expect((await pool.query("SELECT count(*)::int AS n FROM app.mate_thought WHERE environment_id = $1", [seed.environment])).rows[0].n)
      .toBeGreaterThan(0);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, owner);
      expect((await client.query("SELECT id FROM app.mate_thought")).rows).toEqual([]);
      await expect(client.query(`
        INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
          importance, reason, thought, spoke) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.1, 0.1, 1, 'r', 't', false)
      `, [seed.organization, seed.environment, seed.moulder, randomUUID()])).rejects.toThrow(/row-level security/u);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("refuses an update and a delete", async () => {
    await runner.run(agent(), (repositories) => repositories.channel.recordThought(thought()));
    // Without an UPDATE or DELETE grant, the statement is refused outright.
    expect(await attempt("UPDATE app.mate_thought SET reason = 'Changed.' WHERE environment_id = $1", [seed.environment]))
      .toMatch(/permission denied/u);
    expect(await attempt("DELETE FROM app.mate_thought WHERE environment_id = $1", [seed.environment]))
      .toMatch(/permission denied/u);
  });

  it("marks a Thought as spoken once, and only that", async () => {
    const line = await runner.run(agent(), (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body: "Thought test mark",
    }));
    const saved = thought();
    const silent = thought();
    await runner.run(agent(), (repositories) => repositories.channel.recordThought(saved));
    await runner.run(agent(), (repositories) => repositories.channel.recordThought(silent));
    expect(await runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, line.id))).toBe(true);
    // A second call changes nothing.
    expect(await runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, line.id))).toBe(false);
    const read = await runner.run(agent(), (r) => r.channel.thoughtsFor(seed.environment, seed.moulder, -1));
    expect(read.find((row) => row.perceptionId === saved.perceptionId)).toMatchObject({ spoke: true, channelMessageId: line.id });
    // A Thought nobody marked stays unspoken.
    expect(read.find((row) => row.perceptionId === silent.perceptionId)).toMatchObject({ spoke: false, channelMessageId: null });

    // Other changes and a change of a marked line are refused by the database.
    const where = "WHERE environment_id = $1 AND perception_id = $2";
    expect(await attempt(`UPDATE app.mate_thought SET thought = 'Changed.' ${where}`, [seed.environment, silent.perceptionId])).toMatch(/permission denied/u);
    expect(await attempt(`UPDATE app.mate_thought SET spoke = true ${where}`, [seed.environment, silent.perceptionId])).toMatch(/marked as spoken/u);
    expect(await attempt(`UPDATE app.mate_thought SET spoke = false, channel_message_id = NULL ${where}`, [seed.environment, saved.perceptionId]))
      .toMatch(/marked as spoken/u);
    expect(await attempt(`UPDATE app.mate_thought SET channel_message_id = $3 ${where}`, [seed.environment, saved.perceptionId, line.id]))
      .toMatch(/marked as spoken/u);
    expect(await attempt(`UPDATE app.mate_thought SET spoke = true, channel_message_id = $3 ${where}`, [seed.environment, silent.perceptionId, line.id]))
      .toBe("");
  });

  it("does not let another World, organization or principal mark a Thought", async () => {
    const line = await runner.run(agent(), (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body: "Thought test isolation",
    }));
    const saved = thought();
    await runner.run(agent(), (repositories) => repositories.channel.recordThought(saved));
    const mark = "UPDATE app.mate_thought SET spoke = true, channel_message_id = $3 WHERE environment_id = $1 AND perception_id = $2 RETURNING id";
    const tryMark = async (context: VerifiedPrincipalContext): Promise<number> => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await establishContext(client, context);
        return (await client.query(mark, [seed.environment, saved.perceptionId, line.id])).rowCount ?? 0;
      } catch {
        return 0;
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    // A session scoped to another World, another organization, another operation or a person marks nothing.
    expect(await tryMark(agent("character_write", [otherWorld]))).toBe(0);
    expect(await tryMark({ ...agent(), organizationId: "20000000-0000-4000-8000-000000000002" })).toBe(0);
    expect(await tryMark(agent("channel_speak"))).toBe(0);
    expect(await tryMark({ ...agent(), principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator" })).toBe(0);
    await expect(runner.run(agent(), (r) => r.channel.markThoughtSpoke(otherWorld, seed.moulder, saved.perceptionId, line.id))).rejects.toThrow();
    // The agent in its own World can.
    expect(await tryMark(agent())).toBe(1);
  });

  it("links a Thought only to a line its own Mate posted in its own World and organization", async () => {
    const foreignOrg = "7f100000-0000-4000-8000-000000000f01";
    const foreignWorld = "7f100000-0000-4000-8000-000000000f02";
    const foreignMate = "7f100000-0000-4000-8000-000000000f03";
    const siblingMate = "7f100000-0000-4000-8000-000000000f04";
    const post = async (organization: string, environment: string, mate: string | null, body: string): Promise<string> =>
      (await pool.query(`
        INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_mate_id, sender_label, body)
        VALUES ($1, $2, $3, $4, 'Test', $5) RETURNING id
      `, [organization, environment, mate ? "mate" : "director", mate, body])).rows[0].id as string;
    try {
      await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Thought test organization')", [foreignOrg]);
      await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Thought test foreign world')", [foreignWorld, foreignOrg]);
      await pool.query(`
        INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
        VALUES ($1, $2, $3, 'Foreign', '{}'::jsonb, '{}'::jsonb)
      `, [foreignMate, foreignOrg, foreignWorld]);
      await pool.query(`
        INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
        VALUES ($1, $2, $3, 'Sibling', '{}'::jsonb, '{}'::jsonb)
      `, [siblingMate, seed.organization, seed.environment]);
      const own = await post(seed.organization, seed.environment, seed.moulder, "Thought test own line");
      const siblingLine = await post(seed.organization, seed.environment, siblingMate, "Thought test second Mate line");
      const otherMateLine = await post(seed.organization, otherWorld, otherMate, "Thought test other world line");
      const director = await post(seed.organization, seed.environment, null, "Thought test director line");
      const foreignLine = await post(foreignOrg, foreignWorld, foreignMate, "Thought test other org line");
      const insert = (messageId: string, context = agent()): Promise<string> => attempt(`
        INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
          importance, reason, thought, spoke, channel_message_id) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.1, 0.1, 1, 'r', 't', true, $5)
      `, [seed.organization, seed.environment, seed.moulder, randomUUID(), messageId], context);
      const own1 = "A Thought can only point at a line its own Mate posted";
      // Saved with a line: another Mate's line (the director has none of its own), another World's and another organization's are refused. A session sees only its own World, so these lines are also hidden by row security; the check refuses them either way.
      expect(await insert(own)).toBe("");
      expect(await insert(director)).toContain(own1);
      expect(await insert(otherMateLine)).toContain(own1);
      expect(await insert(foreignLine)).toContain(own1);
      // A second Mate in the same World and organization: visible to the agent, so only the sender check refuses it.
      expect(await insert(siblingLine)).toContain(own1);
      // The owner pool skips row security, so here the trigger alone refuses it.
      const viaOwner = async (sql: string, values: unknown[]): Promise<string> => {
        try { await pool.query(sql, values); return ""; } catch (error) { return error instanceof Error ? error.message : String(error); }
      };
      expect(await viaOwner(`
        INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
          importance, reason, thought, spoke, channel_message_id) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.1, 0.1, 1, 'r', 't', true, $5)
      `, [seed.organization, seed.environment, seed.moulder, randomUUID(), siblingLine])).toContain(own1);
      // Marked afterwards, the same lines are refused and the Mate's own line is accepted.
      const saved = thought();
      await runner.run(agent(), (repositories) => repositories.channel.recordThought(saved));
      await expect(runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, director))).rejects.toThrow(own1);
      await expect(runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, otherMateLine))).rejects.toThrow(own1);
      await expect(runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, foreignLine))).rejects.toThrow();
      await expect(runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, siblingLine))).rejects.toThrow(own1);
      expect(await viaOwner("UPDATE app.mate_thought SET spoke = true, channel_message_id = $1 WHERE mate_id = $2 AND perception_id = $3",
        [siblingLine, seed.moulder, saved.perceptionId])).toContain(own1);
      expect(await runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, own))).toBe(true);
      // Once only still holds.
      expect(await runner.run(agent(), (r) => r.channel.markThoughtSpoke(seed.environment, seed.moulder, saved.perceptionId, own))).toBe(false);
    } finally {
      await pool.query("DELETE FROM app.mate_thought WHERE environment_id = ANY($1)", [[seed.environment, otherWorld, foreignWorld]]);
      await pool.query("DELETE FROM app.channel_message WHERE body LIKE 'Thought test%' AND environment_id = ANY($1)", [[seed.environment, otherWorld, foreignWorld]]);
      await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [[foreignMate, siblingMate]]);
      await pool.query("DELETE FROM app.environment WHERE id = $1", [foreignWorld]);
      await pool.query("DELETE FROM app.organization WHERE id = $1", [foreignOrg]);
    }
  });

  it("refuses a second Thought for the same Mate and Perception", async () => {
    const first = thought();
    expect(await runner.run(agent(), (repositories) => repositories.channel.recordThought(first))).toBe(true);
    expect(await runner.run(agent(), (repositories) => repositories.channel.recordThought({ ...first, text: "Again." }))).toBe(false);
    expect(await attempt(`
      INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
        importance, reason, thought, spoke) VALUES ($1, $2, $3, $4, 'sensed', $4, 0.1, 0.1, 1, 'r', 't', false)
    `, [seed.organization, seed.environment, seed.moulder, first.perceptionId])).toMatch(/duplicate key/u);
    const read = await runner.run(agent(), (repositories) => repositories.channel.thoughtsFor(seed.environment, seed.moulder, -1));
    expect(read.filter((row) => row.perceptionId === first.perceptionId).map((row) => row.text)).toEqual(["The same shadow again."]);
  });

  it("keeps a spoken Thought with its line, and reads Thoughts and the last line by Channel position", async () => {
    const before = await runner.run(agent(), (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "director", senderLabel: "Director", body: "Thought test one",
    }));
    const line = await runner.run(agent(), (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body: "Thought test two",
    }));
    const spoken = thought({ scaledUrge: 0.9, urge: 0.9, channelMessageId: line.id });
    await runner.run(agent(), (repositories) => repositories.channel.recordThought(spoken));

    const since = await runner.run(agent(), (repositories) => repositories.channel.thoughtsFor(seed.environment, seed.moulder, before.sequence));
    expect(since.find((row) => row.perceptionId === spoken.perceptionId)).toMatchObject({ spoke: true, channelMessageId: line.id });
    expect(since.find((row) => row.perceptionId === spoken.perceptionId)!.afterSequence).toBeGreaterThanOrEqual(line.sequence);

    expect(await runner.run(agent(), (repositories) => repositories.channel.lastSaidBy(seed.environment, seed.moulder))).toBe("Thought test two");
  });

  it("reflects on a reading's Thought when the summary already covers the newest line, and only once", async () => {
    const world = agent("character_write", [otherWorld]);
    const line = await runner.run(world, (repositories) => repositories.channel.post({
      environmentId: otherWorld, senderKind: "director", senderLabel: "Director", body: "Thought test covered",
    }));
    expect(await runner.run(world, (repositories) => repositories.channel.saveSummary(otherWorld, { summary: "Covered.", throughSequence: line.sequence })))
      .toBe(true);
    // A reading saves a Thought at the newest line's position and no line of its own.
    const reading = thought({ environmentId: otherWorld, mateId: otherMate, perceptionKind: "sensed" });
    await runner.run(world, (repositories) => repositories.channel.recordThought(reading));
    const unreflected = () => runner.run(world, (repositories) => repositories.channel.unreflectedThoughts(otherWorld));
    const found = await unreflected();
    expect(found.map((row) => row.perceptionId)).toEqual([reading.perceptionId]);
    expect(found[0]!.afterSequence).toBe(line.sequence);

    // Saved with the same line position, the summary still takes the cursor, and the Thought is not offered again.
    expect(await runner.run(world, (repositories) =>
      repositories.channel.saveSummary(otherWorld, { summary: "Covered.", throughSequence: line.sequence, thoughtsThroughId: found[0]!.id }))).toBe(true);
    expect(await unreflected()).toEqual([]);
    expect(await runner.run(world, (repositories) =>
      repositories.channel.saveSummary(otherWorld, { summary: "Covered.", throughSequence: line.sequence, thoughtsThroughId: found[0]!.id }))).toBe(false);

    // A later Thought is offered, and an older cursor never moves the summary back.
    const next = thought({ environmentId: otherWorld, mateId: otherMate, perceptionKind: "sensed" });
    await runner.run(world, (repositories) => repositories.channel.recordThought(next));
    expect((await unreflected()).map((row) => row.perceptionId)).toEqual([next.perceptionId]);
    expect(await runner.run(world, (repositories) => repositories.channel.summary(otherWorld)))
      .toEqual({ summary: "Covered.", throughSequence: line.sequence });
  });

  it("refuses a Thought that says it spoke without a line, or an Urge outside 0 to 1", async () => {
    const bad = "INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge, importance, reason, thought, spoke) VALUES ($1, $2, $3, $4, 'sensed', $4, $5, 0.1, 1, 'r', 't', $6)";
    expect(await attempt(bad, [seed.organization, seed.environment, seed.moulder, randomUUID(), 0.1, true])).toMatch(/check constraint/u);
    expect(await attempt(bad, [seed.organization, seed.environment, seed.moulder, randomUUID(), 1.5, false])).toMatch(/check constraint|out of range/u);
  });

  it("holds a Spend_Alarm in director only as a whole number from 1, and a warning day only as a date", async () => {
    const set = async (director: unknown) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("UPDATE app.environment SET director = $2::jsonb WHERE id = $1", [otherWorld, JSON.stringify(director)]);
        return "";
      } catch (error) {
        return (error as Error).message;
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    };
    expect(await set({ spendAlarmTokens: 200_000, spendAlarmWarnedOn: "2026-11-18" })).toBe("");
    expect(await set({})).toBe("");
    for (const bad of [0, -5, 1.5, "200", 1e13]) {
      expect(await set({ spendAlarmTokens: bad })).toMatch(/environment_spend_alarm_valid/u);
    }
    for (const bad of ["yesterday", 20261118, true]) {
      expect(await set({ spendAlarmWarnedOn: bad })).toMatch(/environment_spend_alarm_valid/u);
    }
  });
});
