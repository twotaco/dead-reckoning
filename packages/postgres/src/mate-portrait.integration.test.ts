import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const MARK = "portrait-test:";
const observerId = "7f300000-0000-4000-8000-000000000002";

const member = (organizationRole: "administrator" | "observer", operation: string): VerifiedPrincipalContext => ({
  principalId: organizationRole === "administrator" ? seed.owner : observerId, principalType: "interactive_user", organizationRole,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

describeDatabase("a Mate's portrait", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  const newMate = (name: string) => runner.run(member("administrator", "tenant_admin"), (repositories) =>
    repositories.worldSetup.createMate(seed.environment, { name: `${MARK}${name}`, identitySummary: "Has a face.", traits: [] }));
  const setPortrait = (mateId: string, imageId: string | null, context = member("administrator", "tenant_admin")) =>
    runner.run(context, (repositories) => repositories.worldSetup.setMatePortrait(seed.environment, mateId, imageId));
  const portraitIn = async (mateId: string) => {
    const snapshot = await runner.run(member("administrator", "tenant_read"), (repositories) => repositories.world.loadWorkspace(seed.environment));
    return snapshot?.mates.find((mate) => mate.id === mateId)?.portraitImageId;
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await pool.query("DELETE FROM app.mate WHERE display_name LIKE $1", [`${MARK}%`]);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2) ON CONFLICT DO NOTHING", [observerId, `${MARK}observer`]);
    await pool.query("INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, 'observer', 'active') ON CONFLICT DO NOTHING",
      [seed.organization, observerId]);
  });

  afterAll(async () => {
    await pool.query("DELETE FROM app.mate WHERE display_name LIKE $1", [`${MARK}%`]);
    await pool.query("DELETE FROM app.membership WHERE user_id = $1", [observerId]);
    await pool.query("DELETE FROM app.app_user WHERE id = $1", [observerId]);
    await pool.end();
  });

  it("starts with none, keeps the one set, returns the one it replaced, and clears it", async () => {
    const mateId = await newMate("round-trip");
    expect(await portraitIn(mateId)).toBeNull();
    const first = randomUUID();
    const second = randomUUID();
    expect(await setPortrait(mateId, first)).toBeNull();
    expect(await portraitIn(mateId)).toBe(first);
    expect(await setPortrait(mateId, second)).toBe(first);
    expect(await portraitIn(mateId)).toBe(second);
    expect(await setPortrait(mateId, null)).toBe(second);
    expect(await portraitIn(mateId)).toBeNull();
  });

  it("refuses a Mate that is not in the World, and a picture id that is not one", async () => {
    await expect(setPortrait(randomUUID(), randomUUID())).rejects.toMatchObject({ code: "not_found" });
    await expect(setPortrait("not-a-mate", randomUUID())).rejects.toMatchObject({ code: "not_found" });
    const mateId = await newMate("bad-id");
    await expect(setPortrait(mateId, "../../elsewhere")).rejects.toMatchObject({ code: "invalid_input" });
    expect(await portraitIn(mateId)).toBeNull();
  });

  it("lets row security keep an observer from setting a portrait", async () => {
    const mateId = await newMate("observer");
    await expect(setPortrait(mateId, randomUUID(), member("observer", "tenant_read"))).rejects.toBeDefined();
    expect(await portraitIn(mateId)).toBeNull();
  });
});
