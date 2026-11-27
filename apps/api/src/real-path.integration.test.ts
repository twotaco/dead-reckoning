/**
 * The real path, end to end: a paired board's Observation over HTTP, stored in PostgreSQL with its job, carried by the
 * worker's handlers to the Mate whose Body captured it, and a typed Observation that never takes its place. Runs only
 * when POSTGRES_TEST_DATABASE_URL is set (a throwaway database with the migrations applied). No model call, no network
 * and no hardware: the Channel model is a stub.
 */
import { createHash, randomBytes } from "node:crypto";
import { readFile } from "node:fs/promises";

import type { ChannelModel, MateThought, ThoughtInput } from "@dead-reckoning/application";
import { environmentId, organizationId } from "@dead-reckoning/domain";
import { createSelectedObservationAdapter } from "@dead-reckoning/environment-gateway";
import {
  PgPendingWorkQueue,
  PgTenantTransactionRunner,
  type ClaimedWork,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { createApi } from "./app.js";
import { PgWorldService } from "./animates-world.js";
import { channelWorkHandlers } from "./channel-work.js";
import { ControllerService } from "./controllers.js";
import { PgMissionControlRepository } from "./mission-control-store.js";
import { LocalMissionControlService, type SelectedObservationSource } from "./mission-control.js";
import { PendingWorkWorker } from "./worker.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
/** Another World, for a report that names a World the board is not in. */
const otherWorld = "7f200000-0000-4000-8000-000000000f01";
const NAME = "Real path test";
/** The typed source's provider and identity, which nothing on the real path may carry. */
const FIXTURE_PROVIDER = "21ec5ef1-f00d-4dad-b45d-acf5a740214d";
const FIXTURE_SOURCE = "manual.local-fixture";
const STATE = "local.telemetry.robot-state";

const sha = (value: string) => createHash("sha256").update(value).digest();
const owner: VerifiedPrincipalContext = {
  principalId: seed.owner, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: seed.organization, environmentIds: [seed.environment], operation: "tenant_admin",
};
const as = (operation: string): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization,
  environmentIds: [seed.environment], operation,
});

/** A Thought that speaks for the Mate under test and stays quiet for any other. */
const speaking = (mateName: string) => async (input: ThoughtInput): Promise<MateThought> => input.mate.name === mateName
  ? { urgeStep: "new_and_matters_now", urge: 0.95, importance: 4, reason: "My own Body felt it.", text: "Something hit me.", cites: [] }
  : { urgeStep: "nothing", urge: 0.1, importance: 1, reason: "Not mine.", text: "Quiet.", cites: [] };
const silent = async (): Promise<MateThought> =>
  ({ urgeStep: "nothing", urge: 0.1, importance: 1, reason: "Nothing worth saying.", text: "Noted.", cites: [] });

describeDatabase("the real path, from a board's HTTP report to its Mate in the Channel", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let controllers: ControllerService;
  let body = "";
  let otherBody = "";
  let mateId = "";
  let token = "";
  let otherToken = "";
  let startedAt: Date;
  const savedMates: { id: string; continuity: unknown; version: number }[] = [];

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    startedAt = new Date((await pool.query<{ now: Date }>("SELECT now()")).rows[0]!.now);
    await cleanup();
    // The typed path below updates the seeded Mates' continuity; put it back afterwards.
    savedMates.push(...(await pool.query<{ id: string; continuity: unknown; version: number }>(
      "SELECT id, continuity, version FROM app.mate WHERE environment_id = $1", [seed.environment])).rows);
    await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3) ON CONFLICT DO NOTHING",
      [otherWorld, seed.organization, `${NAME} other world`]);
    // Choose when the Channel is public, Requirement 1.3: the seed World existed before the setting and starts private.
    // The World view below is the visitor's, so it is public from its creation while these tests run.
    await pool.query("UPDATE app.environment SET channel_public_from = created_at WHERE id = $1", [seed.environment]);

    controllers = new ControllerService(pool, runner);
    // A board on a robot, set up as an owner does it: one device of a board with the robot as its part, and a Mate
    // whose Body it is. A second board on a second device, with no Mate.
    body = await runner.run(owner, (repositories) => repositories.worldSetup.addDevice(seed.environment, {
      alias: `${NAME} body`, model: "raspberry-pi-zero-w", parts: ["irobot-roomba-960"],
    }));
    otherBody = await runner.run(owner, (repositories) => repositories.worldSetup.addDevice(seed.environment, {
      alias: `${NAME} other body`, model: "raspberry-pi-zero-w", parts: ["irobot-roomba-960"],
    }));
    mateId = await runner.run(owner, (repositories) => repositories.worldSetup.createMate(seed.environment, {
      name: `${NAME} mate`, identitySummary: "A test Mate with a real Body.", traits: [], providerId: body,
    }));
    token = await pairBoard(body);
    otherToken = await pairBoard(otherBody);
  });

  afterAll(async () => {
    await pool.query("UPDATE app.environment SET channel_public_from = NULL WHERE id = $1", [seed.environment]);
    await cleanup();
    for (const mate of savedMates) {
      await pool.query("UPDATE app.mate SET continuity = $2::jsonb, version = $3 WHERE id = $1",
        [mate.id, JSON.stringify(mate.continuity), mate.version]);
    }
    await pool.query("DELETE FROM app.environment WHERE id = $1", [otherWorld]);
    await pool.end();
  });

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(owner, (repositories) =>
      repositories.worldSetup.createPairing(seed.environment, providerId, sha(code), new Date(Date.now() + 60_000)));
    const paired = await controllers.pair({ code, board: "Raspberry Pi Zero W Rev 1.1" });
    expect(paired.held).toBe(false);
    return paired.token;
  }

  /** The board routes with nothing else: no Mission Control service, no fixture mode, no session. */
  const realApi = () => createApi({ controllers });

  /** The durable Mission Control service, as server.ts builds it for the seeded World. */
  const missionControlWith = (liveObservationSource: SelectedObservationSource) => new LocalMissionControlService({
    liveObservationSource,
    durable: new PgMissionControlRepository(runner, { principalId: seed.agent, organizationId: seed.organization, environmentId: seed.environment }),
    scope: { organizationId: organizationId(seed.organization), environmentId: environmentId(seed.environment) },
  });

  /**
   * The API as server.ts builds it: with a Mission Control service, whose live source is the capability-manifest
   * selection, so the board route also calls acceptGenuineObservation.
   */
  const productionApi = async () => {
    const selection = JSON.parse(await readFile(new URL("../../../artifacts/capability-manifest/selection.json", import.meta.url), "utf8")) as unknown;
    return createApi({ controllers, missionControl: missionControlWith(createSelectedObservationAdapter(selection)) });
  };

  /** Rows of this test file's own: each is tied to one of its devices' Observations or created since it started. */
  const turnsFor = async (observationId: string) => (await pool.query<{ id: string; input_kind: string; observation_id: string | null }>(
    "SELECT id, input_kind, observation_id FROM app.character_turn WHERE id = $1 OR observation_id = $1", [observationId])).rows;

  const report = (key: string, summary = "Front bumper pressed.") => ({
    key, observationType: STATE, at: new Date().toISOString(),
    fact: { capability: STATE, summary, bumper: "front" },
  });

  const jobsFor = async (observationId: string) => (await pool.query<{ id: string; status: string; dedupe_key: string }>(
    "SELECT id, status, dedupe_key FROM app.pending_work WHERE environment_id = $1 AND kind = 'observation' AND payload->>'observationId' = $2",
    [seed.environment, observationId])).rows;

  const claimed = (row: { id: string }, kind: ClaimedWork["kind"], payload: Record<string, unknown>): ClaimedWork => ({
    id: row.id, organizationId: seed.organization, environmentId: seed.environment, kind, payload, attempts: 1, agentPrincipalId: seed.agent,
  });

  /** The perceive job a delivery queued for this Observation, as the worker would claim it. */
  const perceiveJob = async (observationId: string): Promise<ClaimedWork> => {
    const rows = (await pool.query<{ id: string; payload: Record<string, unknown> }>(
      "SELECT id, payload FROM app.pending_work WHERE environment_id = $1 AND kind = 'perceive' AND dedupe_key = $2",
      [seed.environment, `perceive:${observationId}`])).rows;
    expect(rows).toHaveLength(1);
    return claimed(rows[0]!, "perceive", rows[0]!.payload);
  };

  const post = async (api: ReturnType<typeof createApi>, bearer: string, payload: unknown) =>
    api.inject({ method: "POST", url: "/api/controller/observations", headers: { authorization: `Bearer ${bearer}` }, payload });

  it("stores a board's report for its own device and World, queues one job with it, and queues no second for a repeat", async () => {
    const api = realApi();
    const sent = report("bump-1");
    const created = await post(api, token, sent);
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ status: "ok", disposition: "created" });
    const observationId = created.json().observationId as string;

    const stored = await pool.query(
      "SELECT organization_id, environment_id, provider_id, provider_kind, source_identity, observation_type FROM app.observation WHERE id = $1",
      [observationId]);
    expect(stored.rows[0]).toMatchObject({
      organization_id: seed.organization, environment_id: seed.environment, provider_id: body,
      provider_kind: "installed_device", observation_type: STATE,
    });
    expect(stored.rows[0].provider_id).not.toBe(FIXTURE_PROVIDER);
    expect(stored.rows[0].source_identity).toMatch(/^controller:/u);
    expect(stored.rows[0].source_identity).not.toBe(FIXTURE_SOURCE);

    expect(await jobsFor(observationId)).toEqual([
      expect.objectContaining({ status: "pending", dedupe_key: `observation:${observationId}` }),
    ]);

    const again = await post(api, token, sent);
    expect(again.statusCode).toBe(200);
    expect(again.json()).toMatchObject({ disposition: "existing", observationId });
    expect(await jobsFor(observationId)).toHaveLength(1);
    await api.close();
  });

  it("delivers the Observation only to the Mate whose Body captured it, and its spoken line cites it", async () => {
    const api = realApi();
    const created = await post(api, token, report("bump-2"));
    await api.close();
    const observationId = created.json().observationId as string;
    const [job] = await jobsFor(observationId);

    const model = {
      think: vi.fn(speaking(`${NAME} mate`)),
      speak: vi.fn(async () => ({ say: "My bumper just hit something.", addressMateIds: [], showImage: false, picture: null, propose: null })),
      summarize: vi.fn(async () => "Quiet."),
    } as unknown as ChannelModel;
    const handlers = channelWorkHandlers({ runner, model });
    await handlers.observation!(claimed(job!, "observation", { observationId }), as);

    const perceive = await perceiveJob(observationId);
    expect(perceive.payload).toMatchObject({ receiverMateIds: [mateId], perception: { id: observationId, kind: "sensed", from: "reading" } });
    // A reading of a Mate's own Body is not a card in the Channel.
    expect((await pool.query("SELECT 1 FROM app.channel_message WHERE environment_id = $1 AND $2 = ANY(observation_ids) AND sender_kind = 'card'",
      [seed.environment, observationId])).rows).toHaveLength(0);

    await handlers.perceive!(perceive, as);
    expect(model.think).toHaveBeenCalledTimes(1);
    expect((model.think as ReturnType<typeof vi.fn>).mock.calls[0]![0]).toMatchObject({ mate: { name: `${NAME} mate` } });
    const thoughts = await pool.query("SELECT mate_id, spoke, channel_message_id FROM app.mate_thought WHERE environment_id = $1 AND perception_id = $2",
      [seed.environment, observationId]);
    expect(thoughts.rows).toEqual([expect.objectContaining({ mate_id: mateId, spoke: true })]);
    const line = await pool.query("SELECT id, sender_kind, sender_mate_id, body, observation_ids FROM app.channel_message WHERE id = $1",
      [thoughts.rows[0].channel_message_id]);
    expect(line.rows[0]).toMatchObject({ sender_kind: "mate", sender_mate_id: mateId, body: "My bumper just hit something." });
    expect(line.rows[0].observation_ids).toContain(observationId);
  });

  it("keeps a Thought and leaves no line when the Mate chooses to stay silent", async () => {
    const api = realApi();
    const created = await post(api, token, report("bump-3"));
    await api.close();
    const observationId = created.json().observationId as string;
    const [job] = await jobsFor(observationId);
    const model = { think: vi.fn(silent), speak: vi.fn(), summarize: vi.fn(async () => "Quiet.") } as unknown as ChannelModel;
    const handlers = channelWorkHandlers({ runner, model });
    await handlers.observation!(claimed(job!, "observation", { observationId }), as);
    await handlers.perceive!(await perceiveJob(observationId), as);

    const thoughts = await pool.query("SELECT mate_id, spoke, channel_message_id FROM app.mate_thought WHERE environment_id = $1 AND perception_id = $2",
      [seed.environment, observationId]);
    expect(thoughts.rows).toEqual([expect.objectContaining({ mate_id: mateId, spoke: false, channel_message_id: null })]);
    expect(model.speak).not.toHaveBeenCalled();
    expect((await pool.query("SELECT 1 FROM app.channel_message WHERE environment_id = $1 AND $2 = ANY(observation_ids)",
      [seed.environment, observationId])).rows).toHaveLength(0);
  });

  it("keeps the job in PostgreSQL across a restart, and a new worker runs it once", async () => {
    // This file's earlier tests ran their jobs by hand; mark only those done. Any other due job, from another test file,
    // is set aside for the length of this test and put back afterwards, so the worker below can claim only this one.
    await pool.query("UPDATE app.pending_work SET status = 'done' WHERE environment_id = $1 AND status = 'pending' AND created_at >= $2",
      [seed.environment, startedAt]);
    const setAside = (await pool.query<{ id: string }>(`
      UPDATE app.pending_work SET run_after = run_after + interval '1 day'
      WHERE status IN ('pending', 'running') AND run_after <= now() AND created_at < $1 RETURNING id`, [startedAt])).rows.map((row) => row.id);
    const first = realApi();
    const created = await post(first, token, report("bump-4"));
    const observationId = created.json().observationId as string;
    // The API stops before any worker ran.
    await first.close();

    // A new process: its own pool, queue and worker, as after a deploy.
    const restartedPool = new Pool({ connectionString: databaseUrl, max: 2 });
    try {
      const restartedRunner = new PgTenantTransactionRunner(restartedPool);
      const model = { think: vi.fn(silent), speak: vi.fn(), summarize: vi.fn(async () => "Quiet.") } as unknown as ChannelModel;
      const handlers = channelWorkHandlers({ runner: restartedRunner, model });
      const observation = vi.fn(handlers.observation!);
      const worker = new PendingWorkWorker(new PgPendingWorkQueue(restartedPool), { ...handlers, observation });

      expect(await worker.runOnce()).toBe(true);
      expect(observation).toHaveBeenCalledTimes(1);
      expect(observation.mock.calls[0]![0]).toMatchObject({ kind: "observation", payload: { observationId }, attempts: 1 });
      expect(await jobsFor(observationId)).toEqual([expect.objectContaining({ status: "done" })]);

      // The job it queued for the Mate runs next; then nothing is left, and the Observation's job is never claimed again.
      expect(await worker.runOnce()).toBe(true);
      expect(model.think).toHaveBeenCalledTimes(1);
      expect(await worker.runOnce()).toBe(false);
      expect(observation).toHaveBeenCalledTimes(1);
      expect(await new PgPendingWorkQueue(restartedPool).claim("another-worker")).toBeNull();
    } finally {
      await restartedPool.end();
      await pool.query("UPDATE app.pending_work SET run_after = run_after - interval '1 day' WHERE id = ANY($1)", [setAside]);
    }
  });

  it("files a report under the reporting board's own device and World, whatever its body names", async () => {
    const api = realApi();
    const created = await post(api, otherToken, {
      ...report("bump-5"),
      providerId: body, environmentId: otherWorld, organizationId: "00000000-0000-4000-8000-000000000000",
      providerKind: "external_source", sourceIdentity: FIXTURE_SOURCE,
    });
    expect(created.statusCode).toBe(201);
    const stored = await pool.query("SELECT organization_id, environment_id, provider_id, provider_kind, source_identity FROM app.observation WHERE id = $1",
      [created.json().observationId]);
    expect(stored.rows[0]).toMatchObject({
      organization_id: seed.organization, environment_id: seed.environment, provider_id: otherBody, provider_kind: "installed_device",
    });
    expect(stored.rows[0].source_identity).toMatch(/^controller:/u);
    // The same key from another board is that board's own report, not the first board's.
    const first = await post(api, token, report("bump-5"));
    expect(first.statusCode).toBe(201);
    expect(first.json().observationId).not.toBe(created.json().observationId);
    // No token, or a made-up one, reports nothing.
    expect((await api.inject({ method: "POST", url: "/api/controller/observations", payload: report("bump-6") })).statusCode).toBe(401);
    expect((await post(api, randomBytes(32).toString("base64url"), report("bump-6"))).statusCode).toBe(401);
    await api.close();
  });

  it("labels a typed Observation as fake input, refuses it without fixture mode, and never counts it as real", async () => {
    const missionControl = new LocalMissionControlService({
      durable: new PgMissionControlRepository(runner, { principalId: seed.agent, organizationId: seed.organization, environmentId: seed.environment }),
      scope: { organizationId: organizationId(seed.organization), environmentId: environmentId(seed.environment) },
    });
    const typed = { summary: `${NAME}: a light flickered in the hall.` };

    const refused = createApi({ missionControl, controllers });
    const denied = await refused.inject({ method: "POST", url: "/api/observations", payload: typed });
    expect(denied.statusCode).toBe(401);
    expect(denied.json()).toEqual({ status: "error", message: "Typed observations need a signed-in member." });
    await refused.close();
    expect((await pool.query("SELECT 1 FROM app.character_turn WHERE environment_id = $1 AND record->'observation'->>'summary' = $2",
      [seed.environment, typed.summary])).rows).toHaveLength(0);

    const fixture = createApi({ missionControl, controllers, fixtureMode: true });
    const answered = await fixture.inject({ method: "POST", url: "/api/observations", payload: typed });
    await fixture.close();
    expect(answered.statusCode).toBe(200);
    expect(answered.json()).toMatchObject({
      authentication: "local_fixture",
      observation: {
        inputKind: "deterministic_fixture", inputLabel: "DETERMINISTIC FAKE INPUT", countsAsGenuinePhysicalObservation: false,
        source: { providerId: FIXTURE_PROVIDER, sourceIdentity: FIXTURE_SOURCE },
      },
    });
    const typedId = answered.json().observation.id as string;

    // Stored as a manual turn, with no Observation row, so no worker job can ever carry it to the Channel.
    const turn = await pool.query("SELECT input_kind, observation_id FROM app.character_turn WHERE id = $1", [typedId]);
    expect(turn.rows[0]).toEqual({ input_kind: "manual", observation_id: null });
    expect((await pool.query("SELECT 1 FROM app.observation WHERE id = $1", [typedId])).rows).toHaveLength(0);
    expect((await pool.query("SELECT 1 FROM app.pending_work WHERE payload->>'observationId' = $1", [typedId])).rows).toHaveLength(0);

    // The World view: the typed turn is manual and shown as typed in.
    const snapshot = await runner.run({ ...owner, operation: "tenant_read" }, (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(snapshot!.timeline.find((item) => item.id === typedId)).toMatchObject({ kind: "turn", inputKind: "manual" });
    const world = await new PgWorldService(runner, { ...owner, operation: "tenant_read" }, seed.environment).getWorld();
    expect(world.smallWorld.timeline.find((entry) => entry.id === typedId)).toMatchObject({ genuine: false, source: "Typed in by hand" });
  });

  it("built like production, still writes no turn outside the Channel for a board's report", async () => {
    const before = Number((await pool.query("SELECT count(*) FROM app.character_turn WHERE environment_id = $1", [seed.environment])).rows[0].count);
    const versions = (await pool.query("SELECT id, version FROM app.mate WHERE environment_id = $1 ORDER BY id", [seed.environment])).rows;
    const api = await productionApi();
    const created = await post(api, token, report("bump-7"));
    await api.close();
    expect(created.statusCode).toBe(201);
    const observationId = created.json().observationId as string;
    // The report is queued for the Channel as on the plain board routes ...
    expect(await jobsFor(observationId)).toEqual([expect.objectContaining({ dedupe_key: `observation:${observationId}` })]);
    // ... and the selection's live source is unavailable, so acceptGenuineObservation writes no turn and changes no Mate.
    expect(await turnsFor(observationId)).toEqual([]);
    expect(Number((await pool.query("SELECT count(*) FROM app.character_turn WHERE environment_id = $1", [seed.environment])).rows[0].count))
      .toBe(before);
    expect((await pool.query("SELECT id, version FROM app.mate WHERE environment_id = $1 ORDER BY id", [seed.environment])).rows).toEqual(versions);
  });

  it("records a turn made from a board's Observation as genuine_physical, and the World view shows it as genuine", async () => {
    // A live source that has been promoted, so the board route's acceptGenuineObservation writes a turn for the report.
    const promoted: SelectedObservationSource = {
      observe: async () => ({
        status: "available",
        reason: "Promoted for this test.",
        selectedCapability: { installedDeviceId: body, capability: STATE, probe: "real-path-test" },
        fakeFallback: { enabled: false, label: "DETERMINISTIC FAKE INPUT", countsAsGenuinePhysicalObservation: false },
      }),
    };
    const api = createApi({ controllers, missionControl: missionControlWith(promoted) });
    const created = await post(api, token, report("bump-8", `${NAME}: bumper pressed by hand.`));
    await api.close();
    expect(created.statusCode).toBe(201);
    const observationId = created.json().observationId as string;

    expect(await turnsFor(observationId)).toEqual([{ id: observationId, input_kind: "genuine_physical", observation_id: observationId }]);
    const snapshot = await runner.run({ ...owner, operation: "tenant_read" }, (repositories) => repositories.world.loadWorkspace(seed.environment));
    expect(snapshot!.timeline.find((item) => item.id === observationId)).toMatchObject({ kind: "turn", inputKind: "genuine_physical" });
    // The seed has no observer account; the owner reads the same view the public viewer does.
    const world = await new PgWorldService(runner, { ...owner, operation: "tenant_read" }, seed.environment).getWorld();
    const entry = world.smallWorld.timeline.find((item) => item.id === observationId);
    // The turn's record names its source as the old Mission Control flow does, not by the device's alias.
    expect(entry).toMatchObject({ genuine: true, source: "Authenticated physical Provider", summary: `${NAME}: bumper pressed by hand.` });
  });

  it("carries nothing from the typed source anywhere on the real path", async () => {
    // Its own report, carried to a spoken line, so the test stands alone.
    const api = realApi();
    const created = await post(api, token, report("bump-9"));
    await api.close();
    const observationId = created.json().observationId as string;
    const [job] = await jobsFor(observationId);
    const model = {
      think: vi.fn(speaking(`${NAME} mate`)),
      speak: vi.fn(async () => ({ say: "That was me.", addressMateIds: [], showImage: false, picture: null, propose: null })),
      summarize: vi.fn(async () => "Quiet."),
    } as unknown as ChannelModel;
    const handlers = channelWorkHandlers({ runner, model });
    await handlers.observation!(claimed(job!, "observation", { observationId }), as);
    await handlers.perceive!(await perceiveJob(observationId), as);

    // Every Observation any Channel line in the World cites, and every Observation a Thought or a job is about.
    const cited = (await pool.query<{ id: string; provider_id: string; source_identity: string }>(`
      SELECT DISTINCT o.id, o.provider_id, o.source_identity
      FROM app.channel_message AS m JOIN app.observation AS o ON o.id = ANY(m.observation_ids)
      WHERE m.environment_id = $1`, [seed.environment])).rows;
    expect(cited.map((row) => row.id)).toContain(observationId);
    const perceived = (await pool.query<{ provider_id: string; source_identity: string }>(`
      SELECT o.provider_id, o.source_identity FROM app.mate_thought AS t JOIN app.observation AS o ON o.id = t.perception_id
      WHERE t.environment_id = $1`, [seed.environment])).rows;
    expect(perceived.length).toBeGreaterThan(0);
    const queued = (await pool.query<{ provider_id: string; source_identity: string }>(`
      SELECT o.provider_id, o.source_identity FROM app.pending_work AS w JOIN app.observation AS o ON o.id::text = w.payload->>'observationId'
      WHERE w.environment_id = $1`, [seed.environment])).rows;
    expect(queued.length).toBeGreaterThan(0);
    for (const row of [...cited, ...perceived, ...queued]) {
      expect(row.provider_id).not.toBe(FIXTURE_PROVIDER);
      expect(row.source_identity).not.toBe(FIXTURE_SOURCE);
    }
    // And no stored Observation comes from the typed source at all.
    expect((await pool.query("SELECT 1 FROM app.observation WHERE provider_id = $1 OR source_identity = $2",
      [FIXTURE_PROVIDER, FIXTURE_SOURCE])).rows).toHaveLength(0);
  });

  async function cleanup(): Promise<void> {
    const providers = (await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE display_alias LIKE $1", [`${NAME}%`])).rows.map((row) => row.id);
    const mates = (await pool.query<{ id: string }>("SELECT id FROM app.mate WHERE display_name LIKE $1", [`${NAME}%`])).rows.map((row) => row.id);
    const observations = (await pool.query<{ id: string }>("SELECT id FROM app.observation WHERE provider_id = ANY($1)", [providers])).rows.map((row) => row.id);
    const principals = (await pool.query<{ principal_id: string }>(
      "SELECT DISTINCT service_principal_id AS principal_id FROM app.controller WHERE provider_id = ANY($1)", [providers])).rows
      .map((row) => row.principal_id);
    const typedTurns = (await pool.query<{ id: string }>(
      "SELECT id FROM app.character_turn WHERE environment_id = $1 AND record->'observation'->>'summary' LIKE $2",
      [seed.environment, `${NAME}%`])).rows.map((row) => row.id);
    await pool.query("DELETE FROM app.character_turn WHERE id = ANY($1) OR id = ANY($2) OR observation_id = ANY($2)", [typedTurns, observations]);
    await pool.query("DELETE FROM app.mate_thought WHERE mate_id = ANY($1) OR perception_id = ANY($2)", [mates, observations]);
    await pool.query("DELETE FROM app.channel_message WHERE sender_mate_id = ANY($1) OR observation_ids && $2::uuid[]", [mates, observations]);
    // This file's jobs: those about its Observations (from any earlier run too), and any created since it started.
    await pool.query(`
      DELETE FROM app.pending_work WHERE environment_id = $1
        AND (created_at >= $2 OR payload->>'observationId' = ANY($3) OR dedupe_key = ANY($4))`,
    [seed.environment, startedAt, observations, observations.map((id) => `perceive:${id}`)]);
    await pool.query("DELETE FROM app.model_usage_record WHERE actor_id = ANY($1)", [mates]);
    await pool.query("DELETE FROM app.turn_input_record WHERE mate_id = ANY($1)", [mates]);
    await pool.query("DELETE FROM app.embodiment WHERE mate_id = ANY($1)", [mates]);
    await pool.query("DELETE FROM app.mate WHERE id = ANY($1)", [mates]);
    await pool.query("DELETE FROM app.observation WHERE id = ANY($1)", [observations]);
    await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", [providers]);
    await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", [providers]);
    await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", [providers]);
    await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", [providers]);
    await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", [principals]);
    await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", [principals]);
    await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", [providers]);
    await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", [providers]);
    await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", [providers]);
  }
});
