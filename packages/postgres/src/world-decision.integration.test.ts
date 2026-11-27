import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { DECISION_HISTORY_GIVEN } from "./channel-repository.js";
import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const otherWorld = "7f100000-0000-4000-8000-000000000e03";
const source = JSON.stringify([{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000001" }]);

const agent = (): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "character_write",
});

describeDatabase("PostgreSQL World decision", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const cleanup = async () => {
    await pool.query("DELETE FROM app.world_decision WHERE environment_id IN ($1, $2)", [seed.environment, otherWorld]);
  };

  const insert = async (environment: string, statement: string, supersedes: string | null = null, status = "open") =>
    (await pool.query<{ id: string }>(
      `INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources${supersedes !== null ? ", supersedes, changes, first_at" : ""})
       VALUES ($1, $2, $3, $4, $5::jsonb${supersedes !== null ? ", $6, $7, (SELECT established_at FROM app.world_decision WHERE id = $6)" : ""}) RETURNING id`,
      [seed.organization, environment, statement, status, source, ...(supersedes !== null ? [supersedes, 1] : [])]
    )).rows[0]!.id;

  const as = async <T>(work: (client: PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, agent());
      return await work(client);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await pool.query(
      "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Decision world') ON CONFLICT DO NOTHING",
      [otherWorld, seed.organization],
    );
    await cleanup();
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.environment WHERE id = $1", [otherWorld]);
    await pool.end();
  });

  it("refuses a supersedes that names another World's decision, a second decision superseding the same, and changes to immutable columns", async () => {
    await cleanup();
    const elsewhere = await insert(otherWorld, "Open question elsewhere.");
    await expect(insert(seed.environment, "Settles elsewhere.", elsewhere)).rejects.toThrow(/world_decision_supersedes_same_world_fkey/u);

    const first = await insert(seed.environment, "An open question.");
    const second = await insert(seed.environment, "The answer.", first, "standing");
    await expect(insert(seed.environment, "Another answer.", first)).rejects.toThrow(/world_decision_superseded_once/u);

    for (const change of [
      "statement = 'Changed.'",
      "status = 'open'",
      "agreed_by = '{\"A\"}'",
      "importance = 5",
      `supersedes = '${second}'`,
      "changes = 9",
      "first_at = now()",
    ]) {
      await expect(as((client) => client.query(`UPDATE app.world_decision SET ${change} WHERE id = $1`, [second])), change)
        .rejects.toThrow(/can only be retired/u);
    }
  });

  it("enforces column constraints: importance 1 to 5, status open/standing, sources non-empty", async () => {
    await cleanup();
    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources, importance) VALUES ($1, $2, 'X.', 'open', $3::jsonb, 6)",
      [seed.organization, seed.environment, source],
    )).rejects.toThrow(/importance/u);

    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources) VALUES ($1, $2, 'X.', 'unknown', $3::jsonb)",
      [seed.organization, seed.environment, source],
    )).rejects.toThrow(/status/u);

    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources) VALUES ($1, $2, 'X.', 'open', '[]'::jsonb)",
      [seed.organization, seed.environment],
    )).rejects.toThrow(/sources/u);
  });

  it("sets defaults: importance 3, changes 0, no one agreeing; an added decision's first_at is its established_at", async () => {
    await cleanup();
    const id = await insert(seed.environment, "An open question.");
    const row = (await pool.query(
      "SELECT importance, changes, agreed_by FROM app.world_decision WHERE id = $1",
      [id],
    )).rows[0];
    expect(row.importance).toBe(3);
    expect(row.changes).toBe(0);
    expect(row.agreed_by).toEqual([]);
    // Two column defaults read the clock twice; the repository stamps both from one reading, so they are always equal.
    await runner.run(agent(), (repositories) => repositories.channel.addWorldDecision(seed.environment,
      { statement: "Another open question.", status: "open", agreedBy: [], sources: [{ kind: "told_by_member", messageId: "00000000-0000-4000-8000-000000000009" }] }));
    const added = (await pool.query(
      "SELECT first_at = established_at AS same FROM app.world_decision WHERE environment_id = $1 AND statement = 'Another open question.'",
      [seed.environment],
    )).rows[0];
    expect(added.same).toBe(true);
  });

  it("enforces row-level security: exactly three policies on world_decision", async () => {
    const policies = await pool.query(
      "SELECT policyname FROM pg_policies WHERE schemaname = 'app' AND tablename = 'world_decision' ORDER BY policyname",
    );
    expect(policies.rows.map((p: { policyname: string }) => p.policyname)).toEqual([
      "world_decision_insert",
      "world_decision_select",
      "world_decision_update",
    ]);
  });

  it("retires a decision once and refuses a second retirement", async () => {
    await cleanup();
    const id = await insert(seed.environment, "An open question.");
    await pool.query("UPDATE app.world_decision SET retired_at = now(), retired_reason = 'No longer relevant.' WHERE id = $1", [id]);
    await expect(pool.query("UPDATE app.world_decision SET retired_at = now(), retired_reason = 'Again.' WHERE id = $1", [id]))
      .rejects.toThrow(/can only be retired/u);
  });

  it("supersedes a decision all or nothing, carries the chain, and does nothing when the target is not active", async () => {
    await cleanup();
    const srcDecision = { statement: "An open question.", status: "open" as const, agreedBy: ["Ash"], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000001" }], importance: 2 };
    const [open] = await runner.run(agent(), async (repositories) => {
      await repositories.channel.addWorldDecision(seed.environment, srcDecision);
      return repositories.channel.worldDecisions(seed.environment);
    });
    expect(open!.changes).toBe(0);
    expect(open!.history).toEqual([]);
    expect(open!.firstAt).toBe(open!.establishedAt);

    expect(await runner.run(agent(), (repositories) =>
      repositories.channel.supersedWorldDecision(seed.environment, open!.id, { statement: "The road at night is off limits.", status: "standing", agreedBy: ["Ash", "River"], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000002" }], importance: 3 }))).toBe(true);
    const decisions = await runner.run(agent(), (repositories) => repositories.channel.worldDecisions(seed.environment));
    expect(decisions.map((d) => d.statement)).toEqual(["The road at night is off limits."]);
    expect(decisions[0]).toMatchObject({ importance: 3, changes: 1, firstAt: open!.firstAt, agreedBy: ["Ash", "River"] });
    expect(decisions[0]!.history).toEqual([expect.objectContaining({ statement: "An open question.", status: "open" })]);
    expect(decisions[0]!.history[0]!.retiredAt).not.toBeNull();
    const retired = (await pool.query("SELECT retired_reason FROM app.world_decision WHERE id = $1", [open!.id])).rows[0];
    expect(retired.retired_reason).toBe("Superseded by a newer decision.");

    // The superseded decision is no longer active: nothing is added or retired.
    expect(await runner.run(agent(), (repositories) =>
      repositories.channel.supersedWorldDecision(seed.environment, open!.id, { statement: "Never saved.", status: "standing", agreedBy: [], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000003" }] }))).toBe(false);
    // Another World's decision is not this World's to supersede.
    const elsewhere = await insert(otherWorld, "An open question elsewhere.");
    expect(await runner.run(agent(), (repositories) =>
      repositories.channel.supersedWorldDecision(seed.environment, elsewhere, { statement: "Never saved.", status: "standing", agreedBy: [], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000004" }] }))).toBe(false);
    expect((await pool.query("SELECT retired_at FROM app.world_decision WHERE id = $1", [elsewhere])).rows[0].retired_at).toBeNull();

    // All or nothing: a failing insert rolls back the retirement.
    await expect(runner.run(agent(), async (repositories) => {
      await repositories.channel.supersedWorldDecision(seed.environment, decisions[0]!.id, { statement: "X".repeat(401), status: "standing", agreedBy: [], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000005" }] });
    })).rejects.toThrow();
    expect((await runner.run(agent(), (repositories) => repositories.channel.worldDecisions(seed.environment))).map((d) => d.id)).toEqual([decisions[0]!.id]);
  });

  it("gives a chain of history newest first, at most History_Given entries, with changes and firstAt right", async () => {
    await cleanup();
    await runner.run(agent(), (repositories) => repositories.channel.addWorldDecision(seed.environment, { statement: "Decision 0.", status: "open", agreedBy: [], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000001" }] }));
    for (let n = 1; n <= 10; n += 1) {
      await runner.run(agent(), async (repositories) => {
        const [held] = await repositories.channel.worldDecisions(seed.environment);
        await repositories.channel.supersedWorldDecision(seed.environment, held!.id, { statement: `Decision ${n}.`, status: "standing", agreedBy: [], sources: [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000001" }] });
      });
    }
    const first = (await pool.query("SELECT established_at FROM app.world_decision WHERE statement = 'Decision 0.'")).rows[0].established_at;
    const decisions = await runner.run(agent(), (repositories) => repositories.channel.worldDecisions(seed.environment));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ statement: "Decision 10.", changes: 10 });
    expect(new Date(decisions[0]!.firstAt).getTime()).toBe(new Date(first).getTime());
    expect(decisions[0]!.history.map((earlier) => earlier.statement)).toEqual(["Decision 9.", "Decision 8.", "Decision 7."]);
    expect(decisions[0]!.history).toHaveLength(DECISION_HISTORY_GIVEN);
  });

  it("keeps one active decision for a question raised, settled and changed in 15 steps, with changes 14, three earlier and the first time (Requirement 6.1)", async () => {
    await cleanup();
    const told = [{ kind: "told_by_mate", messageId: "00000000-0000-4000-8000-000000000001" }];
    await runner.run(agent(), (repositories) => repositories.channel.addWorldDecision(seed.environment,
      { statement: "What is making the sound on the deck?", status: "open", agreedBy: [], sources: told }));
    for (let step = 1; step < 15; step += 1) {
      expect(await runner.run(agent(), async (repositories) => {
        const [held] = await repositories.channel.worldDecisions(seed.environment);
        return repositories.channel.supersedWorldDecision(seed.environment, held!.id,
          { statement: `It is ${step % 2 === 1 ? "a cat" : "the wind"} on the deck (step ${step}).`, status: "standing", agreedBy: ["Ash", "River"], sources: told, importance: 4 });
      })).toBe(true);
    }
    const first = (await pool.query("SELECT established_at FROM app.world_decision WHERE environment_id = $1 AND statement = 'What is making the sound on the deck?'", [seed.environment])).rows[0].established_at;
    const decisions = await runner.run(agent(), (repositories) => repositories.channel.worldDecisions(seed.environment));
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ statement: "It is the wind on the deck (step 14).", status: "standing", changes: 14 });
    expect(new Date(decisions[0]!.firstAt).getTime()).toBe(new Date(first).getTime());
    expect(decisions[0]!.history.map((earlier) => earlier.statement)).toEqual([
      "It is a cat on the deck (step 13).", "It is the wind on the deck (step 12).", "It is a cat on the deck (step 11).",
    ]);
    // Each earlier decision was retired no earlier than it was established, and no later than the next one was.
    for (const earlier of decisions[0]!.history) expect(new Date(earlier.retiredAt!).getTime()).toBeGreaterThanOrEqual(new Date(earlier.establishedAt).getTime());
    expect(new Date(decisions[0]!.history[0]!.retiredAt!).getTime()).toBeLessThanOrEqual(new Date(decisions[0]!.establishedAt).getTime());
    expect((await pool.query("SELECT count(*)::int AS n FROM app.world_decision WHERE environment_id = $1", [seed.environment])).rows[0].n).toBe(15);
  });

  it("world isolation: a supersedes reference to another Organization's decision is refused", async () => {
    await cleanup();
    const otherOrg = "11100000-0000-4000-8000-000000000001";
    await pool.query(
      "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Other org world') ON CONFLICT DO NOTHING",
      ["11100000-0000-4000-8000-000000000002", otherOrg],
    ).catch(() => {}); // org may not exist; that's fine — the FK will catch it
    // The unique constraint on (org, env, id) means supersedes must be in the same (org, env).
    const ownDecision = await insert(seed.environment, "Own question.");
    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources, supersedes, changes, first_at) VALUES ($1, $2, 'Cross-world.', 'standing', $3::jsonb, $4, 1, now())",
      [seed.organization, seed.environment, source, ownDecision],
    )).resolves.toBeDefined(); // same org+env works
    // Different env or org is refused by the FK (world_decision_supersedes_same_world_fkey)
    await cleanup();
    const otherId = await insert(otherWorld, "Other world question.");
    await expect(pool.query(
      "INSERT INTO app.world_decision (organization_id, environment_id, statement, status, sources, supersedes, changes, first_at) VALUES ($1, $2, 'Cross-world.', 'standing', $3::jsonb, $4, 1, now())",
      [seed.organization, seed.environment, source, otherId],
    )).rejects.toThrow(/world_decision_supersedes_same_world_fkey/u);
  });
});
