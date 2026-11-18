import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const UUID_SHAPE = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

describeDatabase("World slugs", () => {
  let pool: Pool;
  let client: PoolClient;
  let counter = 0;

  /** Makes a World under a fresh maker and returns its slug. Everything is rolled back at the end. */
  async function create(subject: string, name: string, slug: string | null = null): Promise<{ id: string; slug: string }> {
    const made = await client.query<{ environment_id: string }>(
      "SELECT environment_id FROM app.create_owned_world($1, $2, $3, $4)", [subject, name, "", slug]);
    const id = made.rows[0]!.environment_id;
    const row = await client.query<{ slug: string }>("SELECT slug FROM app.environment WHERE id = $1", [id]);
    return { id, slug: row.rows[0]!.slug };
  }

  /** The error a statement raises, with the transaction left usable. */
  async function failure(run: () => Promise<unknown>): Promise<string> {
    await client.query("SAVEPOINT attempt");
    try {
      await run();
    } catch (error) {
      await client.query("ROLLBACK TO SAVEPOINT attempt");
      return (error as Error).message;
    }
    await client.query("RELEASE SAVEPOINT attempt");
    return "";
  }

  const subject = () => `slug-test-${Date.now()}-${(counter += 1)}`;
  const word = () => `slugtest${Date.now().toString(36)}${(counter += 1)}`;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    client = await pool.connect();
    await client.query("BEGIN");
  });

  afterAll(async () => {
    await client.query("ROLLBACK");
    client.release();
    await pool.end();
  });

  it("has given every World that exists a unique, valid slug", async () => {
    const rows = await client.query<{ total: string; distinct: string; bad: string }>(`
      SELECT count(*) AS total, count(DISTINCT slug) AS distinct,
        count(*) FILTER (WHERE slug !~ '^[a-z0-9]+(-[a-z0-9]+)*$' OR length(slug) NOT BETWEEN 2 AND 40
          OR slug ~ '${UUID_SHAPE}' OR app.reserved_world_slug(slug)) AS bad
      FROM app.environment`);
    expect(Number(rows.rows[0]!.total)).toBeGreaterThan(0);
    expect(rows.rows[0]!.distinct).toBe(rows.rows[0]!.total);
    expect(rows.rows[0]!.bad).toBe("0");
  });

  it("makes the slug from the name and adds a number when it is taken", async () => {
    const base = word();
    const first = await create(subject(), `${base} Cottage!`);
    const second = await create(subject(), `  ${base}   cottage `);
    const third = await create(subject(), `${base} COTTAGE`);
    expect(first.slug).toBe(`${base}-cottage`);
    expect(second.slug).toBe(`${base}-cottage-2`);
    expect(third.slug).toBe(`${base}-cottage-3`);
  });

  it("uses world when no letters or digits a to z are left, and avoids reserved words", async () => {
    const japanese = await create(subject(), "山中湖");
    expect(japanese.slug).toMatch(/^world(-\d+)?$/u);
    const reserved = await create(subject(), "New");
    expect(reserved.slug).toBe("new-2");
    const other = await create(subject(), "Sign in");
    expect(other.slug).toBe("sign-in-2");
  });

  it("keeps a typed slug as typed and refuses a bad, reserved, UUID-shaped or taken one without creating anything", async () => {
    const typed = word();
    expect((await create(subject(), "Typed", typed)).slug).toBe(typed);

    const before = await client.query<{ count: string }>("SELECT count(*) FROM app.environment");
    const who = subject();
    expect(await failure(() => create(who, "A", typed))).toContain("already taken");
    expect(await failure(() => create(who, "A", "settings"))).toContain("reserved");
    expect(await failure(() => create(who, "A", "Has Spaces"))).toContain("2 to 40");
    expect(await failure(() => create(who, "A", "-start"))).toContain("2 to 40");
    expect(await failure(() => create(who, "A", "a".repeat(41)))).toContain("2 to 40");
    expect(await failure(() => create(who, "A", "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11"))).toContain("2 to 40");
    const after = await client.query<{ count: string }>("SELECT count(*) FROM app.environment");
    expect(after.rows[0]!.count).toBe(before.rows[0]!.count);
  });

  it("keeps the slug when the World is renamed and refuses any change to it", async () => {
    const made = await create(subject(), word());
    await client.query("UPDATE app.environment SET name = $2 WHERE id = $1", [made.id, `${made.slug}-renamed`]);
    const still = await client.query<{ slug: string }>("SELECT slug FROM app.environment WHERE id = $1", [made.id]);
    expect(still.rows[0]!.slug).toBe(made.slug);
    expect(await failure(() => client.query("UPDATE app.environment SET slug = $2 WHERE id = $1", [made.id, word()])))
      .toContain("cannot be changed");
  });

  it("refuses a UUID-shaped, reserved or malformed slug at the table", async () => {
    const made = await create(subject(), word());
    for (const bad of ["6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11", "new", "a", "Upper", "a--b"]) {
      const message = await failure(() => client.query(
        "INSERT INTO app.environment (organization_id, name, slug) SELECT organization_id, $2, $3 FROM app.environment WHERE id = $1",
        [made.id, word(), bad]));
      expect(message, bad).toContain("environment_slug_valid");
    }
  });

  it("still lets a World be inserted with no slug, as existing fixtures and workspace:apply do", async () => {
    const made = await create(subject(), word());
    const inserted = await client.query<{ slug: string }>(
      "INSERT INTO app.environment (organization_id, name) SELECT organization_id, 'Direct insert' FROM app.environment WHERE id = $1 RETURNING slug",
      [made.id]);
    expect(inserted.rows[0]!.slug).toBe("direct-insert");
  });

  it("lists the slug for a maker's own Worlds and no one else's", async () => {
    const mine = subject();
    const theirs = subject();
    const a = await create(mine, word());
    const b = await create(theirs, word());
    const list = await client.query<{ environment_id: string; slug: string }>("SELECT environment_id, slug FROM app.list_user_worlds($1)", [mine]);
    expect(list.rows).toEqual([{ environment_id: a.id, slug: a.slug }]);
    expect(list.rows.some((row) => row.environment_id === b.id)).toBe(false);
  });
});
