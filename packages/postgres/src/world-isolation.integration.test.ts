import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import {
  FIXTURE_ORGANIZATION_IDS,
  PRINCIPAL_KINDS,
  TABLE_MANIFEST,
  WORLD_KEYS,
  classOfColumns,
  diffTables,
  fillTemplate,
  fixtureId,
  keyPredicate,
  organizationOf,
  ownSeedWorld,
  seededWorlds,
  type PrincipalKind,
  type TableEntry,
  type WorldKey,
} from "./world-isolation-manifest.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
// Skipped, like every database test, when no throwaway migrated database is supplied.
const describePostgres = databaseUrl ? describe : describe.skip;

const fixtureUserIds = WORLD_KEYS.flatMap((world) =>
  (["administrator", "operator", "observer"] as const).map((role) => fixtureId(role, world)),
);

// ── Runtime context, set the same way PgTenantTransactionRunner sets it ──────

type RuntimeContext = Readonly<{
  principalId: string;
  principalType: "interactive_user" | "background_agent" | "environment_gateway" | "agent_client";
  organizationId: string;
  environmentIds: readonly string[];
  organizationRole: "" | "administrator" | "operator" | "observer";
  operation: string;
  deviceId?: string;
}>;

function contextFor(kind: PrincipalKind, world: WorldKey, operation: string): RuntimeContext {
  const organizationId = fixtureId("organization", organizationOf(world));
  const environmentIds = [fixtureId("environment", world)];
  const base = { organizationId, environmentIds, operation };
  switch (kind) {
    case "administrator":
    case "operator":
    case "observer":
      return {
        ...base,
        principalId: fixtureId(kind, world),
        principalType: "interactive_user",
        organizationRole: kind,
      };
    case "background_agent":
      return { ...base, principalId: fixtureId("background_agent", world), principalType: "background_agent", organizationRole: "" };
    case "world_gateway":
      return { ...base, principalId: fixtureId("world_gateway", world), principalType: "environment_gateway", organizationRole: "" };
    case "home_gateway":
      return { ...base, principalId: fixtureId("home_gateway", world), principalType: "environment_gateway", organizationRole: "" };
    case "home_gateway_device":
      return {
        ...base,
        principalId: fixtureId("home_gateway", world),
        principalType: "environment_gateway",
        organizationRole: "",
        deviceId: fixtureId("gateway_device", world),
      };
    case "agent_client":
      return { ...base, principalId: fixtureId("agent_connection", world), principalType: "agent_client", organizationRole: "" };
  }
}

async function establishRuntimeContext(client: PoolClient, context: RuntimeContext): Promise<void> {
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
      context.organizationRole,
      context.operation,
    ],
  );
  if (context.deviceId !== undefined) {
    await client.query("SELECT set_config('app.device_id', $1, true)", [context.deviceId]);
  }
  await client.query("SELECT app.validate_runtime_context()");
}

/** Runs `callback` as a runtime principal in one transaction that is always rolled back. */
async function asRuntime<T>(
  pool: Pool,
  context: RuntimeContext,
  callback: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await establishRuntimeContext(client, context);
    return await callback(client);
  } finally {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
  }
}

/** Runs one statement inside a savepoint, so a refusal does not end the transaction. */
async function attempt(
  client: PoolClient,
  text: string,
  values: readonly unknown[] = [],
): Promise<{ ok: true; rowCount: number } | { ok: false; code: string; message: string }> {
  await client.query("SAVEPOINT probe");
  try {
    const result = await client.query(text, values as unknown[]);
    await client.query("RELEASE SAVEPOINT probe");
    return { ok: true, rowCount: result.rowCount ?? 0 };
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT probe");
    const { code, message } = error as { code?: string; message?: string };
    return { ok: false, code: code ?? "unknown", message: message ?? String(error) };
  }
}

// ── Fixture ──────────────────────────────────────────────────────────────────

async function removeFixture(pool: Pool): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const entry of [...TABLE_MANIFEST].reverse()) {
      if (entry.table === "organization") {
        await client.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [FIXTURE_ORGANIZATION_IDS]);
      } else if (entry.table === "app_user") {
        await client.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [fixtureUserIds]);
      } else {
        await client.query(`DELETE FROM app.${entry.table} WHERE organization_id = ANY($1::uuid[])`, [
          FIXTURE_ORGANIZATION_IDS,
        ]);
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    for (const entry of TABLE_MANIFEST) {
      if (entry.seed === "") continue;
      for (const world of seededWorlds(entry)) {
        try {
          await client.query(fillTemplate(entry.seed, world));
        } catch (error) {
          throw new Error(`seeding app.${entry.table} in World ${world} failed: ${(error as Error).message}`);
        }
      }
    }
    await client.query("COMMIT");
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

// ── Tests that need no database ──────────────────────────────────────────────

describe("World isolation table manifest", () => {
  it("names a table that exists but is missing from the manifest", () => {
    expect(diffTables(["mate", "provider", "new_table"], ["mate", "provider"])).toEqual({
      missingFromManifest: ["new_table"],
      missingFromDatabase: [],
    });
  });

  it("names a manifest table that does not exist", () => {
    expect(diffTables(["mate"], ["mate", "dropped_table"])).toEqual({
      missingFromManifest: [],
      missingFromDatabase: ["dropped_table"],
    });
  });

  it("classifies a table by its ownership columns", () => {
    expect(classOfColumns(["id", "organization_id", "environment_id"])).toBe("world");
    expect(classOfColumns(["id", "organization_id"])).toBe("organization");
    expect(classOfColumns(["id", "name"])).toBe("account");
  });

  it("lists each table once, with a reader and writer or a reason for having none", () => {
    const names = TABLE_MANIFEST.map((entry) => entry.table);
    expect(new Set(names).size).toBe(names.length);
    for (const entry of TABLE_MANIFEST) {
      if (entry.noRuntimeAccess !== undefined) {
        expect(entry.reader, entry.table).toBeNull();
        expect(entry.writer, entry.table).toBeNull();
      } else {
        expect(entry.reader, entry.table).not.toBeNull();
        if (entry.writer === null) expect(entry.ownershipNote, entry.table).toBeTruthy();
      }
    }
  });

  it("gives fixture ids a prefix no other test file uses", () => {
    expect(fixtureId("mate", "A1")).toMatch(/^d0000000-0000-4000-8000-[0-9a-f]{12}$/u);
    expect(fixtureId("mate", "A1")).not.toBe(fixtureId("mate", "A2"));
  });
});

// ── Database tests ───────────────────────────────────────────────────────────

describePostgres("World isolation: every table is covered", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });

  beforeAll(async () => {
    await createFixture(pool);
  });

  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  it("covers exactly the base tables in the app schema", async () => {
    const catalog = await pool.query<{ relname: string }>(`
      SELECT c.relname
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relkind = 'r'
    `);
    const diff = diffTables(
      catalog.rows.map((row) => row.relname),
      TABLE_MANIFEST.map((entry) => entry.table),
    );
    expect(diff, "add each missing table to world-isolation-manifest.ts").toEqual({
      missingFromManifest: [],
      missingFromDatabase: [],
    });
  });

  it("classes each table by its organization_id and environment_id columns", async () => {
    const columns = await pool.query<{ table_name: string; columns: string[] }>(`
      SELECT table_name, array_agg(column_name::text) AS columns
      FROM information_schema.columns
      WHERE table_schema = 'app'
      GROUP BY table_name
    `);
    const byTable = new Map(columns.rows.map((row) => [row.table_name, row.columns]));
    const mismatches = TABLE_MANIFEST.filter(
      (entry) => classOfColumns(byTable.get(entry.table) ?? []) !== entry.class,
    ).map((entry) => `${entry.table}: manifest ${entry.class}, columns ${classOfColumns(byTable.get(entry.table) ?? [])}`);
    expect(mismatches).toEqual([]);
  });

  it("has row-level security enabled and forced on every table", async () => {
    const tables = await pool.query<{ relname: string; enabled: boolean; forced: boolean }>(`
      SELECT c.relname, c.relrowsecurity AS enabled, c.relforcerowsecurity AS forced
      FROM pg_catalog.pg_class AS c
      JOIN pg_catalog.pg_namespace AS n ON n.oid = c.relnamespace
      WHERE n.nspname = 'app' AND c.relkind = 'r'
    `);
    expect(tables.rows.filter((row) => !row.enabled || !row.forced).map((row) => row.relname)).toEqual([]);
  });

  it("seeds one key row in every table for each World (or Organization)", async () => {
    const missing: string[] = [];
    for (const entry of TABLE_MANIFEST) {
      for (const world of seededWorlds(entry)) {
        const found = await pool.query(`SELECT 1 FROM app.${entry.table} WHERE ${keyPredicate(entry, world)}`);
        if (found.rowCount !== 1) missing.push(`${entry.table} in ${world}`);
      }
    }
    expect(missing).toEqual([]);
  });

  describe.each(TABLE_MANIFEST.filter((entry) => entry.noRuntimeAccess === undefined))(
    "positive control: app.$table",
    (entry: TableEntry) => {
      it.each(WORLD_KEYS)("its reader sees its own row and its writer changes it, in World %s", async (world) => {
        const own = keyPredicate(entry, ownSeedWorld(entry, world));
        const reader = entry.reader!;
        const seen = await asRuntime(pool, contextFor(reader.kind, world, reader.operation), (client) =>
          client.query(`SELECT 1 FROM app.${entry.table} WHERE ${own}`),
        );
        expect(seen.rowCount, `${reader.kind} under ${reader.operation} reads its own app.${entry.table} row`).toBe(1);

        const writer = entry.writer;
        if (writer === null) return;
        const changed = await asRuntime(pool, contextFor(writer.kind, world, writer.operation), (client) =>
          writer.statement === "update"
            ? client.query(`UPDATE app.${entry.table} SET ${fillTemplate(writer.set, world)} WHERE ${own}`)
            : client.query(`DELETE FROM app.${entry.table} WHERE ${own}`),
        );
        expect(changed.rowCount, `${writer.kind} under ${writer.operation} changes its own app.${entry.table} row`).toBe(1);
      });
    },
  );

  describe.each(TABLE_MANIFEST.filter((entry) => entry.noRuntimeAccess !== undefined))(
    "no runtime access: app.$table",
    (entry: TableEntry) => {
      it.each(PRINCIPAL_KINDS)("refuses every statement from %s with a permission error", async (kind) => {
        const own = keyPredicate(entry, "A1");
        const results = await asRuntime(pool, contextFor(kind, "A1", "tenant_admin"), async (client) => {
          return {
            select: await attempt(client, `SELECT 1 FROM app.${entry.table} WHERE ${own}`),
            insert: await attempt(
              client,
              `INSERT INTO app.${entry.table} SELECT * FROM jsonb_populate_record(NULL::app.${entry.table}, '{}'::jsonb)`,
            ),
            update: await attempt(client, `UPDATE app.${entry.table} SET organization_id = organization_id WHERE ${own}`),
            delete: await attempt(client, `DELETE FROM app.${entry.table} WHERE ${own}`),
          };
        });
        for (const [statement, result] of Object.entries(results)) {
          expect(result, `${statement} on app.${entry.table}`).toMatchObject({ ok: false, code: "42501" });
        }
      });
    },
  );
});
