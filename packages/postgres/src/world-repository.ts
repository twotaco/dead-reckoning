import type { QueryResultRow } from "pg";

import type { RepositoryTransactionClient } from "./repositories.js";
import type { VerifiedPrincipalContext } from "./transaction-runner.js";

export type RegistryDeviceModel = Readonly<{
  id: string;
  slug: string | null;
  manufacturer: string;
  model: string;
  category: string | null;
  connectionType: "direct" | "vendor_cloud" | "local_bridge" | null;
  connectionDetail: string | null;
  capabilities: readonly Readonly<{ name: string; kind: string; summary?: string }>[];
  notes: string | null;
  /** Curated by Animates, or proposed by a maker. */
  origin: "curated" | "proposed";
  /** Distinct capabilities that have passed a test on at least one real device. */
  provenCapabilities: number;
}>;

export type WorkspaceSnapshot = Readonly<{
  environment: Readonly<{
    id: string;
    name: string;
    description: string | null;
    experience: string | null;
    timeZone: string;
    /** Stored skin tokens, unvalidated here; the application parses them. */
    theme: unknown;
    themePrompt: string | null;
  }>;
  mates: readonly Readonly<{
    id: string;
    name: string;
    identitySummary: string;
    traits: readonly string[];
    embodimentLabel: string | null;
  }>[];
  devices: readonly Readonly<{
    providerId: string;
    alias: string;
    placement: string | null;
    status: "active" | "inactive" | "unavailable";
    modelId: string;
  }>[];
  capabilities: readonly Readonly<{
    providerId: string;
    name: string;
    kind: string;
    status: "available" | "unavailable" | "unverified";
    observedResult: string | null;
  }>[];
  grants: readonly Readonly<{ mateId: string; providerId: string; capabilityName: string; operation: string }>[];
  registry: readonly RegistryDeviceModel[];
  /** When each device last sent an Observation. */
  deviceReports: readonly Readonly<{ providerId: string; lastReportedAt: string }>[];
  /** Most recent first: character turns, and Observations no turn answered yet. */
  timeline: readonly TimelineRecord[];
}>;

export type TimelineRecord =
  | Readonly<{ kind: "turn"; id: string; at: string; inputKind: "genuine_physical" | "manual"; record: unknown }>
  | Readonly<{
      kind: "observation";
      id: string;
      at: string;
      providerAlias: string;
      observationType: string;
      summary: string | null;
    }>;

const TIMELINE_LIMIT = 20;

export interface WorldRepository {
  /** Everything the platform views need for one authorized workspace. */
  loadWorkspace(environmentId: string): Promise<WorkspaceSnapshot | null>;
}

type Row = QueryResultRow & Record<string, unknown>;

export class PgWorldRepository implements WorldRepository {
  constructor(
    private readonly client: RepositoryTransactionClient,
    private readonly context: VerifiedPrincipalContext,
  ) {}

  async loadWorkspace(environmentId: string): Promise<WorkspaceSnapshot | null> {
    if (!this.context.environmentIds.includes(environmentId)) return null;
    const org = this.context.organizationId;
    const scope = [org, environmentId];

    const environment = await this.client.query<Row>(`
      SELECT id, name, description, experience, time_zone, theme, theme_prompt
      FROM app.environment WHERE organization_id = $1 AND id = $2
    `, scope);
    const environmentRow = environment.rows[0];
    if (!environmentRow) return null;

    // One connection runs one query at a time, so these run in sequence.
    const mates = await this.client.query<Row>(`
        SELECT id, display_name, profile, embodiment_label
        FROM app.mate WHERE organization_id = $1 ORDER BY display_name, id
      `, [org]);
    const devices = await this.client.query<Row>(`
        SELECT p.id, p.display_alias, p.placement, p.status, d.device_model_id
        FROM app.provider AS p
        JOIN app.installed_device AS d
          ON d.provider_id = p.id AND d.organization_id = p.organization_id AND d.environment_id = p.environment_id
        WHERE p.organization_id = $1 AND p.environment_id = $2 AND p.removed_at IS NULL
        ORDER BY p.created_at, p.display_alias
      `, scope);
    const capabilities = await this.client.query<Row>(`
        SELECT c.provider_id, c.name, c.kind, c.status, c.observed_result
        FROM app.provider_capability AS c
        JOIN app.provider AS p
          ON p.id = c.provider_id AND p.organization_id = c.organization_id AND p.environment_id = c.environment_id
        WHERE c.organization_id = $1 AND c.environment_id = $2 AND p.removed_at IS NULL
        ORDER BY c.provider_id, c.name
      `, scope);
    const grants = await this.client.query<Row>(`
        SELECT g.mate_id, g.provider_id, c.name AS capability_name, g.operation
        FROM app.permission AS g
        JOIN app.provider_capability AS c
          ON c.id = g.capability_id AND c.organization_id = g.organization_id AND c.environment_id = g.environment_id
        JOIN app.provider AS p
          ON p.id = g.provider_id AND p.organization_id = g.organization_id AND p.environment_id = g.environment_id
        WHERE g.organization_id = $1 AND g.environment_id = $2 AND g.status = 'active' AND p.removed_at IS NULL
      `, scope);
    const registry = await this.client.query<Row>(`
        SELECT m.id, m.slug, m.manufacturer, m.model, m.category, m.connection_type, m.connection_detail,
               m.capability_definitions, m.public_notes, m.origin, coalesce(proof.proven_capabilities, 0) AS proven
        FROM catalog.device_model AS m
        LEFT JOIN catalog.device_model_proof() AS proof ON proof.device_model_id = m.id
        ORDER BY m.origin, m.manufacturer, m.model
      `);

    const reports = await this.client.query<Row>(`
        SELECT provider_id, max(received_at) AS last_reported_at
        FROM app.observation WHERE organization_id = $1 AND environment_id = $2
        GROUP BY provider_id
      `, scope);
    const turns = await this.client.query<Row>(`
        SELECT id, input_kind, created_at, record
        FROM app.character_turn WHERE organization_id = $1 AND environment_id = $2
        ORDER BY created_at DESC, id DESC LIMIT ${TIMELINE_LIMIT}
      `, scope);
    const unanswered = await this.client.query<Row>(`
        SELECT o.id, o.received_at, o.observation_type, o.fact->>'summary' AS summary, p.display_alias
        FROM app.observation AS o
        JOIN app.provider AS p
          ON p.id = o.provider_id AND p.organization_id = o.organization_id AND p.environment_id = o.environment_id
        WHERE o.organization_id = $1 AND o.environment_id = $2
          AND NOT EXISTS (SELECT 1 FROM app.character_turn AS t WHERE t.observation_id = o.id)
        ORDER BY o.received_at DESC, o.id DESC LIMIT ${TIMELINE_LIMIT}
      `, scope);
    const timeline: TimelineRecord[] = [
      ...turns.rows.map((row): TimelineRecord => ({
        kind: "turn",
        id: String(row.id),
        at: isoTime(row.created_at),
        inputKind: row.input_kind === "genuine_physical" ? "genuine_physical" : "manual",
        record: row.record,
      })),
      ...unanswered.rows.map((row): TimelineRecord => ({
        kind: "observation",
        id: String(row.id),
        at: isoTime(row.received_at),
        providerAlias: String(row.display_alias),
        observationType: String(row.observation_type),
        summary: nullableText(row.summary),
      })),
    ].sort((left, right) => right.at.localeCompare(left.at)).slice(0, TIMELINE_LIMIT);

    return {
      deviceReports: reports.rows.map((row) => ({
        providerId: String(row.provider_id),
        lastReportedAt: isoTime(row.last_reported_at),
      })),
      timeline,
      environment: {
        id: String(environmentRow.id),
        name: String(environmentRow.name),
        description: nullableText(environmentRow.description),
        experience: nullableText(environmentRow.experience),
        timeZone: String(environmentRow.time_zone ?? "UTC"),
        theme: environmentRow.theme ?? null,
        themePrompt: nullableText(environmentRow.theme_prompt),
      },
      mates: mates.rows.map((row) => {
        const profile = (row.profile ?? {}) as { identitySummary?: unknown; personalityTraits?: unknown };
        return {
          id: String(row.id),
          name: String(row.display_name),
          identitySummary: typeof profile.identitySummary === "string" ? profile.identitySummary : "",
          traits: Array.isArray(profile.personalityTraits) ? profile.personalityTraits.map(String) : [],
          embodimentLabel: nullableText(row.embodiment_label),
        };
      }),
      devices: devices.rows.map((row) => ({
        providerId: String(row.id),
        alias: String(row.display_alias),
        placement: nullableText(row.placement),
        status: row.status as "active" | "inactive" | "unavailable",
        modelId: String(row.device_model_id),
      })),
      capabilities: capabilities.rows.map((row) => ({
        providerId: String(row.provider_id),
        name: String(row.name),
        kind: String(row.kind),
        status: row.status as "available" | "unavailable" | "unverified",
        observedResult: nullableText(row.observed_result),
      })),
      grants: grants.rows.map((row) => ({
        mateId: String(row.mate_id),
        providerId: String(row.provider_id),
        capabilityName: String(row.capability_name),
        operation: String(row.operation),
      })),
      registry: registry.rows.map((row) => ({
        id: String(row.id),
        slug: nullableText(row.slug),
        manufacturer: String(row.manufacturer),
        model: String(row.model),
        category: nullableText(row.category),
        connectionType: nullableText(row.connection_type) as RegistryDeviceModel["connectionType"],
        connectionDetail: nullableText(row.connection_detail),
        capabilities: Array.isArray(row.capability_definitions)
          ? (row.capability_definitions as RegistryDeviceModel["capabilities"])
          : [],
        notes: nullableText(row.public_notes),
        origin: row.origin === "proposed" ? "proposed" as const : "curated" as const,
        provenCapabilities: Number(row.proven ?? 0),
      })),
    };
  }
}

function isoTime(value: unknown): string {
  return value instanceof Date ? value.toISOString() : new Date(String(value)).toISOString();
}

function nullableText(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}
