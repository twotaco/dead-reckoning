/**
 * Integration tests for Review Requests and the setup tools' read functions
 * (migration 1762100000043_agent_setup_tools.sql).
 *
 * These tests run only when POSTGRES_TEST_DATABASE_URL is set and points at an
 * isolated PostgreSQL with all migrations applied. They run as the
 * dead_reckoning_runtime role (non-owner, NOBYPASSRLS), except where a test
 * says it checks the table itself as its owner.
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

// Fresh UUIDs: prefix 70000000- to avoid collisions with other test files.
const ids = Object.freeze({
  org1: "70000000-0000-4000-8000-000000000001",
  org2: "70000000-0000-4000-8000-000000000002",
  world1a: "70000000-0000-4000-8000-000000000011",
  world1b: "70000000-0000-4000-8000-000000000012",
  world2: "70000000-0000-4000-8000-000000000013",
  admin1: "70000000-0000-4000-8000-000000000021",
  observer1: "70000000-0000-4000-8000-000000000022",
  operator1: "70000000-0000-4000-8000-000000000023",
  admin2: "70000000-0000-4000-8000-000000000024",
  connection1a: "70000000-0000-4000-8000-000000000031",
  connection1a2: "70000000-0000-4000-8000-000000000032",
  connection1b: "70000000-0000-4000-8000-000000000033",
  connection2: "70000000-0000-4000-8000-000000000034",
  revoked1a: "70000000-0000-4000-8000-000000000035",
});

type RuntimeQuery = <Row extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: readonly unknown[],
) => Promise<QueryResult<Row>>;

async function inTransaction<T>(
  pool: Pool,
  setup: (client: PoolClient) => Promise<void>,
  callback: (query: RuntimeQuery) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await setup(client);
    const value = await callback(client.query.bind(client) as RuntimeQuery);
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

const agent = (connectionId: string, organizationId: string, environmentId: string, operation: string) =>
  async (client: PoolClient): Promise<void> => {
    await client.query("SET LOCAL ROLE dead_reckoning_runtime");
    await client.query(
      `SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', 'agent_client', true),
              set_config('app.organization_id', $2, true), set_config('app.environment_ids', $3, true),
              set_config('app.organization_role', '', true), set_config('app.operation', $4, true)`,
      [connectionId, organizationId, JSON.stringify([environmentId]), operation],
    );
  };

const person = (userId: string, organizationId: string, environmentIds: readonly string[], role: string, operation: string) =>
  async (client: PoolClient): Promise<void> => {
    await client.query("SET LOCAL ROLE dead_reckoning_runtime");
    await client.query(
      `SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', 'interactive_user', true),
              set_config('app.organization_id', $2, true), set_config('app.environment_ids', $3, true),
              set_config('app.organization_role', $4, true), set_config('app.operation', $5, true)`,
      [userId, organizationId, JSON.stringify(environmentIds), role, operation],
    );
  };

const DIGEST = "a".repeat(64);

describePostgres("Review Requests and the setup tools' read functions", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });

  const submit = (
    connectionId: string, organizationId: string, environmentId: string,
    options: Readonly<{ operation?: string; replaces?: string | null; proposed?: unknown }> = {},
  ) => {
    const operation = options.operation ?? "draft_device_setup";
    return inTransaction(pool, agent(connectionId, organizationId, environmentId, operation), async (query) =>
      (await query<{ id: string; revision: number; status: string }>(
        "SELECT * FROM app.submit_review_request($1, $2::jsonb, $3::jsonb, $4::jsonb, $5, $6)",
        [operation, "[]", "{}", JSON.stringify(options.proposed ?? { alias: "Deck cam" }), DIGEST, options.replaces ?? null],
      )).rows[0]!);
  };

  const states = async (...requestIds: string[]) =>
    (await pool.query<{ id: string; status: string; revision: number }>(
      "SELECT id, status, revision FROM app.review_request WHERE id = ANY($1::uuid[]) ORDER BY revision", [requestIds],
    )).rows;

  const clean = async () => {
    for (const org of [ids.org1, ids.org2]) {
      await pool.query("DELETE FROM app.review_request WHERE organization_id = $1", [org]);
      await pool.query("DELETE FROM app.agent_connection_permission WHERE organization_id = $1", [org]);
      await pool.query("DELETE FROM app.agent_connection WHERE organization_id = $1", [org]);
      await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [org]);
      await pool.query("DELETE FROM app.environment WHERE organization_id = $1", [org]);
    }
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.admin1, ids.observer1, ids.operator1, ids.admin2]]);
    await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [[ids.org1, ids.org2]]);
  };

  beforeAll(async () => {
    await clean();
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Review Org 1'), ($2, 'Review Org 2')", [ids.org1, ids.org2]);
    await pool.query(
      `INSERT INTO app.environment (id, organization_id, name) VALUES
         ($1, $4, 'World 1a'), ($2, $4, 'World 1b'), ($3, $5, 'World 2')`,
      [ids.world1a, ids.world1b, ids.world2, ids.org1, ids.org2],
    );
    await pool.query(
      `INSERT INTO app.app_user (id, auth_subject) VALUES
         ($1, 'review-admin-1'), ($2, 'review-observer-1'), ($3, 'review-operator-1'), ($4, 'review-admin-2')`,
      [ids.admin1, ids.observer1, ids.operator1, ids.admin2],
    );
    await pool.query(
      `INSERT INTO app.membership (organization_id, user_id, role) VALUES
         ($1, $3, 'administrator'), ($1, $4, 'observer'), ($1, $5, 'operator'), ($2, $6, 'administrator')`,
      [ids.org1, ids.org2, ids.admin1, ids.observer1, ids.operator1, ids.admin2],
    );
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await pool.query(
      `INSERT INTO app.agent_connection (id, organization_id, environment_id, owner_user_id, name, state, setup_submission_id, expires_at)
       VALUES ($1, $6, $7, $8, 'Agent 1a', 'active', 'review-sub-1', $10::timestamptz),
              ($2, $6, $7, $8, 'Agent 1a second', 'active', 'review-sub-2', $10::timestamptz),
              ($3, $6, $9, $8, 'Agent 1b', 'active', 'review-sub-3', $10::timestamptz),
              ($4, $11, $12, $13, 'Agent 2', 'active', 'review-sub-4', $10::timestamptz),
              ($5, $6, $7, $8, 'Agent revoked', 'revoked', 'review-sub-5', $10::timestamptz)`,
      [ids.connection1a, ids.connection1a2, ids.connection1b, ids.connection2, ids.revoked1a,
        ids.org1, ids.world1a, ids.admin1, ids.world1b, expiresAt, ids.org2, ids.world2, ids.admin2],
    );
  });

  afterAll(async () => {
    await clean();
    await pool.end();
  });

  it("stores one proposal from the agent's own connection and World, and nothing else changes", async () => {
    const stored = await submit(ids.connection1a, ids.org1, ids.world1a);
    expect(stored).toMatchObject({ revision: 1, status: "awaiting_decision" });
    const row = (await pool.query(
      "SELECT organization_id, environment_id, connection_id, originating_operation, supersedes_id, digest FROM app.review_request WHERE id = $1",
      [stored.id],
    )).rows[0];
    expect(row).toEqual({
      organization_id: ids.org1, environment_id: ids.world1a, connection_id: ids.connection1a,
      originating_operation: "draft_device_setup", supersedes_id: null, digest: DIGEST,
    });
    expect((await pool.query("SELECT count(*)::int AS n FROM app.provider WHERE environment_id = $1", [ids.world1a])).rows[0].n).toBe(0);
  });

  it("refuses a proposal whose operation is not the draft operation making it, or from an inactive connection", async () => {
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "draft_device_setup"), (query) =>
      query("SELECT * FROM app.submit_review_request('draft_mate_onboarding', '[]', '{}', '{}', $1, NULL)", [DIGEST])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "inspect_world_setup"), (query) =>
      query("SELECT * FROM app.submit_review_request('inspect_world_setup', '[]', '{}', '{}', $1, NULL)", [DIGEST])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(submit(ids.revoked1a, ids.org1, ids.world1a)).rejects.toMatchObject({ code: "42501" });
    // The connection names the World it is in; naming another World of the same Organization is refused.
    await expect(submit(ids.connection1a, ids.org1, ids.world1b)).rejects.toMatchObject({ code: "42501" });
  });

  it("refuses a digest that is not a SHA-256 hex string and values that are not objects", async () => {
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "draft_device_setup"), (query) =>
      query("SELECT * FROM app.submit_review_request('draft_device_setup', '[]', '{}', '{}', 'not-a-digest', NULL)")))
      .rejects.toMatchObject({ code: "23514" });
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "draft_device_setup"), (query) =>
      query("SELECT * FROM app.submit_review_request('draft_device_setup', '[]', '[]', '{}', $1, NULL)", [DIGEST])))
      .rejects.toMatchObject({ code: "23514" });
  });

  it("supersedes an earlier request of the same connection and operation in one transaction", async () => {
    const first = await submit(ids.connection1a2, ids.org1, ids.world1a, { operation: "draft_mate_onboarding" });
    const second = await submit(ids.connection1a2, ids.org1, ids.world1a, {
      operation: "draft_mate_onboarding", replaces: first.id, proposed: { name: "Second" },
    });
    expect(second).toMatchObject({ revision: 2, status: "awaiting_decision" });
    expect(await states(first.id, second.id)).toEqual([
      { id: first.id, status: "superseded", revision: 1 },
      { id: second.id, status: "awaiting_decision", revision: 2 },
    ]);
    expect((await pool.query("SELECT supersedes_id FROM app.review_request WHERE id = $1", [second.id])).rows[0].supersedes_id).toBe(first.id);
  });

  it("refuses to replace another connection's request, another operation's, or one already decided, and changes nothing", async () => {
    const mine = await submit(ids.connection1a, ids.org1, ids.world1a);
    const theirs = await submit(ids.connection1a2, ids.org1, ids.world1a);
    const mate = await submit(ids.connection1a, ids.org1, ids.world1a, { operation: "draft_mate_onboarding" });
    await expect(submit(ids.connection1a, ids.org1, ids.world1a, { replaces: theirs.id })).rejects.toMatchObject({ code: "P0002" });
    await expect(submit(ids.connection1a, ids.org1, ids.world1a, { replaces: mate.id })).rejects.toMatchObject({ code: "P0002" });
    await pool.query(
      "UPDATE app.review_request SET status = 'declined', decided_by_user_id = $2, decided_at = now() WHERE id = $1",
      [mine.id, ids.admin1],
    );
    await expect(submit(ids.connection1a, ids.org1, ids.world1a, { replaces: mine.id })).rejects.toMatchObject({ code: "P0002" });
    await expect(submit(ids.connection1a, ids.org1, ids.world1a, { replaces: "70000000-0000-4000-8000-0000000000ff" }))
      .rejects.toMatchObject({ code: "P0002" });
    expect((await states(mine.id, theirs.id, mate.id)).map((row) => row.status).sort())
      .toEqual(["awaiting_decision", "awaiting_decision", "declined"]);
    expect((await pool.query("SELECT count(*)::int AS n FROM app.review_request WHERE supersedes_id IS NOT NULL AND connection_id = $1", [ids.connection1a])).rows[0].n)
      .toBe(0);
  });

  it("refuses the eleventh open proposal, still allows replacing one, and counts only open ones", async () => {
    await pool.query("DELETE FROM app.review_request WHERE connection_id = $1", [ids.connection1b]);
    const made = [];
    for (let index = 0; index < 10; index += 1) made.push(await submit(ids.connection1b, ids.org1, ids.world1b));
    await expect(submit(ids.connection1b, ids.org1, ids.world1b)).rejects.toMatchObject({ code: "53400" });
    const replacement = await submit(ids.connection1b, ids.org1, ids.world1b, { replaces: made[0]!.id });
    expect(replacement.revision).toBe(2);
    // Still ten open (nine of the first batch and the replacement).
    await expect(submit(ids.connection1b, ids.org1, ids.world1b)).rejects.toMatchObject({ code: "53400" });
    // Deciding one frees a place.
    await pool.query(
      "UPDATE app.review_request SET status = 'declined', decided_by_user_id = $2, decided_at = now() WHERE id = $1",
      [made[1]!.id, ids.admin1],
    );
    await expect(submit(ids.connection1b, ids.org1, ids.world1b)).resolves.toMatchObject({ revision: 1 });
  });

  it("leaves at most ten open when two submissions arrive together at nine", async () => {
    await pool.query("DELETE FROM app.review_request WHERE connection_id = $1", [ids.connection1b]);
    for (let index = 0; index < 9; index += 1) await submit(ids.connection1b, ids.org1, ids.world1b);
    // The first call holds its transaction open while the second one starts.
    const first = await pool.connect();
    let second: Promise<unknown>;
    try {
      await first.query("BEGIN");
      await agent(ids.connection1b, ids.org1, ids.world1b, "draft_device_setup")(first);
      await first.query("SELECT * FROM app.submit_review_request('draft_device_setup', '[]', '{}', '{}', $1, NULL)", [DIGEST]);
      second = submit(ids.connection1b, ids.org1, ids.world1b).then(() => "stored", (error: { code?: string }) => error.code);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await first.query("COMMIT");
    } finally {
      first.release();
    }
    expect(await second).toBe("53400");
    const open = await pool.query(
      "SELECT count(*)::int AS n FROM app.review_request WHERE connection_id = $1 AND status = 'awaiting_decision'", [ids.connection1b]);
    expect(open.rows[0].n).toBe(10);
  });

  it("lets a stored proposal change only by being decided, once", async () => {
    const stored = await submit(ids.connection2, ids.org2, ids.world2);
    for (const column of ["proposed_values = '{\"alias\":\"Other\"}'::jsonb", "current_values = '{\"a\":1}'::jsonb", "digest = repeat('b', 64)",
      "revision = 9", "connection_id = '" + ids.connection1a + "'", "originating_operation = 'draft_mate_onboarding'", "affected_targets = '[1]'::jsonb"]) {
      await expect(pool.query(`UPDATE app.review_request SET ${column} WHERE id = $1`, [stored.id]), column)
        .rejects.toMatchObject({ code: "23000" });
    }
    await expect(pool.query("UPDATE app.review_request SET status = 'approved' WHERE id = $1", [stored.id]))
      .rejects.toMatchObject({ code: "23514" });
    await pool.query(
      "UPDATE app.review_request SET status = 'approved', decided_by_user_id = $2, decided_at = now() WHERE id = $1",
      [stored.id, ids.admin2],
    );
    await expect(pool.query("UPDATE app.review_request SET status = 'declined', decided_at = now() WHERE id = $1", [stored.id]))
      .rejects.toMatchObject({ code: "23000" });
    expect(await states(stored.id)).toEqual([{ id: stored.id, status: "approved", revision: 1 }]);
  });

  it("gives an agent connection no access to the table, and refuses a direct insert", async () => {
    const stored = await submit(ids.connection1a, ids.org1, ids.world1a);
    const seen = await inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "draft_device_setup"), async (query) => ({
      rows: (await query("SELECT id FROM app.review_request")).rows,
      updated: (await query("UPDATE app.review_request SET status = 'approved' WHERE id = $1", [stored.id])).rowCount,
    }));
    expect(seen).toEqual({ rows: [], updated: 0 });
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "draft_device_setup"), (query) =>
      query(
        `INSERT INTO app.review_request (organization_id, environment_id, connection_id, originating_operation, affected_targets, current_values, proposed_values, revision, digest)
         VALUES ($1, $2, $3, 'draft_device_setup', '[]', '{}', '{}', 1, $4)`,
        [ids.org1, ids.world1a, ids.connection1a, DIGEST])))
      .rejects.toMatchObject({ code: "42501" });
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "draft_device_setup"), (query) =>
      query("DELETE FROM app.review_request")))
      .rejects.toMatchObject({ code: "42501" });
    expect((await states(stored.id))[0]!.status).toBe("awaiting_decision");
  });

  it("shows each Administrator only their own Organization's Worlds, and no one else anything", async () => {
    const list = (user: string, org: string, worlds: string[], role: string, operation = "tenant_read") =>
      inTransaction(pool, person(user, org, worlds, role, operation), async (query) =>
        (await query<{ organization_id: string; environment_id: string }>(
          "SELECT DISTINCT organization_id, environment_id FROM app.review_request ORDER BY environment_id")).rows);
    expect(await list(ids.admin1, ids.org1, [ids.world1a, ids.world1b], "administrator")).toEqual([
      { organization_id: ids.org1, environment_id: ids.world1a },
      { organization_id: ids.org1, environment_id: ids.world1b },
    ]);
    // A session scoped to one World sees that World only.
    expect(await list(ids.admin1, ids.org1, [ids.world1b], "administrator")).toEqual([
      { organization_id: ids.org1, environment_id: ids.world1b },
    ]);
    expect(await list(ids.admin2, ids.org2, [ids.world2], "administrator"))
      .toEqual([{ organization_id: ids.org2, environment_id: ids.world2 }]);
    // Another Organization's Administrator naming this Organization's World gets nothing.
    expect(await list(ids.admin2, ids.org2, [ids.world1a], "administrator")).toEqual([]);
    expect(await list(ids.observer1, ids.org1, [ids.world1a], "observer")).toEqual([]);
    expect(await list(ids.operator1, ids.org1, [ids.world1a], "operator")).toEqual([]);
    // A claimed role the membership does not hold sees nothing.
    expect(await list(ids.observer1, ids.org1, [ids.world1a], "administrator")).toEqual([]);
  });

  it("lets an Administrator decide a request only under tenant_admin, in their own World", async () => {
    const stored = await submit(ids.connection1a, ids.org1, ids.world1a);
    const decide = (user: string, org: string, role: string, operation: string) =>
      inTransaction(pool, person(user, org, [ids.world1a], role, operation), async (query) =>
        (await query(
          "UPDATE app.review_request SET status = 'approved', decided_by_user_id = $2, decided_at = now() WHERE id = $1",
          [stored.id, user])).rowCount);
    expect(await decide(ids.admin1, ids.org1, "administrator", "tenant_read")).toBe(0);
    expect(await decide(ids.observer1, ids.org1, "observer", "tenant_admin")).toBe(0);
    expect(await decide(ids.operator1, ids.org1, "operator", "tenant_admin")).toBe(0);
    expect(await decide(ids.admin2, ids.org2, "administrator", "tenant_admin")).toBe(0);
    expect((await states(stored.id))[0]!.status).toBe("awaiting_decision");
    expect(await decide(ids.admin1, ids.org1, "administrator", "tenant_admin")).toBe(1);
    expect((await states(stored.id))[0]!.status).toBe("approved");
  });

  it("keeps Security Event kinds to the closed list, now including review_request_decided", async () => {
    const insert = (kind: string, sequence: number) => pool.query(
      `INSERT INTO app.agent_security_event (connection_id, organization_id, environment_id, sequence, event_kind, actor_kind, outcome_category, idempotency_key)
       VALUES ($1, $2, $3, $4, $5, 'interactive_user', 'approved', $6)`,
      [ids.connection1a, ids.org1, ids.world1a, sequence, kind, `review-key-${sequence}`]);
    await insert("review_request_decided", 901);
    await expect(insert("review_request_invented", 902)).rejects.toMatchObject({ code: "23514" });
    await pool.query("DELETE FROM app.agent_security_event WHERE connection_id = $1 AND sequence >= 900", [ids.connection1a]);
  });

  it("returns empty lists for an empty World and nothing from another World or Organization", async () => {
    const world = await inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "inspect_world_setup"), async (query) =>
      (await query<{ w: Record<string, unknown> }>("SELECT app.agent_inspect_world() AS w")).rows[0]!.w);
    expect(world).toEqual({
      world: { id: ids.world1a, name: "World 1a", description: null, timeZone: "UTC" },
      devices: [], mates: [], gateways: [],
    });
    await expect(inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "inspect_registry"), (query) =>
      query("SELECT app.agent_inspect_world()"))).rejects.toMatchObject({ code: "42501" });
  });

  it("searches the registry ignoring case, caps the rows, says when more matched, and names no proposer", async () => {
    const registry = (search: string | null, max: number) =>
      inTransaction(pool, agent(ids.connection1a, ids.org1, ids.world1a, "inspect_registry"), async (query) =>
        (await query<{ r: { models: Record<string, unknown>[]; more: boolean } }>(
          "SELECT app.agent_inspect_registry($1, $2) AS r", [search, max])).rows[0]!.r);
    const all = await registry(null, 50);
    expect(all.models.length).toBeGreaterThan(1);
    const one = await registry(null, 1);
    expect(one.models).toHaveLength(1);
    expect(one.more).toBe(true);
    const roomba = await registry("RoOmBa", 50);
    expect(roomba.models.length).toBeGreaterThan(0);
    expect(roomba.models.every((model) => /roomba/iu.test(`${String(model.manufacturer)} ${String(model.model)} ${String(model.category)}`))).toBe(true);
    expect(roomba.more).toBe(false);
    expect(Object.keys(roomba.models[0]!).sort()).toEqual(
      ["capabilities", "category", "connection", "manufacturer", "model", "origin", "proven", "slug", "type"]);
    // Migration 066: each model carries its type and each capability its verbs ([] for a battery or status reading).
    expect(roomba.models[0]).toMatchObject({ type: "robot" });
    const found = (roomba.models[0]!.capabilities as Record<string, unknown>[]).find((capability) => capability.name === "local.action.find");
    expect(found).toEqual({ name: "local.action.find", kind: "physical_action", summary: expect.any(String), verbs: ["sounds"] });
    expect(roomba.models[0]!.capabilities).toContainEqual(expect.objectContaining({ name: "local.telemetry.robot-state", verbs: [] }));
    expect((await registry("zzz-no-such-device", 5))).toEqual({ models: [], more: false });
    await expect(registry(null, 51)).rejects.toMatchObject({ code: "22023" });
    await expect(registry(null, 0)).rejects.toMatchObject({ code: "22023" });
    await expect(registry("x".repeat(81), 5)).rejects.toMatchObject({ code: "22023" });
  });
});
