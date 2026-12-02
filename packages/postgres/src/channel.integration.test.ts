import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { ObservationIngestService } from "./observation-ingest.js";
import { PgTenantTransactionRunner, type VerifiedPrincipalContext } from "./transaction-runner.js";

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
  observer: "79000000-0000-4000-8000-000000000001",
  provider: "79000000-0000-4000-8000-000000000002",
  sleeper: "79000000-0000-4000-8000-000000000003",
});

const context = (
  principalType: VerifiedPrincipalContext["principalType"],
  principalId: string,
  operation: string,
  organizationRole?: "administrator" | "operator" | "observer",
): VerifiedPrincipalContext => ({
  principalId,
  principalType,
  organizationId: seed.organization,
  environmentIds: [seed.environment],
  operation,
  ...(organizationRole ? { organizationRole } : {}),
});

describeDatabase("PostgreSQL Channel", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, 'channel-test-observer')", [ids.observer]);
    await pool.query(
      "INSERT INTO app.membership (organization_id, user_id, role, status) VALUES ($1, $2, 'observer', 'active')",
      [seed.organization, ids.observer],
    );
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
      VALUES ($1, $2, $3, 'installed_device', 'Channel test cam')
    `, [ids.provider, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id)
      VALUES ($1, $2, $3, (SELECT id FROM catalog.device_model WHERE slug = 'tplink-tapo-c520ws'))
    `, [ids.provider, seed.organization, seed.environment]);
    await pool.query(`
      INSERT INTO app.provider_capability (organization_id, environment_id, provider_id, name, kind)
      VALUES ($1, $2, $3, 'onvif.event-observation', 'read')
    `, [seed.organization, seed.environment, ids.provider]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("lets the character agent speak for Mates, and members speak only as themselves", async () => {
    const mateLine = await runner.run(context("background_agent", seed.agent, "character_write"), (repositories) =>
      repositories.channel.post({
        environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder",
        wakeReason: "trigger", body: "Something moved under the couch.",
      }));
    expect(mateLine).toMatchObject({ senderKind: "mate", senderMateId: seed.moulder, body: "Something moved under the couch." });

    const ownerLine = await runner.run(context("interactive_user", seed.owner, "channel_speak", "administrator"), (repositories) =>
      repositories.channel.post({
        environmentId: seed.environment, senderKind: "member", senderUserId: seed.owner, senderLabel: "Owner",
        wakeReason: "member", body: "Moulder, it is a sock.",
      }));
    expect(ownerLine.sequence).toBeGreaterThan(mateLine.sequence);

    await expect(runner.run(context("interactive_user", seed.owner, "channel_speak", "administrator"), (repositories) =>
      repositories.channel.post({
        environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body: "Spoofed.",
      }))).rejects.toThrow();
    // An observer speaks too, as themselves (World Management, Judges' account), and never as a Mate.
    await runner.run(context("interactive_user", ids.observer, "channel_speak", "observer"), (repositories) =>
      repositories.channel.post({
        environmentId: seed.environment, senderKind: "member", senderUserId: ids.observer, senderLabel: "Member", body: "Hello?",
      }));
    await expect(runner.run(context("interactive_user", ids.observer, "channel_speak", "observer"), (repositories) =>
      repositories.channel.post({
        environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body: "Spoofed.",
      }))).rejects.toThrow();

    const lines = await runner.run(context("interactive_user", ids.observer, "tenant_read", "observer"), (repositories) =>
      repositories.channel.recent(seed.environment));
    expect(lines.map((line) => line.body)).toEqual(["Something moved under the couch.", "Moulder, it is a sock.", "Hello?"]);
  });

  it("queues routing work in the same commit as a new Observation, once", async () => {
    const ingest = new ObservationIngestService(runner);
    const envelope = {
      schemaVersion: 1, idempotencyKey: "channel-test-motion", providerId: ids.provider, providerKind: "installed_device",
      sourceIdentity: "channel-test", observationType: "onvif.event-observation", sourceTimeStatus: "unavailable",
      fact: { capability: "onvif.event-observation", summary: "Motion." }, mediaIds: [],
    };
    const first = await ingest.ingest(context("environment_gateway", seed.gateway, "observation_ingest"), envelope);
    await ingest.ingest(context("environment_gateway", seed.gateway, "observation_ingest"), envelope);
    const jobs = await pool.query("SELECT kind, payload FROM app.pending_work WHERE environment_id = $1 AND kind = 'observation'", [seed.environment]);
    expect(jobs.rows).toEqual([{ kind: "observation", payload: { observationId: first.observation.id } }]);

    const routing = await runner.run(context("background_agent", seed.agent, "character_write"), (repositories) =>
      repositories.channel.routing(seed.environment, ids.provider));
    expect(routing).toMatchObject({ providerAlias: "Channel test cam", mateId: null });
    expect(routing?.capabilities.find((capability) => capability.name === "onvif.event-observation")?.trigger)
      .toEqual({ kind: "event", summary: "Motion in view." });
  });

  it("routes nothing from a paused device, and the paused device's Mate sleeps", async () => {
    const agent = context("background_agent", seed.agent, "character_write");
    const before = await runner.run(agent, (repositories) => repositories.channel.routing(seed.environment, ids.provider));
    expect(before).not.toBeNull();
    await pool.query(`
      INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
      VALUES ($1, $2, $3, 'Sleeper', '{}'::jsonb, '{}'::jsonb)
    `, [ids.sleeper, seed.organization, seed.environment]);
    await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [seed.organization, seed.environment, ids.sleeper, ids.provider]);
    expect((await runner.run(agent, (repositories) => repositories.channel.crew(seed.environment))).map((mate) => mate.id))
      .toContain(ids.sleeper);
    await runner.run(context("interactive_user", seed.owner, "tenant_admin", "administrator"), (repositories) =>
      repositories.worldSetup.setDevicePaused(seed.environment, ids.provider, true));
    expect(await runner.run(agent, (repositories) => repositories.channel.routing(seed.environment, ids.provider))).toBeNull();
    const crew = await runner.run(agent, (repositories) => repositories.channel.crew(seed.environment));
    expect(crew.map((mate) => mate.id)).not.toContain(ids.sleeper);

    await runner.run(context("interactive_user", seed.owner, "tenant_admin", "administrator"), (repositories) =>
      repositories.worldSetup.setDevicePaused(seed.environment, ids.provider, false));
    expect(await runner.run(agent, (repositories) => repositories.channel.routing(seed.environment, ids.provider))).not.toBeNull();
  });

  it("queues a Heartbeat only for Worlds whose interval has passed", async () => {
    await pool.query(`UPDATE app.environment SET director = '{"scenario":"Rounds.","heartbeatMinutes":30}'::jsonb WHERE id = $1`, [seed.environment]);
    const first = await pool.query("SELECT app.enqueue_due_heartbeats() AS queued");
    const again = await pool.query("SELECT app.enqueue_due_heartbeats() AS queued");
    expect(first.rows[0].queued).toBeGreaterThanOrEqual(1);
    expect(again.rows[0].queued).toBe(0);
    const jobs = await pool.query("SELECT count(*)::int AS count FROM app.pending_work WHERE environment_id = $1 AND kind = 'heartbeat'", [seed.environment]);
    expect(jobs.rows[0].count).toBe(1);
  });

  it("queues Heartbeats only inside a World's operating hours", async () => {
    await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1 AND kind = 'heartbeat'", [seed.environment]);
    // A window that starts two hours from now, in the World's own time zone.
    const setHours = (fromHours: number, toHours: number) => pool.query(`
      UPDATE app.environment SET director = jsonb_build_object('scenario', 'Rounds.', 'heartbeatMinutes', 30, 'hours', jsonb_build_object(
        'from', to_char((now() AT TIME ZONE time_zone) + make_interval(hours => $2), 'HH24:MI'),
        'to', to_char((now() AT TIME ZONE time_zone) + make_interval(hours => $3), 'HH24:MI')))
      WHERE id = $1`, [seed.environment, fromHours, toHours]);
    const queued = async () => {
      await pool.query("SELECT app.enqueue_due_heartbeats()");
      const jobs = await pool.query("SELECT count(*)::int AS count FROM app.pending_work WHERE environment_id = $1 AND kind = 'heartbeat'", [seed.environment]);
      return jobs.rows[0].count as number;
    };
    await setHours(2, 3);
    expect(await queued()).toBe(0);
    await setHours(-1, 1);
    expect(await queued()).toBe(1);
  });

  it("keeps the World's running summary and a Mate's growing inner life, written only by the World's agent", async () => {
    const agent = context("background_agent", seed.agent, "character_write");
    const post = (body: string) => runner.run(agent, (repositories) => repositories.channel.post({
      environmentId: seed.environment, senderKind: "mate", senderMateId: seed.moulder, senderLabel: "Moulder", body,
    }));
    const first = await post("Case note: the chair has moved.");
    const second = await post("Possibly deliberate.");

    // Lines since a point, oldest first, and the newest message under the conversation hold.
    const since = await runner.run(agent, (repositories) => repositories.channel.since(seed.environment, first.sequence));
    expect(since.map((line) => line.id)).toEqual([second.id]);
    expect(await runner.run(agent, (repositories) => repositories.channel.holdConversation(seed.environment))).toBe(second.id);

    const save = (summary: string, throughSequence: number) => runner.run(agent, (repositories) =>
      repositories.channel.saveSummary(seed.environment, { summary, throughSequence }));
    expect(await save("Moulder suspects the chair.", second.sequence)).toBe(true);
    // An older summary never replaces a newer one.
    expect(await save("Stale.", first.sequence)).toBe(false);
    expect(await runner.run(agent, (repositories) => repositories.channel.summary(seed.environment)))
      .toEqual({ summary: "Moulder suspects the chair.", throughSequence: second.sequence });
    // Members read it, but only the agent writes it.
    await expect(runner.run(context("interactive_user", seed.owner, "tenant_admin", "administrator"), (repositories) =>
      repositories.channel.saveSummary(seed.environment, { summary: "Mine.", throughSequence: second.sequence + 1 }))).rejects.toThrow();

    const [moulder] = (await runner.run(agent, (repositories) => repositories.channel.crew(seed.environment)))
      .filter((mate) => mate.id === seed.moulder);
    const grown = { ...moulder!.continuity, memories: [{ title: "The chair", recollection: [{ text: "It moved.", label: "character_interpretation" }] }] };
    expect(await runner.run(agent, (repositories) =>
      repositories.channel.saveContinuity(seed.environment, seed.moulder, grown, moulder!.version))).toBe(true);
    // Saved from an older version: refused, so a change made meanwhile isn't lost.
    expect(await runner.run(agent, (repositories) =>
      repositories.channel.saveContinuity(seed.environment, seed.moulder, {}, moulder!.version))).toBe(false);
    await pool.query("UPDATE app.mate SET continuity = $2::jsonb WHERE id = $1", [seed.moulder, JSON.stringify(moulder!.continuity)]);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.world_summary WHERE environment_id = $1", ["f6f357b8-490c-437a-83ea-f0fb88a421de"]);
  await pool.query("DELETE FROM app.channel_message WHERE environment_id = $1", ["f6f357b8-490c-437a-83ea-f0fb88a421de"]);
  await pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", ["f6f357b8-490c-437a-83ea-f0fb88a421de"]);
  await pool.query("DELETE FROM app.embodiment WHERE provider_id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.mate WHERE id = $1", [ids.sleeper]);
  await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.membership WHERE user_id = $1", [ids.observer]);
  await pool.query("DELETE FROM app.app_user WHERE id = $1", [ids.observer]);
  await pool.query("UPDATE app.environment SET director = '{}'::jsonb WHERE id = $1", ["f6f357b8-490c-437a-83ea-f0fb88a421de"]);
}
