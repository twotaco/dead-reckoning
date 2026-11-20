import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000060_action_setting_step.sql", import.meta.url);
const RUN = "local.action.bounded-start-stop";

describeDatabase("PostgreSQL: a step on a number setting", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 2 }); });
  afterAll(async () => { await pool.end(); });

  const entry = (settings: unknown) => JSON.stringify({ label: "x", do: "sweep", settings, returns: "nothing" });
  const command = async (settings: unknown, requested: unknown) =>
    (await pool.query("SELECT app.action_command($1::jsonb, $2::jsonb) AS command", [entry(settings), JSON.stringify(requested)])).rows[0].command;
  const fives = { n: { type: "number", min: 10, max: 60, step: 5, default: 30 } };

  it("refuses a value that is not a multiple of the step, as it refuses one out of range", async () => {
    expect(await command(fives, { n: 45 })).toEqual({ action: "sweep", n: 45 });
    expect(await command(fives, {})).toEqual({ action: "sweep", n: 30 });
    await expect(command(fives, { n: 47 })).rejects.toMatchObject({ code: "22023", message: "n must be a multiple of 5 (it was 47)" });
    await expect(command(fives, { n: 62 })).rejects.toMatchObject({ code: "22023", message: expect.stringContaining("from 10 to 60") });
    const tenths = { n: { type: "number", min: 0, max: 1, step: 0.1, default: 0.5 } };
    expect(await command(tenths, { n: 0.3 })).toEqual({ action: "sweep", n: 0.3 });
    await expect(command(tenths, { n: 0.25 })).rejects.toMatchObject({ code: "22023" });
  });

  it("gives the Roomba's run a step of 1, and refuses a fraction of a second", async () => {
    const model = await pool.query("SELECT capability_definitions FROM catalog.device_model WHERE slug = 'irobot-roomba-960'");
    const run = (model.rows[0].capability_definitions as { name: string; action?: { settings: { seconds: { step: number } } } }[]).find((item) => item.name === RUN);
    expect(run?.action?.settings.seconds.step).toBe(1);
    expect((await pool.query("SELECT app.bounded_command($1, '{\"seconds\": 47}') AS command", [RUN])).rows[0].command).toEqual({ action: "bounded-run", seconds: 47 });
    await expect(pool.query("SELECT app.bounded_command($1, '{\"seconds\": 47.5}')", [RUN])).rejects.toMatchObject({ code: "22023" });
  });

  it("names the camera's action as the others are named, and the Down Migration restores the earlier name", async () => {
    const label = async (client: { query: Pool["query"] }) =>
      ((await client.query("SELECT capability_definitions FROM catalog.device_model WHERE slug = 'raspberry-pi-camera'")).rows[0].capability_definitions as
        { name: string; action?: { label: string } }[]).find((item) => item.name === "pi.camera.take-picture")?.action?.label;
    expect(await label(pool)).toBe("taking a picture");
    const down = readFileSync(MIGRATION, "utf8");
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down.slice(down.indexOf("-- Down Migration")));
      expect(await label(client)).toBe("take a picture");
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("refuses a step that is not above zero, and a min, max or default that is off the step, in the registry", async () => {
    const definition = (settings: unknown) => JSON.stringify([{
      name: "test.action.step", kind: "physical_action", summary: "A test.",
      action: { label: "x", do: "sweep", settings, returns: "nothing" },
    }]);
    const client = await pool.connect();
    const attempt = async (settings: unknown) => {
      await client.query("SAVEPOINT attempt");
      try {
        await client.query("UPDATE catalog.device_model SET capability_definitions = $1::jsonb WHERE slug = 'smart-light-switch'", [definition(settings)]);
        return null;
      } catch (error) {
        return error as { code: string; message: string };
      } finally {
        await client.query("ROLLBACK TO SAVEPOINT attempt");
      }
    };
    try {
      await client.query("BEGIN");
      expect(await attempt(fives)).toBeNull();
      expect(await attempt({ n: { type: "number", min: 0, max: 1, step: 0.1, default: 0.5 } })).toBeNull();
      const bad: [string, unknown, RegExp][] = [
        ["a step of zero", { n: { ...fives.n, step: 0 } }, /above zero/],
        ["a negative step", { n: { ...fives.n, step: -5 } }, /above zero/],
        ["a step that is text", { n: { ...fives.n, step: "5" } }, /above zero/],
        ["a min off the step", { n: { ...fives.n, min: 12 } }, /multiple of its step/],
        ["a max off the step", { n: { ...fives.n, max: 62 } }, /multiple of its step/],
        ["a default off the step", { n: { ...fives.n, default: 33 } }, /multiple of its step/],
      ];
      for (const [what, settings, sentence] of bad) {
        const error = await attempt(settings);
        expect(error, what).not.toBeNull();
        expect(error, what).toMatchObject({ code: "23514", message: expect.stringMatching(sentence) });
      }
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("restores the two functions and drops the Roomba's step in its Down Migration", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down);
      // 059's functions: a fraction is allowed again, and the step is gone from the entry.
      expect((await client.query("SELECT app.bounded_command($1, '{\"seconds\": 47.5}') AS command", [RUN])).rows[0].command).toEqual({ action: "bounded-run", seconds: 47.5 });
      const model = await client.query("SELECT capability_definitions::text AS text FROM catalog.device_model WHERE slug = 'irobot-roomba-960'");
      expect(model.rows[0].text).not.toContain('"step"');
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
    await expect(pool.query("SELECT app.bounded_command($1, '{\"seconds\": 47.5}')", [RUN])).rejects.toMatchObject({ code: "22023" });
  });

  it("changes no row-level security policy and adds no grant", () => {
    const sql = readFileSync(MIGRATION, "utf8");
    expect(sql).not.toMatch(/\b(CREATE|ALTER|DROP) POLICY\b/);
    expect(sql).not.toMatch(/^\s*(GRANT|REVOKE)\b/im);
  });
});
