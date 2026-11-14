/**
 * Integration tests for Agent Connection RLS policies and validate_runtime_context()
 * agent_client branch (migration 1762100000026_agent_authority.sql).
 *
 * These tests run only when POSTGRES_TEST_DATABASE_URL is set and points at an
 * isolated PostgreSQL with all migrations applied. They run as the
 * dead_reckoning_runtime role (non-owner, NOBYPASSRLS).
 */

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

// ── Fresh UUIDs: prefix 60000000- to avoid collisions with other test files ──
const ids = Object.freeze({
  organization:          "60000000-0000-4000-8000-000000000001",
  environment:           "60000000-0000-4000-8000-000000000002",
  appUser:               "60000000-0000-4000-8000-000000000003",
  connectionActive:      "60000000-0000-4000-8000-000000000010",
  connectionOtherOrg:    "60000000-0000-4000-8000-000000000011",
  // second org/env for cross-scope tests
  organization2:         "60000000-0000-4000-8000-000000000020",
  environment2:          "60000000-0000-4000-8000-000000000021",
  appUser2:              "60000000-0000-4000-8000-000000000022",
  connectionOrg2:        "60000000-0000-4000-8000-000000000023",
  // credential and event rows
  credential:            "60000000-0000-4000-8000-000000000030",
  securityEvent:         "60000000-0000-4000-8000-000000000031",
});

type RuntimeQuery = <Row extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: readonly unknown[],
) => Promise<QueryResult<Row>>;

async function runRuntimeTransaction<T>(
  pool: Pool,
  callback: (query: RuntimeQuery, client: PoolClient) => Promise<T>,
  setup: (client: PoolClient) => Promise<void>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await setup(client);
    const value = await callback(
      client.query.bind(client) as RuntimeQuery,
      client,
    );
    await client.query("COMMIT");
    return value;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function establishAgentClientContext(
  client: PoolClient,
  connectionId: string,
  organizationId: string,
  environmentId: string,
  operation = "agent_connection_introspect",
): Promise<void> {
  await client.query("SET LOCAL ROLE dead_reckoning_runtime");
  await client.query(
    `SELECT
       set_config('app.principal_id',      $1, true),
       set_config('app.principal_type',    'agent_client', true),
       set_config('app.organization_id',   $2, true),
       set_config('app.environment_ids',   $3, true),
       set_config('app.organization_role', '', true),
       set_config('app.operation',         $4, true)`,
    [connectionId, organizationId, JSON.stringify([environmentId]), operation],
  );
}

async function establishInteractiveContext(
  client: PoolClient,
  userId: string,
  organizationId: string,
  environmentId: string,
  role = "administrator",
  operation = "agent_connection_manage",
): Promise<void> {
  await client.query("SET LOCAL ROLE dead_reckoning_runtime");
  await client.query(
    `SELECT
       set_config('app.principal_id',      $1, true),
       set_config('app.principal_type',    'interactive_user', true),
       set_config('app.organization_id',   $2, true),
       set_config('app.environment_ids',   $3, true),
       set_config('app.organization_role', $4, true),
       set_config('app.operation',         $5, true)`,
    [userId, organizationId, JSON.stringify([environmentId]), role, operation],
  );
}

async function removeFixture(pool: Pool): Promise<void> {
  // Remove in FK-safe order.
  for (const orgId of [ids.organization, ids.organization2]) {
    await pool.query(
      "DELETE FROM app.agent_security_event WHERE organization_id = $1",
      [orgId],
    );
    await pool.query(
      "DELETE FROM app.agent_credential WHERE organization_id = $1",
      [orgId],
    );
    await pool.query(
      "DELETE FROM app.agent_connection_permission WHERE organization_id = $1",
      [orgId],
    );
    await pool.query(
      "DELETE FROM app.agent_connection WHERE organization_id = $1",
      [orgId],
    );
    await pool.query(
      "DELETE FROM app.membership WHERE organization_id = $1",
      [orgId],
    );
    await pool.query(
      "DELETE FROM app.environment WHERE organization_id = $1",
      [orgId],
    );
  }
  await pool.query(
    "DELETE FROM app.app_user WHERE id = ANY($1::uuid[])",
    [[ids.appUser, ids.appUser2]],
  );
  await pool.query(
    "DELETE FROM app.organization WHERE id = ANY($1::uuid[])",
    [[ids.organization, ids.organization2]],
  );
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("BEGIN");
  try {
    // ── Organizations ────────────────────────────────────────────────────────
    await pool.query(
      "INSERT INTO app.organization (id, name) VALUES ($1, 'Agent RLS Org 1'), ($2, 'Agent RLS Org 2')",
      [ids.organization, ids.organization2],
    );

    // ── Environments ─────────────────────────────────────────────────────────
    await pool.query(
      `INSERT INTO app.environment (id, organization_id, name) VALUES
         ($1, $2, 'Agent RLS Env 1'),
         ($3, $4, 'Agent RLS Env 2')`,
      [ids.environment, ids.organization, ids.environment2, ids.organization2],
    );

    // ── App users ────────────────────────────────────────────────────────────
    await pool.query(
      `INSERT INTO app.app_user (id, auth_subject) VALUES
         ($1, 'agent-rls-user-1'),
         ($2, 'agent-rls-user-2')`,
      [ids.appUser, ids.appUser2],
    );

    // ── Memberships ──────────────────────────────────────────────────────────
    await pool.query(
      `INSERT INTO app.membership (organization_id, user_id, role) VALUES
         ($1, $2, 'administrator'),
         ($3, $4, 'administrator')`,
      [ids.organization, ids.appUser, ids.organization2, ids.appUser2],
    );

    // ── Agent connections ────────────────────────────────────────────────────
    const expiresAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    await pool.query(
      `INSERT INTO app.agent_connection
         (id, organization_id, environment_id, owner_user_id, name, state,
          setup_submission_id, expires_at)
       VALUES
         ($1, $2, $3, $4, 'Test Agent', 'active', 'sub-rls-01', $5::timestamptz),
         ($6, $7, $8, $9, 'Org2 Agent', 'active', 'sub-rls-02', $5::timestamptz)`,
      [
        ids.connectionActive, ids.organization, ids.environment, ids.appUser, expiresAt,
        ids.connectionOrg2, ids.organization2, ids.environment2, ids.appUser2,
      ],
    );

    // ── Permission rows ───────────────────────────────────────────────────────
    await pool.query(
      `INSERT INTO app.agent_connection_permission (organization_id, connection_id, permission)
       VALUES
         ($1, $2, 'inspect_world_setup'),
         ($1, $2, 'inspect_registry')`,
      [ids.organization, ids.connectionActive],
    );

    // ── Credential row (non-secret metadata only) ─────────────────────────────
    const credExpiresAt = new Date(Date.now() + 60 * 60 * 1000).toISOString(); // +1 hour
    await pool.query(
      `INSERT INTO app.agent_credential
         (id, connection_id, organization_id, generation, lookup_id, keyed_digest,
          issued_at, expires_at)
       VALUES ($1, $2, $3, 1, 'lookup-rls-01', '\\xdeadbeef'::bytea,
               now(), $4::timestamptz)`,
      [ids.credential, ids.connectionActive, ids.organization, credExpiresAt],
    );

    // ── Security event row ────────────────────────────────────────────────────
    await pool.query(
      `INSERT INTO app.agent_security_event
         (id, connection_id, organization_id, environment_id, sequence,
          event_kind, actor_kind, outcome_category, idempotency_key)
       VALUES ($1, $2, $3, $4, 1,
               'connection_created', 'interactive_user', 'success', 'idem-rls-01')`,
      [ids.securityEvent, ids.connectionActive, ids.organization, ids.environment],
    );

    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }
}

describePostgres("Agent Connection RLS and validate_runtime_context integration", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });

  beforeAll(async () => {
    await createFixture(pool);
  });

  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  // ── 1. agent_client reads own connection row ─────────────────────────────
  it("agent_client reads its own connection row", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) => {
      const result = await query<{ id: string; state: string }>(
        "SELECT id, state FROM app.agent_connection WHERE id = $1",
        [ids.connectionActive],
      );
      return result.rows;
    }, (client) =>
      establishAgentClientContext(
        client, ids.connectionActive, ids.organization, ids.environment,
      ),
    );
    expect(rows).toEqual([{ id: ids.connectionActive, state: "active" }]);
  });

  // ── 2. agent_client reads own permission rows ─────────────────────────────
  it("agent_client reads its own permission rows", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) => {
      const result = await query<{ permission: string }>(
        "SELECT permission FROM app.agent_connection_permission WHERE connection_id = $1 ORDER BY permission",
        [ids.connectionActive],
      );
      return result.rows.map((r) => r.permission);
    }, (client) =>
      establishAgentClientContext(
        client, ids.connectionActive, ids.organization, ids.environment,
      ),
    );
    expect(rows).toEqual(["inspect_registry", "inspect_world_setup"]);
  });

  // ── 3. agent_client gets empty result for credential rows ─────────────────
  it("agent_client gets empty result for credential rows", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) => {
      const result = await query(
        "SELECT id FROM app.agent_credential WHERE connection_id = $1",
        [ids.connectionActive],
      );
      return result.rows;
    }, (client) =>
      establishAgentClientContext(
        client, ids.connectionActive, ids.organization, ids.environment,
      ),
    );
    expect(rows).toEqual([]);
  });

  // ── 4. agent_client gets empty result for security event rows ─────────────
  it("agent_client gets empty result for security event rows", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) => {
      const result = await query(
        "SELECT id FROM app.agent_security_event WHERE connection_id = $1",
        [ids.connectionActive],
      );
      return result.rows;
    }, (client) =>
      establishAgentClientContext(
        client, ids.connectionActive, ids.organization, ids.environment,
      ),
    );
    expect(rows).toEqual([]);
  });

  // ── 5. agent_client with different connection_id sees nothing ─────────────
  it("agent_client with different connection_id sees nothing", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) => {
      const result = await query(
        "SELECT id FROM app.agent_connection",
      );
      return result.rows;
    }, (client) =>
      // Use org2's connection ID as the principal — still pointing at org1/env1.
      // validate_runtime_context will reject this because connectionOrg2 is not
      // in org1's environment. We instead use a different active connection in
      // org2 and attempt to read org1's rows.
      establishAgentClientContext(
        client, ids.connectionOrg2, ids.organization2, ids.environment2,
      ),
    );
    // Should only see connectionOrg2's own row, not connectionActive.
    expect(rows.map((r: { id: string }) => r.id)).not.toContain(ids.connectionActive);
  });

  // ── 6. agent_client with wrong organization sees nothing ──────────────────
  it("agent_client with wrong organization sees nothing", async () => {
    // Use connectionActive but claim organization2 → validate_runtime_context
    // will fail because the connection row says org1.
    await expect(
      runRuntimeTransaction(
        pool,
        async (query) => query("SELECT id FROM app.agent_connection"),
        async (client) => {
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          await client.query(
            `SELECT
               set_config('app.principal_id',      $1, true),
               set_config('app.principal_type',    'agent_client', true),
               set_config('app.organization_id',   $2, true),
               set_config('app.environment_ids',   $3, true),
               set_config('app.organization_role', '', true),
               set_config('app.operation',         'agent_connection_introspect', true)`,
            [
              ids.connectionActive,
              ids.organization2,                      // wrong org
              JSON.stringify([ids.environment]),
            ],
          );
          await client.query("SELECT app.validate_runtime_context()");
        },
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  // ── 7. agent_client with wrong environment sees nothing ───────────────────
  it("agent_client with wrong environment sees nothing", async () => {
    // Use connectionActive + org1 but claim environment2 (org2's env).
    await expect(
      runRuntimeTransaction(
        pool,
        async (query) => query("SELECT id FROM app.agent_connection"),
        async (client) => {
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          await client.query(
            `SELECT
               set_config('app.principal_id',      $1, true),
               set_config('app.principal_type',    'agent_client', true),
               set_config('app.organization_id',   $2, true),
               set_config('app.environment_ids',   $3, true),
               set_config('app.organization_role', '', true),
               set_config('app.operation',         'agent_connection_introspect', true)`,
            [
              ids.connectionActive,
              ids.organization,
              JSON.stringify([ids.environment2]),     // wrong env
            ],
          );
          await client.query("SELECT app.validate_runtime_context()");
        },
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  // ── 8. interactive_user (administrator, agent_connection_manage) reads all ─
  it("interactive_user administrator reads connection rows for their org", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) => {
      const result = await query<{ id: string }>(
        "SELECT id FROM app.agent_connection WHERE organization_id = $1 ORDER BY id",
        [ids.organization],
      );
      return result.rows.map((r) => r.id);
    }, (client) =>
      establishInteractiveContext(
        client,
        ids.appUser,
        ids.organization,
        ids.environment,
        "administrator",
        "agent_connection_manage",
      ),
    );
    expect(rows).toContain(ids.connectionActive);
    // Must not see the other org's connection.
    expect(rows).not.toContain(ids.connectionOrg2);
  });

  // ── 9. missing context returns nothing ───────────────────────────────────
  it("missing context returns nothing (no principal set)", async () => {
    const client = await pool.connect();
    let rows: unknown[] = [];
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      // No context settings — all GUCs are empty.
      const result = await client.query(
        "SELECT id FROM app.agent_connection",
      );
      rows = result.rows;
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    expect(rows).toEqual([]);
  });

  // ── 10. validate_runtime_context() succeeds for valid agent_client ────────
  it("validate_runtime_context() succeeds for valid agent_client", async () => {
    await expect(
      runRuntimeTransaction(
        pool,
        async (query) => query("SELECT app.validate_runtime_context()"),
        (client) =>
          establishAgentClientContext(
            client, ids.connectionActive, ids.organization, ids.environment,
          ),
      ),
    ).resolves.toBeDefined();
  });

  // ── 11. validate_runtime_context() fails for wrong organization ───────────
  it("validate_runtime_context() fails for agent_client with wrong organization", async () => {
    await expect(
      runRuntimeTransaction(
        pool,
        async (query) => query("SELECT app.validate_runtime_context()"),
        async (client) => {
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          await client.query(
            `SELECT
               set_config('app.principal_id',      $1, true),
               set_config('app.principal_type',    'agent_client', true),
               set_config('app.organization_id',   $2, true),
               set_config('app.environment_ids',   $3, true),
               set_config('app.organization_role', '', true),
               set_config('app.operation',         'agent_connection_introspect', true)`,
            [ids.connectionActive, ids.organization2, JSON.stringify([ids.environment])],
          );
        },
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  // ── 12. validate_runtime_context() fails for wrong environment ────────────
  it("validate_runtime_context() fails for agent_client with wrong environment", async () => {
    await expect(
      runRuntimeTransaction(
        pool,
        async (query) => query("SELECT app.validate_runtime_context()"),
        async (client) => {
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          await client.query(
            `SELECT
               set_config('app.principal_id',      $1, true),
               set_config('app.principal_type',    'agent_client', true),
               set_config('app.organization_id',   $2, true),
               set_config('app.environment_ids',   $3, true),
               set_config('app.organization_role', '', true),
               set_config('app.operation',         'agent_connection_introspect', true)`,
            [ids.connectionActive, ids.organization, JSON.stringify([ids.environment2])],
          );
        },
      ),
    ).rejects.toMatchObject({ code: "42501" });
  });

  // ── 13. validate_runtime_context() fails for revoked connection ───────────
  it("validate_runtime_context() fails for agent_client whose connection is revoked", async () => {
    // Insert a revoked connection, attempt validation, then remove it.
    const revokedId = "60000000-0000-4000-8000-000000000099";
    const expiresAt = new Date(Date.now() + 60_000).toISOString();
    await pool.query(
      `INSERT INTO app.agent_connection
         (id, organization_id, environment_id, owner_user_id, name, state,
          setup_submission_id, expires_at)
       VALUES ($1, $2, $3, $4, 'Revoked Agent', 'revoked', 'sub-rls-revoked', $5::timestamptz)`,
      [revokedId, ids.organization, ids.environment, ids.appUser, expiresAt],
    );

    try {
      await expect(
        runRuntimeTransaction(
          pool,
          async (query) => query("SELECT app.validate_runtime_context()"),
          async (client) => {
            await client.query("SET LOCAL ROLE dead_reckoning_runtime");
            await client.query(
              `SELECT
                 set_config('app.principal_id',      $1, true),
                 set_config('app.principal_type',    'agent_client', true),
                 set_config('app.organization_id',   $2, true),
                 set_config('app.environment_ids',   $3, true),
                 set_config('app.organization_role', '', true),
                 set_config('app.operation',         'agent_connection_introspect', true)`,
              [revokedId, ids.organization, JSON.stringify([ids.environment])],
            );
          },
        ),
      ).rejects.toMatchObject({ code: "42501" });
    } finally {
      await pool.query(
        "DELETE FROM app.agent_connection WHERE id = $1",
        [revokedId],
      );
    }
  });

  // ── 14. Pool reuse: after agent_client transaction, next principal sees nothing ─
  it("pool reuse: prior agent_client context does not bleed into next transaction", async () => {
    // Run a valid agent_client transaction.
    await runRuntimeTransaction(
      pool,
      async (query) => query(
        "SELECT id FROM app.agent_connection WHERE id = $1",
        [ids.connectionActive],
      ),
      (client) =>
        establishAgentClientContext(
          client, ids.connectionActive, ids.organization, ids.environment,
        ),
    );

    // On the same pool (max: 2), the next connection is returned without context.
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT
          NULLIF(current_setting('app.principal_id',    true), '') AS principal_id,
          NULLIF(current_setting('app.principal_type',  true), '') AS principal_type,
          NULLIF(current_setting('app.organization_id', true), '') AS organization_id,
          NULLIF(current_setting('app.environment_ids', true), '') AS environment_ids,
          NULLIF(current_setting('app.operation',       true), '') AS operation
      `);
      expect(result.rows[0]).toEqual({
        principal_id:    null,
        principal_type:  null,
        organization_id: null,
        environment_ids: null,
        operation:       null,
      });

      // Also confirm RLS returns nothing with no context set.
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      const noContextRows = await client.query(
        "SELECT id FROM app.agent_connection",
      );
      await client.query("ROLLBACK");
      expect(noContextRows.rows).toEqual([]);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  // ── Helpers for the added tests ──────────────────────────────────────────
  type AnyPrincipal = "agent_client" | "interactive_user" | "background_agent" | "environment_gateway";

  async function setContext(
    client: PoolClient,
    principalType: AnyPrincipal,
    principalId: string,
    organizationId: string,
    environmentId: string,
    operation: string,
    role = "",
  ): Promise<void> {
    await client.query("SET LOCAL ROLE dead_reckoning_runtime");
    await client.query(
      `SELECT
         set_config('app.principal_id',      $1, true),
         set_config('app.principal_type',    $2, true),
         set_config('app.organization_id',   $3, true),
         set_config('app.environment_ids',   $4, true),
         set_config('app.organization_role', $5, true),
         set_config('app.operation',         $6, true)`,
      [principalId, principalType, organizationId, JSON.stringify([environmentId]), role, operation],
    );
  }

  const introspect = (query: RuntimeQuery) =>
    query<{ connection_id: string; name: string; permission: string | null }>(
      "SELECT connection_id, name, permission FROM app.agent_connection_introspection_view()",
    ).then((r) => r.rows);

  async function expectNoResidualContext(): Promise<void> {
    // Fresh checkout from the pool (max 2) must carry no context, and RLS must show nothing.
    const client = await pool.connect();
    try {
      const result = await client.query(`
        SELECT
          NULLIF(current_setting('app.principal_id',   true), '') AS principal_id,
          NULLIF(current_setting('app.principal_type', true), '') AS principal_type,
          NULLIF(current_setting('app.operation',      true), '') AS operation
      `);
      expect(result.rows[0]).toEqual({ principal_id: null, principal_type: null, operation: null });
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      expect((await client.query("SELECT id FROM app.agent_connection")).rows).toEqual([]);
      expect(await introspect(client.query.bind(client) as RuntimeQuery)).toEqual([]);
      await client.query("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }

  const agentSetup = (client: PoolClient) =>
    establishAgentClientContext(client, ids.connectionActive, ids.organization, ids.environment);

  // ── Introspection function serves only the caller's own connection ───────
  it("introspection returns the caller's own connection and permissions", async () => {
    const rows = await runRuntimeTransaction(pool, introspect, agentSetup);
    expect(rows.map((r) => r.permission).sort()).toEqual(["inspect_registry", "inspect_world_setup"]);
    expect(new Set(rows.map((r) => r.connection_id))).toEqual(new Set([ids.connectionActive]));
  });

  it("introspection returns nothing with no context", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      expect(await introspect(client.query.bind(client) as RuntimeQuery)).toEqual([]);
      await client.query("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("introspection never shows another agent_client's connection", async () => {
    const rows = await runRuntimeTransaction(pool, introspect, (client) =>
      establishAgentClientContext(client, ids.connectionOrg2, ids.organization2, ids.environment2),
    );
    expect(rows.map((r) => r.connection_id)).not.toContain(ids.connectionActive);
  });

  it("introspection returns nothing for an agent_client with a mismatched Organization or World", async () => {
    const wrongOrg = await runRuntimeTransaction(pool, introspect, (client) =>
      establishAgentClientContext(client, ids.connectionActive, ids.organization2, ids.environment),
    );
    const wrongEnv = await runRuntimeTransaction(pool, introspect, (client) =>
      establishAgentClientContext(client, ids.connectionActive, ids.organization, ids.environment2),
    );
    expect(wrongOrg).toEqual([]);
    expect(wrongEnv).toEqual([]);
  });

  it("introspection returns nothing for an interactive_user", async () => {
    const rows = await runRuntimeTransaction(pool, introspect, (client) =>
      establishInteractiveContext(client, ids.appUser, ids.organization, ids.environment),
    );
    expect(rows).toEqual([]);
  });

  it("introspection returns nothing for an environment_gateway", async () => {
    const rows = await runRuntimeTransaction(pool, introspect, (client) =>
      setContext(client, "environment_gateway", ids.connectionActive, ids.organization, ids.environment, "agent_connection_introspect"),
    );
    expect(rows).toEqual([]);
  });

  it("introspection returns nothing for a background_agent", async () => {
    const rows = await runRuntimeTransaction(pool, introspect, (client) =>
      setContext(client, "background_agent", ids.connectionActive, ids.organization, ids.environment, "agent_connection_introspect"),
    );
    expect(rows).toEqual([]);
  });

  // ── Other principals cannot read agent rows ──────────────────────────────
  const agentTables = [
    "app.agent_connection",
    "app.agent_connection_permission",
    "app.agent_credential",
    "app.agent_security_event",
  ];

  const readAllAgentTables = async (query: RuntimeQuery) => {
    const counts: Record<string, number> = {};
    for (const table of agentTables) {
      counts[table] = (await query(`SELECT 1 FROM ${table}`)).rows.length;
    }
    return counts;
  };
  const allZero = Object.fromEntries(agentTables.map((t) => [t, 0]));

  for (const type of ["background_agent", "environment_gateway"] as const) {
    it(`${type} in the same Organization reads no agent rows`, async () => {
      const counts = await runRuntimeTransaction(pool, readAllAgentTables, (client) =>
        setContext(client, type, ids.connectionActive, ids.organization, ids.environment, "agent_connection_manage"),
      );
      expect(counts).toEqual(allZero);
    });

    it(`${type} from another Organization reads no agent rows`, async () => {
      const counts = await runRuntimeTransaction(pool, readAllAgentTables, (client) =>
        setContext(client, type, ids.connectionOrg2, ids.organization2, ids.environment2, "agent_connection_manage"),
      );
      expect(counts).toEqual(allZero);
    });
  }

  it("interactive_user from another Organization sees no rows of this Organization", async () => {
    const rows = await runRuntimeTransaction(pool, async (query) =>
      (await query<{ organization_id: string }>("SELECT organization_id FROM app.agent_connection")).rows,
      (client) => establishInteractiveContext(client, ids.appUser2, ids.organization2, ids.environment2),
    );
    expect(rows.map((r) => r.organization_id)).not.toContain(ids.organization);
    const other = await runRuntimeTransaction(pool, async (query) => {
      const counts: Record<string, number> = {};
      for (const table of agentTables) {
        counts[table] = (await query(`SELECT 1 FROM ${table} WHERE organization_id = $1`, [ids.organization])).rows.length;
      }
      return counts;
    }, (client) => establishInteractiveContext(client, ids.appUser2, ids.organization2, ids.environment2));
    expect(other).toEqual(allZero);
  });

  // ── Pooled connection reuse after every way a transaction can end ────────
  it("pool reuse: no residual context after rollback", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await agentSetup(client);
      await client.query("SELECT id FROM app.agent_connection");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    await expectNoResidualContext();
  });

  it("pool reuse: no residual context after a thrown callback", async () => {
    await expect(
      runRuntimeTransaction(pool, async () => { throw new Error("callback failed"); }, agentSetup),
    ).rejects.toThrow("callback failed");
    await expectNoResidualContext();
  });

  it("pool reuse: no residual context after cancellation", async () => {
    await expect(
      runRuntimeTransaction(pool, async (query) => {
        await query("SET LOCAL statement_timeout = '100ms'");
        await query("SELECT pg_sleep(10)");
      }, agentSetup),
    ).rejects.toMatchObject({ code: "57014" });
    await expectNoResidualContext();
  });

  it("pool reuse: no residual context after a validation failure", async () => {
    await expect(
      runRuntimeTransaction(
        pool,
        async (query) => query("SELECT app.validate_runtime_context()"),
        (client) => establishAgentClientContext(client, ids.connectionActive, ids.organization2, ids.environment),
      ),
    ).rejects.toMatchObject({ code: "42501" });
    await expectNoResidualContext();
  });
});
