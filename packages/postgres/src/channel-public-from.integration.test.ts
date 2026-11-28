import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";

import fc from "fast-check";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { NOT_A_TIME, validChannelPublicFrom } from "./world-setup-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const MIGRATION = new URL("../migrations/1762100000095_channel_public_from.sql", import.meta.url);

// A made-up Organization with two Worlds and two people, used by no other test file.
const ids = Object.freeze({
  organization: "cc700000-0000-4000-8000-000000000001",
  world: "cc700000-0000-4000-8000-000000000002",
  pagingWorld: "cc700000-0000-4000-8000-000000000003",
  owner: "cc700000-0000-4000-8000-000000000011",
  viewer: "cc700000-0000-4000-8000-000000000012",
  mate: "cc700000-0000-4000-8000-000000000021",
  pagingMate: "cc700000-0000-4000-8000-000000000022",
  lamp: "cc700000-0000-4000-8000-000000000031",
});
// The hackathon seed's World, which exists before this story's migration runs.
const SEED_WORLD = "f6f357b8-490c-437a-83ea-f0fb88a421de";
const ACTION = "lamp.action.colour";
const NAME = "Channel public from test";

/** The public World's viewer, as `publicViewerFromEnvironment` builds it. */
const viewer = (world: string = ids.world): VerifiedPrincipalContext => ({
  principalId: ids.viewer, principalType: "interactive_user", organizationRole: "observer",
  organizationId: ids.organization, environmentIds: [world], operation: "tenant_read",
});
const owner = (world: string = ids.world): VerifiedPrincipalContext => ({
  principalId: ids.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: ids.organization, environmentIds: [world], operation: "tenant_admin",
});

const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 9, minute)).toISOString();

describeDatabase("Choose when the Channel is public: the database", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  async function say(body: string, createdAt: string, extra: Readonly<{ mediaIds?: string[]; world?: string; mate?: string }> = {}): Promise<string> {
    const result = await pool.query(`INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_mate_id, sender_label,
        body, media_ids, created_at)
      VALUES ($1, $2, 'mate', $3, 'Pebble', $4, $5::uuid[], $6) RETURNING id`,
    [ids.organization, extra.world ?? ids.world, extra.mate ?? ids.mate, body, extra.mediaIds ?? [], createdAt]);
    return String(result.rows[0].id);
  }

  async function still(): Promise<string> {
    const id = randomUUID();
    await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status)
      VALUES ($1, $2, $3, $4, 'still', 'image/jpeg', 'available')`, [id, ids.organization, ids.world, `channel-public-test/${id}.jpg`]);
    return id;
  }

  /** An action of the Mate's on a line, whose result is an Observation that shows a still. */
  async function act(onLine: string, approval: "pending" | "approved", picture: string): Promise<void> {
    const observation = await pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, media_ids, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'channel-public-test', 'unavailable', 'lamp.reading.picture', '{"value":"1"}'::jsonb,
        jsonb_build_array($4::text), $5) RETURNING id`,
    [ids.organization, ids.world, ids.lamp, picture, `${NAME} ${randomUUID()}`]);
    await pool.query(`
      INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by, purpose, parameters,
                                     stopping_condition, intended_result, approval_status, approval, command, command_status, outcome,
                                     finished_at, channel_message_id, result_observation_id)
      SELECT $1, $2, $3, c.id, $4::uuid, 'mate', 'test', '{}', '{}', '{}', $5,
             CASE WHEN $5 = 'approved' THEN '{}'::jsonb END, '{"action":"colour"}',
             CASE WHEN $5 = 'approved' THEN 'sent' ELSE 'not_claimed' END, CASE WHEN $5 = 'approved' THEN 'successful' END,
             CASE WHEN $5 = 'approved' THEN now() END, $6::uuid, $7::uuid
      FROM app.provider_capability AS c WHERE c.provider_id = $3 AND c.name = $8`,
    [ids.organization, ids.world, ids.lamp, ids.mate, approval, onLine, String(observation.rows[0].id), ACTION]);
  }

  const publicStill = (mediaId: string, from: string) =>
    runner.run(viewer(), (repositories) => repositories.channel.publicStillKey(ids.world, mediaId, from));

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, $2)", [ids.organization, NAME]);
    for (const [world, slug] of [[ids.world, "channel-public-test-one"], [ids.pagingWorld, "channel-public-test-two"]] as const) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name, slug) VALUES ($1, $2, $3, $3)", [world, ids.organization, slug]);
    }
    for (const [person, role] of [["owner", "administrator"], ["viewer", "observer"]] as const) {
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids[person], `channel-public-test-${person}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, $3)", [ids.organization, ids[person], role]);
    }
    for (const [mate, world] of [[ids.mate, ids.world], [ids.pagingMate, ids.pagingWorld]] as const) {
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, 'Pebble', '{}'::jsonb, '{}'::jsonb)`, [mate, ids.organization, world]);
    }
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'active')`, [ids.lamp, ids.organization, ids.world, `${NAME} lamp`]);
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                      VALUES ($1, $2, $3, $4, 'physical_action')`, [ids.organization, ids.world, ids.lamp, ACTION]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("gives a new World its creation time, and left every World that existed before the migration private", async () => {
    const created = await pool.query<{ created_at: Date; channel_public_from: Date | null }>(
      "SELECT created_at, channel_public_from FROM app.environment WHERE id = $1", [ids.world]);
    expect(created.rows[0]!.channel_public_from?.toISOString()).toBe(created.rows[0]!.created_at.toISOString());
    const seeded = await pool.query<{ channel_public_from: Date | null }>("SELECT channel_public_from FROM app.environment WHERE id = $1", [SEED_WORLD]);
    expect(seeded.rows).toEqual([{ channel_public_from: null }]);
    // The snapshot carries both, as ISO times.
    const snapshot = await runner.run(viewer(), (repositories) => repositories.world.loadWorkspace(ids.world));
    expect(snapshot?.environment.createdAt).toBe(created.rows[0]!.created_at.toISOString());
    expect(snapshot?.environment.channelPublicFrom).toBe(created.rows[0]!.created_at.toISOString());
  });

  it("lets the owner set the time or make the Channel private, refuses a bad time, and refuses anyone else", async () => {
    await runner.run(owner(), (repositories) => repositories.worldSetup.setChannelPublicFrom(ids.world, "2026-11-20T18:30:00+09:00"));
    const read = () => runner.run(viewer(), (repositories) => repositories.world.loadWorkspace(ids.world)).then((snapshot) => snapshot?.environment.channelPublicFrom);
    expect(await read()).toBe("2026-11-20T09:30:00.000Z");
    await runner.run(owner(), (repositories) => repositories.worldSetup.setChannelPublicFrom(ids.world, null));
    expect(await read()).toBeNull();
    await runner.run(owner(), (repositories) => repositories.worldSetup.setChannelPublicFrom(ids.world, "2026-11-20T09:30:00Z"));
    for (const bad of ["yesterday", "2026-11-20", "2026-11-20T09:30", "2026-11-20T25:30:00Z", "2026-02-31T00:00Z", "2026-11-20T24:00Z", ""]) {
      await expect(runner.run(owner(), (repositories) => repositories.worldSetup.setChannelPublicFrom(ids.world, bad))).rejects.toThrow(NOT_A_TIME);
    }
    expect(await read()).toBe("2026-11-20T09:30:00.000Z");
    // A visitor's read-only session cannot change it.
    await expect(runner.run(viewer(), (repositories) => repositories.worldSetup.setChannelPublicFrom(ids.world, null))).rejects.toThrow();
    expect(await read()).toBe("2026-11-20T09:30:00.000Z");
  });

  it("checks a time before it reaches the database", () => {
    expect(validChannelPublicFrom("2026-11-20T18:30+09:00")).toBe("2026-11-20T09:30:00.000Z");
    expect(validChannelPublicFrom(" 2026-11-20T09:30:00.123Z ")).toBe("2026-11-20T09:30:00.123Z");
    expect(validChannelPublicFrom("2028-02-29T23:59:59+14:00")).toBe("2028-02-29T09:59:59.000Z");
    for (const bad of [null, 17, "2026-11-20 09:30Z", "Fri, 20 Nov 2026 09:30:00 GMT", "2026-11-20T09:30:00",
      // Days and times that don't exist would roll over to another one.
      "2026-02-31T00:00Z", "2026-02-29T12:00Z", "2026-04-31T12:00+09:00", "2026-13-01T00:00Z", "2026-11-20T24:00Z",
      "2026-11-20T23:60Z", "2026-11-20T23:59:60Z", "2026-11-20T12:00+24:00"]) {
      expect(() => validChannelPublicFrom(bad)).toThrow(NOT_A_TIME);
    }
  });

  it("gives the still of a line or of an action on a line at or after the time, and no other still", async () => {
    const early = await still();
    const late = await still();
    const actionEarly = await still();
    const actionLate = await still();
    const pendingLate = await still();
    const onNoLine = await still();
    await say("An early picture.", at(10), { mediaIds: [early] });
    await say("A later picture.", at(40), { mediaIds: [late] });
    await act(await say("I'll set the lamp early.", at(11)), "approved", actionEarly);
    await act(await say("I'll set the lamp later.", at(41)), "approved", actionLate);
    await act(await say("May I set the lamp?", at(42)), "pending", pendingLate);
    const from = at(30);
    expect(await publicStill(late, from)).toBe(`channel-public-test/${late}.jpg`);
    expect(await publicStill(actionLate, from)).toBe(`channel-public-test/${actionLate}.jpg`);
    expect(await publicStill(early, from)).toBeNull();
    expect(await publicStill(actionEarly, from)).toBeNull();
    expect(await publicStill(pendingLate, from)).toBeNull();
    expect(await publicStill(onNoLine, from)).toBeNull();
    expect(await publicStill(randomUUID(), from)).toBeNull();
    expect(await publicStill("not-an-id", from)).toBeNull();
    // A line exactly at the time is public; from the start, the early ones are too.
    expect(await publicStill(late, at(40))).not.toBeNull();
    expect(await publicStill(early, at(0))).not.toBeNull();
    expect(await publicStill(actionEarly, at(0))).not.toBeNull();
  });

  it("gives no action picture for an action on a line that is not a Mate's", async () => {
    const picture = await still();
    const cardLine = (await pool.query(`INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_label, body, created_at)
      VALUES ($1, $2, 'card', 'Lamp', 'The lamp changed colour.', $3) RETURNING id`, [ids.organization, ids.world, at(45)])).rows[0].id as string;
    await act(cardLine, "approved", picture);
    expect(await publicStill(picture, at(0))).toBeNull();
  });

  it("pages back to exactly the lines at or after the time, in order, with no repeats, and says no more at the time (Property 2)", async () => {
    // 50 lines a minute apart, in one World of their own.
    const made: { id: string; sequence: number; minute: number }[] = [];
    for (let minute = 0; minute < 50; minute += 1) {
      const id = await say(`Line at ${minute}.`, at(minute), { world: ids.pagingWorld, mate: ids.pagingMate });
      const row = await pool.query<{ sequence: string }>("SELECT sequence FROM app.channel_message WHERE id = $1", [id]);
      made.push({ id, sequence: Number(row.rows[0]!.sequence), minute });
    }
    const newest = made.at(-1)!.sequence + 1;
    await fc.assert(fc.asyncProperty(fc.integer({ min: -5, max: 55 }), fc.integer({ min: 1, max: 12 }), async (minute, limit) => {
      const from = at(minute);
      const seen: string[] = [];
      let before = newest;
      for (let pages = 0; pages < 100; pages += 1) {
        const page = await runner.run(viewer(ids.pagingWorld), (repositories) =>
          repositories.channel.channelBefore(ids.pagingWorld, before, limit, from));
        seen.unshift(...page.lines.map((line) => line.id));
        for (const line of page.lines) expect(Date.parse(line.createdAt)).toBeGreaterThanOrEqual(Date.parse(from));
        if (!page.more) break;
        before = page.lines[0]!.sequence;
      }
      expect(seen).toEqual(made.filter((line) => line.minute >= minute).map((line) => line.id));
    }), { numRuns: 25 });
    // Without a time, paging is as it was.
    const all = await runner.run(viewer(ids.pagingWorld), (repositories) => repositories.channel.channelBefore(ids.pagingWorld, newest, 60));
    expect(all.lines).toHaveLength(50);
    expect(all.more).toBe(false);
  });

  it("drops the column in its Down Migration, and adds no policy or grant", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const up = sql.slice(0, sql.indexOf("-- Down Migration"));
    expect(up).not.toMatch(/\b(POLICY|GRANT|REVOKE)\b/iu);
    const down = sql.slice(sql.indexOf("-- Down Migration"));
    const column = "SELECT 1 FROM information_schema.columns WHERE table_schema = 'app' AND table_name = 'environment' AND column_name = 'channel_public_from'";
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL lock_timeout = '30s'");
      expect((await client.query(column)).rowCount).toBe(1);
      await client.query(down);
      expect((await client.query(column)).rowCount).toBe(0);
    } finally {
      // Rolled back, so the shared test database keeps the column every other test reads.
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
    expect((await pool.query(column)).rowCount).toBe(1);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const worlds = [ids.world, ids.pagingWorld];
  await pool.query("DELETE FROM app.action_record WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.channel_message WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.observation WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.media_object WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.provider_capability WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.provider WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.mate WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.environment WHERE id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.owner, ids.viewer]]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}
