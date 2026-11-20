/**
 * The read tools end to end (Read and watch a running World, task 3.6): real
 * Agent Connections and credentials, the Agent runner, the database functions
 * and row data. They run only when POSTGRES_TEST_DATABASE_URL points at an
 * isolated PostgreSQL with every migration applied.
 */

import { createHash, randomBytes, randomUUID } from "node:crypto";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import {
  AgentAccessService,
  AgentConnectionService,
  AgentTenantTransactionRunner,
  PgTenantTransactionRunner,
  createCredentialPepper,
  type AgentSession,
} from "@dead-reckoning/postgres";

import { ReadTools, encodeCursor, type ReadToolArguments } from "./read-tools.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describePostgres = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "64000000-0000-4000-8000-000000000001",
  world: "64000000-0000-4000-8000-000000000002",
  admin: "64000000-0000-4000-8000-000000000004",
  otherOrganization: "64000000-0000-4000-8000-000000000011",
  foreignWorld: "64000000-0000-4000-8000-000000000012",
  camera: "64000000-0000-4000-8000-000000000021",
  foreignCamera: "64000000-0000-4000-8000-000000000022",
  mate: "64000000-0000-4000-8000-000000000031",
  picture: "64000000-0000-4000-8000-000000000041",
  gateway: "64000000-0000-4000-8000-000000000051",
  recorded: "64000000-0000-4000-8000-000000000061",
  unrecorded: "64000000-0000-4000-8000-000000000062",
  expired: "64000000-0000-4000-8000-000000000063",
  foreignMessage: "64000000-0000-4000-8000-000000000064",
  foreignMate: "64000000-0000-4000-8000-000000000032",
  foreignMateMessage: "64000000-0000-4000-8000-000000000065",
});
const adminSession: AgentSession = { userId: ids.admin, organizationId: ids.organization };
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));
const gatewayToken = createHash("sha256").update("read-tools-gateway").digest();
const PICTURE_KEY = "read-tools/world/still.jpg";

async function removeFixture(pool: Pool): Promise<void> {
  const orgs = [ids.organization, ids.otherOrganization];
  for (const table of [
    "mate_thought", "turn_input_record", "model_usage_record", "gateway_status_event", "gateway", "channel_message", "observation",
    "media_object", "provider_capability", "installed_device", "provider", "mate",
    "agent_security_event", "agent_credential", "agent_connection_permission", "agent_connection",
  ]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
  }
  await pool.query("DELETE FROM app.service_principal_environment WHERE organization_id = ANY($1::uuid[])", [orgs]);
  await pool.query("DELETE FROM app.service_principal WHERE organization_id = ANY($1::uuid[])", [orgs]);
  for (const table of ["membership", "environment"]) {
    await pool.query(`DELETE FROM app.${table} WHERE organization_id = ANY($1::uuid[])`, [orgs]);
  }
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.admin]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [orgs]);
}

async function createFixture(pool: Pool): Promise<void> {
  await removeFixture(pool);
  await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Read Org'), ($2, 'Read Other Org')", [ids.organization, ids.otherOrganization]);
  await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Read World'), ($3, $4, 'Foreign World')",
    [ids.world, ids.organization, ids.foreignWorld, ids.otherOrganization]);
  await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'read-tools-admin')", [ids.admin]);
  await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, 'administrator')", [ids.organization, ids.admin]);

  // A camera and its Mate in the World, and a camera in another Organization's World.
  for (const [provider, org, world, alias] of [
    [ids.camera, ids.organization, ids.world, "Deck cam"], [ids.foreignCamera, ids.otherOrganization, ids.foreignWorld, "Foreign cam"],
  ] as const) {
    await pool.query("INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES ($1, $2, $3, 'installed_device', $4)",
      [provider, org, world, alias]);
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))`, [provider, org, world]);
  }
  await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
    VALUES ($1, $2, $3, 'onvif.snapshot', 'read')`, [ids.organization, ids.world, ids.camera]);
  await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
    VALUES ($1, $2, $3, 'Deep Focus', '{}'::jsonb, '{"memories":[]}'::jsonb)`, [ids.mate, ids.organization, ids.world]);
  await pool.query(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status)
    VALUES ($1, $2, $3, $4, 'still', 'image/jpeg', 'available')`, [ids.picture, ids.organization, ids.world, PICTURE_KEY]);

  // In order: an observation with a picture, three Mate messages, a check, a Gateway coming online.
  await pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
      source_time_status, observation_type, fact, media_ids, idempotency_key)
    VALUES ($1, $2, $3, 'installed_device', 'read-tools', 'unavailable', 'onvif.event-observation',
      '{"summary":"Motion in view."}'::jsonb, $4::jsonb, 'read-tools-1')`,
  [ids.organization, ids.world, ids.camera, JSON.stringify([ids.picture])]);
  for (const [id, body] of [[ids.recorded, "02:14. Movement."], [ids.unrecorded, "Still nothing."], [ids.expired, "An old line."]] as const) {
    await pool.query(`INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_label,
        wake_reason, body, media_ids, request)
      VALUES ($1, $2, $3, 'mate', $4, 'Deep Focus', 'trigger', $5, $6::uuid[], $7::jsonb)`,
    [id, ids.organization, ids.world, ids.mate, body, id === ids.recorded ? [ids.picture] : [],
      id === ids.recorded ? JSON.stringify({ picture: "A figure by the rail." }) : null]);
  }
  await pool.query(`INSERT INTO app.turn_input_record (organization_id, environment_id, channel_entry_id, mate_id, inputs_json, turn_timing)
    VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb)`, [ids.organization, ids.world, ids.recorded, ids.mate,
    JSON.stringify([{ kind: "summary", text: "Moulder suspects the deck." }, { kind: "observation", label: "Deck cam", text: "Motion in view." }]),
    JSON.stringify({ model: "mate-model", inputTokens: 1200, outputTokens: 40, elapsedMs: 900 })]);
  await pool.query(`INSERT INTO app.turn_input_record (organization_id, environment_id, channel_entry_id, mate_id, inputs_json, deleted_at)
    VALUES ($1, $2, $3, $4, NULL, now())`, [ids.organization, ids.world, ids.expired, ids.mate]);
  await pool.query(`UPDATE app.provider_capability SET status = 'available', observed_result = 'Still taken (38 KB).', evidence_time = now()
    WHERE provider_id = $1`, [ids.camera]);
  const principal = await pool.query<{ id: string }>(`INSERT INTO app.service_principal (organization_id, kind, token_subject)
    VALUES ($1, 'environment_gateway', 'gateway:read-tools') RETURNING id`, [ids.organization]);
  await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)",
    [ids.organization, principal.rows[0]!.id, ids.world]);
  await pool.query(`INSERT INTO app.gateway (id, organization_id, environment_id, name, service_principal_id, token_hash, last_seen_at)
    VALUES ($1, $2, $3, 'Study Mac', $4, $5, now())`, [ids.gateway, ids.organization, ids.world, principal.rows[0]!.id, gatewayToken]);
  await pool.query("SELECT app.record_gateway_online($1)", [gatewayToken]);

  // What the Mate thought before it said the recorded line, and a Thought in another Organization's World.
  await pool.query(`INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id,
      urge_step, urge, scaled_urge, importance, reason, thought, cited_ids, spoke, channel_message_id)
    VALUES ($1, $2, $3, $4, 'sensed', $5, 'new_and_matters_now', 0.8, 0.88, 4, 'Something moved at the rail.', 'A figure by the rail. Worth saying.', ARRAY['obs-1'], true, $6)`,
  [ids.organization, ids.world, ids.mate, randomUUID(), randomUUID(), ids.recorded]);
  await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
    VALUES ($1, $2, $3, 'Foreign Mate', '{}'::jsonb, '{"memories":[]}'::jsonb)`, [ids.foreignMate, ids.otherOrganization, ids.foreignWorld]);
  await pool.query(`INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_label, wake_reason, body)
    VALUES ($1, $2, $3, 'mate', $4, 'Foreign Mate', 'trigger', 'A foreign thought said.')`, [ids.foreignMateMessage, ids.otherOrganization, ids.foreignWorld, ids.foreignMate]);
  await pool.query(`INSERT INTO app.mate_thought (organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id,
      urge, scaled_urge, importance, reason, thought, cited_ids, spoke, channel_message_id)
    VALUES ($1, $2, $3, $4, 'told', $5, 0.9, 0.9, 3, 'A foreign reason.', 'A foreign private thought.', '{}', true, $6)`,
  [ids.otherOrganization, ids.foreignWorld, ids.foreignMate, randomUUID(), randomUUID(), ids.foreignMateMessage]);

  // Usage: the Mate's turn and a Director call.
  await pool.query(`INSERT INTO app.model_usage_record (organization_id, environment_id, actor_id, actor_kind, model_identifier,
      input_tokens, output_tokens, elapsed_ms, called_at)
    VALUES ($1, $2, $3, 'mate', 'mate-model', 1200, 40, 900, now()), ($1, $2, NULL, 'director', 'director-model', 800, 10, 300, now()),
           ($1, $2, NULL, 'director', 'director-model', NULL, NULL, 120000, now())`, [ids.organization, ids.world, ids.mate]);

  // Another Organization's World has its own Channel.
  await pool.query(`INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_label, body)
    VALUES ($1, $2, $3, 'director', 'Director', 'A foreign line.')`, [ids.foreignMessage, ids.otherOrganization, ids.foreignWorld]);
}

type Events = { type: string; text?: string; pictureUrls?: string[]; hasPicture?: boolean; timing?: unknown }[];

describePostgres("the read tools, end to end", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 6 });
  const runner = new PgTenantTransactionRunner(pool);
  const connections = new AgentConnectionService({ runner, pepper });
  const agentRunner = new AgentTenantTransactionRunner({ pool, pepper });
  const access = new AgentAccessService({ runner, agentRunner, connections });
  const signed: string[] = [];
  const tools = new ReadTools({
    runner: agentRunner,
    gatewayOnlineMs: 600_000,
    pictures: { sign: async (key, seconds) => { signed.push(key); return `https://signed.test/${key}?expires=${seconds}`; } },
  });

  async function open(permissions: string[]) {
    const delivery = await connections.create(adminSession, {
      setupSubmissionId: randomUUID(), agentName: "Read agent", environmentId: ids.world, permissions,
      credentialExpiresAt: new Date(Date.now() + 3600_000),
    });
    return { connectionId: delivery.connection.connectionId, credential: delivery.credential!.consume() };
  }
  const connect = async (permissions: string[]) => (await open(permissions)).credential;
  const read = (credential: string, args: ReadToolArguments) => tools.run({ credential, args });
  const all = (credential: string, cursor: string | null = null) => read(credential, { tool: "read_events_since", cursor, limit: 500 });

  beforeAll(async () => { await createFixture(pool); });
  beforeEach(async () => {
    signed.length = 0;
    await pool.query("UPDATE app.membership SET role = 'administrator' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
  });
  afterAll(async () => { await removeFixture(pool); await pool.end(); });

  it("gives read_channel the World's Channel only, in order, with why each Mate spoke and what it cost", async () => {
    const result = await all(await connect(["read_channel"]));
    expect(result.outcome).toBe("ok");
    if (result.outcome !== "ok") return;
    const events = result.value.events as Events;
    expect(events.map((event) => event.type)).toEqual(["channel_entry", "channel_entry", "channel_entry"]);
    expect(events.map((event) => event.text)).toEqual(["02:14. Movement.", "Still nothing.", "An old line."]);
    expect(events[0]).toMatchObject({ wakeReason: "trigger", pictureNote: "A figure by the rail.", hasPicture: true,
      timing: { model: "mate-model", inputTokens: 1200, outputTokens: 40, elapsedMs: 900 } });
    expect(events[0]!.pictureUrls).toBeUndefined();
    expect(JSON.stringify(result.value)).not.toContain("A foreign line.");
    expect(result.value.reads).toEqual({ channel: true, diagnostics: false, pictures: false });
  });

  it("gives read_diagnostics observations, checks and Gateway changes, and no Channel", async () => {
    const result = await all(await connect(["read_diagnostics"]));
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    const events = result.value.events as (Events[number] & Record<string, unknown>)[];
    expect(events.map((event) => event.type)).toEqual(["observation", "check_result", "gateway_status"]);
    expect(events[0]).toMatchObject({ device: "Deck cam", summary: "Motion in view.", hasPicture: true });
    expect(events[1]).toMatchObject({ capability: "onvif.snapshot", outcome: "available", reason: "Still taken (38 KB)." });
    expect(events[2]).toMatchObject({ gateway: "Study Mac", status: "online" });
  });

  it("links pictures only with see_pictures, and never returns a storage key", async () => {
    const result = await all(await connect(["read_channel", "read_diagnostics", "see_pictures"]));
    if (result.outcome !== "ok") throw new Error("expected ok");
    const withPictures = (result.value.events as Events).filter((event) => event.pictureUrls !== undefined);
    expect(withPictures.map((event) => event.type)).toEqual(["observation", "channel_entry"]);
    expect(withPictures[0]!.pictureUrls).toEqual([`https://signed.test/${PICTURE_KEY}?expires=900`]);
    expect(signed).toEqual([PICTURE_KEY]);
  });

  it("catches up: a cursor returns only newer events, and another World's cursor is refused", async () => {
    const credential = await connect(["read_channel"]);
    const first = await all(credential);
    if (first.outcome !== "ok") throw new Error("expected ok");
    const again = await all(credential, first.value.cursor as string);
    expect(again.outcome === "ok" && again.value.events).toEqual([]);
    await pool.query(`INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_label, body)
      VALUES ($1, $2, 'director', 'Director', 'A new line.')`, [ids.organization, ids.world]);
    const later = await all(credential, first.value.cursor as string);
    expect(later.outcome === "ok" && (later.value.events as Events).map((event) => event.text)).toEqual(["A new line."]);
    expect(await all(credential, encodeCursor(ids.foreignWorld, 0))).toMatchObject({ outcome: "invalid_params" });
  });

  it("reads what a Mate was given, and says when a turn wasn't recorded or has expired", async () => {
    const credential = await connect(["read_diagnostics"]);
    const facts = await read(credential, { tool: "read_turn_facts", entryId: ids.recorded });
    expect(facts).toMatchObject({ outcome: "ok", value: {
      mate: "Deep Focus", said: "02:14. Movement.", status: "recorded",
      inputs: [{ kind: "summary", text: "Moulder suspects the deck." }, { kind: "observation", label: "Deck cam", text: "Motion in view." }],
    } });
    expect(await read(credential, { tool: "read_turn_facts", entryId: ids.unrecorded }))
      .toMatchObject({ outcome: "ok", value: { status: "not_recorded", inputs: null, thought: null } });
    expect(await read(credential, { tool: "read_turn_facts", entryId: ids.expired }))
      .toMatchObject({ outcome: "ok", value: { status: "retention_expired", inputs: null } });
    expect(await read(credential, { tool: "read_turn_facts", entryId: ids.foreignMessage })).toMatchObject({ outcome: "ok", isError: true });
  });

  it("gives the Thought and the Urge behind a line beside what the Mate said, and keeps every earlier field", async () => {
    const credential = await connect(["read_diagnostics"]);
    const facts = await read(credential, { tool: "read_turn_facts", entryId: ids.recorded });
    if (facts.outcome !== "ok") throw new Error("expected ok");
    expect(Object.keys(facts.value)).toEqual(expect.arrayContaining(["entryId", "mateId", "mate", "said", "at", "status", "inputs", "timing", "thought"]));
    expect(facts.value).toMatchObject({
      said: "02:14. Movement.", status: "recorded", timing: { model: "mate-model" },
      thought: {
        perceptionKind: "sensed", urgeStep: "new_and_matters_now", urge: 0.8, scaledUrge: 0.88, importance: 4,
        reason: "Something moved at the rail.", text: "A figure by the rail. Worth saying.", citedIds: ["obs-1"],
      },
    });
    // The turn whose record has expired still says what the Mate thought; a line from before Thoughts has none.
    expect(await read(credential, { tool: "read_turn_facts", entryId: ids.expired }))
      .toMatchObject({ outcome: "ok", value: { status: "retention_expired", thought: null } });
  });

  it("does not give a Thought to a connection without read_diagnostics, or one from another World", async () => {
    expect(await read(await connect(["read_channel"]), { tool: "read_turn_facts", entryId: ids.recorded })).toEqual({ outcome: "denied", category: "permission_denied" });
    const credential = await connect(["read_diagnostics"]);
    // The other World's line, with its Thought: not a message in this World.
    const foreign = await read(credential, { tool: "read_turn_facts", entryId: ids.foreignMateMessage });
    expect(foreign).toMatchObject({ outcome: "ok", isError: true });
    expect(JSON.stringify(foreign)).not.toContain("foreign private thought");
    // Neither the Channel events nor the health of this World carry a Thought.
    const events = await all(await connect(["read_channel", "read_diagnostics"]));
    expect(JSON.stringify(events)).not.toContain("Worth saying");
  });

  it("reads health and spend for the World", async () => {
    const credential = await connect(["read_diagnostics"]);
    const health = await read(credential, { tool: "read_health", observationsPerDevice: 5 });
    if (health.outcome !== "ok") throw new Error("expected ok");
    expect(health.value.devices).toEqual([expect.objectContaining({
      device: "Deck cam", model: "tplink-tapo-c520ws",
      capabilities: [expect.objectContaining({ capability: "onvif.snapshot", status: "available", checkResult: "Still taken (38 KB)." })],
      recentObservations: [expect.objectContaining({ summary: "Motion in view." })],
    })]);
    expect(health.value.gateways).toEqual([expect.objectContaining({ gateway: "Study Mac", online: true, latestStatus: "online" })]);
    expect(JSON.stringify(health.value)).not.toContain("Foreign cam");

    const spend = await read(credential, { tool: "read_spend", fromDate: null, toDate: null });
    if (spend.outcome !== "ok") throw new Error("expected ok");
    expect(spend.value.days).toEqual(expect.arrayContaining([
      expect.objectContaining({ actorKind: "mate", mate: "Deep Focus", calls: 1, failedCalls: 0, inputTokens: 1200 }),
      expect.objectContaining({ actorKind: "director", mate: null, calls: 2, failedCalls: 1, inputTokens: 800, elapsedMs: 120300 }),
    ]));
  });

  it("refuses each tool without its permission, and diagnostics when the owner is no longer an administrator", async () => {
    const channelOnly = await connect(["read_channel"]);
    for (const args of [
      { tool: "read_turn_facts", entryId: ids.recorded }, { tool: "read_health", observationsPerDevice: 1 },
      { tool: "read_spend", fromDate: null, toDate: null },
    ] as const) {
      expect(await read(channelOnly, args)).toEqual({ outcome: "denied", category: "permission_denied" });
    }
    expect(await all(await connect(["see_pictures"]))).toEqual({ outcome: "denied", category: "permission_denied" });

    const both = await connect(["read_channel", "read_diagnostics"]);
    await pool.query("UPDATE app.membership SET role = 'observer' WHERE organization_id = $1 AND user_id = $2", [ids.organization, ids.admin]);
    expect(await read(both, { tool: "read_health", observationsPerDevice: 1 })).toEqual({ outcome: "denied", category: "owner_authority_denied" });
    const events = await all(both);
    expect(events.outcome === "ok" && [...new Set((events.value.events as Events).map((event) => event.type))]).toEqual(["channel_entry"]);
  });

  it("refuses a revoked connection, and the database refuses anyone but an authorized agent", async () => {
    const credential = await connect(["read_channel"]);
    await pool.query(`UPDATE app.agent_connection SET state = 'revoked' WHERE organization_id = $1`, [ids.organization]);
    expect(await all(credential)).toEqual({ outcome: "unauthenticated" });
    await expect(pool.query("SELECT * FROM app.agent_read_events(0, 10)")).rejects.toThrow(/only an authorized agent connection/u);
    await pool.query(`UPDATE app.agent_connection SET state = 'active' WHERE organization_id = $1`, [ids.organization]);
  });

  it("introspection reports granted read permissions like setup ones: granted, with their availability", async () => {
    // The manifest lists the Granted Permission Set (Agent World Permissions 4.7-4.8), in catalog order.
    const result = await access.introspect({ credential: await connect(["see_pictures", "inspect_registry", "read_channel"]) });
    if (result.outcome !== "ok") throw new Error(`expected ok, got ${result.outcome}`);
    expect(result.value.permissions).toEqual([
      { id: "inspect_registry", grant: "granted", availability: "implemented" },
      { id: "read_channel", grant: "granted", availability: "implemented" },
      { id: "see_pictures", grant: "granted", availability: "implemented" },
    ]);
    expect(result.value.approvalsGranted).toBe(false);

    const readsOnly = await access.introspect({ credential: await connect(["read_channel", "read_diagnostics", "see_pictures"]) });
    if (readsOnly.outcome !== "ok") throw new Error("expected ok");
    expect(readsOnly.value.permissions.map((permission) => [permission.id, permission.availability])).toEqual([
      ["read_channel", "implemented"], ["read_diagnostics", "implemented"], ["see_pictures", "implemented"],
    ]);
  });

  it("a read-only connection end to end: Channel only, pictures with see_pictures, nothing once revoked", async () => {
    // Grants are fixed when a connection is made, so seeing pictures takes a connection that also holds see_pictures.
    const channelOnly = await open(["read_channel"]);
    for (const args of [
      { tool: "read_turn_facts", entryId: ids.recorded }, { tool: "read_health", observationsPerDevice: 1 },
      { tool: "read_spend", fromDate: null, toDate: null },
    ] as const) {
      expect(await read(channelOnly.credential, args)).toEqual({ outcome: "denied", category: "permission_denied" });
    }
    const plain = await all(channelOnly.credential);
    if (plain.outcome !== "ok") throw new Error("expected ok");
    expect([...new Set((plain.value.events as Events).map((event) => event.type))]).toEqual(["channel_entry"]);
    expect((plain.value.events as Events).every((event) => event.pictureUrls === undefined)).toBe(true);

    const withPictures = await open(["read_channel", "see_pictures"]);
    const pictured = await all(withPictures.credential);
    if (pictured.outcome !== "ok") throw new Error("expected ok");
    expect([...new Set((pictured.value.events as Events).map((event) => event.type))]).toEqual(["channel_entry"]);
    expect((pictured.value.events as Events).filter((event) => event.pictureUrls !== undefined).map((event) => event.text))
      .toEqual(["02:14. Movement."]);

    for (const connection of [channelOnly, withPictures]) {
      await connections.revoke(adminSession, { connectionId: connection.connectionId, environmentId: ids.world });
      for (const args of [
        { tool: "read_events_since", cursor: null, limit: 10 }, { tool: "read_turn_facts", entryId: ids.recorded },
        { tool: "read_health", observationsPerDevice: 1 }, { tool: "read_spend", fromDate: null, toDate: null },
      ] as const) {
        expect(await read(connection.credential, args)).toEqual({ outcome: "unauthenticated" });
      }
      expect(await access.introspect({ credential: connection.credential })).toEqual({ outcome: "unauthenticated" });
    }
  });
});
