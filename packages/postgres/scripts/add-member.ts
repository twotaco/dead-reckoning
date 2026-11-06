// Makes a signed-up Animates account a member of a workspace's organization.
// The person must have signed in once so Supabase Auth knows their email.
// Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:add-member -- workspaces/<name>.json <email> [operator|administrator|observer]
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import pg from "pg";

const [configPath, email, role = "operator"] = process.argv.slice(2);
const databaseUrl = process.env.SUPABASE_MIGRATION_DATABASE_URL;
if (!configPath || !email || !databaseUrl || !["operator", "administrator", "observer"].includes(role)) {
  console.error("Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:add-member -- workspaces/<name>.json <email> [operator|administrator|observer]");
  process.exit(2);
}

const config = JSON.parse(await readFile(resolve(configPath), "utf8")) as { organizationId: string; name: string };
const client = new pg.Client({ connectionString: databaseUrl, application_name: "animates-add-member" });
await client.connect();
try {
  await client.query("BEGIN");
  const account = await client.query<{ id: string }>(
    "SELECT id::text FROM auth.users WHERE lower(email) = lower($1)",
    [email],
  );
  const subject = account.rows[0]?.id;
  if (!subject) throw new Error(`No Animates account for ${email}. Sign in once on the site first.`);
  const user = await client.query<{ id: string }>(`
    INSERT INTO app.app_user (auth_subject) VALUES ($1)
    ON CONFLICT (auth_subject) DO UPDATE SET updated_at = now()
    RETURNING id
  `, [subject]);
  await client.query(`
    INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, $3, 'active')
    ON CONFLICT (organization_id, user_id) DO UPDATE SET role = EXCLUDED.role, status = 'active', updated_at = now()
  `, [config.organizationId, user.rows[0]!.id, role]);
  await client.query("COMMIT");
  console.log(`${email} is now ${role} of ${config.name}.`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
