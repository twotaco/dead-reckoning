// Makes the same one-time pairing code as Connect on a device card, for when
// no administrator can sign in to press it. Prints the line to paste on the board.
// Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:pair-code -- workspaces/<name>.json "<device alias>" <site origin>
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import pg from "pg";

const PAIRING_MINUTES = 15;
const [configPath, alias, origin] = process.argv.slice(2);
const databaseUrl = process.env.SUPABASE_MIGRATION_DATABASE_URL;
if (!configPath || !alias || !origin || !/^https?:\/\/[^/\s]+$/u.test(origin) || !databaseUrl) {
  console.error('Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:pair-code -- workspaces/<name>.json "<device alias>" https://<site>');
  process.exit(2);
}

const config = JSON.parse(await readFile(resolve(configPath), "utf8")) as { organizationId: string; environmentId: string; name: string };
const client = new pg.Client({ connectionString: databaseUrl, application_name: "animates-pair-code" });
await client.connect();
try {
  await client.query("BEGIN");
  const device = await client.query<{ id: string }>(`
    SELECT id::text FROM app.provider
    WHERE organization_id = $1 AND environment_id = $2 AND kind = 'installed_device'
      AND removed_at IS NULL AND lower(display_alias) = lower($3)
  `, [config.organizationId, config.environmentId, alias]);
  if (device.rows.length !== 1) throw new Error(`No device called "${alias}" in ${config.name}.`);
  const providerId = device.rows[0]!.id;
  const code = randomBytes(18).toString("base64url");
  await client.query(`
    DELETE FROM app.controller_pairing
    WHERE organization_id = $1 AND environment_id = $2 AND provider_id = $3 AND used_at IS NULL
  `, [config.organizationId, config.environmentId, providerId]);
  await client.query(`
    INSERT INTO app.controller_pairing (organization_id, environment_id, provider_id, code_hash, expires_at)
    VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))
  `, [config.organizationId, config.environmentId, providerId,
      createHash("sha256").update(code, "utf8").digest(), PAIRING_MINUTES]);
  await client.query("COMMIT");
  console.log(`Pairing code for ${alias} in ${config.name}, good for ${PAIRING_MINUTES} minutes. On the board, run:`);
  console.log(`curl -fsSL ${origin}/pi | sh -s -- ${code}`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}
