// Applies a workspace config file (one small world) to the database.
// Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:apply -- workspaces/<name>.json
//
// Idempotent: rerunning updates the same rows. Devices and grants missing from
// the file are removed from the world but not deleted, so history keeps its references.
import { readFile } from "node:fs/promises";
import { resolve } from "node:path";

import pg from "pg";

type WorkspaceConfig = {
  organizationId: string;
  environmentId: string;
  name: string;
  description: string;
  experience: string;
  timeZone?: string;
  publicViewer?: { userId: string; authSubject: string };
  /** The service principal the web app's characters run as in this workspace. */
  characterAgent?: { id: string; tokenSubject: string };
  mates: { name: string; embodimentLabel: string }[];
  devices: { alias: string; model: string; placement: string; connected: boolean; manifest?: string }[];
  grants: { mate: string; device: string; capability: string }[];
};

type CapabilityDefinition = { name: string; kind: "read" | "physical_action"; summary?: string };
type ManifestFinding = {
  capability: string;
  status: string;
  attempted?: boolean;
  behaviorChecked?: string;
  observedResult?: string;
  limitations?: string[];
  evidenceTime?: string;
};

const configPath = process.argv[2];
const databaseUrl = process.env.SUPABASE_MIGRATION_DATABASE_URL;
if (!configPath || !databaseUrl) {
  console.error("Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:apply -- workspaces/<name>.json");
  process.exit(2);
}

const config = JSON.parse(await readFile(resolve(configPath), "utf8")) as WorkspaceConfig;
const client = new pg.Client({ connectionString: databaseUrl, application_name: "animates-workspace-apply" });
await client.connect();

try {
  await client.query("BEGIN");
  const org = config.organizationId;
  const env = config.environmentId;

  const organization = await client.query("SELECT 1 FROM app.organization WHERE id = $1", [org]);
  if (organization.rowCount === 0) throw new Error(`Organization ${org} does not exist.`);

  await client.query(`
    INSERT INTO app.environment (id, organization_id, name, description, experience, time_zone)
    VALUES ($1, $2, $3, $4, $5, $6)
    ON CONFLICT (id) DO UPDATE SET
      name = EXCLUDED.name, description = EXCLUDED.description,
      experience = EXCLUDED.experience, time_zone = EXCLUDED.time_zone, updated_at = now()
  `, [env, org, config.name, config.description, config.experience, config.timeZone ?? "UTC"]);

  if (config.publicViewer) {
    await client.query(`
      INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)
      ON CONFLICT (id) DO UPDATE SET auth_subject = EXCLUDED.auth_subject, updated_at = now()
    `, [config.publicViewer.userId, config.publicViewer.authSubject]);
    await client.query(`
      INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, 'observer', 'active')
      ON CONFLICT (organization_id, user_id) DO UPDATE SET role = 'observer', status = 'active', updated_at = now()
    `, [org, config.publicViewer.userId]);
  }

  if (config.characterAgent) {
    await client.query(`
      INSERT INTO app.service_principal (id, organization_id, kind, token_subject, status)
      VALUES ($1, $2, 'background_agent', $3, 'active')
      ON CONFLICT (id) DO UPDATE SET token_subject = EXCLUDED.token_subject, status = 'active', updated_at = now()
    `, [config.characterAgent.id, org, config.characterAgent.tokenSubject]);
    await client.query(`
      INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
      VALUES ($1, $2, $3)
      ON CONFLICT (service_principal_id, environment_id) DO NOTHING
    `, [org, config.characterAgent.id, env]);
  }

  const mateIds = new Map<string, string>();
  for (const mate of config.mates) {
    const result = await client.query<{ id: string }>(`
      UPDATE app.mate SET embodiment_label = $3, updated_at = now()
      WHERE organization_id = $1 AND display_name = $2
      RETURNING id
    `, [org, mate.name, mate.embodimentLabel]);
    const id = result.rows[0]?.id;
    if (!id) throw new Error(`Mate ${mate.name} does not exist in organization ${org}.`);
    mateIds.set(mate.name, id);
  }

  const capabilityIds = new Map<string, { providerId: string; capabilityId: string; kind: string }>();
  const providerIds: string[] = [];
  for (const device of config.devices) {
    const model = await client.query<{ id: string; capability_definitions: CapabilityDefinition[] }>(
      "SELECT id, capability_definitions FROM catalog.device_model WHERE slug = $1",
      [device.model],
    );
    const modelRow = model.rows[0];
    if (!modelRow) throw new Error(`Device model ${device.model} is not in the registry.`);

    const provider = await client.query<{ id: string }>(`
      INSERT INTO app.provider (organization_id, environment_id, kind, display_alias, status, placement)
      VALUES ($1, $2, 'installed_device', $3, $4, $5)
      ON CONFLICT (organization_id, environment_id, display_alias) DO UPDATE SET
        status = EXCLUDED.status, placement = EXCLUDED.placement, removed_at = NULL, updated_at = now()
      RETURNING id
    `, [org, env, device.alias, device.connected ? "active" : "inactive", device.placement]);
    const providerId = provider.rows[0]!.id;
    providerIds.push(providerId);

    await client.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (provider_id) DO UPDATE SET device_model_id = EXCLUDED.device_model_id, updated_at = now()
    `, [providerId, org, env, modelRow.id]);

    const findings = device.manifest ? await readFindings(device.manifest) : [];
    for (const definition of modelRow.capability_definitions) {
      const finding = findings.find((item) => item.capability === definition.name);
      const capability = await client.query<{ id: string }>(`
        INSERT INTO app.provider_capability (
          organization_id, environment_id, provider_id, name, kind, status,
          behavior_checked, observed_result, limitations, evidence_time
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10)
        ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE SET
          kind = EXCLUDED.kind, status = EXCLUDED.status,
          behavior_checked = EXCLUDED.behavior_checked, observed_result = EXCLUDED.observed_result,
          limitations = EXCLUDED.limitations, evidence_time = EXCLUDED.evidence_time,
          updated_at = now()
        RETURNING id
      `, [
        org, env, providerId, definition.name, definition.kind,
        toStatus(finding?.status),
        finding?.behaviorChecked ?? null,
        finding ? (finding.attempted ? finding.observedResult ?? null : "Probe built; not yet run on this exact device.") : null,
        JSON.stringify(finding?.limitations ?? []),
        finding?.attempted ? finding.evidenceTime ?? null : null,
      ]);
      capabilityIds.set(`${device.alias}\u0000${definition.name}`, {
        providerId,
        capabilityId: capability.rows[0]!.id,
        kind: definition.kind,
      });
    }
  }

  await client.query(`
    UPDATE app.provider SET status = 'inactive', removed_at = coalesce(removed_at, now()), updated_at = now()
    WHERE organization_id = $1 AND environment_id = $2 AND kind = 'installed_device'
      AND NOT (id = ANY($3::uuid[]))
  `, [org, env, providerIds]);

  await client.query(`
    UPDATE app.permission SET status = 'inactive', updated_at = now()
    WHERE organization_id = $1 AND environment_id = $2
  `, [org, env]);
  for (const grant of config.grants) {
    const mateId = mateIds.get(grant.mate);
    const capability = capabilityIds.get(`${grant.device}\u0000${grant.capability}`);
    if (!mateId) throw new Error(`Grant names unknown Mate ${grant.mate}.`);
    if (!capability) throw new Error(`Grant names unknown capability ${grant.capability} on ${grant.device}.`);
    await client.query(`
      INSERT INTO app.permission (organization_id, environment_id, mate_id, provider_id, capability_id, operation, status)
      VALUES ($1, $2, $3, $4, $5, $6, 'active')
      ON CONFLICT (organization_id, environment_id, mate_id, provider_id, capability_id, operation)
      DO UPDATE SET status = 'active', updated_at = now()
    `, [org, env, mateId, capability.providerId, capability.capabilityId,
      capability.kind === "physical_action" ? "request_action" : "read"]);
  }

  await client.query("COMMIT");
  console.log(`Applied ${config.name}: ${config.devices.length} devices, ${config.grants.length} grants, ${config.mates.length} Mates.`);
} catch (error) {
  await client.query("ROLLBACK");
  throw error;
} finally {
  await client.end();
}

async function readFindings(path: string): Promise<ManifestFinding[]> {
  const manifest = JSON.parse(await readFile(resolve(path), "utf8")) as { findings?: ManifestFinding[] };
  return manifest.findings ?? [];
}

function toStatus(status: string | undefined): "available" | "unavailable" | "unverified" {
  const value = status?.toLowerCase();
  return value === "available" || value === "unavailable" ? value : "unverified";
}
