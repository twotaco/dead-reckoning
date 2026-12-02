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
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const MARK = "remove-mate-test:";

const owner = (operation: string, role: "administrator" | "operator" | "observer" = "administrator"): VerifiedPrincipalContext => ({
  principalId: seed.owner, principalType: "interactive_user", organizationRole: role,
  organizationId: seed.organization, environmentIds: [seed.environment], operation,
});

const characterAgent: VerifiedPrincipalContext = {
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation: "character_write",
};

describeDatabase("removing a Mate", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let deviceId: string;

  const clean = async () => {
    const mates = "SELECT id FROM app.mate WHERE display_name LIKE $1";
    for (const table of ["movement_loop", "body_search", "embodiment"]) {
      await pool.query(`DELETE FROM app.${table} WHERE mate_id IN (${mates})`, [`${MARK}%`]);
    }
    await pool.query(`DELETE FROM app.channel_message WHERE sender_mate_id IN (${mates})`, [`${MARK}%`]);
    await pool.query("DELETE FROM app.mate WHERE display_name LIKE $1", [`${MARK}%`]);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id IN (SELECT id FROM app.provider WHERE display_alias LIKE $1)", [`${MARK}%`]);
    await pool.query("DELETE FROM app.provider WHERE display_alias LIKE $1", [`${MARK}%`]);
  };
  const newMate = (name: string, providerId?: string) => runner.run(owner("tenant_admin"), (repositories) =>
    repositories.worldSetup.createMate(seed.environment,
      { name: `${MARK}${name}`, identitySummary: "Made by mistake.", traits: [], ...(providerId === undefined ? {} : { providerId }) }));
  const remove = (mateId: string, context = owner("tenant_admin")) =>
    runner.run(context, (repositories) => repositories.worldSetup.removeMate(seed.environment, mateId));
  /** Posts as the Channel's work does: the character agent, under row security. */
  const speak = (mateId: string, label: string) => runner.run(characterAgent, (repositories) => repositories.channel.post({
    environmentId: seed.environment, senderKind: "mate", senderMateId: mateId, senderLabel: label, body: "Hello.",
  }));
  const removedAt = async (mateId: string) =>
    (await pool.query<{ removed_at: Date | null }>("SELECT removed_at FROM app.mate WHERE id = $1", [mateId])).rows[0]!.removed_at;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await clean();
    deviceId = randomUUID();
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
      VALUES ($1, $2, $3, 'installed_device', $4, 'active')`, [deviceId, seed.organization, seed.environment, `${MARK}device`]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model ORDER BY id LIMIT 1))`, [deviceId, seed.organization, seed.environment]);
  });

  afterAll(async () => {
    await clean();
    await pool.end();
  });

  it("takes it out of the crew, frees its device and name, and keeps what it said", async () => {
    const mateId = await newMate("leaver", deviceId);
    const portrait = randomUUID();
    await runner.run(owner("tenant_admin"), (repositories) => repositories.worldSetup.setMatePortrait(seed.environment, mateId, portrait));
    await speak(mateId, "Leaver");

    expect(await remove(mateId)).toBe(portrait);

    await runner.run(owner("tenant_read"), async (repositories) => {
      expect((await repositories.channel.crew(seed.environment)).map((mate) => mate.id)).not.toContain(mateId);
      expect(await repositories.channel.mateById(seed.environment, mateId)).toBeNull();
      expect((await repositories.world.loadWorkspace(seed.environment))?.mates.map((mate) => mate.id)).not.toContain(mateId);
      const line = (await repositories.channel.recent(seed.environment, 200)).find((item) => item.senderMateId === mateId);
      expect(line).toMatchObject({ senderLabel: "Leaver", body: "Hello." });
    });
    // The same name, in the same device.
    const next = await newMate("leaver", deviceId);
    expect(next).not.toBe(mateId);
    await expect(newMate("leaver")).rejects.toMatchObject({ code: "conflict" });
  });

  it("refuses a line from a turn that was under way, and any later change to the Mate", async () => {
    const mateId = await newMate("late");
    await remove(mateId);
    await expect(speak(mateId, "Late")).rejects.toMatchObject({ code: "55000" });
    await expect(remove(mateId)).rejects.toMatchObject({ code: "not_found" });
    await expect(runner.run(owner("tenant_admin"), (repositories) =>
      repositories.worldSetup.setMateBody(seed.environment, mateId, null))).rejects.toMatchObject({ code: "not_found" });
    await expect(runner.run(owner("tenant_admin"), (repositories) => repositories.worldSetup.updateMate(seed.environment, mateId,
      { name: `${MARK}back`, identitySummary: "Back.", traits: [] }))).rejects.toMatchObject({ code: "not_found" });
  });

  it("closes the Mate's open movement loop and running Search, so the device is free for its next Mate", async () => {
    const mateId = await newMate("busy");
    await pool.query(`INSERT INTO app.movement_loop (organization_id, environment_id, provider_id, mate_id, budget, approval)
      VALUES ($1, $2, $3, $4, 3, 'live_world')`, [seed.organization, seed.environment, deviceId, mateId]);
    await pool.query(`INSERT INTO app.body_search (organization_id, environment_id, mate_id, provider_id, capability_name, goal)
      VALUES ($1, $2, $3, $4, 'look', 'Find the cat')`, [seed.organization, seed.environment, mateId, deviceId]);
    await remove(mateId);
    expect((await pool.query("SELECT end_reason FROM app.movement_loop WHERE mate_id = $1", [mateId])).rows).toEqual([{ end_reason: "stopped" }]);
    expect((await pool.query("SELECT status FROM app.body_search WHERE mate_id = $1", [mateId])).rows).toEqual([{ status: "stopped" }]);
  });

  it("is refused to anyone but the World's administrator, and outside the World", async () => {
    const mateId = await newMate("kept");
    for (const role of ["operator", "observer"] as const) await expect(remove(mateId, owner("tenant_admin", role))).rejects.toBeDefined();
    await expect(remove(mateId, owner("tenant_read"))).rejects.toBeDefined();
    await expect(remove(mateId, { ...owner("tenant_admin"), environmentIds: [randomUUID()] })).rejects.toBeDefined();
    expect(await removedAt(mateId)).toBeNull();
  });
});
