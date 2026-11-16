import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { establishContext, PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";
import { ObservationIngestService } from "./observation-ingest.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
});
const ids = Object.freeze({
  provider: "7e100000-0000-4000-8000-000000000001",
  mate: "7e100000-0000-4000-8000-000000000002",
  agentConnection: "7e100000-0000-4000-8000-000000000ac1",
  brandNewWorld: "7e100000-0000-4000-8000-000000000e01",
  otherWorld: "7e100000-0000-4000-8000-000000000e02",
});

const backgroundAgent = (operation = "character_write"): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent",
  organizationId: seed.organization, environmentIds: [seed.environment],
  operation,
});

const agentClient = (operation: string): VerifiedPrincipalContext => ({
  principalId: ids.agentConnection, principalType: "agent_client",
  organizationId: seed.organization, environmentIds: [seed.environment],
  operation,
});

const gatewayContext = (operation = "observation_ingest"): VerifiedPrincipalContext => ({
  principalId: seed.gateway, principalType: "environment_gateway",
  organizationId: seed.organization, environmentIds: [seed.environment],
  operation,
});

describeDatabase("PostgreSQL Event Infrastructure", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
      VALUES ($1, $2, $3, 'installed_device', 'Event test camera')
      ON CONFLICT (id) DO NOTHING
    `, [ids.provider, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))
      ON CONFLICT (provider_id) DO NOTHING
    `, [ids.provider, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'EventTestMate', '{"mateId":"${ids.mate}"}'::jsonb, '{"memories":[]}'::jsonb)
      ON CONFLICT (id) DO NOTHING
    `, [ids.mate, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.agent_connection (id, organization_id, environment_id, owner_user_id, name, state, setup_submission_id, expires_at)
      VALUES ($1, $2, $3, $4, 'event-test-agent', 'active', 'event-test-setup', now() + interval '1 day')
      ON CONFLICT (id) DO NOTHING
    `, [ids.agentConnection, seed.organization, seed.environment, seed.owner]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("nextWorldEventSeq returns strictly increasing values", async () => {
    const seqs: number[] = [];
    for (let i = 0; i < 3; i++) {
      const seq = await runner.run(backgroundAgent(), (repositories) =>
        repositories.events.nextWorldEventSeq(seed.environment));
      seqs.push(seq);
    }
    expect(seqs[1]).toBeGreaterThan(seqs[0]!);
    expect(seqs[2]).toBeGreaterThan(seqs[1]!);
  });

  it("rejects nextWorldEventSeq for out-of-scope environment", async () => {
    const outOfScope: VerifiedPrincipalContext = {
      ...backgroundAgent(),
      environmentIds: ["aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"],
    };
    await expect(
      runner.run(outOfScope, (repositories) =>
        repositories.events.nextWorldEventSeq(seed.environment)),
    ).rejects.toThrow();
  });

  it("Mate turn commit writes channel entry and turn_input_record in the same transaction", async () => {
    const messageId = await runner.run(backgroundAgent(), async (repositories) => {
      const message = await repositories.channel.post({
        environmentId: seed.environment,
        senderKind: "mate",
        senderMateId: ids.mate,
        senderLabel: "EventTestMate",
        addresseeMateIds: [],
        wakeReason: "trigger",
        body: "Hello from event test",
      });
      const seq = await repositories.events.nextWorldEventSeq(seed.environment);
      await repositories.events.assignChannelMessageSeq(message.id, seed.environment, seq);
      await repositories.events.insertTurnInputRecord(seed.environment, {
        channelEntryId: message.id,
        mateId: ids.mate,
        inputsJson: [{ kind: "message", text: "test" }],
      });
      return message.id;
    });

    const turnRow = await pool.query(
      "SELECT channel_entry_id, mate_id, inputs_json FROM app.turn_input_record WHERE channel_entry_id = $1",
      [messageId]);
    expect(turnRow.rows).toHaveLength(1);
    expect(turnRow.rows[0]!.mate_id).toBe(ids.mate);
    expect(turnRow.rows[0]!.inputs_json).toEqual([{ kind: "message", text: "test" }]);

    const msgRow = await pool.query(
      "SELECT world_event_seq FROM app.channel_message WHERE id = $1",
      [messageId]);
    expect(msgRow.rows[0]!.world_event_seq).not.toBeNull();
  });

  it("agent client can read turn_input_record with read_diagnostics_facts", async () => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, agentClient("read_diagnostics_facts"));
      const rows = await client.query(
        "SELECT id FROM app.turn_input_record WHERE organization_id = $1 LIMIT 1",
        [seed.organization]);
      expect(rows.rows.length).toBeGreaterThanOrEqual(1);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("agent client can read model_usage_record with read_diagnostics_spend", async () => {
    await runner.run(backgroundAgent(), (repositories) =>
      repositories.events.insertModelUsageRecord(seed.environment, {
        actorId: ids.mate,
        actorKind: "mate",
        modelIdentifier: "test-model",
        inputTokens: 100,
        outputTokens: 50,
        elapsedMs: 200,
        calledAt: new Date(),
      }));

    // Verify agent client can read model_usage_record under the correct operation context.
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, agentClient("read_diagnostics_spend"));
      const rows = await client.query(
        "SELECT id FROM app.model_usage_record WHERE organization_id = $1 LIMIT 1",
        [seed.organization]);
      expect(rows.rows.length).toBeGreaterThanOrEqual(1);
      await client.query("ROLLBACK");
    } finally {
      client.release();
    }
  });

  it("observation ingest assigns world_event_seq", async () => {
    const ingest = new ObservationIngestService(runner);
    const result = await ingest.ingest(gatewayContext(), {
      schemaVersion: 1,
      idempotencyKey: `event-test-obs-${Date.now()}`,
      providerId: ids.provider,
      providerKind: "installed_device",
      sourceIdentity: "event-test",
      sourceTimeStatus: "unavailable",
      observationType: "presence",
      fact: { summary: "Event test observation" },
      mediaIds: [],
    });
    expect(result.disposition).toBe("created");

    const obsRow = await pool.query(
      "SELECT world_event_seq FROM app.observation WHERE id = $1",
      [result.observation.id]);
    expect(obsRow.rows[0]!.world_event_seq).not.toBeNull();
    expect(Number(obsRow.rows[0]!.world_event_seq)).toBeGreaterThan(0);
  });

  it("first observation for a brand-new World returns seq 1", async () => {
    await pool.query(
      "INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, 'Brand new world') ON CONFLICT DO NOTHING",
      [ids.brandNewWorld, seed.organization]);
    await pool.query("DELETE FROM app.world_event_sequence WHERE environment_id = $1", [ids.brandNewWorld]);
    await pool.query(`
      INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
      VALUES ($1, $2, $3) ON CONFLICT DO NOTHING
    `, [seed.organization, seed.agent, ids.brandNewWorld]);

    const ctx: VerifiedPrincipalContext = {
      ...backgroundAgent(),
      environmentIds: [ids.brandNewWorld],
    };
    const seq = await runner.run(ctx, (repositories) =>
      repositories.events.nextWorldEventSeq(ids.brandNewWorld));
    expect(seq).toBe(1);
  });

  it("soft delete retention clears old turn input records", async () => {
    const messageId = await runner.run(backgroundAgent(), async (repositories) => {
      const message = await repositories.channel.post({
        environmentId: seed.environment,
        senderKind: "mate",
        senderMateId: ids.mate,
        senderLabel: "EventTestMate",
        addresseeMateIds: [],
        wakeReason: "trigger",
        body: "Retention test message",
      });
      await repositories.events.insertTurnInputRecord(seed.environment, {
        channelEntryId: message.id,
        mateId: ids.mate,
        inputsJson: [{ kind: "test" }],
      });
      return message.id;
    });

    // Backdate the record so it looks old.
    await pool.query(
      "UPDATE app.turn_input_record SET created_at = now() - interval '60 days' WHERE channel_entry_id = $1",
      [messageId]);

    const result = await pool.query<{ soft_delete_expired_turn_input_records: number }>(
      "SELECT app.soft_delete_expired_turn_input_records(30)");
    expect(result.rows[0]!.soft_delete_expired_turn_input_records).toBeGreaterThanOrEqual(1);

    const row = await pool.query(
      "SELECT deleted_at, inputs_json FROM app.turn_input_record WHERE channel_entry_id = $1",
      [messageId]);
    expect(row.rows[0]!.deleted_at).not.toBeNull();
    expect(row.rows[0]!.inputs_json).toBeNull();
  });
});

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.turn_input_record WHERE organization_id = $1", [seed.organization]).catch(() => undefined);
  await pool.query("DELETE FROM app.model_usage_record WHERE organization_id = $1", [seed.organization]).catch(() => undefined);
  await pool.query("DELETE FROM app.gateway_status_event WHERE organization_id = $1", [seed.organization]).catch(() => undefined);
  await pool.query("DELETE FROM app.agent_connection WHERE id = $1", [ids.agentConnection]).catch(() => undefined);
  await pool.query("DELETE FROM app.pending_work WHERE organization_id = $1", [seed.organization]).catch(() => undefined);
  await pool.query("DELETE FROM app.channel_message WHERE organization_id = $1 AND environment_id = $2",
    [seed.organization, seed.environment]).catch(() => undefined);
  await pool.query("DELETE FROM app.observation WHERE organization_id = $1 AND environment_id = $2",
    [seed.organization, seed.environment]).catch(() => undefined);
  const providerIds = [ids.provider];
  for (const id of providerIds) {
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [id]).catch(() => undefined);
    await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [id]).catch(() => undefined);
  }
  await pool.query("DELETE FROM app.provider WHERE organization_id = $1 AND environment_id IN ($2, $3)",
    [seed.organization, seed.environment, ids.brandNewWorld]).catch(() => undefined);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.mate]).catch(() => undefined);
  await pool.query("DELETE FROM app.world_event_sequence WHERE environment_id IN ($1, $2)",
    [ids.brandNewWorld, ids.otherWorld]).catch(() => undefined);
  await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id IN ($1, $2) AND service_principal_id = $3",
    [ids.brandNewWorld, ids.otherWorld, seed.agent]).catch(() => undefined);
  await pool.query("DELETE FROM app.environment WHERE id IN ($1, $2)",
    [ids.brandNewWorld, ids.otherWorld]).catch(() => undefined);
}
