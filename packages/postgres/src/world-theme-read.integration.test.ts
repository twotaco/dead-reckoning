import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
});
const observerId = "7f300000-0000-4000-8000-000000000003";
const OTHER_WORLD = "9a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c42";

const observer = (environmentIds = [seed.environment]): VerifiedPrincipalContext => ({
  principalId: observerId, principalType: "interactive_user", organizationRole: "observer",
  organizationId: seed.organization, environmentIds, operation: "tenant_read",
});

describeDatabase("reading a World's theme for My worlds", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let before: unknown;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    before = (await pool.query("SELECT theme FROM app.environment WHERE id = $1", [seed.environment])).rows[0]?.theme ?? null;
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2) ON CONFLICT DO NOTHING", [observerId, "theme-read-test:observer"]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, 'observer', 'active') ON CONFLICT DO NOTHING",
      [seed.organization, observerId]);
  });

  afterAll(async () => {
    await pool.query("UPDATE app.environment SET theme = $2::jsonb WHERE id = $1", [seed.environment, before === null ? null : JSON.stringify(before)]);
    await pool.query("DELETE FROM app.membership WHERE user_id = $1", [observerId]);
    await pool.query("DELETE FROM app.app_user WHERE id = $1", [observerId]);
    await pool.end();
  });

  it("gives an observer the theme as saved, and null when there is none", async () => {
    const theme = { schemaVersion: 2, name: "Test", backdrop: { imageId: "0b5a8c1e-2d3f-4a6b-9c8d-7e6f5a4b3c2d" } };
    await pool.query("UPDATE app.environment SET theme = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify(theme)]);
    const read = () => runner.run(observer(), (repositories) => repositories.world.readTheme(seed.environment));
    expect(await read()).toEqual(theme);
    await pool.query("UPDATE app.environment SET theme = NULL WHERE id = $1", [seed.environment]);
    expect(await read()).toBeNull();
  });

  it("gives nothing for a World outside the session, and refuses someone who isn't a member", async () => {
    expect(await runner.run(observer(), (repositories) => repositories.world.readTheme(OTHER_WORLD))).toBeNull();
    await pool.query("UPDATE app.environment SET theme = $2::jsonb WHERE id = $1", [seed.environment, JSON.stringify({ schemaVersion: 2 })]);
    // The database itself refuses a context naming the World for someone who isn't a member.
    const stranger: VerifiedPrincipalContext = { ...observer(), principalId: "7f300000-0000-4000-8000-0000000000ff" };
    await expect(runner.run(stranger, (repositories) => repositories.world.readTheme(seed.environment))).rejects.toThrow("context validation");
  });
});
