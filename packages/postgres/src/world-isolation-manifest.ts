/**
 * Table_Manifest for the World isolation suite (world-isolation.integration.test.ts).
 *
 * One entry for every base table in the `app` schema. The suite fails when a
 * table exists that is not listed here, or when an entry names a table that
 * does not exist, so a new table cannot ship without isolation coverage.
 *
 * Seeds are plain SQL run by the database owner, once for each of the three
 * fixture Worlds (A1 and A2 in Organization A, B1 in Organization B), or once
 * per Organization for `perOrganization` entries. Entries are in parent-first
 * order; removal runs in reverse.
 *
 * Seed templates:
 *   {{id:name}}     a uuid literal for `name` in the World being seeded
 *   {{orgid:name}}  a uuid literal for `name` in that World's Organization
 *   {{org}}         the Organization id literal; {{env}} the World id literal
 *   {{W}}           the World key (A1, A2, B1), raw, for unique text values
 *   {{model}}       a catalog Device Model id literal
 *
 * This file is test support only. It is not exported from the package.
 */
import { createHash } from "node:crypto";

export const WORLD_KEYS = ["A1", "A2", "B1"] as const;
export type WorldKey = (typeof WORLD_KEYS)[number];
export type OrganizationKey = "A" | "B";

export function organizationOf(world: WorldKey): OrganizationKey {
  return world === "B1" ? "B" : "A";
}

/** The World whose seed stands for its Organization in `perOrganization` entries. */
export function organizationSeedWorld(organization: OrganizationKey): WorldKey {
  return organization === "A" ? "A1" : "B1";
}

/** A fixture id: the `d0000000-` prefix is used by no other test file. */
export function fixtureId(name: string, scope: WorldKey | OrganizationKey): string {
  const digest = createHash("sha256").update(`world-isolation:${name}:${scope}`).digest("hex");
  return `d0000000-0000-4000-8000-${digest.slice(0, 12)}`;
}

export const FIXTURE_ORGANIZATION_IDS = [fixtureId("organization", "A"), fixtureId("organization", "B")] as const;

/** A Device Model seeded by migration 001, used for installed devices and parts. */
export const FIXTURE_DEVICE_MODEL_ID = "5f3d9a4b-ae6c-4b18-9c54-9d3a7f6e5b05";

export type TableClass = "world" | "organization" | "account";

/**
 * The runtime principals the suite runs as. `world_gateway` is an
 * `environment_gateway` principal bound to a Controller (a Board's way in);
 * `home_gateway` is one with an `app.gateway` row, and `home_gateway_device`
 * is the same Gateway speaking for one device it reaches (`app.device_id`).
 */
export const PRINCIPAL_KINDS = [
  "administrator",
  "operator",
  "observer",
  "background_agent",
  "world_gateway",
  "home_gateway",
  "home_gateway_device",
  "agent_client",
] as const;
export type PrincipalKind = (typeof PRINCIPAL_KINDS)[number];

export type Access = Readonly<{ kind: PrincipalKind; operation: string }>;

export type Writer = Access &
  Readonly<
    | { statement: "update"; set: string }
    | { statement: "delete" }
  >;

export type TableEntry = Readonly<{
  table: string;
  class: TableClass;
  /** Seed once per Organization (in World A1 and B1) instead of once per World. */
  perOrganization?: boolean;
  /**
   * How strictly a row belongs to its seed World when checking reads.
   * `world`: a row seeded for another World is foreign. `organization`: only a
   * row of the other Organization is foreign (a membership, a service principal).
   */
  ownership: "world" | "organization";
  /** One or more INSERTs; empty when another table's trigger creates the row. */
  seed: string;
  /** Columns and templates naming the seeded row the controls and probes use. */
  key: Readonly<Record<string, string>>;
  reader: Access | null;
  writer: Writer | null;
  /** Why no runtime principal can change a row, where `writer` is null. */
  ownershipNote?: string;
  /** Set when the runtime role holds no privilege on the table at all. */
  noRuntimeAccess?: string;
  /**
   * Where policies scope people (administrators, operators, observers) to the
   * Organization rather than the World, for the statements listed. For those
   * statements only the other Organization is foreign to a person; every other
   * principal kind stays scoped to its World. A membership covers the whole
   * Organization, so this grants a person nothing they could not reach by
   * acting in that World. It must narrow to the World before a World can be
   * shared with someone outside the Organization.
   */
  organizationScopeForPeople?: Readonly<{ statements: readonly PeopleStatement[]; reason: string }>;
}>;

export type PeopleStatement = "select" | "insert" | "update" | "delete";

const read = (kind: PrincipalKind, operation = "tenant_read"): Access => ({ kind, operation });
const update = (kind: PrincipalKind, operation: string, set: string): Writer => ({
  kind,
  operation,
  statement: "update",
  set,
});
const remove = (kind: PrincipalKind, operation: string): Writer => ({ kind, operation, statement: "delete" });

const appendOnly = "Append-only: the runtime role has no UPDATE privilege on this table.";
const definerOnly = "Written only by definer functions: the runtime role has SELECT and nothing else.";
const noAccess = "The runtime role holds no privilege on this table; only definer functions reach it.";

export const TABLE_MANIFEST: readonly TableEntry[] = [
  {
    table: "organization",
    class: "account",
    perOrganization: true,
    ownership: "organization",
    seed: "INSERT INTO app.organization (id, name) VALUES ({{orgid:organization}}, 'World isolation {{W}}')",
    key: { id: "{{orgid:organization}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "name = name || ' changed'"),
  },
  {
    table: "app_user",
    class: "account",
    ownership: "world",
    seed: `INSERT INTO app.app_user (id, auth_subject) VALUES
      ({{id:administrator}}, 'world-isolation-administrator-{{W}}'),
      ({{id:operator}}, 'world-isolation-operator-{{W}}'),
      ({{id:observer}}, 'world-isolation-observer-{{W}}')`,
    key: { id: "{{id:administrator}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: "The runtime role has no UPDATE privilege on accounts.",
  },
  {
    table: "environment",
    class: "organization",
    ownership: "world",
    seed: "INSERT INTO app.environment (id, organization_id, name, slug) VALUES ({{env}}, {{org}}, 'World {{W}}', lower('world-isolation-{{W}}'))",
    key: { id: "{{env}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "description = 'changed'"),
    organizationScopeForPeople: {
      statements: ["insert"],
      reason: "A new environment row is a new World: an administrator creates Worlds in its own Organization.",
    },
  },
  {
    table: "membership",
    class: "organization",
    ownership: "organization",
    seed: `INSERT INTO app.membership (organization_id, user_id, role) VALUES
      ({{org}}, {{id:administrator}}, 'administrator'),
      ({{org}}, {{id:operator}}, 'operator'),
      ({{org}}, {{id:observer}}, 'observer')`,
    key: { organization_id: "{{org}}", user_id: "{{id:observer}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "status = 'inactive'"),
  },
  {
    table: "service_principal",
    class: "organization",
    ownership: "organization",
    seed: `INSERT INTO app.service_principal (id, organization_id, kind, token_subject) VALUES
      ({{id:background_agent}}, {{org}}, 'background_agent', 'world-isolation-agent-{{W}}'),
      ({{id:world_gateway}}, {{org}}, 'environment_gateway', 'world-isolation-board-{{W}}'),
      ({{id:home_gateway}}, {{org}}, 'environment_gateway', 'world-isolation-gateway-{{W}}')`,
    key: { id: "{{id:background_agent}}" },
    reader: read("administrator", "tenant_admin"),
    writer: update("administrator", "tenant_admin", "key_id = 'changed'"),
  },
  {
    table: "service_principal_environment",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES
      ({{org}}, {{id:background_agent}}, {{env}}),
      ({{org}}, {{id:world_gateway}}, {{env}}),
      ({{org}}, {{id:home_gateway}}, {{env}})`,
    key: { service_principal_id: "{{id:background_agent}}", environment_id: "{{env}}" },
    reader: read("administrator", "tenant_admin"),
    writer: update("administrator", "tenant_admin", "created_at = created_at - interval '1 second'"),
    organizationScopeForPeople: {
      statements: ["select"],
      reason: "An administrator under tenant_admin sees every World assignment of the Organization's background agents and Gateways.",
    },
  },
  {
    table: "gateway",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.gateway (id, organization_id, environment_id, name, service_principal_id, token_hash)
      VALUES ({{id:gateway}}, {{org}}, {{env}}, 'Gateway {{W}}', {{id:home_gateway}}, sha256(convert_to('world-isolation-gateway-{{W}}', 'UTF8')))`,
    key: { id: "{{id:gateway}}" },
    // Column-level SELECT (migration 031): every column but token_hash and service_principal_id.
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly.replace("SELECT", "SELECT on some columns"),
  },
  {
    table: "provider",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES
      ({{id:board_device}}, {{org}}, {{env}}, 'installed_device', 'Board device {{W}}'),
      ({{id:gateway_device}}, {{org}}, {{env}}, 'installed_device', 'Gateway device {{W}}'),
      ({{id:source}}, {{org}}, {{env}}, 'external_source', 'Source {{W}}')`,
    key: { id: "{{id:board_device}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "display_alias = display_alias || ' changed'"),
  },
  {
    table: "installed_device",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id, gateway_id) VALUES
      ({{id:board_device}}, {{org}}, {{env}}, {{model}}, NULL),
      ({{id:gateway_device}}, {{org}}, {{env}}, {{model}}, {{id:gateway}})`,
    // The Gateway-reached device, so the gateway_id key can be probed.
    key: { provider_id: "{{id:gateway_device}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", `trigger_settings = '{"changed": true}'`),
  },
  {
    table: "external_source",
    class: "world",
    ownership: "world",
    seed: "INSERT INTO app.external_source (provider_id, organization_id, environment_id, source_type) VALUES ({{id:source}}, {{org}}, {{env}}, 'weather')",
    key: { provider_id: "{{id:source}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "source_type = 'changed'"),
  },
  {
    table: "installed_device_part",
    class: "world",
    ownership: "world",
    seed: "INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id) VALUES ({{org}}, {{env}}, {{id:board_device}}, {{model}})",
    key: { provider_id: "{{id:board_device}}", device_model_id: "{{model}}" },
    reader: read("administrator"),
    writer: remove("administrator", "tenant_admin"),
    ownershipNote: "No UPDATE privilege: rows are added and removed, never changed.",
  },
  {
    table: "provider_capability",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.provider_capability (id, organization_id, environment_id, provider_id, name, kind, status) VALUES
      ({{id:board_capability}}, {{org}}, {{env}}, {{id:board_device}}, 'local.action.move', 'physical_action', 'available'),
      ({{id:gateway_capability}}, {{org}}, {{env}}, {{id:gateway_device}}, 'local.action.move', 'physical_action', 'available')`,
    key: { id: "{{id:board_capability}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", `limitations = '["changed"]'`),
  },
  {
    table: "controller",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.controller (id, organization_id, environment_id, provider_id, service_principal_id, token_hash)
      VALUES ({{id:controller}}, {{org}}, {{env}}, {{id:board_device}}, {{id:world_gateway}}, sha256(convert_to('world-isolation-board-{{W}}', 'UTF8')))`,
    key: { id: "{{id:controller}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "board = 'changed'"),
  },
  {
    table: "controller_pairing",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.controller_pairing (id, organization_id, environment_id, provider_id, code_hash, expires_at)
      VALUES ({{id:controller_pairing}}, {{org}}, {{env}}, {{id:board_device}}, sha256(convert_to('world-isolation-pair-board-{{W}}', 'UTF8')), now() + interval '1 hour')`,
    key: { id: "{{id:controller_pairing}}" },
    reader: read("administrator"),
    writer: remove("administrator", "tenant_admin"),
    ownershipNote: "No UPDATE privilege: rows are added and removed, never changed.",
  },
  {
    table: "gateway_pairing",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.gateway_pairing (id, organization_id, environment_id, gateway_id, code_hash, expires_at)
      VALUES ({{id:gateway_pairing}}, {{org}}, {{env}}, {{id:gateway}}, sha256(convert_to('world-isolation-pair-gateway-{{W}}', 'UTF8')), now() + interval '1 hour')`,
    key: { id: "{{id:gateway_pairing}}" },
    reader: null,
    writer: null,
    noRuntimeAccess: noAccess,
  },
  {
    table: "gateway_status_event",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.gateway_status_event (id, organization_id, environment_id, gateway_id, status, world_event_seq)
      VALUES ({{id:gateway_status_event}}, {{org}}, {{env}}, {{id:gateway}}, 'online', 1)`,
    key: { id: "{{id:gateway_status_event}}" },
    reader: read("agent_client", "read_channel_events"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "device_inventory",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.device_inventory (organization_id, environment_id, provider_id, inventory)
      VALUES ({{org}}, {{env}}, {{id:board_device}}, '{"parts": []}')`,
    key: { provider_id: "{{id:board_device}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "confirmed_at = now()"),
  },
  {
    table: "mate",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ({{id:mate}}, {{org}}, {{env}}, 'Mate {{W}}', '{}', '{}')`,
    key: { id: "{{id:mate}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "version = version + 1"),
  },
  {
    table: "embodiment",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.embodiment (id, organization_id, environment_id, mate_id, provider_id)
      VALUES ({{id:embodiment}}, {{org}}, {{env}}, {{id:mate}}, {{id:board_device}})`,
    key: { id: "{{id:embodiment}}" },
    reader: read("administrator"),
    writer: remove("administrator", "tenant_admin"),
    ownershipNote: "No UPDATE privilege: rows are added and removed, never changed.",
  },
  {
    table: "permission",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.permission (id, organization_id, environment_id, mate_id, provider_id, capability_id, operation)
      VALUES ({{id:permission}}, {{org}}, {{env}}, {{id:mate}}, {{id:board_device}}, {{id:board_capability}}, 'request_action')`,
    key: { id: "{{id:permission}}" },
    reader: read("administrator"),
    writer: update("administrator", "tenant_admin", "status = 'inactive'"),
  },
  {
    table: "media_object",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type)
      VALUES ({{id:media}}, {{org}}, {{env}}, 'world-isolation/{{W}}/still.jpg', 'still', 'image/jpeg')`,
    key: { id: "{{id:media}}" },
    reader: read("administrator"),
    writer: update("world_gateway", "media_upload", "status = 'available'"),
  },
  {
    table: "observation",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ({{id:observation}}, {{org}}, {{env}}, {{id:board_device}}, 'installed_device', 'world-isolation',
        'unavailable', 'world-isolation', '{"state": "seen"}', 'world-isolation-{{W}}')`,
    key: { id: "{{id:observation}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: appendOnly,
  },
  {
    // Steer gateway cameras: a camera's Saved_Views, written only by definer functions. Seeded as named by a Mate (A Mate
    // learns its own Body), so its saved_by_mate_id key is probed.
    table: "device_view",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.device_view (id, organization_id, environment_id, provider_id, name, pan, tilt, source, still_observation_id, saved_by_mate_id)
      VALUES ({{id:device_view}}, {{org}}, {{env}}, {{id:gateway_device}}, 'The gate {{W}}', 0.5, -0.2, 'still', {{id:observation}}, {{id:mate}})`,
    key: { id: "{{id:device_view}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    // A Mate learns its own Body: what a Mate learned about its own Body, written only by definer functions.
    table: "body_fact",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.body_fact (id, organization_id, environment_id, mate_id, provider_id, capability_name, fact, observation_ids, replaces)
      VALUES ({{id:body_fact}}, {{org}}, {{env}}, {{id:mate}}, {{id:board_device}}, 'world-isolation', 'Left is left {{W}}',
        ARRAY[{{id:observation}}], {{id:body_fact}})`,
    // Replaces itself, so the replaces key can be probed.
    key: { id: "{{id:body_fact}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    // A Mate searches with its Body: a Search a Mate runs using one Body action repeatedly, written only by definer functions.
    table: "body_search",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.body_search (id, organization_id, environment_id, mate_id, provider_id, capability_name, goal)
      VALUES ({{id:body_search}}, {{org}}, {{env}}, {{id:mate}}, {{id:board_device}}, 'world-isolation', 'Find it {{W}}')`,
    key: { id: "{{id:body_search}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    // Steer gateway cameras: the range the owner allows for a free look, written only by definer functions.
    table: "action_setting_range",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.action_setting_range (organization_id, environment_id, provider_id, capability_name, setting, smallest, largest)
      VALUES ({{org}}, {{env}}, {{id:gateway_device}}, 'onvif.ptz-free', 'pan', -0.5, 0.5)`,
    key: { provider_id: "{{id:gateway_device}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "world_event_sequence",
    class: "world",
    ownership: "world",
    // Created by the Observation insert above (app.stamp_world_event_seq).
    seed: "",
    key: { environment_id: "{{env}}" },
    reader: null,
    writer: null,
    noRuntimeAccess: noAccess,
  },
  {
    table: "investigation",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.investigation (id, organization_id, environment_id, question, initiating_observation_id, case_history)
      VALUES ({{id:investigation}}, {{org}}, {{env}}, 'What moved in {{W}}?', {{id:observation}}, '{}')`,
    key: { id: "{{id:investigation}}" },
    reader: read("administrator"),
    writer: update("background_agent", "investigation_advance", `payload = '{"changed": true}'`),
  },
  {
    table: "processing_checkpoint",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.processing_checkpoint (investigation_id, organization_id, environment_id, current_step, pending_work, outcome_state)
      VALUES ({{id:investigation}}, {{org}}, {{env}}, 'completed', '[]', 'completed')`,
    key: { investigation_id: "{{id:investigation}}" },
    reader: read("administrator"),
    writer: update("background_agent", "investigation_advance", `retry_state = '{"changed": true}'`),
  },
  {
    table: "channel_message",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_label, body)
      VALUES ({{id:channel_message}}, {{org}}, {{env}}, 'mate', {{id:mate}}, 'Mate {{W}}', 'Hello from {{W}}')`,
    key: { id: "{{id:channel_message}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: appendOnly,
  },
  {
    table: "member_profile",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.member_profile (organization_id, environment_id, user_id, display_name)
      VALUES ({{org}}, {{env}}, {{id:administrator}}, 'Person {{W}}')`,
    key: { organization_id: "{{org}}", environment_id: "{{env}}", user_id: "{{id:administrator}}" },
    reader: read("administrator"),
    // Each member writes only their own row, under the member_profile operation.
    writer: update("administrator", "member_profile", "display_name = 'Changed'"),
  },
  {
    table: "mate_thought",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.mate_thought (id, organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id,
        urge, scaled_urge, importance, reason, thought, spoke)
      VALUES ({{id:mate_thought}}, {{org}}, {{env}}, {{id:mate}}, {{id:observation}}, 'sensed', {{id:observation}},
        0.5, 0.5, 3, 'Something moved', 'I wonder what moved', false)`,
    key: { id: "{{id:mate_thought}}" },
    reader: read("background_agent", "character_write"),
    writer: update("background_agent", "character_write", "spoke = true, channel_message_id = {{id:channel_message}}"),
  },
  {
    table: "movement_loop",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.movement_loop (id, organization_id, environment_id, provider_id, mate_id, budget, approval, investigation_id)
      VALUES ({{id:movement_loop}}, {{org}}, {{env}}, {{id:board_device}}, {{id:mate}}, 5, 'live_world', {{id:investigation}})`,
    key: { id: "{{id:movement_loop}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "action_record",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.action_record (id, organization_id, environment_id, investigation_id, mate_id, provider_id, capability_id,
        purpose, parameters, stopping_condition, intended_result, requested_by, movement_loop_id,
        result_observation_id, look_again_observation_id, continues_action_id)
      VALUES ({{id:action}}, {{org}}, {{env}}, {{id:investigation}}, {{id:mate}}, {{id:board_device}}, {{id:board_capability}},
        'Look around {{W}}', '{}', '{}', '{}', 'mate', {{id:movement_loop}},
        {{id:observation}}, {{id:observation}}, {{id:action}})`,
    // Every reference is set, so each key can be probed; the action continues itself.
    key: { id: "{{id:action}}" },
    reader: read("administrator"),
    writer: update("background_agent", "investigation_advance", "purpose = 'changed'"),
  },
  {
    table: "movement_validation",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.movement_validation (id, organization_id, environment_id, provider_id, semantic_key, registry_revision,
        driver_revision, result, validated_at)
      VALUES ({{id:movement_validation}}, {{org}}, {{env}}, {{id:board_device}}, repeat('a', 64), 'r1', 'd1', 'passed', now())`,
    key: { id: "{{id:movement_validation}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "movement_capability_configuration",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.movement_capability_configuration (organization_id, environment_id, provider_id, enabled_requested,
        selected_settings, requested_settings)
      VALUES ({{org}}, {{env}}, {{id:board_device}}, false, '{}', '{}')`,
    key: { provider_id: "{{id:board_device}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "return_policy_state",
    class: "world",
    ownership: "world",
    seed: "INSERT INTO app.return_policy_state (organization_id, environment_id, provider_id) VALUES ({{org}}, {{env}}, {{id:board_device}})",
    key: { provider_id: "{{id:board_device}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "character_turn",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.character_turn (id, organization_id, environment_id, input_kind, observation_id, record)
      VALUES ({{id:character_turn}}, {{org}}, {{env}}, 'genuine_physical', {{id:observation}}, '{}')`,
    key: { id: "{{id:character_turn}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: appendOnly,
  },
  {
    table: "episode",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.episode (id, organization_id, environment_id, local_date, status)
      VALUES ({{id:episode}}, {{org}}, {{env}}, DATE '2026-11-20', 'rendering')`,
    key: { id: "{{id:episode}}" },
    reader: read("administrator"),
    writer: update("background_agent", "episode_write", "title = 'changed'"),
  },
  {
    table: "social_account",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.social_account (id, organization_id, environment_id, platform, account_name, credential_ciphertext, credential_issued_at)
      VALUES ({{id:social_account}}, {{org}}, {{env}}, 'instagram', 'isolation {{W}}', '\\x00'::bytea, now())`,
    key: { id: "{{id:social_account}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "episode_post",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.episode_post (id, organization_id, environment_id, episode_id, account_id, platform, account_name, state, caption, format)
      VALUES ({{id:episode_post}}, {{org}}, {{env}}, {{id:episode}}, {{id:social_account}}, 'instagram', 'isolation {{W}}', 'waiting', 'A caption', 'reel')`,
    key: { id: "{{id:episode_post}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "social_connect_state",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.social_connect_state (state_hash, organization_id, environment_id, platform, user_id, expires_at)
      VALUES (sha256(convert_to('world-isolation-social-{{W}}', 'UTF8')), {{org}}, {{env}}, 'instagram', {{id:administrator}}, now() + interval '1 hour')`,
    key: { user_id: "{{id:administrator}}" },
    reader: null,
    writer: null,
    noRuntimeAccess: noAccess,
  },
  {
    table: "pending_work",
    class: "world",
    ownership: "world",
    seed: "INSERT INTO app.pending_work (id, organization_id, environment_id, kind, status) VALUES ({{id:pending_work}}, {{org}}, {{env}}, 'heartbeat', 'done')",
    key: { id: "{{id:pending_work}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "world_fact",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.world_fact (id, organization_id, environment_id, statement, sources, replaces)
      VALUES ({{id:world_fact_before}}, {{org}}, {{env}}, 'The door in {{W}} was green', '["seed"]', NULL),
        ({{id:world_fact}}, {{org}}, {{env}}, 'The door in {{W}} is red', '["seed"]', {{id:world_fact_before}})`,
    // Replaces an earlier fact of its own World, so the replaces key can be probed.
    key: { id: "{{id:world_fact}}" },
    reader: read("administrator"),
    writer: update("background_agent", "character_write", "retired_at = now(), retired_reason = 'changed'"),
  },
  {
    // A Mate learns its way around: a named Place in this World's space, settled from pictures, member words and Arrivals.
    table: "world_place",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.world_place (id, organization_id, environment_id, place_name, statement, sources, replaces, retired_at, retired_reason)
      VALUES ({{id:world_place_before}}, {{org}}, {{env}}, 'Hallway {{W}}', 'The hallway in {{W}} was narrow.', '["seed"]', NULL, now(), 'changed'),
        ({{id:world_place}}, {{org}}, {{env}}, 'Hallway {{W}}', 'The hallway in {{W}} is wide.', '["seed"]', {{id:world_place_before}}, NULL, NULL)`,
    // Replaces an earlier place of its own World, so the replaces key can be probed.
    key: { id: "{{id:world_place}}" },
    reader: read("administrator"),
    writer: update("background_agent", "character_write", "retired_at = now(), retired_reason = 'changed'"),
  },
  {
    // A Mate learns its way around: a Mate's learned route to a named place, written only by definer functions.
    table: "route_fact",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.route_fact (id, organization_id, environment_id, mate_id, provider_id, place_name, moves_summary, total_distance_mm, cited_look_again_id)
      VALUES ({{id:route_fact}}, {{org}}, {{env}}, {{id:mate}}, {{id:board_device}}, 'Kitchen {{W}}', 'Move 1: finished every step; measured 500 mm and 0 mm.', 500, {{id:observation}})`,
    key: { id: "{{id:route_fact}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    // A Mate learns its way around: each Go_To attempt a Mate makes, written only by definer functions.
    table: "go_to_record",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.go_to_record (id, organization_id, environment_id, mate_id, place_name, ended_at, arrived, route_fact_id)
      VALUES ({{id:go_to_record}}, {{org}}, {{env}}, {{id:mate}}, 'Kitchen {{W}}', now(), true, {{id:route_fact}})`,
    key: { id: "{{id:go_to_record}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: definerOnly,
  },
  {
    table: "world_summary",
    class: "world",
    ownership: "world",
    seed: "INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ({{org}}, {{env}}, 'Quiet in {{W}}', 0)",
    key: { organization_id: "{{org}}", environment_id: "{{env}}" },
    reader: read("administrator"),
    writer: update("background_agent", "character_write", "summary = 'changed'"),
  },
  {
    table: "turn_input_record",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.turn_input_record (id, organization_id, environment_id, channel_entry_id, mate_id)
      VALUES ({{id:turn_input}}, {{org}}, {{env}}, {{id:channel_message}}, {{id:mate}})`,
    key: { id: "{{id:turn_input}}" },
    reader: read("agent_client", "read_diagnostics_facts"),
    writer: null,
    ownershipNote: appendOnly,
  },
  {
    table: "model_usage_record",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.model_usage_record (id, organization_id, environment_id, actor_kind, model_identifier, elapsed_ms, called_at)
      VALUES ({{id:model_usage}}, {{org}}, {{env}}, 'director', 'world-isolation-model', 10, now())`,
    key: { id: "{{id:model_usage}}" },
    reader: read("administrator", "tenant_admin"),
    writer: null,
    ownershipNote: appendOnly,
  },
  {
    table: "agent_connection",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.agent_connection (id, organization_id, environment_id, owner_user_id, name, state, setup_submission_id, expires_at)
      VALUES ({{id:agent_connection}}, {{org}}, {{env}}, {{id:administrator}}, 'Agent {{W}}', 'active', {{id:setup_submission}}, now() + interval '7 days')`,
    key: { id: "{{id:agent_connection}}" },
    reader: read("administrator"),
    writer: update("administrator", "agent_connection_manage", "name = 'changed'"),
    organizationScopeForPeople: {
      statements: ["select", "insert", "update", "delete"],
      reason: "Agent connections are managed for the whole Organization (migration 026): its policies check the Organization only.",
    },
  },
  {
    table: "agent_connection_permission",
    class: "organization",
    ownership: "world",
    seed: `INSERT INTO app.agent_connection_permission (organization_id, connection_id, permission) VALUES
      ({{org}}, {{id:agent_connection}}, 'read_channel'),
      ({{org}}, {{id:agent_connection}}, 'read_diagnostics')`,
    key: { connection_id: "{{id:agent_connection}}", permission: "read_channel" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: "Granted once at setup: the runtime role has no UPDATE privilege on this table.",
    organizationScopeForPeople: {
      statements: ["select", "insert", "update", "delete"],
      reason: "Agent connections are managed for the whole Organization (migration 026): its policies check the Organization only.",
    },
  },
  {
    table: "agent_credential",
    class: "organization",
    ownership: "world",
    seed: `INSERT INTO app.agent_credential (id, connection_id, organization_id, lookup_id, keyed_digest, expires_at)
      VALUES ({{id:agent_credential}}, {{id:agent_connection}}, {{org}}, 'world-isolation-{{W}}', '\\x00', now() + interval '7 days')`,
    key: { id: "{{id:agent_credential}}" },
    reader: read("administrator"),
    writer: update("administrator", "agent_connection_manage", "invalidated_at = now()"),
    organizationScopeForPeople: {
      statements: ["select", "insert", "update", "delete"],
      reason: "Agent connections are managed for the whole Organization (migration 026): its policies check the Organization only.",
    },
  },
  {
    table: "agent_security_event",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.agent_security_event (id, connection_id, organization_id, environment_id, sequence, event_kind, actor_kind,
        outcome_category, idempotency_key)
      VALUES ({{id:agent_security_event}}, {{id:agent_connection}}, {{org}}, {{env}}, 1, 'connection_created', 'interactive_user',
        'created', 'world-isolation-{{W}}')`,
    key: { id: "{{id:agent_security_event}}" },
    reader: read("administrator"),
    writer: null,
    ownershipNote: appendOnly,
    organizationScopeForPeople: {
      statements: ["select", "insert", "update", "delete"],
      reason: "Agent connections are managed for the whole Organization (migration 026): its policies check the Organization only.",
    },
  },
  {
    table: "review_request",
    class: "world",
    ownership: "world",
    seed: `INSERT INTO app.review_request (id, organization_id, environment_id, connection_id, originating_operation, affected_targets,
        current_values, proposed_values, revision, digest, supersedes_id)
      VALUES ({{id:review_request}}, {{org}}, {{env}}, {{id:agent_connection}}, 'draft_device_setup', '[]', '{}', '{}', 1, repeat('b', 64),
        {{id:review_request}})`,
    // Supersedes itself, so the supersedes_id key can be probed.
    key: { id: "{{id:review_request}}" },
    reader: read("administrator"),
    writer: update(
      "administrator",
      "tenant_admin",
      "status = 'declined', decided_at = now(), decided_by_user_id = {{id:administrator}}",
    ),
  },
];

/**
 * Foreign keys from a World or Organization table that do not include
 * organization_id (and environment_id between World tables), keyed
 * `table.column`, with why each is safe and the trigger, function or policy
 * that keeps it so. Any other unscoped key fails the suite.
 */
export const UNSCOPED_REFERENCES: Readonly<Record<string, Readonly<{ reason: string; coveredBy: string }>>> = {
  "action_record.movement_loop_id": {
    reason: "Keeps ON DELETE SET NULL, which PostgreSQL 14 cannot express on a key with organization_id.",
    coveredBy: "action_record_movement_loop_is_own",
  },
  "movement_loop.investigation_id": {
    reason: "Keeps ON DELETE SET NULL, which PostgreSQL 14 cannot express on a key with organization_id.",
    coveredBy: "movement_loop_investigation_is_own",
  },
  "mate_thought.channel_message_id": {
    reason: "A Thought may point only at a line its own Mate posted in its own World (migration 052).",
    coveredBy: "mate_thought_insert_line_is_own",
  },
  "agent_connection.owner_user_id": {
    reason: "An account belongs to no one Organization; the authority snapshot requires the owner's membership in the connection's Organization.",
    coveredBy: "lock_agent_authority_snapshot",
  },
  "channel_message.sender_user_id": {
    reason: "An account belongs to no one Organization; a member's line must name the signed-in caller.",
    coveredBy: "channel_message_insert",
  },
  "review_request.decided_by_user_id": {
    reason: "An account belongs to no one Organization; only an administrator of the request's World decides it.",
    coveredBy: "review_request_update_administrator",
  },
  "membership.user_id": {
    reason: "An account belongs to no one Organization; a membership is what ties it to one.",
    coveredBy: "membership_insert",
  },
  "go_to_record.route_fact_id": {
    reason: "Keeps ON DELETE SET NULL, which PostgreSQL 14 cannot express on a key with organization_id.",
    coveredBy: "go_to_record_route_fact_is_own",
  },
};

export type TemplateValues = Readonly<{ world: WorldKey }>;

function uuidLiteral(value: string): string {
  return `'${value}'::uuid`;
}

/** Fills a seed or key template for one World. Only fixture ids and the World key are substituted. */
export function fillTemplate(template: string, world: WorldKey): string {
  const organization = organizationOf(world);
  return template.replace(/\{\{([A-Za-z_]+)(?::([a-z_]+))?\}\}/gu, (match, token: string, name: string | undefined) => {
    switch (token) {
      case "id":
        if (!name) throw new Error(`template ${match} needs a name`);
        return uuidLiteral(fixtureId(name, world));
      case "orgid":
        if (!name) throw new Error(`template ${match} needs a name`);
        return uuidLiteral(fixtureId(name, organization));
      case "org":
        return uuidLiteral(fixtureId("organization", organization));
      case "env":
        return uuidLiteral(fixtureId("environment", world));
      case "model":
        return uuidLiteral(FIXTURE_DEVICE_MODEL_ID);
      case "W":
        return world;
      default:
        throw new Error(`unknown template token ${match}`);
    }
  });
}

/** The Worlds an entry is seeded in. */
export function seededWorlds(entry: TableEntry): readonly WorldKey[] {
  return entry.perOrganization ? ["A1", "B1"] : WORLD_KEYS;
}

/** The World whose seeded row a caller in `world` treats as its own for this entry. */
export function ownSeedWorld(entry: TableEntry, world: WorldKey): WorldKey {
  return entry.perOrganization ? organizationSeedWorld(organizationOf(world)) : world;
}

/** A WHERE clause naming the entry's key row seeded in `world`. */
export function keyPredicate(entry: TableEntry, world: WorldKey): string {
  return Object.entries(entry.key)
    .map(([column, template]) => {
      const value = fillTemplate(template, world);
      return `${column} = ${value.startsWith("'") ? value : `'${value}'`}`;
    })
    .join(" AND ");
}

export type ManifestDiff = Readonly<{ missingFromManifest: readonly string[]; missingFromDatabase: readonly string[] }>;

/** Compares the catalog's table names with the manifest's. */
export function diffTables(catalogTables: readonly string[], manifestTables: readonly string[]): ManifestDiff {
  const catalog = new Set(catalogTables);
  const manifest = new Set(manifestTables);
  return {
    missingFromManifest: [...catalog].filter((table) => !manifest.has(table)).sort(),
    missingFromDatabase: [...manifest].filter((table) => !catalog.has(table)).sort(),
  };
}

/** Which columns a table of each class must (and must not) have. */
export function classOfColumns(columns: readonly string[]): TableClass {
  const hasOrganization = columns.includes("organization_id");
  const hasEnvironment = columns.includes("environment_id");
  if (hasOrganization && hasEnvironment) return "world";
  if (hasOrganization) return "organization";
  return "account";
}
