import { readFileSync } from "node:fs";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

/**
 * Camera detections with clips, group 2: the clips a member plays from the Channel and the device page, read in the
 * member's own context, and migration 093's Down section. Runs only with POSTGRES_TEST_DATABASE_URL.
 */
const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;
const migration = (name: string) => readFileSync(new URL(`../migrations/${name}`, import.meta.url), "utf8");

const ids = Object.freeze({
  organization: "66000000-0000-4000-8000-000000000001",
  world: "66000000-0000-4000-8000-000000000002",
  otherWorld: "66000000-0000-4000-8000-000000000003",
  admin: "66000000-0000-4000-8000-000000000004",
  camera: "66000000-0000-4000-8000-000000000021",
  otherCamera: "66000000-0000-4000-8000-000000000022",
  still: "66000000-0000-4000-8000-000000000041",
  clip: "66000000-0000-4000-8000-000000000042",
  olderClip: "66000000-0000-4000-8000-000000000043",
  pendingClip: "66000000-0000-4000-8000-000000000044",
  otherClip: "66000000-0000-4000-8000-000000000045",
  detection: "66000000-0000-4000-8000-000000000051",
  mate: "66000000-0000-4000-8000-000000000061",
  newerClip: "66000000-0000-4000-8000-000000000046",
  older: "66000000-0000-4000-8000-000000000052",
  otherDetection: "66000000-0000-4000-8000-000000000053",
});

const member = (world: string): VerifiedPrincipalContext => ({
  principalId: ids.admin, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: ids.organization, environmentIds: [world], operation: "tenant_read",
});

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of ["pending_work", "media_object", "observation", "provider_capability", "embodiment", "mate", "installed_device", "provider", "membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Clips Org')", [ids.organization]);
  await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Clips World'), ($3, $2, 'Other Clips World')",
    [ids.world, ids.organization, ids.otherWorld]);
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'clips-admin')", [ids.admin]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);
  for (const [provider, world] of [[ids.camera, ids.world], [ids.otherCamera, ids.otherWorld]] as const) {
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Porch cam')",
      [provider, ids.organization, world]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`, [provider, ids.organization, world]);
  }
  await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
    VALUES ($1, $2, $3, 'Porch', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, ids.organization, ids.world]);
  await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
    [ids.organization, ids.world, ids.mate, ids.camera]);
  await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status)
    VALUES ($1, $2, $3, 'clips/world/still.jpg', 'still', 'image/jpeg', 'available')`, [ids.still, ids.organization, ids.world]);
  for (const [id, world, provider, media, receivedAt, summary] of [
    [ids.detection, ids.world, ids.camera, [ids.still], "2026-11-26T10:00:00Z", "Motion on the porch."],
    [ids.older, ids.world, ids.camera, [], "2026-11-26T08:00:00Z", ""],
    [ids.otherDetection, ids.otherWorld, ids.otherCamera, [], "2026-11-26T11:00:00Z", "Elsewhere."],
  ] as const) {
    await pool.query(`INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, media_ids, received_at, idempotency_key)
      VALUES ($1, $2, $3, $4, 'installed_device', 'clips', 'unavailable', 'onvif.event-observation', $5::jsonb, $6::jsonb, $7, $8)`,
    [id, ids.organization, world, provider, JSON.stringify(summary === "" ? {} : { summary }), JSON.stringify(media), receivedAt, `clips-${id}`]);
  }
  for (const [id, world, observation, status, offset] of [
    [ids.clip, ids.world, ids.detection, "available", 2.25],
    [ids.olderClip, ids.world, ids.older, "available", null],
    [ids.pendingClip, ids.world, ids.detection, "pending", null],
    [ids.otherClip, ids.otherWorld, ids.otherDetection, "available", 1],
  ] as const) {
    await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status,
        observation_id, captured_offset_seconds)
      VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', $5, $6, $7)`, [id, ids.organization, world, `clips/${id}.mp4`, status, observation, offset]);
  }
}

describeDatabase("clips a member plays (Camera detections with clips, group 2)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await createFixture(pool);
  });
  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  it("finds which of a line's media are available clips, in the World only", async () => {
    const found = await runner.run(member(ids.world), (repositories) =>
      repositories.channel.clipIds(ids.world, [ids.still, ids.clip, ids.pendingClip, ids.otherClip]));
    expect([...found]).toEqual([ids.clip]);
  });

  it("gives a clip's key and the seconds before its first frame, and nothing for a clip that isn't available here", async () => {
    const [clip, pending, foreign, still, notAnId] = await runner.run(member(ids.world), async (repositories) => [
      await repositories.channel.clip(ids.world, ids.clip),
      await repositories.channel.clip(ids.world, ids.pendingClip),
      await repositories.channel.clip(ids.world, ids.otherClip),
      await repositories.channel.clip(ids.world, ids.still),
      await repositories.channel.clip(ids.world, "not-an-id"),
    ]);
    expect(clip).toEqual({ objectKey: `clips/${ids.clip}.mp4`, startsAfterSeconds: 2.25 });
    expect([pending, foreign, still, notAnId]).toEqual([null, null, null, null]);
  });

  it("lists a device's clips newest first, each with its detection, its still and its delay", async () => {
    const clips = await runner.run(member(ids.world), (repositories) => repositories.channel.deviceClips(ids.world, ids.camera, 10));
    expect(clips).toEqual([
      { id: ids.clip, observationId: ids.detection, at: "2026-11-26T10:00:00.000Z", summary: "Motion on the porch.", stillId: ids.still, startsAfterSeconds: 2.25 },
      { id: ids.olderClip, observationId: ids.older, at: "2026-11-26T08:00:00.000Z", summary: "A detection.", stillId: null, startsAfterSeconds: null },
    ]);
    const limited = await runner.run(member(ids.world), (repositories) => repositories.channel.deviceClips(ids.world, ids.camera, 1));
    expect(limited.map((clip) => clip.id)).toEqual([ids.clip]);
  });

  it("never lists another World's device or clip", async () => {
    const [foreignDevice, malformed] = await runner.run(member(ids.world), async (repositories) => [
      await repositories.channel.deviceClips(ids.world, ids.otherCamera, 10),
      await repositories.channel.deviceClips(ids.world, "not-an-id", 10),
    ]);
    expect(foreignDevice).toEqual([]);
    expect(malformed).toEqual([]);
  });

  it("gives each cited detection its clip and the Mate whose Body took it, in the World only (Requirement 5.5)", async () => {
    const found = await runner.run(member(ids.world), (repositories) =>
      repositories.channel.detectionClips(ids.world, [ids.detection, ids.older, ids.otherDetection, ids.still, "not-an-id", ids.detection]));
    expect(Object.fromEntries(found)).toEqual({
      [ids.detection]: { clipId: ids.clip, mateId: ids.mate },
      [ids.older]: { clipId: ids.olderClip, mateId: ids.mate },
    });
    expect(await runner.run(member(ids.world), (repositories) => repositories.channel.detectionClips(ids.world, []))).toEqual(new Map());
  });

  it("gives a detection's newest available clip, never a pending one", async () => {
    await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status, observation_id, created_at)
      VALUES ($1, $2, $3, 'clips/newer.mp4', 'clip', 'video/mp4', 'available', $4, now() + interval '1 minute')`,
    [ids.newerClip, ids.organization, ids.world, ids.detection]);
    try {
      const found = await runner.run(member(ids.world), (repositories) => repositories.channel.detectionClips(ids.world, [ids.detection]));
      expect(found.get(ids.detection)).toEqual({ clipId: ids.newerClip, mateId: ids.mate });
    } finally {
      await pool.query("DELETE FROM app.media_object WHERE id = $1", [ids.newerClip]);
    }
  });

  it("gives no detection clip from a sense the owner hid", async () => {
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, hidden_by_owner)
      VALUES ($1, $2, $3, 'onvif.event-observation', 'read', true)`, [ids.organization, ids.world, ids.camera]);
    try {
      expect(await runner.run(member(ids.world), (repositories) => repositories.channel.detectionClips(ids.world, [ids.detection]))).toEqual(new Map());
    } finally {
      await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [ids.camera]);
    }
  });

  it("lists no clip from a sense the owner hid or switched off", async () => {
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, hidden_by_owner)
      VALUES ($1, $2, $3, 'onvif.event-observation', 'read', true)`, [ids.organization, ids.world, ids.camera]);
    try {
      expect(await runner.run(member(ids.world), (repositories) => repositories.channel.deviceClips(ids.world, ids.camera, 10))).toEqual([]);
      await pool.query("UPDATE app.provider_capability SET hidden_by_owner = false, owner_enabled = false WHERE provider_id = $1", [ids.camera]);
      expect(await runner.run(member(ids.world), (repositories) => repositories.channel.deviceClips(ids.world, ids.camera, 10))).toEqual([]);
      await pool.query("UPDATE app.provider_capability SET owner_enabled = true WHERE provider_id = $1", [ids.camera]);
      expect(await runner.run(member(ids.world), (repositories) => repositories.channel.deviceClips(ids.world, ids.camera, 10))).toHaveLength(2);
    } finally {
      await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [ids.camera]);
    }
  });

  it("migration 093's Down section restores 074's app.agent_read_events and drops app.agent_clip_keys", async () => {
    const text = migration("1762100000093_agent_reads_see_clips.sql");
    const down = text.slice(text.indexOf("-- Down Migration"));
    const original = migration("1762100000074_board_voice_and_motion.sql");
    const start = original.indexOf("CREATE OR REPLACE FUNCTION app.agent_read_events(");
    const from074 = original.slice(start, start + original.slice(start).indexOf("\n$$;") + 4);
    const body = (sql: string) => sql.slice(sql.indexOf("AS $$") + 5, sql.lastIndexOf("$$;")).trim();
    const source = async (client: { query: Pool["query"] }) => String((await client.query(
      "SELECT prosrc FROM pg_proc WHERE oid = 'app.agent_read_events(bigint, integer)'::regprocedure")).rows[0].prosrc).trim();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      expect(await source(client)).toContain("'clipKeys'");
      await client.query(down);
      expect(await source(client)).toBe(body(from074));
      expect((await client.query("SELECT to_regprocedure('app.agent_clip_keys(uuid, uuid, jsonb)') AS gone")).rows[0].gone).toBeNull();
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
    expect((await pool.query("SELECT to_regprocedure('app.agent_clip_keys(uuid, uuid, jsonb)') AS here")).rows[0].here).not.toBeNull();
  });

  it("migration 093 changes no table, policy or grant", () => {
    const up = migration("1762100000093_agent_reads_see_clips.sql").split("-- Down Migration")[0]!;
    expect(up).not.toMatch(/\b(CREATE|ALTER|DROP) (TABLE|POLICY)\b|\bGRANT\b/u);
  });
});

/** The seed World's character agent, as the Channel's work runs a Mate's turn. */
const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  camera: "66000000-0000-4000-8000-000000000071",
  detection: "66000000-0000-4000-8000-000000000072",
  clip: "66000000-0000-4000-8000-000000000073",
});

describeDatabase("a Mate's own clips, read as the character agent (Camera detections with clips, Requirement 5.4)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const asAgent: VerifiedPrincipalContext = {
    principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
    environmentIds: [seed.environment], operation: "character_write",
  };
  const remove = async () => {
    await pool.query("DELETE FROM app.media_object WHERE id = $1", [seed.clip]);
    await pool.query("DELETE FROM app.observation WHERE id = $1", [seed.detection]);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [seed.camera]);
    await pool.query("DELETE FROM app.provider WHERE id = $1", [seed.camera]);
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    runner = new PgTenantTransactionRunner(pool);
    await remove();
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Clips test cam')",
      [seed.camera, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`, [seed.camera, seed.organization, seed.environment]);
    await pool.query(`INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, $4, 'installed_device', 'clips', 'unavailable', 'onvif.event-observation', '{"summary":"Motion."}'::jsonb, $5)`,
    [seed.detection, seed.organization, seed.environment, seed.camera, `clips-${seed.detection}`]);
    await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status, observation_id)
      VALUES ($1, $2, $3, 'clips/seed.mp4', 'clip', 'video/mp4', 'available', $4)`, [seed.clip, seed.organization, seed.environment, seed.detection]);
  });
  afterAll(async () => {
    await remove();
    await pool.end();
  });

  it("reads its Body's clips under the character agent's own context, as every Mate turn does", async () => {
    const clips = await runner.run(asAgent, (repositories) => repositories.channel.deviceClips(seed.environment, seed.camera, 3));
    expect(clips.map((clip) => [clip.id, clip.observationId, clip.summary])).toEqual([[seed.clip, seed.detection, "Motion."]]);
  });
});

describeDatabase("a registry entry's default for a path setting (Camera detections with clips, Requirement 7.7)", () => {
  let pool: Pool;
  beforeAll(() => { pool = new Pool({ connectionString: databaseUrl, max: 2 }); });
  afterAll(async () => { await pool.end(); });

  /** Gives the camera model's one way these defaults, in a transaction that is always rolled back; the error, if refused. */
  const tryDefaults = async (defaults: Record<string, unknown>): Promise<string | null> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(`UPDATE catalog.device_model
        SET connections = jsonb_set(connections, '{0,defaults}', (connections->0->'defaults') || $1::jsonb)
        WHERE slug = 'tplink-tapo-c520ws'`, [JSON.stringify(defaults)]);
      return null;
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  };

  it("takes a non-empty text default for clipStreamPath, and numbers in range for the other clip settings", async () => {
    expect(await tryDefaults({ clipStreamPath: "stream1" })).toBeNull();
    expect(await tryDefaults({ clipStreamPath: "Streaming/Channels/102", clipSeconds: 20, clipMegabytesPerDay: 0 })).toBeNull();
  });

  it("refuses an empty, spaced or numeric path, and text or an out-of-range number for any other setting", async () => {
    for (const bad of ["", "  ", "stream 1", 5]) {
      expect(await tryDefaults({ clipStreamPath: bad })).toMatch(/must be a path/u);
    }
    expect(await tryDefaults({ clipSeconds: "ten" })).toMatch(/must be a number/u);
    expect(await tryDefaults({ maxClipMegabytes: 500 })).toMatch(/outside its range/u);
  });

  it("migration 094's Down section restores 080's catalog.check_gateway_ways", async () => {
    const text = migration("1762100000094_a_path_setting_takes_text.sql");
    const down = text.slice(text.indexOf("-- Down Migration"));
    const original = migration("1762100000080_a_mate_learns_its_own_body.sql");
    const start = original.indexOf("CREATE OR REPLACE FUNCTION catalog.check_gateway_ways()");
    const from080 = original.slice(start, start + original.slice(start).indexOf("\n$$;") + 4);
    const body = (sql: string) => sql.slice(sql.indexOf("AS $$") + 5, sql.lastIndexOf("$$;")).trim();
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query(down);
      const restored = await client.query("SELECT prosrc FROM pg_proc WHERE oid = 'catalog.check_gateway_ways()'::regprocedure");
      expect(String(restored.rows[0].prosrc).trim()).toBe(body(from080));
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });
});
