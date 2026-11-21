import { randomBytes } from "node:crypto";

import * as fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

/**
 * Property 1 (tapo-local): a template whose placeholders are exactly its settings, with an `answer` among its
 * fields, is accepted; one with a placeholder that is not a setting, a setting left out, or an `answer` that is
 * not a field is refused. Each case is a model saved inside a transaction that is rolled back.
 */
describeDatabase("PostgreSQL: the Tapo template check (property)", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 2 }); });
  afterAll(async () => { await pool.end(); });

  const name = fc.stringMatching(/^[a-z][a-zA-Z]{0,9}$/u).filter((value) => value !== "action");
  const fieldName = fc.stringMatching(/^[a-z][a-z_]{0,9}$/u);

  /** Settings and fields: each setting is used by exactly one field; extra fixed fields are allowed. */
  const model = fc.record({
    settings: fc.uniqueArray(name, { minLength: 1, maxLength: 4 }),
    fixed: fc.uniqueArray(fieldName, { maxLength: 3 }),
    fields: fc.uniqueArray(fieldName, { minLength: 4, maxLength: 4 }),
    pick: fc.nat(),
  }).map(({ settings, fixed, fields, pick }) => {
    const bound = settings.map((setting, index) => [fields[index]!, `{${setting}}`] as const);
    const fixedFields = fixed.filter((field) => !fields.slice(0, settings.length).includes(field)).map((field) => [field, true] as const);
    const all = [...bound, ...fixedFields];
    return { settings, template: { fields: Object.fromEntries(all), answer: all[pick % all.length]![0] } };
  });

  async function saved(settings: string[], template: unknown, answerRead: string | null): Promise<string | null> {
    const entry = {
      label: "doing it", do: "tapo-go", returns: "reading", within: 10,
      settings: Object.fromEntries(settings.map((setting) => [setting, { type: "number", min: 0, max: 10, step: 1, default: 5 }])),
    };
    const read = { name: "p.read", kind: "read", summary: "A reading." };
    const control = { name: "p.go", kind: "physical_action", summary: "A control.", action: entry, tapo: template };
    const features: Record<string, string> = { "set:go": "p.go" };
    if (answerRead !== null) features[`state:${answerRead}`] = "p.read";
    const connections = [{ via: "wifi", reachedBy: ["gateway"], protocol: "tapo-local", summary: "Through Tapo.", features }];
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`
        INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions, connections)
        VALUES ('Tapo property test', $1, 'Tapo property test model', 'test', $2::jsonb, $3::jsonb)
      `, [randomBytes(6).toString("hex"), JSON.stringify([read, control]), JSON.stringify(connections)]);
      return null;
    } catch (error) {
      const { code, message } = error as { code?: string; message: string };
      expect(code).toBe("23514");
      return message;
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  const runs = { numRuns: 25 };

  it("accepts a template whose placeholders are exactly its settings, with an answer among its fields", async () => {
    await fc.assert(fc.asyncProperty(model, async ({ settings, template }) => {
      expect(await saved(settings, template, template.answer)).toBeNull();
    }), runs);
  });

  it("refuses a placeholder that is not a setting", async () => {
    await fc.assert(fc.asyncProperty(model, async ({ settings, template }) => {
      const broken = { ...template, fields: { ...template.fields, extra_field: "{notASetting}" } };
      expect(await saved(settings, broken, template.answer)).toContain("which is not one of its settings");
    }), runs);
  });

  it("refuses a setting left out of the template", async () => {
    await fc.assert(fc.asyncProperty(model, async ({ settings, template }) => {
      const spare = [...settings, "leftOut"];
      expect(await saved(spare, template, template.answer)).toContain("is left out of its template");
    }), runs);
  });

  it("refuses an answer that is not one of the fields", async () => {
    await fc.assert(fc.asyncProperty(model, async ({ settings, template }) => {
      const broken = { ...template, answer: "not_a_field_of_it" };
      expect(await saved(settings, broken, "not_a_field_of_it")).toContain("is not one of its fields");
    }), runs);
  });

  it("refuses an answer the way does not read as a state", async () => {
    await fc.assert(fc.asyncProperty(model, async ({ settings, template }) => {
      expect(await saved(settings, template, null)).toContain("is not a field this way reads");
    }), runs);
  });
});
