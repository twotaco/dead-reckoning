import { createHash, randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import type { DeviceInventory } from "./controller-repository.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
});
const ids = Object.freeze({
  otherWorld: "7c000000-0000-4000-8000-0000000000e1",
  camera: "7c000000-0000-4000-8000-000000000001",
  secondCamera: "7c000000-0000-4000-8000-000000000002",
  built: "7c000000-0000-4000-8000-000000000003",
  foreign: "7c000000-0000-4000-8000-000000000004",
});
const devices = Object.values(ids).slice(1);
const NAME = "Gateway test";

const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};
const asGateway = (principalId: string, deviceId?: string, operation = "controller_report"): VerifiedPrincipalContext => ({
  principalId, principalType: "environment_gateway", organizationId: seed.organization,
  environmentIds: [seed.environment], operation, ...(deviceId === undefined ? {} : { deviceId }),
});
const inventory: DeviceInventory = {
  board: null, agentVersion: "test", signature: "s",
  parts: [{ model: "tplink-tapo-c520ws", candidates: [], description: "camera", via: "wifi", checks: [] }],
};

/** The recognition rules a board received before the gateway migration, in the order it receives them. */
const rulesBeforeGateways = [
  { model: "bme280", via: "i2c", protocol: null, match: { i2cAddresses: [118, 119] } },
  { model: "bmp280", via: "i2c", protocol: null, match: { i2cAddresses: [118, 119] } },
  { model: "ds18b20", via: "one-wire", protocol: null, match: { oneWireFamily: "28" } },
  { model: "irobot-roomba-960", via: "wifi", protocol: "irobot-local-mqtt", match: { wifi: "irobot-local-mqtt" } },
  { model: "irobot-roomba-960", via: "serial", protocol: "irobot-open-interface", match: { serial: "irobot-open-interface" } },
  { model: "raspberry-pi-camera", via: "camera", protocol: "libcamera", match: { camera: "any" } },
  { model: "raspberry-pi-zero-w", via: "board", protocol: null, match: { board: "Raspberry Pi Zero W" } },
];

/** Every other model's ways to connect, as they were before the gateway migration. */
const otherWaysBeforeGateways: Record<string, unknown> = {
  "bme280": [{ via: "i2c", match: { i2cAddresses: [118, 119] }, summary: "On the board's I2C bus." }],
  "bmp280": [{ via: "i2c", match: { i2cAddresses: [118, 119] }, summary: "On the board's I2C bus." }],
  "dht22": [{ via: "gpio", summary: "On a GPIO pin. A board can't find it, so add it with Edit." }],
  "ds18b20": [{ via: "one-wire", match: { oneWireFamily: "28" }, summary: "On the board's 1-Wire pin." }],
  "irobot-braava-jet-m6": [],
  "irobot-roomba-960": [
    { via: "wifi", match: { wifi: "irobot-local-mqtt" }, protocol: "irobot-local-mqtt",
      summary: "Over Wi-Fi on the same network, from the board riding on it or the World's gateway." },
    { via: "serial", match: { serial: "irobot-open-interface" }, protocol: "irobot-open-interface",
      summary: "By cable from a board to its micro-USB port, in iRobot's Open Interface." },
  ],
  "raspberry-pi-camera": [{ via: "camera", match: { camera: "any" }, protocol: "libcamera", summary: "On the board's camera connector." }],
  "raspberry-pi-zero-w": [{ via: "board", match: { board: "Raspberry Pi Zero W" }, summary: "Runs the Animates device agent." }],
  "smart-light-switch": [{ via: "wifi", protocol: "home-assistant", summary: "Through Home Assistant on the World's gateway." }],
  "something-built": [{ via: "board", summary: "Its board reports what is attached." }],
  "tuya-door-lock": [{ via: "cloud", protocol: "tuya", summary: "Through the Tuya cloud." }],
  "tuya-temperature-humidity": [{ via: "cloud", protocol: "tuya", summary: "Through the Tuya cloud." }],
};

describeDatabase("PostgreSQL Gateways", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Gateway test other world')",
      [ids.otherWorld, seed.organization]);
    for (const [id, alias, model, world] of [
      [ids.camera, "Gateway test camera", "tplink-tapo-c520ws", seed.environment],
      [ids.secondCamera, "Gateway test second camera", "tplink-tapo-c520ws", seed.environment],
      [ids.built, "Gateway test built", "something-built", seed.environment],
      [ids.foreign, "Gateway test foreign", "tplink-tapo-c520ws", ids.otherWorld],
    ] as const) {
      await pool.query(`
        INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
        VALUES ($1, $2, $3, 'installed_device', $4, 'inactive')
      `, [id, seed.organization, world, alias]);
      await pool.query(`
        INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
        VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = $4))
      `, [id, seed.organization, world, model]);
    }
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  async function addGateway(name: string): Promise<Readonly<{ id: string; code: string }>> {
    const code = randomBytes(18).toString("base64url");
    const id = await runner.run(owner, (repositories) =>
      repositories.gateways.add(seed.environment, name, sha(code), new Date(Date.now() + 60_000)));
    return { id, code };
  }

  async function pair(code: string, computer = "macOS 15"): Promise<Readonly<{ token: string; principalId: string }>> {
    const token = randomBytes(32).toString("base64url");
    await pool.query("SELECT * FROM app.pair_gateway($1, $2, $3, $4::jsonb)",
      [sha(code), sha(token), computer, JSON.stringify([{ protocol: "rtsp-onvif", version: 1 }])]);
    const resolved = await pool.query<{ principal_id: string }>("SELECT principal_id FROM app.resolve_gateway($1)", [sha(token)]);
    expect(resolved.rows).toHaveLength(1);
    return { token, principalId: resolved.rows[0]!.principal_id };
  }

  async function pairedGateway(name: string) {
    const gateway = await addGateway(name);
    return { ...gateway, ...(await pair(gateway.code)) };
  }

  const assign = (deviceId: string, gatewayId: string | null) =>
    runner.run(owner, (repositories) => repositories.gateways.assignDevice(seed.environment, deviceId, gatewayId));
  const resolveDevice = async (token: string, deviceId: string) =>
    (await pool.query("SELECT * FROM app.resolve_gateway_device($1, $2)", [sha(token), deviceId])).rowCount;

  it("adds a Gateway to a World, pairs it once per code, and keeps only the token's hash", async () => {
    const { id, code } = await addGateway(`${NAME} study`);
    const before = await runner.run(owner, (repositories) => repositories.gateways.list(seed.environment));
    expect(before.find((gateway) => gateway.id === id)).toMatchObject({ name: `${NAME} study`, computer: null, devices: [] });

    const { token } = await pair(code);
    const stored = await pool.query("SELECT token_hash, computer, speaks FROM app.gateway WHERE id = $1", [id]);
    expect(stored.rows[0]?.token_hash).toEqual(sha(token));
    expect(stored.rows[0]).toMatchObject({ computer: "macOS 15", speaks: [{ protocol: "rtsp-onvif", version: 1 }] });
    await expect(pool.query("SELECT * FROM app.pair_gateway($1, $2, 'x', '[]'::jsonb)", [sha(code), sha("t".repeat(43))]))
      .rejects.toMatchObject({ code: "22023" });

    const expired = randomBytes(18).toString("base64url");
    await pool.query("INSERT INTO app.gateway_pairing (organization_id, environment_id, gateway_id, code_hash, expires_at) VALUES ($1, $2, $3, $4, now() - interval '1 second')",
      [seed.organization, seed.environment, id, sha(expired)]);
    await expect(pool.query("SELECT * FROM app.pair_gateway($1, $2, 'x', '[]'::jsonb)", [sha(expired), sha("u".repeat(43))]))
      .rejects.toMatchObject({ code: "22023" });

    // Members read the Gateway, never its token; a Gateway is not a device.
    const listed = await runner.run(owner, (repositories) => repositories.gateways.list(seed.environment));
    expect(listed.find((gateway) => gateway.id === id)).toMatchObject({ computer: "macOS 15" });
    expect(JSON.stringify(listed)).not.toContain(token);
    const asDevice = await pool.query("SELECT 1 FROM app.provider WHERE id = $1 OR display_alias = $2", [id, `${NAME} study`]);
    expect(asDevice.rowCount).toBe(0);
  });

  it("lets only the owner add, rename, reconnect and remove Gateways", async () => {
    await expect(runner.run(asGateway("55e478d4-d028-454c-9507-15770978545d"), (repositories) =>
      repositories.gateways.add(seed.environment, `${NAME} sneaky`, sha("x"), new Date(Date.now() + 60_000))))
      .rejects.toMatchObject({ code: "not_authorized" });
    // The database refuses it too, whatever the application checks.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, { ...owner, operation: "read" });
      await expect(client.query("SELECT app.add_gateway($1, 'Gateway test sneaky', $2, now() + interval '1 minute')",
        [seed.environment, sha("y")])).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }

    const { id } = await addGateway(`${NAME} owner`);
    await expect(addGateway(`${NAME} OWNER`)).rejects.toMatchObject({ code: "conflict" });
    await runner.run(owner, (repositories) => repositories.gateways.rename(id, `${NAME} renamed`));
    const listed = await runner.run(owner, (repositories) => repositories.gateways.list(seed.environment));
    expect(listed.find((gateway) => gateway.id === id)?.name).toBe(`${NAME} renamed`);

    // Reconnect: the new code pairs, the old token stops at that pairing, an older unused code is dropped.
    const first = await pairedGateway(`${NAME} reconnect`);
    const stale = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) => repositories.gateways.reconnect(first.id, sha(stale), new Date(Date.now() + 60_000)));
    const fresh = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) => repositories.gateways.reconnect(first.id, sha(fresh), new Date(Date.now() + 60_000)));
    expect((await pool.query("SELECT 1 FROM app.resolve_gateway($1)", [sha(first.token)])).rowCount).toBe(1);
    await expect(pool.query("SELECT * FROM app.pair_gateway($1, $2, 'x', '[]'::jsonb)", [sha(stale), sha("v".repeat(43))]))
      .rejects.toMatchObject({ code: "22023" });
    const again = await pair(fresh);
    expect((await pool.query("SELECT 1 FROM app.resolve_gateway($1)", [sha(first.token)])).rowCount).toBe(0);
    expect((await pool.query("SELECT 1 FROM app.resolve_gateway($1)", [sha(again.token)])).rowCount).toBe(1);
  });

  it("lets a Gateway report for the one device named in its request while it is assigned, and no other", async () => {
    const study = await pairedGateway(`${NAME} scope`);
    const other = await pairedGateway(`${NAME} scope other`);
    await assign(ids.camera, study.id);
    await assign(ids.secondCamera, other.id);

    expect(await resolveDevice(study.token, ids.camera)).toBe(1);
    expect(await resolveDevice(study.token, ids.secondCamera)).toBe(0); // another Gateway's device
    expect(await resolveDevice(study.token, ids.built)).toBe(0); // reached by nothing
    expect(await resolveDevice(study.token, ids.foreign)).toBe(0); // another World
    expect(await resolveDevice("not-a-token", ids.camera)).toBe(0);

    await runner.run(asGateway(study.principalId, ids.camera), (repositories) =>
      repositories.controller.report(ids.camera, inventory));
    // Naming one device does not let it report for another.
    await expect(runner.run(asGateway(study.principalId, ids.camera), (repositories) =>
      repositories.controller.report(ids.secondCamera, inventory))).rejects.toMatchObject({ code: "42501" });
    // Nor can it name a device that is not its own, in another World, or the Gateway itself.
    for (const deviceId of [ids.secondCamera, ids.built, ids.foreign, study.id]) {
      await expect(runner.run(asGateway(study.principalId, deviceId), (repositories) =>
        repositories.controller.report(deviceId, inventory))).rejects.toMatchObject({ code: "42501" });
    }
    // Without naming a device it speaks for none.
    await expect(runner.run(asGateway(study.principalId), (repositories) =>
      repositories.controller.report(ids.camera, inventory))).rejects.toMatchObject({ code: "42501" });
    // Only a Gateway may name a device.
    await expect(runner.run({ ...owner, deviceId: ids.camera } as unknown as VerifiedPrincipalContext, async () => undefined))
      .rejects.toThrow(TypeError);
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query(`SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', 'interactive_user', true),
        set_config('app.organization_id', $2, true), set_config('app.environment_ids', $3, true),
        set_config('app.organization_role', 'administrator', true), set_config('app.operation', 'tenant_admin', true),
        set_config('app.device_id', $4, true)`,
        [seed.owner, seed.organization, JSON.stringify([seed.environment]), ids.camera]);
      await expect(client.query("SELECT app.validate_runtime_context()")).rejects.toMatchObject({ code: "42501" });
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }

    // Reassigning stops the earlier Gateway at once, and the new one starts.
    await assign(ids.camera, other.id);
    expect(await resolveDevice(study.token, ids.camera)).toBe(0);
    expect(await resolveDevice(other.token, ids.camera)).toBe(1);
    await expect(runner.run(asGateway(study.principalId, ids.camera), (repositories) =>
      repositories.controller.report(ids.camera, inventory))).rejects.toMatchObject({ code: "42501" });
    await runner.run(asGateway(other.principalId, ids.camera), (repositories) => repositories.controller.report(ids.camera, inventory));

    // Assigned to none, nothing reaches it.
    await assign(ids.camera, null);
    expect(await resolveDevice(other.token, ids.camera)).toBe(0);
    await expect(runner.run(asGateway(other.principalId, ids.camera), (repositories) =>
      repositories.controller.report(ids.camera, inventory))).rejects.toMatchObject({ code: "42501" });

    // A removed device is not reachable either.
    await assign(ids.camera, other.id);
    await pool.query("UPDATE app.provider SET removed_at = now() WHERE id = $1", [ids.camera]);
    expect(await resolveDevice(other.token, ids.camera)).toBe(0);
    await pool.query("UPDATE app.provider SET removed_at = NULL WHERE id = $1", [ids.camera]);
    await assign(ids.camera, null);
    await assign(ids.secondCamera, null);
  });

  it("is reached by a Controller or a Gateway, never both", async () => {
    const gateway = await pairedGateway(`${NAME} one way`);
    // A device with a board cannot be given a Gateway.
    const code = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.built, sha(code), new Date(Date.now() + 60_000)));
    await pool.query("SELECT * FROM app.pair_controller($1, $2, 'Raspberry Pi', 'pi.local', 'pi')", [sha(code), sha(randomBytes(32).toString("base64url"))]);
    await expect(assign(ids.built, gateway.id)).rejects.toMatchObject({ code: "conflict" });
    // Once its board is gone it can be.
    await pool.query("UPDATE app.controller SET revoked_at = now() WHERE provider_id = $1 AND revoked_at IS NULL", [ids.built]);
    await assign(ids.built, gateway.id);
    // A device with a Gateway cannot be given a board: no code, no pairing.
    await expect(runner.run(owner, (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, ids.built, sha("z"), new Date(Date.now() + 60_000))))
      .rejects.toMatchObject({ code: "23514" });
    await expect(pool.query(`
      INSERT INTO app.controller (organization_id, environment_id, provider_id, service_principal_id, token_hash)
      SELECT organization_id, environment_id, $1, service_principal_id, $2 FROM app.gateway WHERE id = $3
    `, [ids.built, sha("w"), gateway.id])).rejects.toMatchObject({ code: "23514" });
    // A Gateway from another World, or one that is removed, cannot be assigned.
    await expect(pool.query("UPDATE app.installed_device SET gateway_id = $2 WHERE provider_id = $1", [ids.foreign, gateway.id]))
      .rejects.toMatchObject({ code: "23503" });
    await assign(ids.built, null);
  });

  it("stops a removed Gateway's token at once and leaves its devices reached by nothing", async () => {
    const gateway = await pairedGateway(`${NAME} removal`);
    await assign(ids.camera, gateway.id);
    const listed = await runner.run(owner, (repositories) => repositories.gateways.list(seed.environment));
    expect(listed.find((item) => item.id === gateway.id)?.devices).toEqual([{ id: ids.camera, name: "Gateway test camera" }]);

    await runner.run(owner, (repositories) => repositories.gateways.remove(gateway.id));
    expect((await pool.query("SELECT 1 FROM app.resolve_gateway($1)", [sha(gateway.token)])).rowCount).toBe(0);
    expect(await resolveDevice(gateway.token, ids.camera)).toBe(0);
    await expect(runner.run(asGateway(gateway.principalId, ids.camera), (repositories) =>
      repositories.controller.report(ids.camera, inventory))).rejects.toThrow();
    const device = await pool.query("SELECT gateway_id FROM app.installed_device WHERE provider_id = $1", [ids.camera]);
    expect(device.rows[0]?.gateway_id).toBeNull();
    const row = await pool.query("SELECT token_hash, removed_at FROM app.gateway WHERE id = $1", [gateway.id]);
    expect(row.rows[0]?.token_hash).toBeNull();
    expect(row.rows[0]?.removed_at).not.toBeNull();
    expect((await runner.run(owner, (repositories) => repositories.gateways.list(seed.environment)))
      .some((item) => item.id === gateway.id)).toBe(false);
    // Its name can be used again, and a removed Gateway cannot be given a device or a new code.
    await addGateway(`${NAME} removal`);
    await expect(runner.run(owner, (repositories) => repositories.gateways.reconnect(gateway.id, sha("q"), new Date(Date.now() + 60_000))))
      .rejects.toMatchObject({ code: "invalid_input" });
  });

  describe("the registry's check on ways to connect through a Gateway", () => {
    const capabilities = [
      { name: "cam.still", kind: "read", summary: "A still." },
      { name: "cam.motion", kind: "read", summary: "Motion." },
      { name: "cam.move", kind: "physical_action", summary: "Move." },
      // Steer gateway cameras (Requirement 1.8): a camera that maps pan-tilt must map position too.
      { name: "cam.position", kind: "read", summary: "Where it points." },
    ];
    const good = { via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif", summary: "Through a gateway.",
      features: { still: "cam.still", motion: "cam.motion", "pan-tilt": "cam.move", position: "cam.position" },
      defaults: { eventPort: 2020, streamPath: "stream2", stillMinutes: 15, episodeGapSeconds: 30 } };

    /** Tries to add a model with one way to connect; returns the database's refusal, or null. Nothing is kept. */
    async function refusal(way: unknown, capabilityDefinitions: unknown = capabilities): Promise<string | null> {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query(`
          INSERT INTO catalog.device_model (manufacturer, model, name, adapter_kind, capability_definitions, connections)
          VALUES ('Gateway test', $1, 'Gateway test model', 'test', $2::jsonb, $3::jsonb)
        `, [randomBytes(6).toString("hex"), JSON.stringify(capabilityDefinitions), JSON.stringify([way])]);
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

    it("accepts a complete way, a board's way, and a way that names no reachedBy", async () => {
      expect(await refusal(good)).toBeNull();
      expect(await refusal({ ...good, features: { still: "cam.still" }, defaults: undefined })).toBeNull();
      expect(await refusal({ via: "board", reachedBy: ["board"], summary: "A board." })).toBeNull();
      expect(await refusal({ via: "wifi", protocol: "something-unlisted", summary: "As before." })).toBeNull();
    });

    it.each([
      ["names an unknown protocol", { ...good, protocol: "no-such-protocol" }, "known protocol"],
      ["names no protocol", { ...good, protocol: undefined }, "known protocol"],
      ["maps an unknown feature", { ...good, features: { zoom: "cam.still" } }, "no feature zoom"],
      ["maps to a capability the model lacks", { ...good, features: { still: "cam.nothing" } }, "does not have"],
      ["maps a reading to an action", { ...good, features: { still: "cam.move" } }, "different kind"],
      ["maps an action to a reading", { ...good, features: { "pan-tilt": "cam.still" } }, "different kind"],
      ["maps an event to an action", { ...good, features: { motion: "cam.move" } }, "different kind"],
      ["gives a default for a field the protocol lacks", { ...good, defaults: { zoomLevel: 3 } }, "no field or setting zoomLevel"],
      ["gives a setting default below its range", { ...good, defaults: { stillMinutes: 1 } }, "outside its range"],
      ["gives a setting default above its range", { ...good, defaults: { episodeGapSeconds: 601 } }, "outside its range"],
      ["gives a default for a secret field", { ...good, defaults: { password: "hunter2" } }, "secret field password"],
      ["lists an unknown way in", { ...good, reachedBy: ["gateway", "carrier-pigeon"] }, "reachedBy"],
      ["maps pan-tilt without position (Steer gateway cameras 1.8)", { ...good, features: { still: "cam.still", "pan-tilt": "cam.move" } }, "must also map position"],
    ])("refuses a way that %s", async (_label, way, message) => {
      expect(await refusal(way)).toContain(message);
    });

    it("refuses removing a capability a gateway way maps, and accepts the camera's own way", async () => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await expect(client.query(
          "UPDATE catalog.device_model SET capability_definitions = capability_definitions - 2 WHERE slug = 'tplink-tapo-c520ws'"))
          .rejects.toMatchObject({ code: "23514" });
        await client.query("ROLLBACK");
        await client.query("BEGIN");
        await client.query("UPDATE catalog.device_model SET connections = connections WHERE slug = 'tplink-tapo-c520ws'");
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
      const camera = await pool.query("SELECT connections FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'");
      expect(camera.rows[0]?.connections).toEqual([{
        via: "wifi", reachedBy: ["gateway"], protocol: "rtsp-onvif", summary: "Over Wi-Fi, through a gateway at home.",
        // Steer gateway cameras maps the free look and the position reading (migration 72), and taking a picture (77).
        features: { still: "rtsp.frame-observation", motion: "onvif.event-observation", "pan-tilt": "onvif.ptz-control",
          "free-pan-tilt": "onvif.ptz-free", position: "onvif.ptz-position", "take-picture": "rtsp.take-picture" },
        defaults: { eventPort: 2020, streamPath: "stream2" },
      }]);
    });

    it("keeps the protocol's definition free of household values and out of reach of the runtime role", async () => {
      // Tuya devices through the Gateway (Requirement 1.1) adds the second protocol, and Tapo plugs and lights (Requirement 1.1) the third.
      const protocol = await pool.query("SELECT slug, version FROM catalog.connection_protocol ORDER BY slug");
      expect(protocol.rows).toEqual([{ slug: "rtsp-onvif", version: 1 }, { slug: "tapo-local", version: 1 }, { slug: "tuya-cloud", version: 1 }]);
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        await client.query("SET LOCAL ROLE dead_reckoning_runtime");
        await expect(client.query("UPDATE catalog.connection_protocol SET version = 2")).rejects.toMatchObject({ code: "42501" });
      } finally {
        await client.query("ROLLBACK");
        client.release();
      }
    });
  });

  it("gives a board exactly the recognition rules it had before Gateways, and changes no other registry entry", async () => {
    const rules = await runner.run(asGateway("55e478d4-d028-454c-9507-15770978545d"), (repositories) =>
      repositories.controller.recognition());
    // The voice and motion parts are new (A board's voice and sense of motion, Requirement 1.1) and are tested in their own file.
    const newParts = ["respeaker-2mics-hat-v2", "adxl345"];
    expect(rules.filter((rule) => !newParts.includes(rule.model))).toEqual(rulesBeforeGateways);

    const models = await pool.query<{ slug: string; connections: unknown }>(
      // The Tuya models move to the tuya-cloud protocol (Requirements 2.7 and 8), so they are tested in their own file.
      // The two Tapo local models are new (Tapo plugs and lights, Requirement 2.6) and are tested in theirs.
      "SELECT slug, connections FROM catalog.device_model WHERE slug IS NOT NULL AND slug NOT LIKE 'tplink-tapo-%' AND slug NOT LIKE 'tuya-%' AND slug NOT LIKE 'tapo-%' AND slug <> ALL($1) AND origin = 'curated' ORDER BY slug",
      [newParts]);
    expect(Object.fromEntries(models.rows.map((row) => [row.slug, row.connections])))
      .toEqual(Object.fromEntries(Object.entries(otherWaysBeforeGateways).filter(([slug]) => !slug.startsWith("tuya-"))));
    // The camera's capabilities are as they were, with the free look, the position reading and taking a picture that
    // Steer gateway cameras adds.
    const camera = await pool.query("SELECT capability_definitions FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'");
    expect((camera.rows[0]?.capability_definitions as { name: string }[]).map((capability) => capability.name))
      .toEqual(["rtsp.frame-observation", "onvif.event-observation", "onvif.ptz-control", "onvif.ptz-free", "onvif.ptz-position", "rtsp.take-picture"]);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const gateways = await pool.query<{ id: string; service_principal_id: string }>(
    "SELECT id, service_principal_id FROM app.gateway WHERE name LIKE 'Gateway test%'");
  const gatewayIds = [gateways.rows.map((row) => row.id)];
  const principalIds = [gateways.rows.map((row) => row.service_principal_id)];
  await pool.query("UPDATE app.installed_device SET gateway_id = NULL WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", [devices]);
  const boards = await pool.query<{ service_principal_id: string }>(
    "SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.gateway_pairing WHERE gateway_id = ANY($1)", gatewayIds);
  await pool.query("DELETE FROM app.gateway WHERE id = ANY($1)", gatewayIds);
  const allPrincipals = [[...principalIds[0]!, ...boards.rows.map((row) => row.service_principal_id)]];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", allPrincipals);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", allPrincipals);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [devices]);
  await pool.query("DELETE FROM app.environment WHERE id = $1", [ids.otherWorld]);
}
