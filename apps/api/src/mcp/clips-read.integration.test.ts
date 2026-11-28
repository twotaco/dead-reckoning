/**
 * Camera detections with clips, Requirement 6, end to end: read_events_since names the clips linked to an
 * Observation by id for any connection that may read it, and links them only with see_pictures, as it links a still.
 * Runs only when POSTGRES_TEST_DATABASE_URL points at an isolated PostgreSQL with every migration applied.
 */

import { randomBytes } from "node:crypto";
import { randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { AgentConnectionService, AgentTenantTransactionRunner, PgTenantTransactionRunner, createCredentialPepper, type AgentSession } from "@dead-reckoning/postgres";

import { ReadTools } from "./read-tools.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "65000000-0000-4000-8000-000000000001",
  world: "65000000-0000-4000-8000-000000000002",
  admin: "65000000-0000-4000-8000-000000000004",
  camera: "65000000-0000-4000-8000-000000000021",
  mate: "65000000-0000-4000-8000-000000000031",
  still: "65000000-0000-4000-8000-000000000041",
  clip: "65000000-0000-4000-8000-000000000042",
  pending: "65000000-0000-4000-8000-000000000043",
  observation: "65000000-0000-4000-8000-000000000051",
  quiet: "65000000-0000-4000-8000-000000000052",
  line: "65000000-0000-4000-8000-000000000061",
});
const STILL_KEY = "clips-read/world/still.jpg";
const CLIP_KEY = "clips-read/world/clip.mp4";
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

async function removeFixture(pool: Pool): Promise<void> {
  for (const table of [
    "channel_message", "media_object", "observation", "provider_capability", "installed_device", "provider", "mate",
    "agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection",
  ]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  }
  await pool.query("DELETE FROM app.service_principal_environment WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.service_principal WHERE organization_id = $1", [ids.organization]);
  for (const table of ["membership", "environment"]) await pool.query(`DELETE FROM app.${table} WHERE organization_id = $1`, [ids.organization]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Clips Read Org')", [ids.organization]);
  await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Clips Read World')", [ids.world, ids.organization]);
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'clips-read-admin')", [ids.admin]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);
  await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', 'Porch cam')",
    [ids.camera, ids.organization, ids.world]);
  await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
    VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`, [ids.camera, ids.organization, ids.world]);
  await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
    VALUES ($1, $2, $3, 'Porch', '{}'::jsonb, '{"memories":[]}'::jsonb)`, [ids.mate, ids.organization, ids.world]);
  await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status)
    VALUES ($1, $2, $3, $4, 'still', 'image/jpeg', 'available')`, [ids.still, ids.organization, ids.world, STILL_KEY]);
  // A detection with its still, and one with neither still nor clip.
  for (const [id, media, key] of [[ids.observation, [ids.still], "clips-read-1"], [ids.quiet, [], "clips-read-2"]] as const) {
    await pool.query(`INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, media_ids, idempotency_key)
      VALUES ($1, $2, $3, $4, 'installed_device', 'clips-read', 'unavailable', 'onvif.event-observation',
        '{"summary":"Motion on the porch."}'::jsonb, $5::jsonb, $6)`,
    [id, ids.organization, ids.world, ids.camera, JSON.stringify(media), key]);
  }
  // Its clip, linked to it after it was written, and a clip still uploading, which nobody is given.
  for (const [id, key, status] of [[ids.clip, CLIP_KEY, "available"], [ids.pending, "clips-read/world/pending.mp4", "pending"]] as const) {
    await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status, observation_id)
      VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', $5, $6)`, [id, ids.organization, ids.world, key, status, ids.observation]);
  }
  // A Mate's line that showed the still and the clip.
  await pool.query(`INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_label,
      wake_reason, body, media_ids)
    VALUES ($1, $2, $3, 'mate', $4, 'Porch', 'member', 'Here it is.', $5::uuid[])`,
  [ids.line, ids.organization, ids.world, ids.mate, [ids.still, ids.clip]]);
}

type Event = { type: string; observationId?: string; mediaIds?: string[]; pictureUrls?: string[]; clipUrls?: string[]; clipKeys?: unknown };

describePostgres("read_events_since and clips (Camera detections with clips, Requirement 6)", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 4 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
  const signed: string[] = [];
  const tools = new ReadTools({
    runner: agentRunner,
    gatewayOnlineMs: 600_000,
    pictures: {
      sign: async (key, seconds, contentType) => {
        signed.push(key);
        return `https://signed.test/${key}?expires=${seconds}${contentType === undefined ? "" : `&type=${contentType}`}`;
      },
    },
  });
  const connect = async (permissions: string[]) => (await connections.create(adminSession, {
    setupSubmissionId: randomUUID(), agentName: "Clips agent", environmentId: ids.world, permissions,
    credentialExpiresAt: new Date(Date.now() + 3600_000),
  })).credential!.consume();
  const events = async (permissions: string[]) => {
    const result = await tools.run({ credential: await connect(permissions), args: { tool: "read_events_since", cursor: null, limit: 500 } });
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    return result.value.events as Event[];
  };

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(() => { signed.length = 0; });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("names an Observation's available clips in its mediaIds, with no link and no key, without see_pictures", async () => {
    const observations = (await events(["read_diagnostics"])).filter((event) => event.type === "observation");
    expect(observations.find((event) => event.observationId === ids.observation)).toMatchObject({ mediaIds: [ids.still, ids.clip] });
    expect(observations.find((event) => event.observationId === ids.quiet)).toMatchObject({ mediaIds: [] });
    for (const event of observations) {
      expect(event.clipUrls).toBeUndefined();
      expect(event.pictureUrls).toBeUndefined();
      expect(event.clipKeys).toBeUndefined();
    }
    expect(signed).toEqual([]);
  });

  it("links the clip, as it links the still, with see_pictures, and never a clip that isn't available", async () => {
    const all = await events(["read_channel", "read_diagnostics", "see_pictures"]);
    const detection = all.find((event) => event.observationId === ids.observation)!;
    expect(detection.pictureUrls).toEqual([`https://signed.test/${STILL_KEY}?expires=900`]);
    // A clip's link plays as video and lasts five minutes (Requirement 4.2); a still's lasts up to fifteen.
    expect(detection.clipUrls).toEqual([`https://signed.test/${CLIP_KEY}?expires=300&type=video/mp4`]);
    expect(detection.mediaIds).not.toContain(ids.pending);
    // A Mate's line that showed the clip links it too.
    const line = all.find((event) => event.type === "channel_entry")!;
    expect(line).toMatchObject({ pictureUrls: [`https://signed.test/${STILL_KEY}?expires=900`], clipUrls: [`https://signed.test/${CLIP_KEY}?expires=300&type=video/mp4`] });
    expect(JSON.stringify(all)).not.toContain("clips-read/world/pending.mp4");
    expect(JSON.stringify(all)).not.toMatch(/"clipKeys"|"pictureKeys"/u);
  });

  it("gives a Channel line no clip link without see_pictures", async () => {
    const line = (await events(["read_channel"])).find((event) => event.type === "channel_entry")!;
    expect(line.clipUrls).toBeUndefined();
    expect(signed).toEqual([]);
  });
});
