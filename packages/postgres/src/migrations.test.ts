import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seedIds = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  user: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  backgroundAgent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  environmentGateway: "55e478d4-d028-454c-9507-15770978545d",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  scullery: "f23d1f68-14ac-4fb4-a778-36b8e88b8682",
});

async function setRuntimeContext(
  client: PoolClient,
  context: {
    principalId: string;
    principalType: "interactive_user" | "background_agent" | "environment_gateway";
    organizationId: string;
    environmentIds: string[];
    operation: string;
  },
): Promise<void> {
  await client.query("SET LOCAL ROLE dead_reckoning_runtime");
  await client.query("SELECT set_config('app.principal_id', $1, true)", [context.principalId]);
  await client.query("SELECT set_config('app.principal_type', $1, true)", [context.principalType]);
  await client.query("SELECT set_config('app.organization_id', $1, true)", [context.organizationId]);
  await client.query("SELECT set_config('app.environment_ids', $1, true)", [
    JSON.stringify(context.environmentIds),
  ]);
  await client.query("SELECT set_config('app.operation', $1, true)", [context.operation]);
}

describeDatabase("initial PostgreSQL schema and hackathon seed", () => {
  let pool: Pool;

  beforeAll(() => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
  });

  afterAll(async () => {
    await pool.end();
  });

  it("creates only the initial catalog and tenant record tables", async () => {
    const result = await pool.query<{ table_schema: string; table_name: string }>(`
      SELECT table_schema, table_name
      FROM information_schema.tables
      WHERE table_schema IN ('app', 'catalog')
        AND table_type = 'BASE TABLE'
      ORDER BY table_schema, table_name
    `);

    expect(result.rows).toEqual([
      { table_schema: "app", table_name: "action_record" },
      { table_schema: "app", table_name: "action_setting_range" },
      { table_schema: "app", table_name: "agent_connection" },
      { table_schema: "app", table_name: "agent_connection_permission" },
      { table_schema: "app", table_name: "agent_credential" },
      { table_schema: "app", table_name: "agent_security_event" },
      { table_schema: "app", table_name: "app_user" },
      { table_schema: "app", table_name: "body_fact" },
      { table_schema: "app", table_name: "body_search" },
      { table_schema: "app", table_name: "channel_message" },
      { table_schema: "app", table_name: "character_turn" },
      { table_schema: "app", table_name: "controller" },
      { table_schema: "app", table_name: "controller_pairing" },
      { table_schema: "app", table_name: "device_inventory" },
      { table_schema: "app", table_name: "device_view" },
      { table_schema: "app", table_name: "embodiment" },
      { table_schema: "app", table_name: "environment" },
      { table_schema: "app", table_name: "episode" },
      { table_schema: "app", table_name: "episode_post" },
      { table_schema: "app", table_name: "external_source" },
      { table_schema: "app", table_name: "gateway" },
      { table_schema: "app", table_name: "gateway_pairing" },
      { table_schema: "app", table_name: "gateway_status_event" },
      { table_schema: "app", table_name: "installed_device" },
      { table_schema: "app", table_name: "installed_device_part" },
      { table_schema: "app", table_name: "investigation" },
      { table_schema: "app", table_name: "mate" },
      { table_schema: "app", table_name: "mate_thought" },
      { table_schema: "app", table_name: "media_object" },
      { table_schema: "app", table_name: "member_profile" },
      { table_schema: "app", table_name: "membership" },
      { table_schema: "app", table_name: "model_usage_record" },
      { table_schema: "app", table_name: "movement_capability_configuration" },
      { table_schema: "app", table_name: "movement_loop" },
      { table_schema: "app", table_name: "movement_validation" },
      { table_schema: "app", table_name: "observation" },
      { table_schema: "app", table_name: "organization" },
      { table_schema: "app", table_name: "pending_work" },
      { table_schema: "app", table_name: "permission" },
      { table_schema: "app", table_name: "processing_checkpoint" },
      { table_schema: "app", table_name: "provider" },
      { table_schema: "app", table_name: "provider_capability" },
      { table_schema: "app", table_name: "return_policy_state" },
      { table_schema: "app", table_name: "review_request" },
      { table_schema: "app", table_name: "service_principal" },
      { table_schema: "app", table_name: "service_principal_environment" },
      { table_schema: "app", table_name: "social_account" },
      { table_schema: "app", table_name: "social_connect_state" },
      { table_schema: "app", table_name: "turn_input_record" },
      { table_schema: "app", table_name: "world_decision" },
      { table_schema: "app", table_name: "world_event_sequence" },
      { table_schema: "app", table_name: "world_fact" },
      { table_schema: "app", table_name: "world_summary" },
      { table_schema: "app", table_name: "world_summary_version" },
      { table_schema: "catalog", table_name: "connection_protocol" },
      { table_schema: "catalog", table_name: "device_model" },
    ]);
  });

  it("seeds the stable tenant, membership, service scopes, and Mate identities", async () => {
    const tenant = await pool.query<{
      organization_id: string;
      environment_id: string;
      user_id: string;
      role: string;
    }>(`
      SELECT
        o.id AS organization_id,
        e.id AS environment_id,
        m.user_id,
        m.role
      FROM app.organization o
      JOIN app.environment e ON e.organization_id = o.id
      JOIN app.membership m ON m.organization_id = o.id
      WHERE o.id = $1
    `, [seedIds.organization]);

    expect(tenant.rows).toEqual([{
      organization_id: seedIds.organization,
      environment_id: seedIds.environment,
      user_id: seedIds.user,
      role: "administrator",
    }]);

    const principals = await pool.query<{
      id: string;
      kind: string;
      environment_id: string;
    }>(`
      SELECT sp.id, sp.kind, spe.environment_id
      FROM app.service_principal sp
      JOIN app.service_principal_environment spe
        ON spe.organization_id = sp.organization_id
       AND spe.service_principal_id = sp.id
      WHERE sp.organization_id = $1
      ORDER BY sp.kind
    `, [seedIds.organization]);

    expect(principals.rows).toEqual([
      {
        id: seedIds.backgroundAgent,
        kind: "background_agent",
        environment_id: seedIds.environment,
      },
      {
        id: seedIds.environmentGateway,
        kind: "environment_gateway",
        environment_id: seedIds.environment,
      },
    ]);

    const mates = await pool.query<{
      id: string;
      display_name: string;
      profile: { mateId: string; personalityTraits: string[] };
      continuity: { beliefs: unknown[]; goals: unknown[]; relationships: unknown[]; memories: unknown[] };
    }>(`
      SELECT id, display_name, profile, continuity
      FROM app.mate
      WHERE organization_id = $1
      ORDER BY display_name
    `, [seedIds.organization]);

    expect(mates.rows.map(({ id, display_name }) => ({ id, display_name }))).toEqual([
      { id: seedIds.moulder, display_name: "Moulder" },
      { id: seedIds.scullery, display_name: "Scullery" },
    ]);
    for (const mate of mates.rows) {
      expect(mate.profile.mateId).toBe(mate.id);
      expect(mate.profile.personalityTraits.length).toBeGreaterThan(0);
      expect(mate.continuity).toMatchObject({
        beliefs: expect.any(Array),
        goals: expect.any(Array),
        relationships: expect.any(Array),
        memories: [],
      });
    }
  });

  it("resolves only active persisted user, gateway, and Background Agent scopes", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");

      const interactive = await client.query<{
        principal_id: string;
        organization_id: string;
        environment_ids: string[];
        organization_role: string;
      }>(
        "SELECT * FROM app.resolve_interactive_principal($1, $2::uuid, $3::uuid[])",
        [
          "8ea3fef8-9471-42e1-a559-cf521c974f86",
          seedIds.organization,
          [seedIds.environment],
        ],
      );
      expect(interactive.rows).toEqual([{
        principal_id: seedIds.user,
        organization_id: seedIds.organization,
        environment_ids: [seedIds.environment],
        organization_role: "administrator",
      }]);

      const gateway = await client.query<{
        principal_id: string;
        organization_id: string;
        environment_ids: string[];
        key_id: string | null;
      }>("SELECT * FROM app.resolve_environment_gateway($1)", [
        "dead-reckoning-environment-gateway",
      ]);
      expect(gateway.rows).toEqual([{
        principal_id: seedIds.environmentGateway,
        organization_id: seedIds.organization,
        environment_ids: [seedIds.environment],
        key_id: null,
      }]);

      const agent = await client.query<{
        principal_id: string;
        organization_id: string;
        environment_ids: string[];
        key_id: string | null;
      }>("SELECT * FROM app.resolve_background_agent($1::uuid, $2::uuid)", [
        seedIds.organization,
        seedIds.environment,
      ]);
      expect(agent.rows).toEqual([{
        principal_id: seedIds.backgroundAgent,
        organization_id: seedIds.organization,
        environment_ids: [seedIds.environment],
        key_id: null,
      }]);

      const foreignScope = await client.query(
        "SELECT * FROM app.resolve_background_agent($1::uuid, $2::uuid)",
        [seedIds.organization, "d55b46e1-71da-421d-8cdd-7fe71fe0225a"],
      );
      expect(foreignScope.rows).toEqual([]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("keeps the global Device Model free of tenant and private configuration columns", async () => {
    const columns = await pool.query<{ column_name: string }>(`
      SELECT column_name
      FROM information_schema.columns
      WHERE table_schema = 'catalog'
        AND table_name = 'device_model'
      ORDER BY ordinal_position
    `);

    expect(columns.rows.map(({ column_name }) => column_name)).toEqual([
      "id",
      "manufacturer",
      "model",
      "name",
      "adapter_kind",
      "capability_definitions",
      "public_notes",
      "created_at",
      "updated_at",
      // Public registry facts (migration 5) and who proposed a model (migration 8).
      "slug",
      "category",
      "connection_type",
      "connection_detail",
      "origin",
      "proposed_by_user_id",
      // Ways to connect and how a board recognizes the model (migration 16).
      "connections",
      // The short type the registry filters by (migration 65).
      "device_type",
    ]);

    const model = await pool.query<{
      manufacturer: string;
      model: string;
      capability_definitions: Array<{ name: string; kind: string }>;
    }>(`
      SELECT manufacturer, model, capability_definitions
      FROM catalog.device_model
      WHERE id = 'c71ebd3e-896e-4c07-8cd1-e975cfe9f63a'
    `);

    expect(model.rows).toEqual([{
      manufacturer: "iRobot",
      model: "Roomba 960",
      capability_definitions: [
        {
          name: "local.telemetry.robot-state", kind: "read", summary: "Battery, mission phase, errors, and bin.",
          // Pass on readings that changed (migration 96): a state its board sends only when something happens.
          trigger: { kind: "event", sent: "when-something-happens", summary: "Started, stuck, an error, bin full, or back on the dock." },
          verbs: [],
          // A Mate knows its Body (migration 75): it wakes its Mate on events, but it reports a state, so its latest
          // value is given.
          reports: "state",
        },
        { name: "local.telemetry.robot-path", kind: "read", summary: "The path of a run, as positions from the dock.", verbs: ["moves"] },
        {
          name: "local.action.bounded-start-stop", kind: "physical_action", summary: "Start, then stop after a short bounded time.",
          verbs: ["moves"],
          action: {
            label: "a {seconds}-second run, then back to the dock",
            does: "Starts cleaning, stops after the number of seconds, then goes back to the dock.",
            do: "bounded-run",
            settings: { seconds: { type: "number", label: "How long", unit: "seconds", min: 10, max: 120, step: 1, default: 45 } },
            returns: "path",
            within: 240,
            // Classify outcomes from post-action evidence (migration 71): its path reading is what answers it.
            answeredBy: "local.telemetry.robot-path",
          },
          // A Mate knows its Body (migration 75): what a Mate may use it for.
          purpose: "Run for a short, bounded time and see the path your Body took.",
          // A Mate learns its own Body (migration 80): what can go wrong when it runs.
          risk: "high",
        },
        {
          name: "local.action.find", kind: "physical_action", summary: "Play a sound so it can be found (only off the dock).",
          verbs: ["sounds"],
          action: { label: "playing its sound", does: "Plays its sound so it can be found (only off the dock).", do: "find", settings: {}, returns: "nothing" },
          purpose: "Make a sound so the people near your Body can find it.",
          risk: "low",
        },
        {
          name: "local.action.dock", kind: "physical_action", summary: "Stop and go back to the dock.",
          verbs: ["moves"],
          action: { label: "going back to the dock", does: "Stops and goes back to the dock.", do: "dock", settings: {}, returns: "nothing" },
          purpose: "Go back to the dock to charge, or to stop what your Body is doing and be safe.",
          risk: "high",
        },
      ],
    }]);
  });

  it("enforces provider subtype and Observation source-time invariants", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      const providerId = "bdf3ef37-5e80-4a52-9981-7724ce870ec7";
      await client.query(`
        INSERT INTO app.provider (
          id, organization_id, environment_id, kind, display_alias
        ) VALUES ($1, $2, $3, 'installed_device', 'Migration test device')
      `, [providerId, seedIds.organization, seedIds.environment]);

      await expect(client.query(`
        INSERT INTO app.external_source (
          provider_id, organization_id, environment_id, source_type
        ) VALUES ($1, $2, $3, 'test')
      `, [providerId, seedIds.organization, seedIds.environment])).rejects.toMatchObject({
        code: "23503",
      });

      await client.query("ROLLBACK");
      await client.query("BEGIN");
      await client.query(`
        INSERT INTO app.provider (
          id, organization_id, environment_id, kind, display_alias
        ) VALUES ($1, $2, $3, 'installed_device', 'Migration test device')
      `, [providerId, seedIds.organization, seedIds.environment]);

      await expect(client.query(`
        INSERT INTO app.observation (
          organization_id,
          environment_id,
          provider_id,
          provider_kind,
          source_identity,
          source_time_status,
          source_time,
          observation_type,
          fact,
          idempotency_key
        ) VALUES ($1, $2, $3, 'installed_device', 'test-source', 'available', NULL, 'test', '{}', 'test-key')
      `, [seedIds.organization, seedIds.environment, providerId])).rejects.toMatchObject({
        code: "23514",
      });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("creates a non-owner NOBYPASSRLS runtime role with read-only catalog access", async () => {
    const role = await pool.query<{
      rolcanlogin: boolean;
      rolsuper: boolean;
      rolcreatedb: boolean;
      rolcreaterole: boolean;
      rolbypassrls: boolean;
    }>(`
      SELECT rolcanlogin, rolsuper, rolcreatedb, rolcreaterole, rolbypassrls
      FROM pg_catalog.pg_roles
      WHERE rolname = 'dead_reckoning_runtime'
    `);

    expect(role.rows).toEqual([{
      rolcanlogin: true,
      rolsuper: false,
      rolcreatedb: false,
      rolcreaterole: false,
      rolbypassrls: false,
    }]);

    const privileges = await pool.query<{
      can_select_catalog: boolean;
      can_insert_catalog: boolean;
      can_update_catalog: boolean;
      can_insert_organization: boolean;
      can_update_organization: boolean;
      owns_app_table: boolean;
    }>(`
      SELECT
        has_table_privilege('dead_reckoning_runtime', 'catalog.device_model', 'SELECT')
          AS can_select_catalog,
        has_table_privilege('dead_reckoning_runtime', 'catalog.device_model', 'INSERT')
          AS can_insert_catalog,
        has_table_privilege('dead_reckoning_runtime', 'catalog.device_model', 'UPDATE')
          AS can_update_catalog,
        has_table_privilege('dead_reckoning_runtime', 'app.organization', 'INSERT')
          AS can_insert_organization,
        has_table_privilege('dead_reckoning_runtime', 'app.organization', 'UPDATE')
          AS can_update_organization,
        EXISTS (
          SELECT 1
          FROM pg_catalog.pg_class AS relation
          JOIN pg_catalog.pg_namespace AS namespace
            ON namespace.oid = relation.relnamespace
          JOIN pg_catalog.pg_roles AS owner ON owner.oid = relation.relowner
          WHERE namespace.nspname IN ('app', 'catalog')
            AND relation.relkind = 'r'
            AND owner.rolname = 'dead_reckoning_runtime'
        ) AS owns_app_table
    `);

    expect(privileges.rows).toEqual([{
      can_select_catalog: true,
      can_insert_catalog: false,
      can_update_catalog: false,
      can_insert_organization: false,
      can_update_organization: true,
      owns_app_table: false,
    }]);
  });

  it("enables and forces RLS on every application table", async () => {
    const tables = await pool.query<{
      table_name: string;
      row_security: boolean;
      force_row_security: boolean;
    }>(`
      SELECT
        relation.relname AS table_name,
        relation.relrowsecurity AS row_security,
        relation.relforcerowsecurity AS force_row_security
      FROM pg_catalog.pg_class AS relation
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = relation.relnamespace
      WHERE namespace.nspname = 'app'
        AND relation.relkind = 'r'
      ORDER BY relation.relname
    `);

    // 54 since Episodes tell the World's story (migration 96) added world_summary_version, after world_decision (87).
    expect(tables.rows).toHaveLength(54);
    for (const table of tables.rows) {
      expect(table, table.table_name).toMatchObject({
        row_security: true,
        force_row_security: true,
      });
    }

    const helperFunctions = await pool.query<{
      function_name: string;
      security_definer: boolean;
      configuration: string[] | null;
    }>(`
      SELECT
        procedure.proname AS function_name,
        procedure.prosecdef AS security_definer,
        procedure.proconfig AS configuration
      FROM pg_catalog.pg_proc AS procedure
      JOIN pg_catalog.pg_namespace AS namespace
        ON namespace.oid = procedure.pronamespace
      WHERE namespace.nspname = 'app'
        AND procedure.proname IN (
          'principal_has_organization_scope',
          'principal_has_environment_scope',
          'interactive_role_allows'
        )
      ORDER BY procedure.proname
    `);

    expect(helperFunctions.rows).toHaveLength(3);
    for (const helper of helperFunctions.rows) {
      expect(helper.security_definer, helper.function_name).toBe(true);
      expect(helper.configuration).toContain("search_path=pg_catalog, app");
    }
  });

  it("fails closed and applies distinct interactive, agent, and gateway scopes", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      const missingContext = await client.query("SELECT id FROM app.mate");
      expect(missingContext.rows).toEqual([]);
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await setRuntimeContext(client, {
        principalId: seedIds.user,
        principalType: "interactive_user",
        organizationId: seedIds.organization,
        environmentIds: [seedIds.environment],
        operation: "read",
      });
      const interactiveMates = await client.query("SELECT id FROM app.mate ORDER BY id");
      expect(interactiveMates.rows).toHaveLength(2);
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await setRuntimeContext(client, {
        principalId: seedIds.backgroundAgent,
        principalType: "background_agent",
        organizationId: seedIds.organization,
        environmentIds: [seedIds.environment],
        operation: "investigation_advance",
      });
      const agentMates = await client.query("SELECT id FROM app.mate ORDER BY id");
      expect(agentMates.rows).toHaveLength(2);
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await setRuntimeContext(client, {
        principalId: seedIds.environmentGateway,
        principalType: "environment_gateway",
        organizationId: seedIds.organization,
        environmentIds: [seedIds.environment],
        operation: "observation_ingest",
      });
      const gatewayMates = await client.query("SELECT id FROM app.mate");
      const gatewayEnvironment = await client.query("SELECT id FROM app.environment");
      expect(gatewayMates.rows).toEqual([]);
      expect(gatewayEnvironment.rows).toEqual([{ id: seedIds.environment }]);
      await client.query("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });

  it("allows same-scope gateway ingest and atomically rejects cross-scope references", async () => {
    const client = await pool.connect();
    const localProvider = "6bf317fa-1acd-4bef-8327-336f55178a40";
    const foreignOrganization = "ae604b73-b508-4db2-bec9-9555cd76f255";
    const foreignEnvironment = "2639724c-567b-4cd3-b3fc-93120272575e";
    const foreignProvider = "929fe67c-eb62-48ad-901a-733c752d95d5";

    try {
      await client.query("BEGIN");
      await client.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
        VALUES ($1, $2, $3, 'installed_device', 'Same-scope test provider')
      `, [localProvider, seedIds.organization, seedIds.environment]);
      await setRuntimeContext(client, {
        principalId: seedIds.environmentGateway,
        principalType: "environment_gateway",
        organizationId: seedIds.organization,
        environmentIds: [seedIds.environment],
        operation: "observation_ingest",
      });
      const inserted = await client.query<{ id: string }>(`
        INSERT INTO app.observation (
          organization_id,
          environment_id,
          provider_id,
          provider_kind,
          source_identity,
          source_time_status,
          observation_type,
          fact,
          idempotency_key
        ) VALUES ($1, $2, $3, 'installed_device', 'gateway-test', 'unavailable', 'test', '{}', 'same-scope')
        RETURNING id
      `, [seedIds.organization, seedIds.environment, localProvider]);
      expect(inserted.rows).toHaveLength(1);
      await client.query("ROLLBACK");

      await client.query("BEGIN");
      await client.query(
        "INSERT INTO app.organization (id, name) VALUES ($1, 'Foreign test organization')",
        [foreignOrganization],
      );
      await client.query(`
        INSERT INTO app.environment (id, organization_id, name)
        VALUES ($1, $2, 'Foreign test environment')
      `, [foreignEnvironment, foreignOrganization]);
      await client.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
        VALUES ($1, $2, $3, 'installed_device', 'Foreign test provider')
      `, [foreignProvider, foreignOrganization, foreignEnvironment]);
      await setRuntimeContext(client, {
        principalId: seedIds.environmentGateway,
        principalType: "environment_gateway",
        organizationId: seedIds.organization,
        environmentIds: [seedIds.environment],
        operation: "observation_ingest",
      });

      await expect(client.query(`
        INSERT INTO app.observation (
          organization_id,
          environment_id,
          provider_id,
          provider_kind,
          source_identity,
          source_time_status,
          observation_type,
          fact,
          idempotency_key
        ) VALUES ($1, $2, $3, 'installed_device', 'gateway-test', 'unavailable', 'test', '{}', 'cross-scope')
      `, [seedIds.organization, seedIds.environment, foreignProvider])).rejects.toMatchObject({
        code: "23503",
      });
      await client.query("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  });
});
