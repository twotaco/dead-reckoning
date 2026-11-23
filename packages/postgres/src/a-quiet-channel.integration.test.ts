import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool, type PoolClient } from "pg";

import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// A made-up Organization with two Worlds, a second Organization, and their people, used by no other test file.
const ids = Object.freeze({
  organization: "9a700000-0000-4000-8000-000000000001",
  world: "9a700000-0000-4000-8000-000000000002",
  otherWorld: "9a700000-0000-4000-8000-000000000003",
  strangerOrganization: "9a700000-0000-4000-8000-000000000004",
  strangerWorld: "9a700000-0000-4000-8000-000000000005",
  owner: "9a700000-0000-4000-8000-000000000011",
  viewer: "9a700000-0000-4000-8000-000000000012",
  stranger: "9a700000-0000-4000-8000-000000000013",
  mate: "9a700000-0000-4000-8000-000000000021",
  lock: "9a700000-0000-4000-8000-000000000031",
  latch: "9a700000-0000-4000-8000-000000000032",
  abroad: "9a700000-0000-4000-8000-000000000033",
  notInstalled: "9a700000-0000-4000-8000-000000000034",
});
const READING = "tuya.reading.battery-state";
const ACTION = "tuya.action.remote-unlock";
const NAME = "Quiet channel test";

const member = (person: "owner" | "viewer", role: "administrator" | "observer", world: string = ids.world): VerifiedPrincipalContext => ({
  principalId: ids[person], principalType: "interactive_user", organizationRole: role,
  organizationId: ids.organization, environmentIds: [world], operation: "tenant_read",
});
/** The public World's viewer, as `publicViewerFromEnvironment` builds it. */
const publicViewer = member("viewer", "observer");

describeDatabase("A quiet Channel: the database", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  const lines: Record<string, string> = {};
  const actions: Record<string, string> = {};

  /** Runs statements as a runtime principal in a transaction that is always rolled back. */
  const asRuntime = async <T>(context: VerifiedPrincipalContext, callback: (client: PoolClient) => Promise<T>): Promise<T> => {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await client.query("SET LOCAL ROLE dead_reckoning_runtime");
      await client.query(`SELECT set_config('app.principal_id', $1, true), set_config('app.principal_type', $2, true),
        set_config('app.organization_id', $3, true), set_config('app.environment_ids', $4, true),
        set_config('app.organization_role', $5, true), set_config('app.operation', $6, true)`,
      [context.principalId, context.principalType, context.organizationId, JSON.stringify(context.environmentIds),
        context.organizationRole ?? "", context.operation]);
      return await callback(client);
    } finally {
      await client.query("ROLLBACK").catch(() => undefined);
      client.release();
    }
  };

  async function addDevice(id: string, alias: string, world: string, organization: string = ids.organization, installed = true) {
    await pool.query(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias, status)
                      VALUES ($1, $2, $3, 'installed_device', $4, 'active')`, [id, organization, world, `${NAME} ${alias}`]);
    if (!installed) return;
    await pool.query(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
                      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tuya-door-lock'))`, [id, organization, world]);
    for (const [name, kind] of [[READING, "read"], [ACTION, "physical_action"]]) {
      await pool.query(`INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
                        VALUES ($1, $2, $3, $4, $5)`, [organization, world, id, name, kind]);
    }
  }

  async function observe(provider: string, key: string, world: string = ids.world, organization: string = ids.organization): Promise<string> {
    const result = await pool.query(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key)
      VALUES ($1, $2, $3, 'installed_device', 'quiet-channel-test', 'unavailable', $4, '{"value":"1"}'::jsonb, $5) RETURNING id`,
    [organization, world, provider, READING, `${NAME} ${key}`]);
    return String(result.rows[0].id);
  }

  async function say(kind: "mate" | "card", body: string, extra: Readonly<{ observationIds?: string[]; request?: object; world?: string;
    organization?: string }> = {}): Promise<string> {
    const result = await pool.query(`INSERT INTO app.channel_message (organization_id, environment_id, sender_kind, sender_mate_id, sender_label,
        body, observation_ids, request)
      VALUES ($1, $2, $3, $4, $5, $6, $7::uuid[], $8::jsonb) RETURNING id`,
    [extra.organization ?? ids.organization, extra.world ?? ids.world, kind, kind === "mate" ? ids.mate : null, kind === "mate" ? "Pebble" : "Lock",
      body, extra.observationIds ?? [], extra.request === undefined ? null : JSON.stringify(extra.request)]);
    return String(result.rows[0].id);
  }

  async function act(provider: string, onLine: string | null, approval: "pending" | "approved", world: string = ids.world,
    organization: string = ids.organization): Promise<string> {
    const result = await pool.query(`
      INSERT INTO app.action_record (organization_id, environment_id, provider_id, capability_id, mate_id, requested_by, purpose, parameters,
                                     stopping_condition, intended_result, approval_status, approval, command, command_status, outcome,
                                     device_response, finished_at, channel_message_id)
      SELECT $1, $2, $3, c.id, $5::uuid, 'mate', 'test', '{}', '{}', '{}', $6,
             CASE WHEN $6 = 'approved' THEN '{}'::jsonb END, '{"action":"unlock"}', CASE WHEN $6 = 'approved' THEN 'sent' ELSE 'not_claimed' END,
             CASE WHEN $6 = 'approved' THEN 'successful' END, CASE WHEN $6 = 'approved' THEN '{"summary":"Unlocked."}'::jsonb END,
             CASE WHEN $6 = 'approved' THEN now() END, $4::uuid
      FROM app.provider_capability AS c WHERE c.provider_id = $3 AND c.name = $7
      RETURNING id`, [organization, world, provider, onLine, onLine === null ? null : ids.mate, approval, ACTION]);
    return String(result.rows[0].id);
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    for (const [organization, name] of [[ids.organization, NAME], [ids.strangerOrganization, `${NAME} elsewhere`]] as const) {
      await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, $2)", [organization, name]);
    }
    for (const [world, organization, slug] of [[ids.world, ids.organization, "quiet-test-one"], [ids.otherWorld, ids.organization, "quiet-test-two"],
      [ids.strangerWorld, ids.strangerOrganization, "quiet-test-three"]] as const) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name, slug) VALUES ($1, $2, $3, $3)", [world, organization, slug]);
    }
    for (const [person, organization, role] of [["owner", ids.organization, "administrator"], ["viewer", ids.organization, "observer"],
      ["stranger", ids.strangerOrganization, "administrator"]] as const) {
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [ids[person], `quiet-test-${person}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, $3)", [organization, ids[person], role]);
    }
    await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                      VALUES ($1, $2, $3, 'Pebble', '{}'::jsonb, '{}'::jsonb)`, [ids.mate, ids.organization, ids.world]);
    await addDevice(ids.lock, "lock", ids.world);
    await addDevice(ids.latch, "latch", ids.world);
    await addDevice(ids.notInstalled, "bare provider", ids.world, ids.organization, false);
    await addDevice(ids.abroad, "lock abroad", ids.strangerWorld, ids.strangerOrganization);

    // The lock: a Mate unlocked it (its line, its action and the outcome Card), and it reported a reading as a Card.
    lines.asked = await say("mate", "I'll unlock it.");
    actions.done = await act(ids.lock, lines.asked, "approved");
    lines.waiting = await say("mate", "May I unlock it again?");
    actions.waiting = await act(ids.lock, lines.waiting, "pending");
    lines.outcome = await say("card", "Unlocking worked.", { request: { outcomeOf: actions.done, askedIn: lines.asked } });
    lines.reading = await say("card", "Battery is fine.", { observationIds: [await observe(ids.lock, "lock reading")] });
    // The latch's reading Card, and an outcome of an owner's action on the latch, are not the lock's.
    lines.latchReading = await say("card", "The latch reports its battery.", { observationIds: [await observe(ids.latch, "latch reading")] });
    lines.latchOutcome = await say("card", "The latch unlocked.", { request: { outcomeOf: await act(ids.latch, null, "approved") } });
    // A Mate's line that cites the lock's reading is not a Card.
    lines.mateCites = await say("mate", "The lock's battery is fine.", { observationIds: [await observe(ids.lock, "cited by a mate")] });
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("lets the public World's viewer read the actions on its Mates' lines under row-level security", async () => {
    const proposals = await runner.run(publicViewer, (repositories) =>
      repositories.deviceActions.proposals(ids.world, [lines.asked!, lines.waiting!]));
    expect(proposals.map((item) => [item.id, item.channelMessageId, item.approvalStatus, item.outcome]).sort()).toEqual([
      [actions.done, lines.asked, "approved", "successful"],
      [actions.waiting, lines.waiting, "pending", null],
    ].sort());
    // Straight from the table as the runtime role: the observer reads them, under the same scope as the Channel.
    const counted = await asRuntime(publicViewer, async (client) =>
      Number((await client.query("SELECT count(*) FROM app.action_record WHERE environment_id = $1", [ids.world])).rows[0].count));
    expect(counted).toBe(3);
    // Not another World's, even in the same Organization.
    const elsewhere = await asRuntime(member("viewer", "observer", ids.otherWorld), async (client) =>
      Number((await client.query("SELECT count(*) FROM app.action_record WHERE environment_id = $1", [ids.world])).rows[0].count));
    expect(elsewhere).toBe(0);
  });

  it("gives a member a device's Cards: its reading and its outcome, newest first, not another device's", async () => {
    for (const reader of [member("owner", "administrator"), publicViewer]) {
      const cards = await runner.run(reader, (repositories) => repositories.channel.deviceCards(ids.world, ids.lock, 20));
      expect(cards?.map((card) => card.id)).toEqual([lines.reading, lines.outcome]);
      expect(cards?.map((card) => [card.senderKind, card.body])).toEqual([["card", "Battery is fine."], ["card", "Unlocking worked."]]);
    }
    const latch = await runner.run(member("owner", "administrator"), (repositories) => repositories.channel.deviceCards(ids.world, ids.latch, 20));
    expect(latch?.map((card) => card.id)).toEqual([lines.latchOutcome, lines.latchReading]);
  });

  it("caps a device's Cards at the limit, keeping the newest", async () => {
    const extra: string[] = [];
    for (let index = 0; index < 22; index += 1) {
      extra.push(await say("card", `Battery check ${index}.`, { observationIds: [await observe(ids.lock, `capped ${index}`)] }));
    }
    try {
      const cards = await runner.run(member("owner", "administrator"), (repositories) => repositories.channel.deviceCards(ids.world, ids.lock, 20));
      expect(cards?.map((card) => card.id)).toEqual(extra.slice(-20).reverse());
      const few = await runner.run(member("owner", "administrator"), (repositories) => repositories.channel.deviceCards(ids.world, ids.lock, 3));
      expect(few).toHaveLength(3);
    } finally {
      await pool.query("DELETE FROM app.channel_message WHERE id = ANY($1::uuid[])", [extra]);
    }
  });

  it("knows no device that is not one of this World's", async () => {
    const read = (providerId: string) => runner.run(member("owner", "administrator"), (repositories) =>
      repositories.channel.deviceCards(ids.world, providerId, 20));
    expect(await read(ids.abroad)).toBeNull();
    expect(await read(ids.notInstalled)).toBeNull();
    expect(await read("9a700000-0000-4000-8000-0000000000ff")).toBeNull();
    expect(await read("not-a-device")).toBeNull();
  });

  it("gives a member of another World none", async () => {
    // Someone in another Organization, even naming this World in their session, sees no device and no Card.
    const stranger: VerifiedPrincipalContext = {
      principalId: ids.stranger, principalType: "interactive_user", organizationRole: "administrator",
      organizationId: ids.organization, environmentIds: [ids.world], operation: "tenant_read",
    };
    // The runner refuses that session outright, and row-level security shows it nothing even when it is set by hand.
    await expect(runner.run(stranger, (repositories) => repositories.channel.deviceCards(ids.world, ids.lock, 20)))
      .rejects.toThrow(/context validation/u);
    const seen = await asRuntime(stranger, async (client) =>
      Number((await client.query("SELECT count(*) FROM app.channel_message WHERE environment_id = $1", [ids.world])).rows[0].count));
    expect(seen).toBe(0);
    // In their own World, this World's device is unknown to them.
    const ownWorld: VerifiedPrincipalContext = { ...stranger, organizationId: ids.strangerOrganization, environmentIds: [ids.strangerWorld] };
    expect(await runner.run(ownWorld, (repositories) => repositories.channel.deviceCards(ids.strangerWorld, ids.lock, 20))).toBeNull();
    expect(await runner.run(ownWorld, (repositories) => repositories.channel.deviceCards(ids.strangerWorld, ids.abroad, 20))).toEqual([]);
    // A member whose session is for another World can't ask for this one's.
    await expect(runner.run(member("owner", "administrator", ids.otherWorld), (repositories) =>
      repositories.channel.deviceCards(ids.world, ids.lock, 20))).rejects.toThrow(/outside/u);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const worlds = [ids.world, ids.otherWorld, ids.strangerWorld];
  const organizations = [ids.organization, ids.strangerOrganization];
  await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.channel_message WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.action_record WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.observation WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.provider_capability WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.installed_device WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.provider WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.mate WHERE environment_id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.environment WHERE id = ANY($1::uuid[])", [worlds]);
  await pool.query("DELETE FROM app.membership WHERE organization_id = ANY($1::uuid[])", [organizations]);
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1::uuid[])", [[ids.owner, ids.viewer, ids.stranger]]);
  await pool.query("DELETE FROM app.organization WHERE id = ANY($1::uuid[])", [organizations]);
}
