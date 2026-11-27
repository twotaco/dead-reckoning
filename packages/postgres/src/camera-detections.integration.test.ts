import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// Uses the hackathon seed tenant (always present after migrations).
const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});

// IDs used only by this test file.
const ids = Object.freeze({
  camera: "cd000000-0000-4000-8000-000000000001",
  otherEnv: "cd000000-0000-4000-8000-000000000002",
  otherOrg: "cd000000-0000-4000-8000-000000000003",
  otherCamera: "cd000000-0000-4000-8000-000000000004",
});
const NAME = "Camera detections test";

const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_read",
};

async function cleanup(pool: Pool) {
  await pool.query("DELETE FROM app.media_object WHERE environment_id = $1", [seed.environment]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [ids.camera]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [ids.otherCamera]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [ids.camera]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id IN ($1, $2)", [ids.camera, ids.otherCamera]);
  await pool.query("DELETE FROM app.provider WHERE id IN ($1, $2)", [ids.camera, ids.otherCamera]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherEnv]);
}

describeDatabase("Camera detections with clips — database", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query(
      "INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status) VALUES ($1, $2, $3, 'installed_device', $4, 'active')",
      [ids.camera, seed.organization, seed.environment, `${NAME} camera`],
    );
    await pool.query(
      `INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
       VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`,
      [ids.camera, seed.organization, seed.environment],
    );
    await pool.query(
      `INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
       VALUES ($1, $2, $3, 'onvif.event-observation', 'read')`,
      [seed.organization, seed.environment, ids.camera],
    );
    // A second environment (same org) used for the isolation test.
    await pool.query(
      "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)",
      [ids.otherEnv, seed.organization, `${NAME} other env`],
    );
    // A provider in the other environment, so observations there satisfy the FK.
    await pool.query(
      "INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status) VALUES ($1, $2, $3, 'installed_device', $4, 'active')",
      [ids.otherCamera, seed.organization, ids.otherEnv, `${NAME} other camera`],
    );
    await pool.query(
      `INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
       VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`,
      [ids.otherCamera, seed.organization, ids.otherEnv],
    );
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  async function insertObservation(providerOverride?: string): Promise<string> {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
         source_identity, source_time_status, observation_type, fact, idempotency_key)
       VALUES ($1, $2, $3, 'installed_device', 'camera-det-test', 'unavailable',
               'onvif.event-observation', '{"summary":"Motion."}'::jsonb, $4)
       RETURNING id`,
      [seed.organization, seed.environment, providerOverride ?? ids.camera, randomUUID()],
    );
    return String(result.rows[0]!.id);
  }

  async function insertClip(objectKey: string, observationId: string | null = null): Promise<string> {
    const mediaId = randomUUID();
    await pool.query(
      `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status, observation_id)
       VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', 1024, NULL, NOW(), 'available', $5)`,
      [mediaId, seed.organization, seed.environment, objectKey, observationId],
    );
    return mediaId;
  }

  it("inserts a clip with observation_id pointing to an observation in the same World", async () => {
    const obsId = await insertObservation();
    const key = `org/${seed.organization}/env/${seed.environment}/clips/${randomUUID()}.mp4`;
    await expect(insertClip(key, obsId)).resolves.toMatch(/^[0-9a-f-]{36}$/u);
  });

  it("rejects a clip whose observation_id belongs to a different World", async () => {
    const result = await pool.query<{ id: string }>(
      `INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
         source_identity, source_time_status, observation_type, fact, idempotency_key)
       VALUES ($1, $2, $3, 'installed_device', 'camera-det-test', 'unavailable',
               'onvif.event-observation', '{"summary":"Motion."}'::jsonb, $4)
       RETURNING id`,
      [seed.organization, ids.otherEnv, ids.otherCamera, randomUUID()],
    );
    // This observation is in otherEnv; the clip is in seed.environment → different World.
    const otherObsId = String(result.rows[0]!.id);
    const key = `org/${seed.organization}/env/${seed.environment}/clips/${randomUUID()}.mp4`;
    await expect(
      pool.query(
        `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status, observation_id)
         VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', 1024, NULL, NOW(), 'available', $5)`,
        [randomUUID(), seed.organization, seed.environment, key, otherObsId],
      )
    ).rejects.toThrow();
  });

  it("clipKeyForObservation returns the object key when a clip is linked", async () => {
    const obsId = await insertObservation();
    const mediaId = randomUUID();
    const key = `org/${seed.organization}/env/${seed.environment}/clips/${mediaId}.mp4`;
    await pool.query(
      `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status, observation_id)
       VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', 2048, NULL, NOW(), 'available', $5)`,
      [mediaId, seed.organization, seed.environment, key, obsId],
    );

    const result = await runner.run(owner, (repositories) =>
      repositories.channel.clipKeyForObservation(seed.environment, obsId),
    );
    expect(result).toBe(key);
  });

  it("clipKeyForObservation returns null when no clip is linked to the observation", async () => {
    const obsId = await insertObservation();
    const result = await runner.run(owner, (repositories) =>
      repositories.channel.clipKeyForObservation(seed.environment, obsId),
    );
    expect(result).toBeNull();
  });

  it("clipKeyForObservation rejects when queried from the wrong environment (tenant isolation)", async () => {
    const obsId = await insertObservation();
    const key = `org/${seed.organization}/env/${seed.environment}/clips/${randomUUID()}.mp4`;
    await pool.query(
      `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status, observation_id)
       VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', 512, NULL, NOW(), 'available', $5)`,
      [randomUUID(), seed.organization, seed.environment, key, obsId],
    );

    // A context scoped to a different environment (even same org) cannot see the clip.
    const wrongEnvCtx: VerifiedPrincipalContext = {
      ...owner,
      environmentIds: [ids.otherEnv],
    };
    await expect(
      runner.run(wrongEnvCtx, (repositories) =>
        repositories.channel.clipKeyForObservation(seed.environment, obsId),
      ),
    ).rejects.toThrow("outside the current principal scope");
  });

  it("clipKey returns the object key for a media id with a matching clip, and null for none", async () => {
    const obsId = await insertObservation();
    const mediaId = randomUUID();
    const key = `org/${seed.organization}/env/${seed.environment}/clips/${mediaId}.mp4`;
    await pool.query(
      `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status, observation_id)
       VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', 512, NULL, NOW(), 'available', $5)`,
      [mediaId, seed.organization, seed.environment, key, obsId],
    );

    const found = await runner.run(owner, (repositories) =>
      repositories.channel.clipKey(seed.environment, [mediaId]),
    );
    expect(found).toBe(key);

    const notFound = await runner.run(owner, (repositories) =>
      repositories.channel.clipKey(seed.environment, [randomUUID()]),
    );
    expect(notFound).toBeNull();

    const empty = await runner.run(owner, (repositories) =>
      repositories.channel.clipKey(seed.environment, []),
    );
    expect(empty).toBeNull();
  });

  it("migration 088 down section: drops observation_id column and restores rtsp-onvif version 1", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");

      // Apply Down Migration (destructive steps in a transaction we always roll back).
      await client.query(`DROP TRIGGER IF EXISTS media_object_observation_scope ON app.media_object`);
      await client.query(`DROP FUNCTION IF EXISTS app.media_object_observation_scope()`);
      await client.query(`DROP INDEX IF EXISTS app.media_object_observation_idx`);
      await client.query(`ALTER TABLE app.media_object DROP COLUMN IF EXISTS observation_id`);
      await client.query(`
        UPDATE catalog.connection_protocol
        SET version = 1,
            settings = settings - 'clipStreamPath' - 'clipSeconds' - 'maxClipMegabytes' - 'clipMegabytesPerDay'
        WHERE slug = 'rtsp-onvif'
      `);

      // Confirm column is gone.
      const col = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'app' AND table_name = 'media_object' AND column_name = 'observation_id'`,
      );
      expect(col.rows).toHaveLength(0);

      // Confirm version and settings reverted.
      const proto = await client.query<{ version: number; settings: Record<string, unknown> }>(
        "SELECT version, settings FROM catalog.connection_protocol WHERE slug = 'rtsp-onvif'",
      );
      expect(proto.rows[0]!.version).toBe(1);
      expect(proto.rows[0]!.settings).not.toHaveProperty("clipStreamPath");
      expect(proto.rows[0]!.settings).not.toHaveProperty("clipSeconds");
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }

    // Confirm Up Migration is still applied after rollback.
    const after = await pool.query<{ column_name: string }>(
      `SELECT column_name FROM information_schema.columns
       WHERE table_schema = 'app' AND table_name = 'media_object' AND column_name = 'observation_id'`,
    );
    expect(after.rows).toHaveLength(1);
  });
});
