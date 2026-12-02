// Applies a World config file to the database.
// Usage: SUPABASE_MIGRATION_DATABASE_URL=... npm run workspace:apply -- workspaces/<name>.json
//
// Idempotent: rerunning updates the same rows. Devices missing from the file are
// removed from the World but not deleted, so history keeps its references. Setup
// is two steps, as in the app: register each device, then put a Mate in it or not.
import { randomUUID } from "node:crypto";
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
  /** The Director's brief and how often it checks in (minutes); omit for none. */
  director?: { scenario: string; heartbeatMinutes?: number; mode?: "setup" | "live"; hours?: { from: string; to: string } | null };
  devices: { alias: string; model: string; parts?: string[]; placement: string; connected: boolean; manifest?: string }[];
  /** A Mate and the device it is (null while its Body is not connected). New Mates need a profile. */
  mates: {
    name: string;
    device: string | null;
    identitySummary?: string;
    traits?: string[];
    recurringConcerns?: string[];
    establishedFacts?: string[];
    voice?: string;
    lens?: string;
    sampleLines?: string[];
  }[];
};

type CapabilityDefinition = { name: string; kind: "read" | "physical_action"; summary?: string; sensitive?: boolean };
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

  // The config sets the Scenario and Heartbeat. What the owner set on the site (Live or setting up,
  // the hours) and the last Heartbeat time stay, unless the config gives them.
  await client.query(`
    UPDATE app.environment
    SET director = (SELECT coalesce(jsonb_object_agg(key, value), '{}'::jsonb) FROM jsonb_each(director)
                    WHERE key IN ('mode', 'hours', 'lastHeartbeatAt')) || $3::jsonb
    WHERE organization_id = $1 AND id = $2
  `, [org, env, JSON.stringify(config.director ?? {})]);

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

  const providerIds = new Map<string, string>();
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
    providerIds.set(device.alias, providerId);

    await client.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, $4)
      ON CONFLICT (provider_id) DO UPDATE SET device_model_id = EXCLUDED.device_model_id, updated_at = now()
    `, [providerId, org, env, modelRow.id]);

    // A device can be built from several registry parts and does what all of them can.
    await client.query("DELETE FROM app.installed_device_part WHERE provider_id = $1", [providerId]);
    const definitions = [...modelRow.capability_definitions];
    for (const slug of device.parts ?? []) {
      const part = await client.query<{ id: string; capability_definitions: CapabilityDefinition[] }>(
        "SELECT id, capability_definitions FROM catalog.device_model WHERE slug = $1",
        [slug],
      );
      const partRow = part.rows[0];
      if (!partRow) throw new Error(`Part ${slug} of ${device.alias} is not in the registry.`);
      await client.query(`
        INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id)
        VALUES ($1, $2, $3, $4)
      `, [org, env, providerId, partRow.id]);
      definitions.push(...partRow.capability_definitions.filter((item) => !definitions.some((known) => known.name === item.name)));
    }

    const findings = device.manifest ? await readFindings(device.manifest) : [];
    for (const definition of definitions) {
      const finding = findings.find((item) => item.capability === definition.name);
      await client.query(`
        INSERT INTO app.provider_capability (
          organization_id, environment_id, provider_id, name, kind, status,
          behavior_checked, observed_result, limitations, evidence_time, owner_enabled
        ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::jsonb, $10, $12)
        ON CONFLICT (organization_id, environment_id, provider_id, name) DO UPDATE SET
          kind = EXCLUDED.kind, removed_at = NULL, updated_at = now(),
          -- The file's finding replaces what is known only if it was really tried, and never what the device itself showed (Try it, or its board's checks).
          status = CASE WHEN $11 AND coalesce(app.provider_capability.behavior_checked, '') NOT IN ('Tried from the device card', 'Checked by its board when it was found') THEN EXCLUDED.status ELSE app.provider_capability.status END,
          behavior_checked = CASE WHEN $11 AND coalesce(app.provider_capability.behavior_checked, '') NOT IN ('Tried from the device card', 'Checked by its board when it was found') THEN EXCLUDED.behavior_checked ELSE app.provider_capability.behavior_checked END,
          observed_result = CASE WHEN $11 AND coalesce(app.provider_capability.behavior_checked, '') NOT IN ('Tried from the device card', 'Checked by its board when it was found') THEN EXCLUDED.observed_result ELSE app.provider_capability.observed_result END,
          limitations = CASE WHEN $11 AND coalesce(app.provider_capability.behavior_checked, '') NOT IN ('Tried from the device card', 'Checked by its board when it was found') THEN EXCLUDED.limitations ELSE app.provider_capability.limitations END,
          evidence_time = CASE WHEN $11 AND coalesce(app.provider_capability.behavior_checked, '') NOT IN ('Tried from the device card', 'Checked by its board when it was found') THEN EXCLUDED.evidence_time ELSE app.provider_capability.evidence_time END
      `, [
        org, env, providerId, definition.name, definition.kind,
        toStatus(finding?.status),
        finding?.behaviorChecked ?? null,
        finding ? (finding.attempted ? finding.observedResult ?? null : "Probe built; not yet run on this exact device.") : null,
        JSON.stringify(finding?.limitations ?? []),
        finding?.attempted ? finding.evidenceTime ?? null : null,
        finding?.attempted === true,
        // A sensitive capability starts Off, as when the owner adds a device; an existing row keeps the owner's choice.
        definition.sensitive !== true,
      ]);
    }
  }

  await client.query(`
    UPDATE app.provider SET status = 'inactive', removed_at = coalesce(removed_at, now()), updated_at = now()
    WHERE organization_id = $1 AND environment_id = $2 AND kind = 'installed_device'
      AND NOT (id = ANY($3::uuid[]))
  `, [org, env, [...providerIds.values()]]);
  await client.query(`
    DELETE FROM app.embodiment
    WHERE organization_id = $1 AND environment_id = $2 AND NOT (provider_id = ANY($3::uuid[]))
  `, [org, env, [...providerIds.values()]]);

  for (const mate of config.mates) {
    const existing = await client.query<{ id: string }>(`
      UPDATE app.mate SET environment_id = $3, updated_at = now()
      WHERE organization_id = $1 AND display_name = $2 AND removed_at IS NULL
      RETURNING id
    `, [org, mate.name, env]);
    let mateId = existing.rows[0]?.id;
    // Who the Mate is, as the config describes it; only the fields it gives.
    const described = {
      ...(mate.identitySummary ? { identitySummary: mate.identitySummary } : {}),
      ...(mate.traits ? { personalityTraits: mate.traits } : {}),
      ...(mate.recurringConcerns ? { recurringConcerns: mate.recurringConcerns } : {}),
      ...(mate.establishedFacts ? { establishedFacts: mate.establishedFacts } : {}),
      ...(mate.voice ? { voice: mate.voice } : {}),
      ...(mate.lens ? { lens: mate.lens } : {}),
      ...(mate.sampleLines ? { sampleLines: mate.sampleLines } : {}),
    };
    if (mateId && Object.keys(described).length > 0) {
      await client.query("UPDATE app.mate SET profile = profile || $2::jsonb, version = version + 1, updated_at = now() WHERE id = $1",
        [mateId, JSON.stringify(described)]);
    }
    if (!mateId) {
      if (!mate.identitySummary) throw new Error(`New Mate ${mate.name} needs an identitySummary.`);
      mateId = randomUUID();
      const profile = {
        schemaVersion: 1,
        mateId,
        displayName: mate.name,
        personalityTraits: [],
        recurringConcerns: [],
        establishedFacts: [],
        ...described,
      };
      await client.query(`
        INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
        VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)
      `, [mateId, org, env, mate.name, JSON.stringify(profile),
        JSON.stringify({ beliefs: [], goals: [], relationships: [], memories: [] })]);
    }

    await client.query("DELETE FROM app.embodiment WHERE mate_id = $1", [mateId]);
    if (mate.device !== null) {
      const providerId = providerIds.get(mate.device);
      if (!providerId) throw new Error(`Mate ${mate.name} names unknown device ${mate.device}.`);
      await client.query("DELETE FROM app.embodiment WHERE provider_id = $1", [providerId]);
      await client.query(`
        INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id)
        VALUES ($1, $2, $3, $4)
      `, [org, env, mateId, providerId]);
    }
  }

  await client.query("COMMIT");
  const withMate = config.mates.filter((mate) => mate.device !== null).length;
  console.log(`Applied ${config.name}: ${config.devices.length} devices, ${config.mates.length} Mates (${withMate} in a device).`);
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
