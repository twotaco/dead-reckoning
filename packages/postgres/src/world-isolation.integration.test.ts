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
