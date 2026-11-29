import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

/**
 * Camera detections with clips, Requirement 9: the clip a visitor may play is one a public line shows, read as the public
 * World's viewer. Runs only with POSTGRES_TEST_DATABASE_URL.
 */
const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// A made-up Organization with two Worlds, used by no other test file.
const ids = Object.freeze({
  organization: "67000000-0000-4000-8000-000000000001",
  world: "67000000-0000-4000-8000-000000000002",
  otherWorld: "67000000-0000-4000-8000-000000000003",
  viewer: "67000000-0000-4000-8000-000000000004",
  camera: "67000000-0000-4000-8000-000000000021",
  otherCamera: "67000000-0000-4000-8000-000000000022",
  mate: "67000000-0000-4000-8000-000000000061",
  otherMate: "67000000-0000-4000-8000-000000000062",
  detection: "67000000-0000-4000-8000-000000000051",
  quietDetection: "67000000-0000-4000-8000-000000000052",
  otherDetection: "67000000-0000-4000-8000-000000000053",
  still: "67000000-0000-4000-8000-000000000041",
  shared: "67000000-0000-4000-8000-000000000042",
  earlyShared: "67000000-0000-4000-8000-000000000043",
  detectionClip: "67000000-0000-4000-8000-000000000044",
  olderDetectionClip: "67000000-0000-4000-8000-000000000045",
  quietClip: "67000000-0000-4000-8000-000000000046",
  otherClip: "67000000-0000-4000-8000-000000000047",
  pendingShared: "67000000-0000-4000-8000-000000000048",
});

/** The public World's viewer, as `publicViewerFromEnvironment` builds it. */
const viewer = (world: string = ids.world): VerifiedPrincipalContext => ({
  principalId: ids.viewer, principalType: "interactive_user", organizationRole: "observer",
  organizationId: ids.organization, environmentIds: [world], operation: "tenant_read",
});

// Lines from 09:00 on 20 November 2026; the Channel is public from 09:30.
const at = (minute: number) => new Date(Date.UTC(2026, 10, 20, 9, minute)).toISOString();
const FROM = at(30);

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of ["pending_work", "channel_message", "media_object", "observation", "provider_capability", "embodiment", "mate", "installed_device", "provider", "membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.viewer]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Public Clips Org')", [ids.organization]);
  await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Public Clips World'), ($3, $2, 'Other Public Clips World')",
    [ids.world, ids.organization, ids.otherWorld]);
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'public-clips-viewer')", [ids.viewer]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'observer')", [ids.organization, ids.viewer]);
  for (const [provider, world] of [[ids.camera, ids.world], [ids.otherCamera, ids.otherWorld]] as const) {
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Deck cam')",
      [provider, ids.organization, world]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`, [provider, ids.organization, world]);
  }
  for (const [mate, name] of [[ids.mate, "Deep Focus"], [ids.otherMate, "Pebble"]] as const) {
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [mate, ids.organization, ids.world, name]);
  }
  // Deep Focus's Body is the deck camera; Pebble has none.
  await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
    [ids.organization, ids.world, ids.mate, ids.camera]);
  await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status)
    VALUES ($1, $2, $3, 'public-clips/still.jpg', 'still', 'image/jpeg', 'available')`, [ids.still, ids.organization, ids.world]);
  for (const [id, world, provider] of [
    [ids.detection, ids.world, ids.camera],
    [ids.quietDetection, ids.world, ids.camera],
    [ids.otherDetection, ids.otherWorld, ids.otherCamera],
  ] as const) {
    await pool.query(`INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, media_ids, idempotency_key)
      VALUES ($1, $2, $3, $4, 'installed_device', 'public-clips', 'unavailable', 'onvif.event-observation', '{}'::jsonb, '[]'::jsonb, $5)`,
    [id, ids.organization, world, provider, `public-clips-${id}`]);
  }
  for (const [id, world, observation, status, minute] of [
    [ids.shared, ids.world, null, "available", 0],
    [ids.earlyShared, ids.world, null, "available", 0],
    [ids.pendingShared, ids.world, null, "pending", 0],
    [ids.olderDetectionClip, ids.world, ids.detection, "available", 0],
    [ids.detectionClip, ids.world, ids.detection, "available", 1],
    [ids.quietClip, ids.world, ids.quietDetection, "available", 0],
    [ids.otherClip, ids.otherWorld, ids.otherDetection, "available", 0],
  ] as const) {
    await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status,
        observation_id, captured_offset_seconds, created_at)
      VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', $5, $6, 2.5, $7)`,
    [id, ids.organization, world, `public-clips/${id}.mp4`, status, observation, at(minute)]);
  }
  const say = (mate: string, minute: number, media: readonly string[], cites: readonly string[], world: string = ids.world) =>
    pool.query(`INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_mate_id, sender_label, body,
        media_ids, observation_ids, created_at)
      VALUES ($1, $2, 'mate', $3, 'Mate', 'Look.', $4::uuid[], $5::uuid[], $6)`,
    [ids.organization, world, world === ids.world ? mate : null, media, cites, at(minute)]);
  await say(ids.mate, 10, [ids.earlyShared], []);
  await say(ids.mate, 40, [ids.shared, ids.still, ids.pendingShared], [ids.detection]);
  // A detection another Mate cites: its clip was taken by Deep Focus's Body, not Pebble's.
  await say(ids.otherMate, 45, [], [ids.quietDetection]);
}

describeDatabase("clips a visitor plays on a public line (Camera detections with clips, Requirement 9)", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const publicClip = (clipId: string, from: string = FROM, world: string = ids.world) =>
    runner.run(viewer(world), (repositories) => repositories.channel.publicClipKey(world, clipId, from));

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await createFixture(pool);
  });
  afterAll(async () => {
    await removeFixture(pool);
    await pool.end();
  });

  it("gives a clip a public line carries, with the seconds before its first frame", async () => {
    expect(await publicClip(ids.shared)).toEqual({ objectKey: `public-clips/${ids.shared}.mp4`, startsAfterSeconds: 2.5 });
  });

  it("gives a detection's newest clip on its own Mate's public line, and not an older clip of the same detection", async () => {
    expect(await publicClip(ids.detectionClip)).toEqual({ objectKey: `public-clips/${ids.detectionClip}.mp4`, startsAfterSeconds: 2.5 });
    expect(await publicClip(ids.olderDetectionClip)).toBeNull();
  });

  it("gives no clip that only a line before the public time shows, and none once the time moves past its line", async () => {
    expect(await publicClip(ids.earlyShared)).toBeNull();
    expect(await publicClip(ids.shared, at(50))).toBeNull();
    expect(await publicClip(ids.detectionClip, at(50))).toBeNull();
    expect(await publicClip(ids.earlyShared, at(0))).not.toBeNull();
  });

  it("gives no clip of a detection that only another Mate's line cites", async () => {
    expect(await publicClip(ids.quietClip)).toBeNull();
  });

  it("gives nothing for a still, a clip that isn't available, another World's clip, or a malformed id", async () => {
    expect(await publicClip(ids.still)).toBeNull();
    expect(await publicClip(ids.pendingShared)).toBeNull();
    expect(await publicClip(ids.otherClip)).toBeNull();
    expect(await publicClip("not-an-id")).toBeNull();
  });

  it("gives no detection clip from a sense the owner hid or switched off, while a clip the line carries stays", async () => {
    await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind, hidden_by_owner)
      VALUES ($1, $2, $3, 'onvif.event-observation', 'read', true)`, [ids.organization, ids.world, ids.camera]);
    try {
      expect(await publicClip(ids.detectionClip)).toBeNull();
      await pool.query("UPDATE app.provider_capability SET hidden_by_owner = false, owner_enabled = false WHERE provider_id = $1", [ids.camera]);
      expect(await publicClip(ids.detectionClip)).toBeNull();
      expect(await publicClip(ids.shared)).not.toBeNull();
    } finally {
      await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [ids.camera]);
    }
  });
});
