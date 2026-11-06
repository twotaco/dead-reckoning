import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from "pg";

import {
  PgTenantTransactionRunner,
  type OrganizationRole,
  type VerifiedPrincipalContext,
} from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
// The suite remains an explicit skip when no isolated migrated PostgreSQL database is supplied.
// Deterministic transaction cleanup and fail-closed repository coverage remains in
// transaction-runner.test.ts; this file exercises the actual roles, policies, and constraints.
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organizationA: "10000000-0000-4000-8000-000000000001",
  organizationB: "20000000-0000-4000-8000-000000000002",
  environmentA1: "10000000-0000-4000-8000-000000000011",
  environmentA2: "10000000-0000-4000-8000-000000000012",
  environmentB1: "20000000-0000-4000-8000-000000000021",
  adminA: "10000000-0000-4000-8000-000000000031",
  operatorA: "10000000-0000-4000-8000-000000000032",
  observerA: "10000000-0000-4000-8000-000000000033",
  adminB: "20000000-0000-4000-8000-000000000034",
  agentA: "10000000-0000-4000-8000-000000000041",
  gatewayA: "10000000-0000-4000-8000-000000000042",
  agentB: "20000000-0000-4000-8000-000000000043",
  gatewayB: "20000000-0000-4000-8000-000000000044",
  mateA: "10000000-0000-4000-8000-000000000051",
  mateB: "20000000-0000-4000-8000-000000000052",
  providerA1: "10000000-0000-4000-8000-000000000061",
  providerA2: "10000000-0000-4000-8000-000000000062",
  providerB1: "20000000-0000-4000-8000-000000000063",
  committedProviderA2: "10000000-0000-4000-8000-000000000064",
  rejectedProvider: "10000000-0000-4000-8000-000000000065",
  observationGatewayA: "10000000-0000-4000-8000-000000000071",
  observationOperatorA: "10000000-0000-4000-8000-000000000072",
  observationRejected: "10000000-0000-4000-8000-000000000073",
  environmentRejected: "20000000-0000-4000-8000-000000000081",
});

const fixtureOrganizations = [ids.organizationA, ids.organizationB] as const;
const fixtureUsers = [ids.adminA, ids.operatorA, ids.observerA, ids.adminB] as const;

type RuntimeQuery = <Row extends QueryResultRow = QueryResultRow>(
  text: string,
  values?: readonly unknown[],
) => Promise<QueryResult<Row>>;

function interactiveContext(
  principalId: string,
  organizationId: string,
  environmentIds: readonly string[],
  organizationRole: OrganizationRole,
  operation: string,
): VerifiedPrincipalContext {
  return {
    principalId,
    principalType: "interactive_user",
    organizationId,
    environmentIds,
    organizationRole,
    operation,
  };
}

function serviceContext(
  principalId: string,
  principalType: "background_agent" | "environment_gateway",
  organizationId: string,
  environmentIds: readonly string[],
  operation: string,
): VerifiedPrincipalContext {
  return {
    principalId,
    principalType,
    organizationId,
    environmentIds,
    operation,
  };
}

async function establishRuntimeContext(
  client: PoolClient,
  context: VerifiedPrincipalContext,
): Promise<void> {
  await client.query("SET LOCAL ROLE dead_reckoning_runtime");
  await client.query(
    `SELECT
       set_config('app.principal_id', $1, true),
       set_config('app.principal_type', $2, true),
       set_config('app.organization_id', $3, true),
       set_config('app.environment_ids', $4, true),
       set_config('app.organization_role', $5, true),
       set_config('app.operation', $6, true)`,
    [
      context.principalId,
      context.principalType,
      context.organizationId,
      JSON.stringify(context.environmentIds),
      context.principalType === "interactive_user" ? context.organizationRole : "",
      context.operation,
    ],
  );
  await client.query("SELECT app.validate_runtime_context()");
}

async function runRuntimeTransaction<T>(
  pool: Pool,
  context: VerifiedPrincipalContext,
  callback: (query: RuntimeQuery) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await establishRuntimeContext(client, context);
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

async function removeFixture(pool: Pool): Promise<void> {
  await pool.query("BEGIN");
  try {
    await pool.query("DELETE FROM app.observation WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.permission WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.embodiment WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.installed_device_part WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.provider_capability WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.external_source WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.installed_device WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.provider WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.mate WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.service_principal_environment WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.service_principal WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.membership WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [fixtureUsers]);
    await pool.query("DELETE FROM app.environment WHERE organization_id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [fixtureOrganizations]);
    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("BEGIN");
  try {
    await pool.query(`
      INSERT INTO app.organization (id, name) VALUES
        ($1, 'Isolation Organization A'),
        ($2, 'Isolation Organization B')
    `, [ids.organizationA, ids.organizationB]);

    await pool.query(`
      INSERT INTO app.environment (id, organization_id, name) VALUES
        ($1, $2, 'Environment A1'),
        ($3, $2, 'Environment A2'),
        ($4, $5, 'Environment B1')
    `, [
      ids.environmentA1,
      ids.organizationA,
      ids.environmentA2,
      ids.environmentB1,
      ids.organizationB,
    ]);

    await pool.query(`
      INSERT INTO app.app_user (id, auth_subject) VALUES
        ($1, 'isolation-admin-a'),
        ($2, 'isolation-operator-a'),
        ($3, 'isolation-observer-a'),
        ($4, 'isolation-admin-b')
    `, [...fixtureUsers]);

    await pool.query(`
      INSERT INTO app.membership (organization_id, user_id, role) VALUES
        ($1, $2, 'administrator'),
        ($1, $3, 'operator'),
        ($1, $4, 'observer'),
        ($5, $6, 'administrator')
    `, [
      ids.organizationA,
      ids.adminA,
      ids.operatorA,
      ids.observerA,
      ids.organizationB,
      ids.adminB,
    ]);

    await pool.query(`
      INSERT INTO app.service_principal (id, organization_id, kind, token_subject) VALUES
        ($1, $2, 'background_agent', 'isolation-agent-a'),
        ($3, $2, 'environment_gateway', 'isolation-gateway-a'),
        ($4, $5, 'background_agent', 'isolation-agent-b'),
        ($6, $5, 'environment_gateway', 'isolation-gateway-b')
    `, [
      ids.agentA,
      ids.organizationA,
      ids.gatewayA,
      ids.agentB,
      ids.organizationB,
      ids.gatewayB,
    ]);

    await pool.query(`
      INSERT INTO app.service_principal_environment (
        organization_id, service_principal_id, environment_id
      ) VALUES
        ($1, $2, $3),
        ($1, $2, $4),
        ($1, $5, $3),
        ($6, $7, $8),
        ($6, $9, $8)
    `, [
      ids.organizationA,
      ids.agentA,
      ids.environmentA1,
      ids.environmentA2,
      ids.gatewayA,
      ids.organizationB,
      ids.agentB,
      ids.environmentB1,
      ids.gatewayB,
    ]);

    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES
        ($1, $2, $8, 'Fixture Mate A', $3::jsonb, $4::jsonb),
        ($5, $6, $9, 'Fixture Mate B', $7::jsonb, $4::jsonb)
    `, [
      ids.mateA,
      ids.organizationA,
      JSON.stringify({ mateId: ids.mateA, marker: "organization-a" }),
      JSON.stringify({ beliefs: [], goals: [], relationships: [], memories: [] }),
      ids.mateB,
      ids.organizationB,
      JSON.stringify({ mateId: ids.mateB, marker: "organization-b" }),
      ids.environmentA1,
      ids.environmentB1,
    ]);

    await pool.query(`
      INSERT INTO app.provider (
        id, organization_id, environment_id, kind, display_alias
      ) VALUES
        ($1, $2, $3, 'installed_device', 'Provider A1'),
        ($4, $2, $5, 'installed_device', 'Provider A2'),
        ($6, $7, $8, 'installed_device', 'Provider B1')
    `, [
      ids.providerA1,
      ids.organizationA,
      ids.environmentA1,
      ids.providerA2,
      ids.environmentA2,
      ids.providerB1,
      ids.organizationB,
      ids.environmentB1,
    ]);

    await pool.query("COMMIT");
  } catch (error) {
    await pool.query("ROLLBACK");
    throw error;
  }
}

describePostgres("focused tenant isolation and pooled context integration", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const runner = new PgTenantTransactionRunner(pool);
  const acquiredBackendIds: number[] = [];

  beforeAll(async () => {
    pool.on("acquire", (client) => {
      acquiredBackendIds.push((client as PoolClient & { processID: number }).processID);
    });
    await createFixture(pool);
  });

  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  it("reuses one physical connection across roles, tenants, commit, rollback, and thrown callbacks without carrying authority", async () => {
    const adminA = interactiveContext(
      ids.adminA,
      ids.organizationA,
      [ids.environmentA1, ids.environmentA2],
      "administrator",
      "read",
    );
    const observerA = interactiveContext(
      ids.observerA,
      ids.organizationA,
      [ids.environmentA1],
      "observer",
      "read",
    );
    const adminB = interactiveContext(
      ids.adminB,
      ids.organizationB,
      [ids.environmentB1],
      "administrator",
      "read",
    );
    const agentA = serviceContext(
      ids.agentA,
      "background_agent",
      ids.organizationA,
      [ids.environmentA1, ids.environmentA2],
      "investigation_advance",
    );
    const gatewayA = serviceContext(
      ids.gatewayA,
      "environment_gateway",
      ids.organizationA,
      [ids.environmentA1],
      "observation_ingest",
    );

    await expect(runner.run(adminA, async (repositories) => ({
      organization: await repositories.organizations.getCurrent(),
      environments: await repositories.environments.listAuthorized(),
      mates: await repositories.mates.list(),
    }))).resolves.toMatchObject({
      organization: { id: ids.organizationA },
      environments: [
        { id: ids.environmentA1, organizationId: ids.organizationA },
        { id: ids.environmentA2, organizationId: ids.organizationA },
      ],
      mates: [{ id: ids.mateA, organizationId: ids.organizationA }],
    });

    await expect(runner.run(observerA, (repositories) => repositories.mates.list()))
      .resolves.toEqual([expect.objectContaining({ id: ids.mateA })]);

    await expect(runner.run(adminA, async () => {
      throw new Error("intentional callback rollback");
    })).rejects.toThrow("intentional callback rollback");

    await expect(runner.run(adminB, async (repositories) => ({
      organization: await repositories.organizations.getCurrent(),
      mates: await repositories.mates.list(),
      foreignMate: await repositories.mates.findById(ids.mateA),
    }))).resolves.toMatchObject({
      organization: { id: ids.organizationB },
      mates: [{ id: ids.mateB, organizationId: ids.organizationB }],
      foreignMate: null,
    });

    await expect(runner.run(agentA, async (repositories) => ({
      mates: await repositories.mates.list(),
      environmentA2Providers: await repositories.providers.listByEnvironment(ids.environmentA2),
      foreignEnvironmentProviders: await repositories.providers.listByEnvironment(ids.environmentB1),
    }))).resolves.toMatchObject({
      mates: [{ id: ids.mateA }],
      environmentA2Providers: [{ id: ids.providerA2 }],
      foreignEnvironmentProviders: [],
    });

    await expect(runner.run(gatewayA, async (repositories) => ({
      mates: await repositories.mates.list(),
      environments: await repositories.environments.listAuthorized(),
      providers: await repositories.providers.listByEnvironment(ids.environmentA1),
    }))).resolves.toMatchObject({
      mates: [],
      environments: [{ id: ids.environmentA1 }],
      providers: [{ id: ids.providerA1 }],
    });

    const client = await pool.connect();
    try {
      const cleared = await client.query<{
        principal_id: string | null;
        organization_id: string | null;
        environment_ids: string | null;
        organization_role: string | null;
        operation: string | null;
        current_role: string;
      }>(`
        SELECT
          NULLIF(current_setting('app.principal_id', true), '') AS principal_id,
          NULLIF(current_setting('app.organization_id', true), '') AS organization_id,
          NULLIF(current_setting('app.environment_ids', true), '') AS environment_ids,
          NULLIF(current_setting('app.organization_role', true), '') AS organization_role,
          NULLIF(current_setting('app.operation', true), '') AS operation,
          current_user AS current_role
      `);
      expect(cleared.rows).toEqual([{
        principal_id: null,
        organization_id: null,
        environment_ids: null,
        organization_role: null,
        operation: null,
        current_role: expect.not.stringMatching(/^dead_reckoning_runtime$/u),
      }]);

      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      const missingContext = await client.query("SELECT id FROM app.organization ORDER BY id");
      expect(missingContext.rows).toEqual([]);
      await expect(client.query(`
        INSERT INTO app.provider (
          id, organization_id, environment_id, kind, display_alias
        ) VALUES ($1, $2, $3, 'installed_device', 'Missing context provider')
      `, [ids.rejectedProvider, ids.organizationA, ids.environmentA1])).rejects.toMatchObject({
        code: "42501",
      });
      await client.query("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }

    expect(new Set(acquiredBackendIds).size).toBe(1);
  });

  it("allows same-scope writes according to role and principal while hiding or rejecting cross-tenant writes", async () => {
    const adminA = interactiveContext(
      ids.adminA,
      ids.organizationA,
      [ids.environmentA1, ids.environmentA2],
      "administrator",
      "tenant_admin",
    );
    const operatorA = interactiveContext(
      ids.operatorA,
      ids.organizationA,
      [ids.environmentA1],
      "operator",
      "observation_ingest",
    );
    const observerA = interactiveContext(
      ids.observerA,
      ids.organizationA,
      [ids.environmentA1],
      "observer",
      "observation_ingest",
    );
    const agentA = serviceContext(
      ids.agentA,
      "background_agent",
      ids.organizationA,
      [ids.environmentA1, ids.environmentA2],
      "investigation_advance",
    );
    const gatewayA = serviceContext(
      ids.gatewayA,
      "environment_gateway",
      ids.organizationA,
      [ids.environmentA1],
      "observation_ingest",
    );

    await runRuntimeTransaction(pool, adminA, async (query) => {
      const inserted = await query<{ id: string }>(`
        INSERT INTO app.provider (
          id, organization_id, environment_id, kind, display_alias
        ) VALUES ($1, $2, $3, 'installed_device', 'Committed Provider A2')
        RETURNING id
      `, [ids.committedProviderA2, ids.organizationA, ids.environmentA2]);
      expect(inserted.rows).toEqual([{ id: ids.committedProviderA2 }]);

      const foreignRead = await query("SELECT id FROM app.provider WHERE organization_id = $1", [ids.organizationB]);
      const foreignUpdate = await query(
        "UPDATE app.organization SET name = 'unauthorized change' WHERE id = $1 RETURNING id",
        [ids.organizationB],
      );
      expect(foreignRead.rows).toEqual([]);
      expect(foreignUpdate.rows).toEqual([]);
    });

    await runRuntimeTransaction(pool, agentA, async (query) => {
      const updated = await query<{ id: string; version: number }>(`
        UPDATE app.mate
        SET version = version + 1
        WHERE id = $1
        RETURNING id, version
      `, [ids.mateA]);
      const foreignUpdate = await query(
        "UPDATE app.mate SET version = version + 1 WHERE id = $1 RETURNING id",
        [ids.mateB],
      );
      expect(updated.rows).toEqual([{ id: ids.mateA, version: 2 }]);
      expect(foreignUpdate.rows).toEqual([]);
    });

    await runRuntimeTransaction(pool, gatewayA, async (query) => {
      const inserted = await query<{ id: string }>(`
        INSERT INTO app.observation (
          id,
          organization_id,
          environment_id,
          provider_id,
          provider_kind,
          source_identity,
          source_time_status,
          observation_type,
          fact,
          idempotency_key
        ) VALUES (
          $1, $2, $3, $4, 'installed_device', 'gateway-a', 'unavailable',
          'isolation-test', '{"state":"observed"}', 'gateway-same-scope'
        ) RETURNING id
      `, [ids.observationGatewayA, ids.organizationA, ids.environmentA1, ids.providerA1]);
      expect(inserted.rows).toEqual([{ id: ids.observationGatewayA }]);
    });

    await runRuntimeTransaction(pool, operatorA, async (query) => {
      const inserted = await query<{ id: string }>(`
        INSERT INTO app.observation (
          id,
          organization_id,
          environment_id,
          provider_id,
          provider_kind,
          source_identity,
          source_time_status,
          observation_type,
          fact,
          idempotency_key
        ) VALUES (
          $1, $2, $3, $4, 'installed_device', 'operator-a', 'unavailable',
          'isolation-test', '{"state":"observed"}', 'operator-same-scope'
        ) RETURNING id
      `, [ids.observationOperatorA, ids.organizationA, ids.environmentA1, ids.providerA1]);
      expect(inserted.rows).toEqual([{ id: ids.observationOperatorA }]);
    });

    await expect(runRuntimeTransaction(pool, observerA, async (query) => query(`
      INSERT INTO app.observation (
        id,
        organization_id,
        environment_id,
        provider_id,
        provider_kind,
        source_identity,
        source_time_status,
        observation_type,
        fact,
        idempotency_key
      ) VALUES (
        $1, $2, $3, $4, 'installed_device', 'observer-a', 'unavailable',
        'isolation-test', '{}', 'observer-rejected'
      )
    `, [ids.observationRejected, ids.organizationA, ids.environmentA1, ids.providerA1])))
      .rejects.toMatchObject({ code: "42501" });

    await expect(runRuntimeTransaction(pool, adminA, async (query) => query(`
      INSERT INTO app.environment (id, organization_id, name)
      VALUES ($1, $2, 'Cross-tenant environment')
    `, [ids.environmentRejected, ids.organizationB])))
      .rejects.toMatchObject({ code: "42501" });

    await expect(runRuntimeTransaction(pool, gatewayA, async (query) => query(`
      INSERT INTO app.observation (
        id,
        organization_id,
        environment_id,
        provider_id,
        provider_kind,
        source_identity,
        source_time_status,
        observation_type,
        fact,
        idempotency_key
      ) VALUES (
        $1, $2, $3, $4, 'installed_device', 'gateway-a', 'unavailable',
        'isolation-test', '{}', 'foreign-tenant-rejected'
      )
    `, [ids.observationRejected, ids.organizationB, ids.environmentB1, ids.providerB1])))
      .rejects.toMatchObject({ code: "42501" });

    const ownerState = await pool.query<{
      organization_b_name: string;
      mate_a_version: number;
      mate_b_version: number;
      accepted_observations: string;
      rejected_observations: string;
      rejected_environments: string;
    }>(`
      SELECT
        (SELECT name FROM app.organization WHERE id = $1) AS organization_b_name,
        (SELECT version FROM app.mate WHERE id = $2) AS mate_a_version,
        (SELECT version FROM app.mate WHERE id = $3) AS mate_b_version,
        (SELECT count(*)::text FROM app.observation WHERE id IN ($4, $5)) AS accepted_observations,
        (SELECT count(*)::text FROM app.observation WHERE id = $6) AS rejected_observations,
        (SELECT count(*)::text FROM app.environment WHERE id = $7) AS rejected_environments
    `, [
      ids.organizationB,
      ids.mateA,
      ids.mateB,
      ids.observationGatewayA,
      ids.observationOperatorA,
      ids.observationRejected,
      ids.environmentRejected,
    ]);
    expect(ownerState.rows).toEqual([{
      organization_b_name: "Isolation Organization B",
      mate_a_version: 2,
      mate_b_version: 1,
      accepted_observations: "2",
      rejected_observations: "0",
      rejected_environments: "0",
    }]);
  });

  it("rejects cross-environment and cross-tenant Observation references atomically while preserving valid rows", async () => {
    const gatewayA = serviceContext(
      ids.gatewayA,
      "environment_gateway",
      ids.organizationA,
      [ids.environmentA1],
      "observation_ingest",
    );

    const before = await pool.query<{ count: string }>(
      "SELECT count(*)::text AS count FROM app.observation WHERE organization_id = $1",
      [ids.organizationA],
    );

    await expect(runRuntimeTransaction(pool, gatewayA, async (query) => query(`
      INSERT INTO app.observation (
        id,
        organization_id,
        environment_id,
        provider_id,
        provider_kind,
        source_identity,
        source_time_status,
        observation_type,
        fact,
        idempotency_key
      ) VALUES (
        $1, $2, $3, $4, 'installed_device', 'gateway-a', 'unavailable',
        'isolation-test', '{}', 'wrong-environment-reference'
      )
    `, [ids.observationRejected, ids.organizationA, ids.environmentA1, ids.providerA2])))
      .rejects.toMatchObject({ code: "23503" });

    await expect(runRuntimeTransaction(pool, gatewayA, async (query) => query(`
      INSERT INTO app.observation (
        id,
        organization_id,
        environment_id,
        provider_id,
        provider_kind,
        source_identity,
        source_time_status,
        observation_type,
        fact,
        idempotency_key
      ) VALUES (
        $1, $2, $3, $4, 'installed_device', 'gateway-a', 'unavailable',
        'isolation-test', '{}', 'foreign-provider-reference'
      )
    `, [ids.observationRejected, ids.organizationA, ids.environmentA1, ids.providerB1])))
      .rejects.toMatchObject({ code: "23503" });

    const after = await pool.query<{ count: string; rejected: string }>(`
      SELECT
        count(*)::text AS count,
        count(*) FILTER (WHERE id = $2)::text AS rejected
      FROM app.observation
      WHERE organization_id = $1
    `, [ids.organizationA, ids.observationRejected]);
    expect(after.rows).toEqual([{
      count: before.rows[0]?.count,
      rejected: "0",
    }]);

    await expect(runner.run(
      interactiveContext(
        ids.adminB,
        ids.organizationB,
        [ids.environmentB1],
        "administrator",
        "read",
      ),
      (repositories) => repositories.providers.listByEnvironment(ids.environmentA1),
    )).resolves.toEqual([]);
  });
});
