import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import {
  FIXTURE_ORGANIZATION_IDS,
  PRINCIPAL_KINDS,
  TABLE_MANIFEST,
  UNSCOPED_REFERENCES,
  WORLD_KEYS,
  classOfColumns,
  diffTables,
  fillTemplate,
  fixtureId,
  keyPredicate,
  organizationOf,
  ownSeedWorld,
  seededWorlds,
  type PeopleStatement,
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

// ── Reads and writes across Worlds ───────────────────────────────────────────

type Cell = Readonly<{ kind: PrincipalKind; world: WorldKey; operation: string }>;
type Finding = string;

const organizationSeed = (world: WorldKey): WorldKey => (organizationOf(world) === "A" ? "A1" : "B1");

/**
 * The seeded Worlds whose rows are foreign to a caller in `world`. An Agent
 * Client is scoped to one World, so for it every other World is foreign even
 * in an Organization-owned table.
 */
const PEOPLE: readonly PrincipalKind[] = ["administrator", "operator", "observer"];

function foreignWorlds(
  entry: TableEntry,
  world: WorldKey,
  kind: PrincipalKind,
  statement: PeopleStatement = "select",
): readonly WorldKey[] {
  if (entry.perOrganization) return [organizationSeed(world === "B1" ? "A1" : "B1")];
  const organizationScoped =
    entry.ownership === "organization" ||
    (PEOPLE.includes(kind) && entry.organizationScopeForPeople?.statements.includes(statement) === true);
  if (organizationScoped && kind !== "agent_client") {
    return WORLD_KEYS.filter((other) => organizationOf(other) !== organizationOf(world));
  }
  return WORLD_KEYS.filter((other) => other !== world);
}

/** The column whose fixture id says which World (or Organization) a row belongs to. */
function ownerColumn(entry: TableEntry): string {
  if (entry.table === "organization" || entry.table === "app_user" || entry.table === "environment") return "id";
  if (entry.table === "agent_credential" || entry.table === "agent_connection_permission") return "connection_id";
  if (entry.ownership === "organization") return "organization_id";
  return "environment_id";
}

/** Maps every fixture id that names an owner to the World it was seeded for. */
function ownerIndex(): ReadonlyMap<string, WorldKey> {
  const index = new Map<string, WorldKey>();
  for (const world of WORLD_KEYS) {
    index.set(fixtureId("environment", world), world);
    index.set(fixtureId("agent_connection", world), world);
    for (const role of ["administrator", "operator", "observer"] as const) index.set(fixtureId(role, world), world);
  }
  index.set(fixtureId("organization", "A"), "A1");
  index.set(fixtureId("organization", "B"), "B1");
  return index;
}

/** Every operation any app policy names, read from pg_policies so a new one is probed with no edit. */
async function policyOperations(pool: Pool): Promise<readonly string[]> {
  const policies = await pool.query<{ text: string }>(`
    SELECT coalesce(qual, '') || ' ' || coalesce(with_check, '') AS text
    FROM pg_catalog.pg_policies WHERE schemaname = 'app'
  `);
  const operations = new Set<string>();
  for (const { text } of policies.rows) {
    for (const call of text.matchAll(/operation_is\(VARIADIC ARRAY\[([^\]]*)\]\)/gu)) {
      for (const name of (call[1] ?? "").matchAll(/'([a-z_]+)'::text/gu)) operations.add(name[1]!);
    }
    for (const compare of text.matchAll(/current_operation\(\) = '([a-z_]+)'::text/gu)) operations.add(compare[1]!);
  }
  return [...operations].sort();
}

/** One owner-side fingerprint of every fixture row, to prove a cell changed nothing. */
function fingerprintSql(client: PoolClient): string {
  const organizations = FIXTURE_ORGANIZATION_IDS.map((id) => client.escapeLiteral(id)).join(", ");
  const users = fixtureUserIds.map((id) => client.escapeLiteral(id)).join(", ");
  return TABLE_MANIFEST.map((entry) => {
    const filter =
      entry.table === "organization"
        ? `id IN (${organizations})`
        : entry.table === "app_user"
          ? `id IN (${users})`
          : `organization_id IN (${organizations})`;
    return `SELECT '${entry.table}' AS table_name, count(*) AS row_count,
      md5(coalesce(string_agg(t::text, '|' ORDER BY t::text), '')) AS digest
      FROM app.${entry.table} AS t WHERE ${filter}`;
  }).join(" UNION ALL ");
}

async function fingerprint(client: PoolClient): Promise<Readonly<Record<string, string>>> {
  const result = await client.query<{ table_name: string; row_count: string; digest: string }>(fingerprintSql(client));
  return Object.fromEntries(result.rows.map((row) => [row.table_name, `${row.row_count}:${row.digest}`]));
}

/** Runs several statements in one round trip inside a savepoint. */
async function attemptInline(
  client: PoolClient,
  statement: string,
): Promise<{ ok: true; rowCount: number } | { ok: false; code: string; message: string }> {
  try {
    const results = await client.query(`SAVEPOINT probe; ${statement}; RELEASE SAVEPOINT probe`);
    const list = Array.isArray(results) ? results : [results];
    return { ok: true, rowCount: list[1]?.rowCount ?? 0 };
  } catch (error) {
    await client.query("ROLLBACK TO SAVEPOINT probe");
    const { code, message } = error as { code?: string; message?: string };
    return { ok: false, code: code ?? "unknown", message: message ?? String(error) };
  }
}

/** Opens a runtime transaction for one cell; returns null when the context itself is refused. */
async function openCell(pool: Pool, cell: Cell): Promise<PoolClient | null> {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await establishRuntimeContext(client, contextFor(cell.kind, cell.world, cell.operation));
    return client;
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    client.release();
    if ((error as { code?: string }).code === "42501") return null;
    throw error;
  }
}

async function closeCell(client: PoolClient): Promise<void> {
  await client.query("ROLLBACK").catch(() => undefined);
  client.release();
}

async function inParallel<T>(items: readonly T[], width: number, run: (item: T) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(
    Array.from({ length: width }, async () => {
      while (next < items.length) await run(items[next++]!);
    }),
  );
}

const describeCell = (cell: Cell) => `${cell.kind} in ${cell.world} under ${cell.operation}`;

describePostgres("World isolation: reads and writes across Worlds", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const owners = ownerIndex();
  let operations: readonly string[] = [];
  let baseline: Readonly<Record<string, string>> = {};
  /** Each seeded key row as JSON, read by the owner, keyed `table:world`. */
  const seededRows = new Map<string, Record<string, unknown>>();
  const refusedContexts: string[] = [];
  const startedAt = Date.now();

  beforeAll(async () => {
    await createFixture(pool);
    operations = await policyOperations(pool);
    const client = await pool.connect();
    try {
      baseline = await fingerprint(client);
      for (const entry of TABLE_MANIFEST) {
        for (const world of seededWorlds(entry)) {
          const row = await client.query<{ row: Record<string, unknown> }>(
            `SELECT to_jsonb(t) AS row FROM app.${entry.table} AS t WHERE ${keyPredicate(entry, world)}`,
          );
          seededRows.set(`${entry.table}:${world}`, row.rows[0]!.row);
        }
      }
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
    console.info(
      `World isolation matrix: ${operations.length} operations, ${refusedContexts.length} contexts refused outright, ${((Date.now() - startedAt) / 1000).toFixed(1)} s`,
    );
  });

  const cellsFor = (kind: PrincipalKind, world: WorldKey): readonly Cell[] =>
    operations.map((operation) => ({ kind, world, operation }));

  it("reads every operation named in a policy", () => {
    expect(operations).toEqual(expect.arrayContaining(["tenant_admin", "character_write", "agent_connection_manage", "action_claim"]));
  });

  const matrix = PRINCIPAL_KINDS.flatMap((kind) => WORLD_KEYS.map((world) => [kind, world] as const));

  it.each(matrix)("%s in %s reads no other World's rows, for every table and operation", async (kind, world) => {
    const findings: Finding[] = [];
    await inParallel(cellsFor(kind, world), 6, async (cell) => {
      const client = await openCell(pool, cell);
      if (client === null) {
        refusedContexts.push(describeCell(cell));
        return;
      }
      try {
        for (const entry of TABLE_MANIFEST) {
          if (entry.noRuntimeAccess !== undefined) continue;
          const column = ownerColumn(entry);
          const all = await attemptInline(client, `SELECT ${column} AS owner FROM app.${entry.table}`);
          if (all.ok) {
            const rows = await client.query<{ owner: string }>(`SELECT ${column} AS owner FROM app.${entry.table}`);
            const foreign = new Set(foreignWorlds(entry, cell.world, cell.kind));
            for (const { owner } of rows.rows) {
              const ownerWorld = owners.get(owner);
              if (ownerWorld === undefined || foreign.has(ownerWorld)) {
                findings.push(`${describeCell(cell)}: SELECT on app.${entry.table} returned a row of ${ownerWorld ?? `unknown owner ${owner}`}`);
              }
            }
          }
          for (const other of foreignWorlds(entry, cell.world, cell.kind)) {
            if (!seededWorlds(entry).includes(other)) continue;
            const byId = await attemptInline(client, `SELECT 1 FROM app.${entry.table} WHERE ${keyPredicate(entry, other)}`);
            if (byId.ok && byId.rowCount > 0) {
              findings.push(`${describeCell(cell)}: SELECT app.${entry.table} by id of World ${other} returned a row`);
            }
          }
        }
      } finally {
        await closeCell(client);
      }
    });
    expect(findings).toEqual([]);
  });

  it.each(matrix)("%s in %s cannot insert, update or delete another World's rows", async (kind, world) => {
    const findings: Finding[] = [];
    await inParallel(cellsFor(kind, world), 6, async (cell) => {
      const client = await openCell(pool, cell);
      if (client === null) return;
      try {
        for (const entry of TABLE_MANIFEST) {
          const foreignTo = (statement: PeopleStatement) => foreignWorlds(entry, cell.world, cell.kind, statement);
          for (const other of WORLD_KEYS.filter((key) => key !== cell.world)) {
            if (!seededWorlds(entry).includes(other)) continue;
            const where = keyPredicate(entry, other);
            const row = { ...seededRows.get(`${entry.table}:${other}`)! };
            if (Object.keys(entry.key).join() === "id" && typeof row.id === "string") {
              row.id = fixtureId(`inserted-${entry.table}`, other);
            }
            if (foreignTo("insert").includes(other)) {
              const insert = await attemptInline(
                client,
                `INSERT INTO app.${entry.table} OVERRIDING SYSTEM VALUE
                 SELECT * FROM jsonb_populate_record(NULL::app.${entry.table}, ${client.escapeLiteral(JSON.stringify(row))}::jsonb)`,
              );
              // 42501: refused by a policy or grant. 23503: refused by a same-World reference check,
              // which runs before the policy and as the caller, so it cannot see the foreign target.
              if (insert.ok || !["42501", "23503"].includes(insert.code)) {
                findings.push(
                  `${describeCell(cell)}: INSERT into app.${entry.table} naming World ${other} ${insert.ok ? "succeeded" : `failed with ${insert.code} (${insert.message}), not a refusal`}`,
                );
              }
            }
            const set =
              entry.writer?.statement === "update"
                ? fillTemplate(entry.writer.set, other)
                : `${Object.keys(entry.key)[0]} = ${Object.keys(entry.key)[0]}`;
            if (foreignTo("update").includes(other)) {
              const update = await attemptInline(client, `UPDATE app.${entry.table} SET ${set} WHERE ${where}`);
              if (update.ok && update.rowCount > 0) {
                findings.push(`${describeCell(cell)}: UPDATE app.${entry.table} of World ${other} changed ${update.rowCount} row(s)`);
              }
            }
            if (foreignTo("delete").includes(other)) {
              const remove = await attemptInline(client, `DELETE FROM app.${entry.table} WHERE ${where}`);
              if (remove.ok && remove.rowCount > 0) {
                findings.push(`${describeCell(cell)}: DELETE from app.${entry.table} of World ${other} removed ${remove.rowCount} row(s)`);
              }
            }
          }
        }
        // Owner-side re-read inside the same transaction, before it is rolled back.
        await client.query("RESET ROLE");
        const after = await fingerprint(client);
        for (const [table, value] of Object.entries(baseline)) {
          if (after[table] !== value) findings.push(`${describeCell(cell)}: app.${table} changed (owner re-read)`);
        }
      } finally {
        await closeCell(client);
      }
    });
    expect(findings).toEqual([]);
  });

  it("rolls back a valid write when a refused foreign write follows it in the same transaction", async () => {
    const valid = fixtureId("rollback-valid-provider", "A1");
    const refused = fixtureId("rollback-refused-provider", "A2");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishRuntimeContext(client, contextFor("administrator", "A1", "tenant_admin"));
      await client.query(
        `INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
         VALUES ($1, $2, $3, 'installed_device', 'Rollback valid')`,
        [valid, fixtureId("organization", "A"), fixtureId("environment", "A1")],
      );
      await expect(
        client.query(
          `INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
           VALUES ($1, $2, $3, 'installed_device', 'Rollback refused')`,
          [refused, fixtureId("organization", "A"), fixtureId("environment", "A2")],
        ),
      ).rejects.toMatchObject({ code: "42501" });
      const commit = await client.query("COMMIT");
      expect(commit.command).toBe("ROLLBACK");
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    const left = await pool.query("SELECT id FROM app.provider WHERE id = ANY($1::uuid[])", [[valid, refused]]);
    expect(left.rows).toEqual([]);
  });
});

// ── References stay inside their World (migration 064) ──────────────────────

describePostgres("World isolation: references stay inside their World", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const id = fixtureId;
  const org = (world: WorldKey) => id("organization", organizationOf(world));
  const env = (world: WorldKey) => id("environment", world);

  beforeAll(async () => {
    await createFixture(pool);
  });

  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  /** Each reference the planning probes found, written by the principal that wrote it then. */
  const crossWorldReferences: ReadonlyArray<{
    name: string;
    kind: PrincipalKind;
    operation: string;
    table: string;
    newId: string | null;
    sql: string;
    values: readonly unknown[];
  }> = [
    {
      name: "agent_credential naming Organization B's connection",
      kind: "administrator",
      operation: "agent_connection_manage",
      table: "agent_credential",
      newId: id("cross-credential", "A1"),
      // A later, already invalidated generation, so no unique key refuses it before the reference does.
      sql: `INSERT INTO app.agent_credential (id, connection_id, organization_id, generation, lookup_id, keyed_digest,
              expires_at, invalidated_at)
            VALUES ($1, $2, $3, 2, 'world-isolation-cross', '\\x00', now() + interval '1 day', now())`,
      values: [id("cross-credential", "A1"), id("agent_connection", "B1"), org("A1")],
    },
    {
      name: "agent_connection_permission naming Organization B's connection",
      kind: "administrator",
      operation: "agent_connection_manage",
      table: "agent_connection_permission",
      newId: null,
      sql: `INSERT INTO app.agent_connection_permission (organization_id, connection_id, permission)
            VALUES ($1, $2, 'see_pictures')`,
      values: [org("A1"), id("agent_connection", "B1")],
    },
    {
      name: "agent_security_event naming Organization B's connection and World",
      kind: "administrator",
      operation: "agent_connection_manage",
      table: "agent_security_event",
      newId: id("cross-event", "A1"),
      sql: `INSERT INTO app.agent_security_event (id, connection_id, organization_id, environment_id, sequence, event_kind,
              actor_kind, outcome_category, idempotency_key)
            VALUES ($1, $2, $3, $4, 99, 'connection_revoked', 'interactive_user', 'revoked', 'world-isolation-cross')`,
      values: [id("cross-event", "A1"), id("agent_connection", "B1"), org("A1"), env("B1")],
    },
    ...(["continues_action_id", "result_observation_id", "look_again_observation_id", "mate_id"] as const).map((column) => {
      const target =
        column === "continues_action_id"
          ? id("action", "B1")
          : column === "mate_id"
            ? id("mate", "A2")
            : id("observation", "B1");
      return {
        name: `action_record.${column} naming World ${column === "mate_id" ? "A2" : "B1"}'s row`,
        kind: "background_agent" as const,
        operation: "investigation_advance",
        table: "action_record",
        newId: id(`cross-action-${column}`, "A1"),
        sql: `INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, purpose, parameters,
                stopping_condition, intended_result, requested_by, finished_at, ${column})
              VALUES ($1, $2, $3, $4, $5, 'Cross-World probe', '{}', '{}', '{}', 'mate', now(), $6)`,
        values: [id(`cross-action-${column}`, "A1"), org("A1"), env("A1"), id("board_device", "A1"), id("board_capability", "A1"), target],
      };
    }),
    {
      name: "permission.mate_id naming World A2's Mate",
      kind: "administrator",
      operation: "tenant_admin",
      table: "permission",
      newId: id("cross-permission", "A1"),
      sql: `INSERT INTO app.permission (id, organization_id, environment_id, mate_id, provider_id, capability_id, operation)
            VALUES ($1, $2, $3, $4, $5, $6, 'read')`,
      values: [id("cross-permission", "A1"), org("A1"), env("A1"), id("mate", "A2"), id("board_device", "A1"), id("board_capability", "A1")],
    },
  ];

  it.each(crossWorldReferences)("refuses $name, with nothing written", async (probe) => {
    const outcome = await asRuntime(pool, contextFor(probe.kind, "A1", probe.operation), (client) =>
      attempt(client, probe.sql, probe.values),
    );
    expect(outcome).toMatchObject({ ok: false, code: "23503" });
    if (probe.newId !== null) {
      const written = await pool.query(`SELECT 1 FROM app.${probe.table} WHERE id = $1`, [probe.newId]);
      expect(written.rowCount).toBe(0);
    } else {
      const written = await pool.query(
        "SELECT 1 FROM app.agent_connection_permission WHERE organization_id = $1 AND connection_id = $2",
        [org("A1"), id("agent_connection", "B1")],
      );
      expect(written.rowCount).toBe(0);
    }
  });

  /** Runs `callback` as the database owner in a transaction that is always rolled back. */
  async function asOwner<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      return await callback(client);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }

  const insertAction = `INSERT INTO app.action_record (id, organization_id, environment_id, provider_id, capability_id, purpose,
      parameters, stopping_condition, intended_result, requested_by, finished_at, movement_loop_id)
    VALUES ($1, $2, $3, $4, $5, 'Loop probe', '{}', '{}', '{}', 'mate', now(), $6)`;
  const actionValues = (loop: string) => [
    id("loop-probe-action", "A1"), org("A1"), env("A1"), id("board_device", "A1"), id("board_capability", "A1"), loop,
  ];

  it("refuses an action in another World's movement loop, and allows one in its own", async () => {
    await asRuntime(pool, contextFor("background_agent", "A1", "investigation_advance"), async (client) => {
      expect(await attempt(client, insertAction, actionValues(id("movement_loop", "A2")))).toMatchObject({ ok: false, code: "23503" });
      expect(await attempt(client, insertAction, actionValues(id("movement_loop", "A1")))).toEqual({ ok: true, rowCount: 1 });
      expect(
        await attempt(client, "UPDATE app.action_record SET movement_loop_id = $1 WHERE id = $2", [
          id("movement_loop", "B1"),
          id("action", "A1"),
        ]),
      ).toMatchObject({ ok: false, code: "23503" });
    });
    // The check holds for definer functions too, which write as the owner.
    await asOwner(async (client) => {
      expect(await attempt(client, insertAction, actionValues(id("movement_loop", "B1")))).toMatchObject({ ok: false, code: "23503" });
    });
  });

  const insertLoop = `INSERT INTO app.movement_loop (id, organization_id, environment_id, provider_id, mate_id, budget, approval,
      investigation_id, ended_at, end_reason)
    VALUES ($1, $2, $3, $4, $5, 5, 'live_world', $6, now(), 'stopped')`;
  const loopValues = (investigation: string) => [
    id("loop-probe", "A1"), org("A1"), env("A1"), id("board_device", "A1"), id("mate", "A1"), investigation,
  ];

  it("refuses a movement loop following another World's Investigation, and allows its own", async () => {
    await asOwner(async (client) => {
      expect(await attempt(client, insertLoop, loopValues(id("investigation", "A2")))).toMatchObject({ ok: false, code: "23503" });
      expect(await attempt(client, insertLoop, loopValues(id("investigation", "B1")))).toMatchObject({ ok: false, code: "23503" });
      expect(await attempt(client, insertLoop, loopValues(id("investigation", "A1")))).toEqual({ ok: true, rowCount: 1 });
    });
  });

  it("still sets the reference to null when a movement loop or Investigation is deleted", async () => {
    await asOwner(async (client) => {
      await client.query("DELETE FROM app.movement_loop WHERE id = $1", [id("movement_loop", "A1")]);
      const action = await client.query("SELECT movement_loop_id FROM app.action_record WHERE id = $1", [id("action", "A1")]);
      expect(action.rows).toEqual([{ movement_loop_id: null }]);

      await client.query(
        `INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
           source_time_status, observation_type, fact, idempotency_key)
         VALUES ($1, $2, $3, $4, 'installed_device', 'world-isolation', 'unavailable', 'world-isolation', '{}', 'loop-probe')`,
        [id("loop-probe-observation", "A1"), org("A1"), env("A1"), id("board_device", "A1")],
      );
      await client.query(
        `INSERT INTO app.investigation (id, organization_id, environment_id, question, initiating_observation_id, case_history)
         VALUES ($1, $2, $3, 'Probe', $4, '{}')`,
        [id("loop-probe-investigation", "A1"), org("A1"), env("A1"), id("loop-probe-observation", "A1")],
      );
      await client.query(insertLoop, loopValues(id("loop-probe-investigation", "A1")));
      await client.query("DELETE FROM app.investigation WHERE id = $1", [id("loop-probe-investigation", "A1")]);
      const loop = await client.query("SELECT investigation_id FROM app.movement_loop WHERE id = $1", [id("loop-probe", "A1")]);
      expect(loop.rows).toEqual([{ investigation_id: null }]);
    });
  });
});

// ── Ownership changes and references ────────────────────────────────────────

type ForeignKey = Readonly<{
  name: string;
  table: string;
  columns: readonly string[];
  targetTable: string;
  targetColumns: readonly string[];
}>;

describePostgres("World isolation: ownership cannot move and references cannot cross", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 2 });
  const manifest = new Map(TABLE_MANIFEST.map((entry) => [entry.table, entry]));
  const seededRows = new Map<string, Record<string, unknown>>();
  let foreignKeys: readonly ForeignKey[] = [];
  let updatable = new Set<string>();

  beforeAll(async () => {
    await createFixture(pool);
    for (const entry of TABLE_MANIFEST) {
      for (const world of seededWorlds(entry)) {
        const row = await pool.query<{ row: Record<string, unknown> }>(
          `SELECT to_jsonb(t) AS row FROM app.${entry.table} AS t WHERE ${keyPredicate(entry, world)}`,
        );
        seededRows.set(`${entry.table}:${world}`, row.rows[0]!.row);
      }
    }
    const keys = await pool.query<ForeignKey & { columns: string[]; target_columns: string[]; target_table: string }>(`
      SELECT c.conname AS name, src.relname AS table, dst.relname AS target_table,
        ARRAY(SELECT a.attname::text FROM unnest(c.conkey) WITH ORDINALITY AS k(attnum, n)
              JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.conrelid AND a.attnum = k.attnum ORDER BY k.n) AS columns,
        ARRAY(SELECT a.attname::text FROM unnest(c.confkey) WITH ORDINALITY AS k(attnum, n)
              JOIN pg_catalog.pg_attribute AS a ON a.attrelid = c.confrelid AND a.attnum = k.attnum ORDER BY k.n) AS target_columns
      FROM pg_catalog.pg_constraint AS c
      JOIN pg_catalog.pg_class AS src ON src.oid = c.conrelid
      JOIN pg_catalog.pg_class AS dst ON dst.oid = c.confrelid
      WHERE c.contype = 'f' AND src.relnamespace = 'app'::regnamespace AND dst.relnamespace = 'app'::regnamespace
    `);
    foreignKeys = keys.rows.map((row) => ({
      name: row.name,
      table: row.table,
      columns: row.columns,
      targetTable: row.target_table,
      targetColumns: row.target_columns,
    }));
    const grants = await pool.query<{ relname: string }>(`
      SELECT c.relname FROM pg_catalog.pg_class AS c
      WHERE c.relnamespace = 'app'::regnamespace AND c.relkind = 'r'
        AND has_any_column_privilege('dead_reckoning_runtime', c.oid, 'UPDATE')
    `);
    updatable = new Set(grants.rows.map((row) => row.relname));
  });

  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  /** The reference columns of a key, without the ownership columns it shares with its target. */
  const referenceColumns = (key: ForeignKey) =>
    key.columns
      .map((column, index) => ({ column, target: key.targetColumns[index]! }))
      .filter(({ column }) => column !== "organization_id" && column !== "environment_id");

  const isScoped = (key: ForeignKey) => {
    const source = manifest.get(key.table);
    const target = manifest.get(key.targetTable);
    if (!key.columns.includes("organization_id")) return false;
    return !(source?.class === "world" && target?.class === "world") || key.columns.includes("environment_id");
  };

  /** A rolled-back owner transaction whose runtime role and context can be switched inside it. */
  async function inTransaction<T>(callback: (client: PoolClient) => Promise<T>): Promise<T> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      return await callback(client);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  }

  describe("ownership", () => {
    it("lists a reason for every table no runtime principal can update", () => {
      const missing = TABLE_MANIFEST.filter(
        (entry) => !updatable.has(entry.table) && entry.ownershipNote === undefined && entry.noRuntimeAccess === undefined,
      ).map((entry) => entry.table);
      expect(missing).toEqual([]);
    });

    const owned = TABLE_MANIFEST.filter((entry) => entry.class !== "account");

    it.each(owned)("app.$table rows cannot be moved to another World or Organization", async (entry: TableEntry) => {
      const findings: string[] = [];
      const writer =
        entry.writer?.statement === "update" ? entry.writer : { kind: "administrator" as const, operation: "tenant_admin" };
      const world: WorldKey = "A1";
      const own = keyPredicate(entry, ownSeedWorld(entry, world));
      const before = seededRows.get(`${entry.table}:${ownSeedWorld(entry, world)}`);
      const moves: string[] = [];
      const foreignForUpdate = foreignWorlds(entry, world, writer.kind, "update");
      if (entry.class === "world") {
        for (const other of foreignForUpdate) moves.push(`environment_id = '${fixtureId("environment", other)}'`);
        moves.push(`organization_id = '${fixtureId("organization", "B")}', environment_id = '${fixtureId("environment", "B1")}'`);
      }
      moves.push(`organization_id = '${fixtureId("organization", "B")}'`);

      await inTransaction(async (client) => {
        await establishRuntimeContext(client, contextFor(writer.kind, world, writer.operation));
        for (const move of moves) {
          const outcome = await attempt(client, `UPDATE app.${entry.table} SET ${move} WHERE ${own}`);
          if (outcome.ok && outcome.rowCount > 0) findings.push(`SET ${move} by ${writer.kind} moved the row`);
          if (!updatable.has(entry.table) && (outcome.ok || outcome.code !== "42501")) {
            findings.push(`SET ${move}: expected a permission refusal, got ${outcome.ok ? "success" : outcome.code}`);
          }
        }
        await client.query("RESET ROLE");
        const after = await client.query<{ row: Record<string, unknown> }>(
          `SELECT to_jsonb(t) AS row FROM app.${entry.table} AS t WHERE ${own}`,
        );
        expect(after.rows[0]?.row, `app.${entry.table} own row unchanged`).toEqual(before);
      });
      expect(findings).toEqual([]);
    });
  });

  describe("references", () => {
    it("every key between World or Organization rows is scoped, or listed with a reason and its check", async () => {
      const unlisted = foreignKeys
        .filter((key) => manifest.get(key.table)?.class !== "account")
        .filter((key) => !isScoped(key))
        .map((key) => `${key.table}.${referenceColumns(key).map(({ column }) => column).join(",")}`)
        .filter((reference) => !(reference in UNSCOPED_REFERENCES));
      expect(unlisted, "scope these keys, or list them in UNSCOPED_REFERENCES").toEqual([]);

      const stillUnscoped = new Set(
        foreignKeys.filter((key) => !isScoped(key)).map((key) => `${key.table}.${referenceColumns(key)[0]?.column}`),
      );
      expect(Object.keys(UNSCOPED_REFERENCES).filter((reference) => !stillUnscoped.has(reference))).toEqual([]);

      const checks = await pool.query<{ name: string }>(`
        SELECT tgname AS name FROM pg_catalog.pg_trigger WHERE NOT tgisinternal
        UNION SELECT proname FROM pg_catalog.pg_proc WHERE pronamespace = 'app'::regnamespace
        UNION SELECT policyname FROM pg_catalog.pg_policies WHERE schemaname = 'app'
      `);
      const known = new Set(checks.rows.map((row) => row.name));
      expect(Object.values(UNSCOPED_REFERENCES).filter(({ coveredBy }) => !known.has(coveredBy))).toEqual([]);
    });

    it("refuses, for every key, a row that points at another World's or Organization's row", async () => {
      const findings: string[] = [];
      const probed: string[] = [];
      for (const key of foreignKeys) {
        const source = manifest.get(key.table);
        const target = manifest.get(key.targetTable);
        const references = referenceColumns(key);
        if (!source || !target || source.class === "account" || references.length === 0) continue;
        if (key.targetTable === "app_user") continue; // An account belongs to no one Organization.
        const listed = UNSCOPED_REFERENCES[`${key.table}.${references[0]!.column}`];
        const sourceWorld = ownSeedWorld(source, "A1");
        const foreignTargets: WorldKey[] = source.class === "world" && target.class === "world" ? ["A2", "B1"] : ["B1"];
        for (const other of foreignTargets) {
          const targetRow = seededRows.get(`${key.targetTable}:${ownSeedWorld(target, other)}`)!;
          const set = references
            .map(({ column, target: targetColumn }) => `${column} = '${String(targetRow[targetColumn])}'`)
            .join(", ");
          // The A1 row re-pointed at the other World's target, as a runtime principal would try it.
          const statement = `UPDATE app.${key.table} SET ${set} WHERE ${keyPredicate(source, sourceWorld)}`;
          // As the owner: the other World's row, which already points at its own target, moved
          // into World A1. Re-pointing the A1 row instead often meets a unique key first (one
          // inventory per device), which would hide the reference check.
          const moveIn =
            source.class === "world"
              ? `organization_id = '${fixtureId("organization", "A")}', environment_id = '${fixtureId("environment", "A1")}'`
              : `organization_id = '${fixtureId("organization", "A")}'`;
          const ownerStatement = listed ? statement : `UPDATE app.${key.table} SET ${moveIn} WHERE ${keyPredicate(source, other)}`;
          const moved = seededRows.get(`${key.table}:${other}`)!;
          if (!listed && references.some(({ column }) => moved[column] === null || moved[column] === undefined)) {
            findings.push(`${key.name}: the seeded app.${key.table} row of ${other} does not set ${references.map((r) => r.column).join(", ")}`);
            continue;
          }
          probed.push(`${key.name} -> ${other}`);
          await inTransaction(async (client) => {
            // As the owner, which definer functions write as. A scoped key is checked by
            // PostgreSQL itself, so the table's own update guards are set aside for this
            // statement; a listed reference is checked by its trigger, which stays on.
            if (!listed) await client.query(`ALTER TABLE app.${key.table} DISABLE TRIGGER USER`);
            const asOwner = await attempt(client, ownerStatement);
            const expected = listed ? ["23503", "23514"] : ["23503"];
            if (asOwner.ok || !expected.includes(asOwner.code)) {
              findings.push(`${key.name} -> ${other} as owner: ${asOwner.ok ? "accepted" : `${asOwner.code} ${asOwner.message}`}`);
            }
          });
          await inTransaction(async (client) => {
            const runtime =
              source.writer?.statement === "update" ? source.writer : { kind: "administrator" as const, operation: "tenant_admin" };
            await establishRuntimeContext(client, contextFor(runtime.kind, "A1", runtime.operation));
            const asRuntimeRole = await attempt(client, statement);
            if (asRuntimeRole.ok && asRuntimeRole.rowCount > 0) {
              findings.push(`${key.name} -> ${other} as ${runtime.kind}: accepted`);
            }
          });
        }
      }
      expect(probed.length).toBeGreaterThan(20);
      expect(findings).toEqual([]);
    });
  });

  describe("Gateways, Boards and agent connections", () => {
    const tokenOf = (name: string, world: WorldKey) => `sha256(convert_to('world-isolation-${name}-${world}', 'UTF8'))`;

    it.each([
      ["another World's Gateway device in the same Organization", "gateway_device", "A2"],
      ["another Organization's Gateway device", "gateway_device", "B1"],
      ["a device of its own World that another way reaches", "board_device", "A1"],
    ] as const)("refuses a home Gateway naming %s", async (_label, device, world) => {
      await inTransaction(async (client) => {
        const context = { ...contextFor("home_gateway_device", "A1", "observation_ingest"), deviceId: fixtureId(device, world) };
        await expect(establishRuntimeContext(client, context)).rejects.toMatchObject({ code: "42501" });
      });
    });

    it("accepts a home Gateway naming its own device, and refuses a device id from a Board's principal", async () => {
      await inTransaction((client) => establishRuntimeContext(client, contextFor("home_gateway_device", "A1", "observation_ingest")));
      await inTransaction(async (client) => {
        const context = { ...contextFor("world_gateway", "A1", "observation_ingest"), deviceId: fixtureId("board_device", "A1") };
        await expect(establishRuntimeContext(client, context)).rejects.toMatchObject({ code: "42501" });
      });
    });

    it("resolves a Board's token to its own World only, and an unknown or revoked token to nothing", async () => {
      await inTransaction(async (client) => {
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        for (const world of WORLD_KEYS) {
          const resolved = await client.query(`SELECT * FROM app.resolve_controller(${tokenOf("board", world)})`);
          expect(resolved.rows).toEqual([
            {
              principal_id: fixtureId("world_gateway", world),
              organization_id: fixtureId("organization", organizationOf(world)),
              environment_id: fixtureId("environment", world),
              provider_id: fixtureId("board_device", world),
            },
          ]);
          const state = await client.query(`SELECT app.controller_state(${tokenOf("board", world)}) AS state`);
          expect(state.rows).toEqual([{ state: "active" }]);
        }
        const unknown = await client.query(`SELECT * FROM app.resolve_controller(${tokenOf("board", "B2" as WorldKey)})`);
        expect(unknown.rows).toEqual([]);
        const gatewayToken = await client.query(`SELECT * FROM app.resolve_controller(${tokenOf("gateway", "A1")})`);
        expect(gatewayToken.rows).toEqual([]);
        const unknownState = await client.query(`SELECT app.controller_state(${tokenOf("board", "B2" as WorldKey)}) AS state`);
        expect(unknownState.rows).toEqual([{ state: "gone" }]);
        await client.query("RESET ROLE");
        await client.query("UPDATE app.controller SET revoked_at = now() WHERE id = $1", [fixtureId("controller", "B1")]);
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        expect((await client.query(`SELECT * FROM app.resolve_controller(${tokenOf("board", "B1")})`)).rows).toEqual([]);
        expect((await client.query(`SELECT app.controller_state(${tokenOf("board", "B1")}) AS state`)).rows).toEqual([
          { state: "gone" },
        ]);
      });
    });

    it("pairs a Board only into the World its code was made in, and refuses a spent or unknown code", async () => {
      const pair = (code: string, board: string) =>
        `SELECT * FROM app.pair_controller(${code}, sha256(convert_to('world-isolation-new-${board}', 'UTF8')), 'Probe', NULL, NULL)`;
      await inTransaction(async (client) => {
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        const paired = await client.query(pair(tokenOf("pair-board", "B1"), "B1"));
        expect(paired.rows).toEqual([
          {
            environment_id: fixtureId("environment", "B1"),
            provider_id: fixtureId("board_device", "B1"),
            world_name: "World B1",
            device_alias: "Board device B1",
            held: false,
          },
        ]);
        expect(await attempt(client, pair(tokenOf("pair-board", "B1"), "B1-again"))).toMatchObject({ ok: false, code: "22023" });
        expect(await attempt(client, pair(tokenOf("pair-board", "B2" as WorldKey), "B2"))).toMatchObject({ ok: false, code: "22023" });
        expect(await attempt(client, pair(tokenOf("pair-gateway", "A1"), "A1"))).toMatchObject({ ok: false, code: "22023" });
        await client.query("RESET ROLE");
        const created = await client.query<{ organization_id: string; environment_id: string }>(
          "SELECT organization_id, environment_id FROM app.controller WHERE token_hash = sha256(convert_to('world-isolation-new-B1', 'UTF8'))",
        );
        expect(created.rows).toEqual([
          { organization_id: fixtureId("organization", "B"), environment_id: fixtureId("environment", "B1") },
        ]);
      });
    });

    const agentTables = [
      "agent_connection",
      "agent_credential",
      "agent_connection_permission",
      "agent_security_event",
      "review_request",
    ] as const;

    it.each(agentTables)("an Agent Client of World A1 reads no app.%s row of World A2 or Organization B", async (table) => {
      const entry = manifest.get(table)!;
      for (const operation of ["read_channel", "read_diagnostics_facts", "tenant_read", "agent_connection_manage"]) {
        await inTransaction(async (client) => {
          await establishRuntimeContext(client, contextFor("agent_client", "A1", operation));
          for (const other of ["A2", "B1"] as const) {
            const rows = await client.query(`SELECT 1 FROM app.${table} WHERE ${keyPredicate(entry, other)}`);
            expect(rows.rowCount, `${table} of ${other} under ${operation}`).toBe(0);
          }
          const all = await client.query<{ organization_id: string }>(`SELECT organization_id FROM app.${table}`);
          expect(all.rows.every((row) => row.organization_id === fixtureId("organization", "A"))).toBe(true);
        });
      }
    });

    it.each(["revoked", "expired"])("refuses an Agent Client whose connection is %s", async (state) => {
      await inTransaction(async (client) => {
        await client.query("UPDATE app.agent_connection SET state = $1 WHERE id = $2", [state, fixtureId("agent_connection", "A1")]);
        await expect(
          establishRuntimeContext(client, contextFor("agent_client", "A1", "read_channel")),
        ).rejects.toMatchObject({ code: "42501" });
      });
    });

    it("refuses an Agent Client that claims another World or Organization", async () => {
      for (const world of ["A2", "B1"] as const) {
        await inTransaction(async (client) => {
          const context = {
            ...contextFor("agent_client", "A1", "read_channel"),
            organizationId: fixtureId("organization", organizationOf(world)),
            environmentIds: [fixtureId("environment", world)],
          };
          await expect(establishRuntimeContext(client, context)).rejects.toMatchObject({ code: "42501" });
        });
      }
    });
  });
});
