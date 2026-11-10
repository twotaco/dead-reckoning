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

  view = await users.setup("maker-token", id, (setup) => setup.removeDevice(id, device!.id));
  check(view.smallWorld.devices.length === 0 && view.smallWorld.mates.find((item) => item.id === mate!.id)?.bodyDeviceId === null,
    "removing a device leaves its Mate without a Body");

  try {
    await users.getWorld("stranger-token", id);
    check(false, "stranger is refused");
  } catch (error) {
    check(error instanceof UserWorldsError && error.code === "not_found", "stranger is refused");
  }
  check((await users.listWorlds("stranger-token")).length === 0, "stranger lists no worlds");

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
      "channel_message", "pending_work", "embodiment", "installed_device_part", "provider_capability", "installed_device",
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
