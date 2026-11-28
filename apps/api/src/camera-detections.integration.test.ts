/**
 * Camera detections with clips (Group 1), against PostgreSQL: a Gateway uploads a clip,
 * the clip row is stored with the right kind and status, and a member can retrieve
 * a signed URL for it. Runs only when POSTGRES_TEST_DATABASE_URL is set.
 */
import { createHash, randomBytes } from "node:crypto";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createApi } from "./app.js";
import { ControllerService } from "./controllers.js";
import { GatewayService } from "./gateways.js";
import { LocalMissionControlService } from "./mission-control.js";
import { PgWorldDirectory, UserWorldsService, type SessionVerifier } from "./user-worlds.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const NAME = "Camera detections clip api test";
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};

const SIGNED_URL = "https://s3.example.com/signed-clip";

describeDatabase("Camera detections clip API against PostgreSQL", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let gateways: GatewayService;
  const stored: string[] = [];
  const clipIds: string[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    const controllers = new ControllerService(pool, runner, { put: async (key) => { stored.push(key); } });
    // As in production, the Gateway service's own queries run as the app's role, where row security applies.
    const asRuntime = {
      async query<Row extends object>(sql: string, values: readonly unknown[]): Promise<{ rows: Row[] }> {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          const result = await client.query<Row>(sql, values as unknown[]);
          await client.query("COMMIT");
          return { rows: result.rows };
        } catch (error) {
          await client.query("ROLLBACK");
          throw error;
        } finally {
          client.release();
        }
      },
    };
    gateways = new GatewayService(asRuntime, controllers);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  async function cleanup(db: Pool): Promise<void> {
    const found = await db.query<{ id: string; service_principal_id: string }>(
      "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE $1", [`${NAME}%`]);
    const providers = await db.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE $1", [`${NAME}%`]);
    const providerIds = providers.rows.map((row) => row.id);
    const gatewayIds = found.rows.map((row) => row.id);
    const principalIds = found.rows.map((row) => row.service_principal_id);
    await db.query("DELETE FROM app.media_object WHERE id = ANY($1)", [clipIds.length > 0 ? clipIds : ["00000000-0000-0000-0000-000000000000"]]);
    await db.query("DELETE FROM app.observation WHERE provider_id = ANY($1::uuid[])", [providerIds]);
    await db.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1::uuid[])", [providerIds]);
    await db.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1::uuid[])", [providerIds]);
    await db.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1::uuid[])", [providerIds]);
    await db.query("DELETE FROM app.gateway_status_event WHERE gateway_id = ANY($1::uuid[])", [gatewayIds]);
    await db.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1::uuid[])", [gatewayIds]);
    await db.query("DELETE FROM app.gateway WHERE id = ANY($1::uuid[])", [gatewayIds]);
    await db.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1::uuid[])", [principalIds]);
    await db.query("DELETE FROM app.service_principal WHERE id = ANY($1::uuid[])", [principalIds]);
    await db.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1::uuid[])", [providerIds]);
    await db.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1::uuid[])", [providerIds]);
    await db.query("DELETE FROM app.provider WHERE id = ANY($1::uuid[])", [providerIds]);
  }

  it("uploads a clip, stores it as media_kind=clip with status=available, S3 key follows the clips path", async () => {
    const code = randomBytes(18).toString("base64url");
    const gatewayId = await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} gateway`, sha(code), new Date(Date.now() + 60_000)));
    const { token } = await gateways.pair({ code, computer: "macOS 15", speaks: [{ protocol: "rtsp-onvif", version: 2 }] });
    const cameraId = await runner.run(owner, (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, {
        alias: `${NAME} camera`, model: "tplink-tapo-c520ws", gatewayId,
      }));

    const mp4 = new Uint8Array(2048).fill(1);
    const clipId = await gateways.addClip(token, cameraId, undefined, undefined, mp4);
    clipIds.push(clipId);

    expect(stored.some((key) => key.includes("/clips/") && key.endsWith(".mp4"))).toBe(true);

    const row = await pool.query<{
      media_kind: string; mime_type: string; byte_size: number; status: string; object_key: string; observation_id: string | null;
    }>("SELECT media_kind, mime_type, byte_size, status, object_key, observation_id FROM app.media_object WHERE id = $1", [clipId]);

    expect(row.rows[0]).toMatchObject({
      media_kind: "clip",
      mime_type: "video/mp4",
      byte_size: "2048",
      status: "available",
      observation_id: null,
    });
    expect(row.rows[0]!.object_key).toMatch(/\/clips\//u);
    expect(row.rows[0]!.object_key).toMatch(/\.mp4$/u);

    // Clean up gateway so it doesn't block the next test.
    await runner.run(owner, (repositories) => repositories.gateways.remove(gatewayId));
  });

  it("stores observation_id on the clip row when observationId is provided and belongs to the device", async () => {
    const code = randomBytes(18).toString("base64url");
    const gatewayId = await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} gw2`, sha(code), new Date(Date.now() + 60_000)));
    const { token } = await gateways.pair({ code, computer: "macOS 15", speaks: [{ protocol: "rtsp-onvif", version: 2 }] });
    const cameraId = await runner.run(owner, (repositories) =>
      repositories.worldSetup.addDevice(seed.environment, {
        alias: `${NAME} camera2`, model: "tplink-tapo-c520ws", gatewayId,
      }));

    // Insert an observation for this device.
    const obs = await pool.query<{ id: string }>(
      `INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
         source_identity, source_time_status, observation_type, fact, idempotency_key)
       VALUES ($1, $2, $3, 'installed_device', 'clip-int-test', 'unavailable',
               'onvif.event-observation', '{"summary":"Motion."}'::jsonb, $4)
       RETURNING id`,
      [seed.organization, seed.environment, cameraId, randomBytes(8).toString("hex")],
    );
    const obsId = String(obs.rows[0]!.id);

    const mp4 = new Uint8Array(1024).fill(2);
    const clipId = await gateways.addClip(token, cameraId, obsId, undefined, mp4);
    clipIds.push(clipId);

    const row = await pool.query<{ observation_id: string }>(
      "SELECT observation_id FROM app.media_object WHERE id = $1", [clipId]);
    expect(row.rows[0]!.observation_id).toBe(obsId);

    await runner.run(owner, (repositories) => repositories.gateways.remove(gatewayId));
  });

  it("clip play route returns a signed URL for a member, 401 without a valid session, and 404 for a missing clip", async () => {
    // Insert a clip row directly for the signed URL test.
    const clipId = randomBytes(16).toString("hex").replace(/(.{8})(.{4})(.{4})(.{4})(.{12})/, "$1-$2-$3-$4-$5");
    const objectKey = `org/${seed.organization}/env/${seed.environment}/clips/${clipId}.mp4`;
    await pool.query(
      `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, byte_size, sha256, captured_at, status)
       VALUES ($1, $2, $3, $4, 'clip', 'video/mp4', 512, NULL, NOW(), 'available')`,
      [clipId, seed.organization, seed.environment, objectKey],
    );
    clipIds.push(clipId);

    const verifier: SessionVerifier = {
      verify: async (token) => {
        if (token === "owner-token") return { subject: "8ea3fef8-9471-42e1-a559-cf521c974f86" };
        throw new Error("bad token");
      },
    };
    const media = {
      signedLink: async () => SIGNED_URL,
      put: async () => {},
      videoUrl: async () => SIGNED_URL,
    };
    const users = new UserWorldsService(verifier, new PgWorldDirectory(pool), runner, {
      media: media as never,
    });
    const api = createApi({ missionControl: new LocalMissionControlService(), users });
    openApis.push(api);

    const member = await api.inject({
      method: "GET", url: `/api/worlds/${seed.environment}/clips/${clipId}`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(member.statusCode).toBe(200);
    expect(member.json()).toMatchObject({ url: SIGNED_URL, expiresInSeconds: 300 });

    const stranger = await api.inject({
      method: "GET", url: `/api/worlds/${seed.environment}/clips/${clipId}`,
      headers: { authorization: "Bearer bad-token" },
    });
    expect(stranger.statusCode).toBe(401);

    const missing = await api.inject({
      method: "GET", url: `/api/worlds/${seed.environment}/clips/00000000-0000-4000-8000-000000000099`,
      headers: { authorization: "Bearer owner-token" },
    });
    expect(missing.statusCode).toBe(404);
  });
});

const openApis: ReturnType<typeof createApi>[] = [];
