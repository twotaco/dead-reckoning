// Live check of owned worlds against the real database and its RLS policies.
// A throwaway maker creates a world, registers a device built from two parts,
// puts a Mate in it, moves it out, and reads it back; a second maker must not see it. Everything the check
// created is deleted afterwards with the migration (owner) connection.
//
// Usage:
//   SUPABASE_RUNTIME_DATABASE_URL=... SUPABASE_MIGRATION_DATABASE_URL=... \
//   NODE_EXTRA_CA_CERTS=infra/supabase/prod-ca-2021.crt npx tsx apps/api/scripts/live-owned-world-check.ts
import { randomUUID } from "node:crypto";

import pg from "pg";

import { PgTenantTransactionRunner } from "@dead-reckoning/postgres";

import { PgWorldDirectory, UserWorldsError, UserWorldsService } from "../src/user-worlds.js";
import { ControllerError, ControllerService } from "../src/controllers.js";

const runtimeUrl = process.env.SUPABASE_RUNTIME_DATABASE_URL;
const ownerUrl = process.env.SUPABASE_MIGRATION_DATABASE_URL;
if (!runtimeUrl || !ownerUrl) {
  console.error("Set SUPABASE_RUNTIME_DATABASE_URL and SUPABASE_MIGRATION_DATABASE_URL.");
  process.exit(2);
}

const maker = `live-check:${randomUUID()}`;
const stranger = `live-check:${randomUUID()}`;
const pool = new pg.Pool({ connectionString: runtimeUrl, max: 2 });
const tokens = new Map([["maker-token", maker], ["stranger-token", stranger]]);
const users = new UserWorldsService(
  { verify: async (token) => ({ subject: tokens.get(token) ?? "" }) },
  new PgWorldDirectory(pool),
  new PgTenantTransactionRunner(pool),
);

const controllers = new ControllerService(pool, new PgTenantTransactionRunner(pool));

function check(condition: unknown, label: string): void {
  if (!condition) throw new Error(`FAILED: ${label}`);
  console.log(`ok  ${label}`);
}

try {
  const world = await users.createWorld("maker-token", { name: "Live check workshop", description: "Temporary." });
  check(world.role === "administrator" && world.personal, "maker owns the new world");

  const id = world.environmentId;
  let view = await users.setup("maker-token", id, (setup) =>
    setup.addDevice(id, { alias: "Bench robot", model: "irobot-roomba-960", parts: ["raspberry-pi-zero-w"], placement: "Bench" }));
  const device = view.smallWorld.devices[0];
  check(device?.capabilities.every((capability) => capability.status === "not_connected"), "new device shows as not connected");
  check(device?.parts.length === 1 && device.capabilities.some((capability) => capability.name.startsWith("pi.")),
    "a device built from two parts has the abilities of both");

  view = await users.setup("maker-token", id, (setup) =>
    setup.createMate(id, { name: "Checker", identitySummary: "A temporary test Mate.", traits: ["brief"], providerId: device!.id }));
  const mate = view.smallWorld.mates.find((item) => item.name === "Checker");
  check(mate?.bodyDeviceId === device!.id && view.smallWorld.devices[0]?.mateId === mate?.id, "the Mate is put in the device");

  view = await users.setup("maker-token", id, (setup) =>
    setup.createMate(id, { name: "Waiting", identitySummary: "A Mate with no device yet.", traits: [] }));
  try {
    await users.setup("maker-token", id, (setup) =>
      setup.setMateBody(id, view.smallWorld.mates.find((item) => item.name === "Waiting")!.id, device!.id));
    check(false, "a device holds only one Mate");
  } catch (error) {
    check((error as { code?: string }).code === "conflict", "a device holds only one Mate");
  }

  view = await users.setup("maker-token", id, (setup) =>
    setup.updateDevice(id, device!.id, { alias: "Bench bot", model: "irobot-roomba-960", parts: [], placement: "Garage floor" }));
  const edited = view.smallWorld.devices[0];
  check(edited?.alias === "Bench bot" && edited.placement === "Garage floor" && edited.parts.length === 0
    && !edited.capabilities.some((capability) => capability.name.startsWith("pi.")),
    "editing a device renames it and taking a part off removes that part's abilities");
  view = await users.setup("maker-token", id, (setup) =>
    setup.updateDevice(id, device!.id, { alias: "Bench bot", model: "irobot-roomba-960", parts: ["raspberry-pi-zero-w"], placement: "Garage floor" }));
  check(view.smallWorld.devices[0]?.capabilities.some((capability) => capability.name.startsWith("pi.")),
    "putting the part back brings its abilities back");

  view = await users.setup("maker-token", id, (setup) =>
    setup.updateMate(id, mate!.id, { name: "Checkers", identitySummary: "Renamed for the check.", traits: ["brisk"] }));
  const renamed = view.smallWorld.mates.find((item) => item.id === mate!.id);
  check(renamed?.name === "Checkers" && renamed.identitySummary === "Renamed for the check." && renamed.bodyDeviceId === device!.id,
    "editing a Mate changes its name and personality and keeps its Body");

  view = await users.setup("maker-token", id, (setup) => setup.setDevicePaused(id, device!.id, true));
  check(view.smallWorld.devices[0]?.paused === true, "a device can be paused");
  view = await users.setup("maker-token", id, (setup) => setup.setDevicePaused(id, device!.id, false));
  check(view.smallWorld.devices[0]?.paused === false, "a paused device can be resumed");

  // A board pairs with a one-time code and reports what is wired to it.
  const line = await users.connectDevice("maker-token", id, device!.id, "https://animates.example");
  const code = line.command.split(" ").at(-1)!;
  const paired = await controllers.pair({ code, board: "Raspberry Pi Zero W Rev 1.1" });
  check(paired.deviceAlias === "Bench bot", "a board pairs with the code from the device card");
  try {
    await controllers.pair({ code });
    check(false, "a pairing code works once");
  } catch (error) {
    check(error instanceof ControllerError && error.code === "invalid_input", "a pairing code works once");
  }
  const rules = await controllers.recognition(paired.token);
  check(rules.some((rule) => rule.model === "irobot-roomba-960" && rule.via === "serial"), "the board reads the registry's recognition rules");
  await controllers.report(paired.token, {
    board: "Raspberry Pi Zero W Rev 1.1",
    parts: [
      { model: "raspberry-pi-zero-w", via: "board", description: "Raspberry Pi Zero W Rev 1.1", checks: [] },
      { model: "irobot-roomba-960", via: "serial", description: "Roomba on /dev/ttyUSB0",
        checks: [{ capability: "local.telemetry.robot-state", ok: true, result: "Battery 82%." }] },
      { model: "raspberry-pi-camera", via: "camera", description: "Camera ov5647",
        checks: [{ capability: "pi.camera.frame-observation", ok: true, result: "Took a still." }] },
      { model: null, candidates: ["bme280", "bmp280"], via: "i2c", description: "I²C device at 0x76", checks: [] },
    ],
  });
  view = await users.getWorld("maker-token", id);
  const reported = view.smallWorld.devices[0];
  check(reported?.board?.online === true && reported.found?.needsConfirming === true && reported.found.parts.length === 4,
    "the device card shows the board online and what it found");
  view = await users.setup("maker-token", id, (setup) =>
    setup.confirmFound(id, device!.id, ["raspberry-pi-zero-w", "irobot-roomba-960", "raspberry-pi-camera", "bme280"]));
  const confirmed = view.smallWorld.devices[0]!;
  check(confirmed.model.id === "irobot-roomba-960" && confirmed.parts.map((item) => item.id).sort().join() === "bme280,raspberry-pi-camera,raspberry-pi-zero-w"
    && confirmed.found?.needsConfirming === false, "confirming makes the found parts the device's parts");
  check(confirmed.capabilities.find((item) => item.name === "local.telemetry.robot-state")?.status === "available"
    && confirmed.capabilities.find((item) => item.name === "i2c.reading.humidity")?.status === "unverified",
    "checked capabilities start available, unchecked ones unverified");
  await controllers.report(paired.token, {
    board: "Raspberry Pi Zero W Rev 1.1",
    parts: [
      { model: "raspberry-pi-zero-w", via: "board", description: "Raspberry Pi Zero W Rev 1.1", checks: [] },
      { model: "irobot-roomba-960", via: "serial", description: "Roomba on /dev/ttyUSB0",
        checks: [{ capability: "local.telemetry.robot-state", ok: true, result: "Battery 80%." }] },
      { model: "raspberry-pi-camera", via: "camera", description: "Camera ov5647", checks: [] },
      { model: null, candidates: ["bme280", "bmp280"], via: "i2c", description: "I²C device at 0x76", checks: [] },
    ],
  });
  view = await users.getWorld("maker-token", id);
  check(view.smallWorld.devices[0]?.found?.needsConfirming === false, "a new reading from the same parts doesn't ask again");
  try {
    await controllers.report("x".repeat(43), { parts: [] });
    check(false, "an unknown board is refused");
  } catch (error) {
    check(error instanceof ControllerError && error.code === "unauthenticated", "an unknown board is refused");
  }
  const strangerWorld = await users.createWorld("stranger-token", { name: "Stranger shed", description: "" });
  const strangerView = await users.setup("stranger-token", strangerWorld.environmentId, (setup) =>
    setup.addDevice(strangerWorld.environmentId, { alias: "Shed thing", model: "something-built" }));
  const strangerLine = await users.connectDevice("stranger-token", strangerWorld.environmentId, strangerView.smallWorld.devices[0]!.id, "https://x");
  const strangerBoard = await controllers.pair({ code: strangerLine.command.split(" ").at(-1)! });
  await controllers.report(strangerBoard.token, { parts: [{ model: "ds18b20", via: "one-wire", description: "28-x", checks: [] }] });
  view = await users.getWorld("maker-token", id);
  check(view.smallWorld.devices[0]?.found?.parts.length === 4, "a board reports only for its own device");

  const again = await users.connectDevice("maker-token", id, device!.id, "https://animates.example");
  const replaced = await controllers.pair({ code: again.command.split(" ").at(-1)! });
  try {
    await controllers.report(paired.token, { parts: [] });
    check(false, "reconnecting replaces the old board");
  } catch (error) {
    check(error instanceof ControllerError && error.code === "unauthenticated", "reconnecting replaces the old board");
  }

  view = await users.setup("maker-token", id, (setup) => setup.removeDevice(id, device!.id));
  try {
    await controllers.report(replaced.token, { parts: [] });
    check(false, "removing a device revokes its board");
  } catch (error) {
    check(error instanceof ControllerError && error.code === "unauthenticated", "removing a device revokes its board");
  }
  check(view.smallWorld.devices.length === 0 && view.smallWorld.mates.find((item) => item.id === mate!.id)?.bodyDeviceId === null,
    "removing a device leaves its Mate without a Body");

  try {
    await users.getWorld("stranger-token", id);
    check(false, "stranger is refused");
  } catch (error) {
    check(error instanceof UserWorldsError && error.code === "not_found", "stranger is refused");
  }
  check((await users.listWorlds("stranger-token")).every((item) => item.environmentId !== id), "stranger doesn't list the maker's world");

  const proposal = await users.proposeModel("maker-token", {
    manufacturer: "Live Check", model: `Cam ${randomUUID().slice(0, 8)}`, connectionType: "local_bridge",
    capabilities: [{ name: "camera.still-frame", kind: "read", summary: "Capture a still." }],
  });
  view = await users.setup("maker-token", id, (setup) =>
    setup.addDevice(id, { alias: "Proposed cam", model: proposal.id }));
  const proposed = view.registry.find((model) => model.manufacturer === "Live Check");
  check(proposed?.origin === "proposed" && proposed.provenCapabilities === 0, "proposal is in the registry, not yet proven");
  check(view.smallWorld.devices.some((item) => item.alias === "Proposed cam"), "a proposed model can be added to a world");
  try {
    await users.proposeModel("maker-token", { manufacturer: "Live Check", model: proposed!.model, capabilities: [] });
    check(false, "invalid proposal is refused");
  } catch (error) {
    check(error instanceof UserWorldsError && error.code === "invalid_input", "invalid proposal is refused with a reason");
  }
} finally {
  await pool.end();
  await cleanUp();
}

async function cleanUp(): Promise<void> {
  const owner = new pg.Client({ connectionString: ownerUrl });
  await owner.connect();
  try {
    await owner.query("BEGIN");
    const orgs = await owner.query<{ id: string }>(`
      SELECT o.id FROM app.organization o JOIN app.app_user u ON u.id = o.personal_owner_user_id
      WHERE u.auth_subject = ANY($1)`, [[maker, stranger]]);
    const ids = orgs.rows.map((row) => row.id);
    for (const table of [
      "channel_message", "pending_work", "embodiment", "device_inventory", "controller", "controller_pairing",
      "installed_device_part", "provider_capability", "installed_device",
      "provider", "character_turn", "mate",
      "service_principal_environment", "service_principal", "environment", "membership",
    ]) {
      await owner.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [ids]);
    }
    await owner.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [ids]);
    await owner.query(`DELETE FROM catalog.device_model WHERE proposed_by_user_id IN
      (SELECT id FROM app.app_user WHERE auth_subject = ANY($1))`, [[maker, stranger]]);
    await owner.query("DELETE FROM app.app_user WHERE auth_subject = ANY($1)", [[maker, stranger]]);
    await owner.query("COMMIT");
    console.log(`cleaned up ${ids.length} test organization(s)`);
  } catch (error) {
    await owner.query("ROLLBACK");
    console.error("Cleanup failed; remove live-check:* rows by hand.", error);
    process.exitCode = 1;
  } finally {
    await owner.end();
  }
}
