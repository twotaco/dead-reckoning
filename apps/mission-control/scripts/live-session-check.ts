// End-to-end check of sign-in on the deployed site without sending email: a
// throwaway confirmed account is created through the Supabase admin API, signs
// in with a password, creates and reads a world through the public API, designs
// and saves a skin (one real design: a few model calls), and is deleted
// afterwards along with its world.
//
// Usage: SITE_URL=... SUPABASE_URL=... SUPABASE_SECRET_KEY=<service_role key> SUPABASE_PUBLISHABLE_KEY=... \
//        SUPABASE_MIGRATION_DATABASE_URL=... npx tsx apps/mission-control/scripts/live-session-check.ts
import { randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import pg from "pg";

const { SITE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_PUBLISHABLE_KEY, SUPABASE_MIGRATION_DATABASE_URL } = process.env;
if (!SITE_URL || !SUPABASE_URL || !SUPABASE_SECRET_KEY || !SUPABASE_PUBLISHABLE_KEY || !SUPABASE_MIGRATION_DATABASE_URL) {
  console.error("Set SITE_URL, SUPABASE_URL, SUPABASE_SECRET_KEY, SUPABASE_PUBLISHABLE_KEY, SUPABASE_MIGRATION_DATABASE_URL.");
  process.exit(2);
}

const admin = createClient(SUPABASE_URL, SUPABASE_SECRET_KEY, { auth: { persistSession: false } });
const email = `live-check-${randomUUID()}@animates.invalid`;
const password = randomBytes(24).toString("base64url");

function check(condition: unknown, label: string): void {
  if (!condition) throw new Error(`FAILED: ${label}`);
  console.log(`ok  ${label}`);
}

async function api(path: string, token: string, init?: { method?: string; body?: unknown }) {
  const response = await fetch(new URL(path, SITE_URL), {
    method: init?.method ?? "GET",
    headers: {
      authorization: `Bearer ${token}`,
      ...(init?.body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(init?.body === undefined ? {} : { body: JSON.stringify(init.body) }),
  });
  return { status: response.status, body: await response.json() as Record<string, unknown> };
}

const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
if (created.error || !created.data.user) throw created.error ?? new Error("No user created");
const userId = created.data.user.id;

try {
  const browser = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, { auth: { persistSession: false } });
  const session = await browser.auth.signInWithPassword({ email, password });
  const token = session.data.session?.access_token;
  check(token, "throwaway account signs in");

  const empty = await api("/api/me/worlds", token!);
  check(empty.status === 200 && Array.isArray(empty.body.worlds) && empty.body.worlds.length === 0, "new account has no worlds");

  const made = await api("/api/worlds", token!, { method: "POST", body: { name: "Session check", description: "Temporary." } });
  check(made.status === 201 && made.body.role === "administrator", "account creates a world it owns");

  const id = String(made.body.environmentId);
  const device = await api(`/api/worlds/${id}/devices`, token!, {
    method: "POST", body: { alias: "Desk cam", model: "tplink-tapo-c520ws", placement: "Desk" },
  });
  check(device.status === 200, "owner adds a device from the registry");

  // Put a Mate in the device, speak to it in the Channel, and wait for the worker to answer.
  const deviceId = String(((device.body.smallWorld as { devices: { id: string }[] }).devices[0])?.id);
  const mate = await api(`/api/worlds/${id}/mates`, token!, {
    method: "POST",
    body: { name: "Lens", identitySummary: "A sleepy desk camera that answers in as few words as it can.", traits: ["terse"], deviceId },
  });
  const mates = (mate.body.smallWorld as { mates: { name: string; bodyDeviceId: string | null }[] }).mates;
  check(mate.status === 200 && mates.some((item) => item.name === "Lens" && item.bodyDeviceId === deviceId), "owner puts a Mate in the device");
  const spoken = await api(`/api/worlds/${id}/channel`, token!, { method: "POST", body: { text: "Lens, are you awake?" } });
  check(spoken.status === 200, "owner speaks in the Channel");
  let answer: { speaker: string; text: string } | undefined;
  for (let attempt = 0; attempt < 30 && answer === undefined; attempt += 1) {
    await new Promise((resolve) => setTimeout(resolve, 5_000));
    const world = await api(`/api/worlds/${id}`, token!);
    const channel = (world.body.smallWorld as { channel: { kind: string; speaker: string; text: string }[] }).channel;
    answer = channel.find((entry) => entry.kind === "mate");
  }
  check(answer?.speaker === "Lens", `the named Mate answers through the worker: "${answer?.text ?? ""}"`);

  const designed = await api(`/api/worlds/${id}/theme/design`, token!, { method: "POST", body: { prompt: "A haunted house on a foggy hill" } });
  const theme = designed.body.theme as Record<string, unknown> | undefined;
  check(designed.status === 200 && typeof theme?.backdropUrl === "string", `owner designs a skin with a painted background (${String(theme?.name)})`);
  const picture = String(theme!.backdropUrl);
  check(picture.startsWith(`/api/worlds/${id}/skin/`), "the picture loads through the world's own route");
  check((await fetch(new URL(picture, SITE_URL))).status === 401, "the picture is refused without a session");
  const image = await fetch(new URL(picture, SITE_URL), { headers: { authorization: `Bearer ${token}` } });
  check(image.status === 200 && image.headers.get("content-type") === "image/jpeg" && (await image.arrayBuffer()).byteLength > 10_000,
    "a signed-in member gets the picture");
  const saved = await api(`/api/worlds/${id}/theme`, token!, { method: "PUT", body: { theme, prompt: "A haunted house on a foggy hill" } });
  check(saved.status === 200 && (saved.body.theme as Record<string, unknown>)?.backdropUrl === picture, "owner saves the skin with its picture");
  const keptImage = await fetch(new URL(picture, SITE_URL), { headers: { authorization: `Bearer ${token}` } });
  check(keptImage.status === 200, "the saved picture still loads after moving out of drafts");
  const reset = await api(`/api/worlds/${id}/theme`, token!, { method: "DELETE" });
  check(reset.status === 200 && reset.body.theme === null, "owner resets to the default look");
  check((await fetch(new URL(picture, SITE_URL), { headers: { authorization: `Bearer ${token}` } })).status === 404,
    "resetting deletes the picture");

  const observation = await api("/api/observations", token!, { method: "POST", body: { summary: "x" } });
  check(observation.status === 401, "a non-member cannot send the showcase an observation");
} finally {
  const owner = new pg.Client({ connectionString: SUPABASE_MIGRATION_DATABASE_URL });
  await owner.connect();
  try {
    await owner.query("BEGIN");
    const orgs = await owner.query<{ id: string }>(`
      SELECT o.id FROM app.organization o JOIN app.app_user u ON u.id = o.personal_owner_user_id
      WHERE u.auth_subject = $1`, [userId]);
    const ids = orgs.rows.map((row) => row.id);
    for (const table of [
      "channel_message", "pending_work", "embodiment", "installed_device_part", "provider_capability", "installed_device",
      "provider", "character_turn", "mate",
      "service_principal_environment", "service_principal", "environment", "membership",
    ]) {
      await owner.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [ids]);
    }
    await owner.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [ids]);
    await owner.query("DELETE FROM app.app_user WHERE auth_subject = $1", [userId]);
    await owner.query("COMMIT");
  } catch (error) {
    await owner.query("ROLLBACK");
    console.error("Database cleanup failed; remove the live-check rows by hand.", error);
    process.exitCode = 1;
  } finally {
    await owner.end();
  }
  const removed = await admin.auth.admin.deleteUser(userId);
  console.log(removed.error ? `could not delete account: ${removed.error.message}` : "cleaned up account and world");
}
