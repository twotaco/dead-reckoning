import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";

import { Client } from "pg";

import { loadDayReadOnly, PgEpisodeRepository, type DayRecords } from "./episode-repository.js";
import type { RepositoryTransactionClient } from "./repositories.js";
import { establishContext, type VerifiedPrincipalContext } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

// The seed Organization, its owner and its character agent; everything else here is this file's own.
const seed = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  owner: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  agent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});
const id = (n: number) => `e7a60000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ids = Object.freeze({
  world: id(1), otherWorld: id(2),
  device: id(10), see: id(11), hiddenSense: id(12), move: id(13), otherDevice: id(14),
  watcher: id(20), wanderer: id(21), otherMate: id(22),
  still: id(30), cover: id(31),
  seen: id(40), heard: id(41), hidden: id(42), hiddenYesterday: id(43), lastWeek: id(44), otherSeen: id(45),
  mateLine: id(50), memberLine: id(51), card: id(52), yesterdayLine: id(53), otherLine: id(54),
  saidThought: id(60), unsaidThought: id(61), hiddenThought: id(62), otherThought: id(63),
  moment: id(70), hiddenMoment: id(71),
  action: id(80),
  factBefore: id(90), factChanged: id(91), factHolding: id(92), factGone: id(93),
  episodeOld: id(100), episodeRecent: id(101),
  citedHidden: id(110), factHidden: id(111), olderHeard: id(112), olderHidden: id(113),
  earlierLineA: id(120), earlierLineB: id(121), earlierLineC: id(122), earlierThought: id(123), citingThought: id(124), factRests: id(125),
});

/** A Device Model seeded by migration 001. */
const DEVICE_MODEL = "5f3d9a4b-ae6c-4b18-9c54-9d3a7f6e5b05";

// 20 November 2026 in Tokyo is [2026-11-19T15:00Z, 2026-11-20T15:00Z).
const DAY = "2026-11-20";
const at = (hhmm: string, date = DAY) => `${date}T${hhmm}:00+09:00`;

const agent = (operation: string, environmentIds: readonly string[] = [ids.world]): VerifiedPrincipalContext => ({
  principalId: seed.agent, principalType: "background_agent", organizationId: seed.organization, environmentIds, operation,
});

describeDatabase("PostgreSQL: loading a World's day for its episode", () => {
  let pool: Pool;

  /** Loads the day as `context` in a read-only transaction, so any write would fail the load. */
  async function loadDay(context: VerifiedPrincipalContext, localDate = DAY): Promise<DayRecords | null> {
    const client = await pool.connect();
    try {
      await client.query("BEGIN READ ONLY");
      await establishContext(client, context);
      return await new PgEpisodeRepository(client as unknown as RepositoryTransactionClient, context).loadDay(ids.world, localDate);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  }

  const cleanup = async () => {
    const worlds = [ids.world, ids.otherWorld];
    for (const table of ["episode", "world_summary", "world_summary_version", "mate_thought", "action_record"]) {
      await pool.query(`DELETE FROM app.${table} WHERE environment_id = ANY($1::uuid[])`, [worlds]);
    }
    await pool.query("ALTER TABLE app.world_fact DISABLE TRIGGER world_fact_retire_only");
    await pool.query("UPDATE app.world_fact SET replaces = NULL WHERE environment_id = ANY($1::uuid[])", [worlds]);
    await pool.query("ALTER TABLE app.world_fact ENABLE TRIGGER world_fact_retire_only");
    for (const table of ["world_fact", "channel_message", "observation", "media_object", "member_profile", "embodiment", "mate",
      "provider_capability", "installed_device", "provider"]) {
      await pool.query(`DELETE FROM app.${table} WHERE environment_id = ANY($1::uuid[])`, [worlds]);
    }
  };

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 3 });
    await pool.query(`INSERT INTO app.environment (id, organization_id, name, description, director, time_zone)
      VALUES ($1, $2, 'Day test world', 'A cottage its devices keep an eye on.', '{"scenario": "Autumn at the lake."}', 'Asia/Tokyo'),
        ($3, $2, 'Day test other world', NULL, '{}', 'UTC')
      ON CONFLICT DO NOTHING`, [ids.world, seed.organization, ids.otherWorld]);
    for (const world of [ids.world, ids.otherWorld]) {
      await pool.query(`INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id)
        VALUES ($1, $2, $3) ON CONFLICT DO NOTHING`, [seed.organization, seed.agent, world]);
    }
    await cleanup();
    const q = (sql: string, values: unknown[] = []) => pool.query(sql, values);
    const org = seed.organization;

    // A device with a sense, a sense the owner hid, and an action; one Mate wears it, one has no Body.
    await q(`INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias) VALUES
      ($1, $2, $3, 'installed_device', 'Gate cam'), ($4, $2, $5, 'installed_device', 'Elsewhere cam')`,
    [ids.device, org, ids.world, ids.otherDevice, ids.otherWorld]);
    await q(`INSERT INTO app.installed_device (provider_id, organization_id, environment_id, device_model_id) VALUES
      ($1, $2, $3, $6), ($4, $2, $5, $6)`, [ids.device, org, ids.world, ids.otherDevice, ids.otherWorld, DEVICE_MODEL]);
    await q(`INSERT INTO app.provider_capability (id, organization_id, environment_id, provider_id, name, kind, status, hidden_by_owner) VALUES
      ($1, $4, $5, $6, 'gate.see', 'read', 'available', false),
      ($2, $4, $5, $6, 'gate.secret', 'read', 'available', true),
      ($3, $4, $5, $6, 'gate.turn', 'physical_action', 'available', false)`,
    [ids.see, ids.hiddenSense, ids.move, org, ids.world, ids.device]);
    const memories = [
      { id: "mem-today", title: "The deer", createdAt: at("09:10"), importance: 3,
        recollection: [{ text: "A deer stood by the gate.", label: "fact", citations: [] }, { text: "It looked lost.", label: "character_interpretation", citations: [] }],
        sources: [{ kind: "sensed", observationId: ids.seen }] },
      { id: "mem-bears", title: "The gate", createdAt: at("08:00", "2026-11-13"), importance: 5,
        recollection: [{ text: "The gate swings in the wind.", label: "fact", citations: [] }],
        sources: [{ kind: "concluded", from: { observationIds: [], messageIds: [ids.mateLine] } }] },
      { id: "mem-unrelated", title: "Rain", createdAt: at("08:00", "2026-11-12"), importance: 5,
        recollection: [{ text: "It rained.", label: "fact", citations: [] }], sources: [{ kind: "sensed", observationId: ids.lastWeek }] },
      { id: "mem-later", title: "Later", createdAt: at("09:00", "2026-11-22"), importance: 5,
        recollection: [{ text: "Not yet.", label: "fact", citations: [] }], sources: [{ kind: "sensed", observationId: ids.seen }] },
      { id: "mem-retired", title: "Gone", createdAt: at("09:00"), importance: 5, retired: { at: at("10:00"), reason: "merged" },
        recollection: [{ text: "Merged away.", label: "fact", citations: [] }], sources: [] },
    ];
    const beliefs = [
      { id: "belief-changed", summary: "The deer comes at dawn.", disposition: "suspects", reason: "r", citations: [], formedFrom: [],
        sources: [{ kind: "sensed", observationId: ids.hiddenYesterday }],
        formedAt: at("07:00", "2026-11-15"), changedAt: at("09:20"),
        earlier: [{ summary: "Something comes at night.", disposition: "wonders", until: at("09:20") }] },
      { id: "belief-old", summary: "The gate sticks.", disposition: "believes", reason: "r", citations: [], formedFrom: [], sources: [] },
      { id: "belief-retired", summary: "Gone.", disposition: "believes", reason: "r", citations: [], formedFrom: [], sources: [],
        retired: { at: at("09:00"), reason: "contradicted" } },
    ];
    await q(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity) VALUES
      ($1, $4, $5, 'Watcher', $6::jsonb, $7::jsonb),
      ($2, $4, $5, 'Wanderer', '{"identitySummary": "A restless one."}', '{}'),
      ($3, $4, $8, 'Elsewhere', '{}', '{}')`,
    [ids.watcher, ids.wanderer, ids.otherMate, org, ids.world,
      JSON.stringify({ identitySummary: "Keeps watch on the gate.", personalityTraits: ["patient"], voice: "Short and dry.",
        sampleLines: ["Still there."], speechVoice: "Matthew" }),
      JSON.stringify({ memories, beliefs, goals: [], relationships: [] }), ids.otherWorld]);
    await q("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
      [org, ids.world, ids.watcher, ids.device]);
    await q("INSERT INTO app.member_profile (organization_id, environment_id, user_id, display_name) VALUES ($1, $2, $3, 'Sam')",
      [org, ids.world, seed.owner]);

    // Media and Observations: one seen, one heard, one of the hidden sense, one hidden from the day before, one from last week.
    await q(`INSERT INTO app.media_object (id, organization_id, environment_id, object_key, media_kind, mime_type, status, captured_at) VALUES
      ($1, $3, $4, 'day-test/still.jpg', 'still', 'image/jpeg', 'available', $5),
      ($2, $3, $4, 'day-test/cover.jpg', 'still', 'image/jpeg', 'available', $6)`,
    [ids.still, ids.cover, org, ids.world, at("09:00"), at("09:00", "2026-11-19")]);
    const observation = (obsId: string, type: string, fact: unknown, receivedAt: string, mediaIds: string[] = [], world = ids.world, device = ids.device) =>
      q(`INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity, source_time_status,
          observation_type, fact, media_ids, idempotency_key, received_at)
        VALUES ($1, $2, $3, $4, 'installed_device', 'day-test', 'unavailable', $5, $6::jsonb, $7::jsonb, $8, $9)`,
      [obsId, org, world, device, type, JSON.stringify(fact), JSON.stringify(mediaIds), `day-test-${obsId}`, receivedAt]);
    await observation(ids.seen, "gate.see", { summary: "A deer by the gate." }, at("09:00"), [ids.still]);
    await observation(ids.heard, "gate.see", { heard: true, text: "a private word" }, at("09:30"));
    await observation(ids.hidden, "gate.secret", { summary: "hidden today" }, at("10:00"));
    await observation(ids.hiddenYesterday, "gate.secret", { summary: "hidden yesterday" }, at("22:00", "2026-11-19"));
    await observation(ids.lastWeek, "gate.see", { summary: "rain" }, at("08:00", "2026-11-12"));
    await observation(ids.otherSeen, "gate.see", { summary: "elsewhere" }, at("09:00"), [], ids.otherWorld, ids.otherDevice);

    // The Channel: the Mate's line with its picture, the member's ask, a card, a line from the day before, and another World's.
    const line = (lineId: string, kind: string, createdAt: string, extra: {
      mate?: string; user?: string; label: string; body: string; media?: string[]; observations?: string[]; request?: unknown; world?: string;
    }) => q(`INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_user_id,
        sender_label, body, media_ids, observation_ids, request, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9::uuid[], $10::uuid[], $11::jsonb, $12)`,
    [lineId, org, extra.world ?? ids.world, kind, extra.mate ?? null, extra.user ?? null, extra.label, extra.body,
      extra.media ?? [], extra.observations ?? [], extra.request === undefined ? null : JSON.stringify(extra.request), createdAt]);
    await line(ids.yesterdayLine, "director", at("23:00", "2026-11-19"), { label: "Director", body: "Late note." });
    await line(ids.mateLine, "mate", at("09:05"), {
      mate: ids.watcher, label: "Watcher", body: "A deer, right by the gate.", media: [ids.still], observations: [ids.seen],
      request: { picture: "A deer by the gate, looking at the camera." },
    });
    await line(ids.memberLine, "member", at("09:06"), { user: seed.owner, label: "Sam", body: "Can you turn to follow it?" });
    await line(ids.card, "card", at("09:08"), { label: "Gate cam", body: "Turned left.", observations: [ids.seen] });
    await line(ids.otherLine, "director", at("09:00"), { label: "Director", body: "Elsewhere.", world: ids.otherWorld });

    // Thoughts: said, unsaid, one about the hidden Observation of the day before, and another World's.
    const thought = (thoughtId: string, world: string, mate: string, perception: string, kind: string, moment: string, text: string,
      spoke: string | null, createdAt: string) => q(`
      INSERT INTO app.mate_thought (id, organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
        importance, reason, thought, spoke, channel_message_id, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, $7, 0.5, 0.5, 4, 'r', $8, $9, $10, $11)`,
    [thoughtId, org, world, mate, perception, kind, moment, text, spoke !== null, spoke, createdAt]);
    await thought(ids.saidThought, ids.world, ids.watcher, ids.seen, "sensed", ids.moment, "A deer. Right at the gate.", ids.mateLine, at("09:04"));
    await thought(ids.unsaidThought, ids.world, ids.wanderer, ids.mateLine, "told", ids.moment, "I would have chased it.", null, at("09:05"));
    await thought(ids.hiddenThought, ids.world, ids.watcher, ids.hiddenYesterday, "sensed", ids.hiddenMoment, "About the hidden thing.", null, at("00:30"));
    await thought(ids.otherThought, ids.otherWorld, ids.otherMate, ids.otherSeen, "sensed", id(72), "Not this World's.", null, at("09:00"));

    // The action the Mate's line proposed, asked for by the member, and what came of it.
    await q(`INSERT INTO app.action_record (id, organization_id, environment_id, mate_id, provider_id, capability_id, purpose, parameters,
        stopping_condition, intended_result, approval_status, command_status, outcome, outcome_reason, channel_message_id, asked_in_message_id,
        result_observation_id, created_at)
      VALUES ($1, $2, $3, $4, $5, $6, 'Turn to follow the deer', '{}', '{}', '{}', 'approved', 'sent', 'successful', 'It turned left.',
        $7, $8, $9, $10)`,
    [ids.action, org, ids.world, ids.watcher, ids.device, ids.move, ids.mateLine, ids.memberLine, ids.seen, at("09:07")]);

    // Facts: one changed during the day, one holding all along, one retired before the day ended.
    const fact = (factId: string, statement: string, establishedAt: string, replaces: string | null = null) => q(`
      INSERT INTO app.world_fact (id, organization_id, environment_id, statement, sources, established_at, replaces)
      VALUES ($1, $2, $3, $4, '["seed"]', $5, $6)`, [factId, org, ids.world, statement, establishedAt, replaces]);
    await fact(ids.factBefore, "The gate is shut.", at("08:00", "2026-11-18"));
    await fact(ids.factHolding, "The cottage faces the lake.", at("08:00", "2026-11-01"));
    await fact(ids.factGone, "A bucket is by the door.", at("08:00", "2026-11-10"));
    await q("UPDATE app.world_fact SET retired_at = $2, retired_reason = 'changed' WHERE id = $1", [ids.factBefore, at("09:15")]);
    await q("UPDATE app.world_fact SET retired_at = $2, retired_reason = 'gone' WHERE id = $1", [ids.factGone, at("12:00", "2026-11-19")]);
    await fact(ids.factChanged, "The gate is open.", at("09:15"), ids.factBefore);

    // The summary: a version from before the day, one from during it, and the summary as it stands now.
    for (const [summary, through, savedAt] of [["Before the day.", 1, at("20:00", "2026-11-19")], ["During the day.", 2, at("12:00")],
      ["Now.", 3, null]] as const) {
      await q(`INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, $3, $4)
        ON CONFLICT (organization_id, environment_id) DO UPDATE SET summary = EXCLUDED.summary, through_sequence = EXCLUDED.through_sequence`,
      [org, ids.world, summary, through]);
      if (savedAt !== null) {
        await q("UPDATE app.world_summary_version SET saved_at = $3 WHERE environment_id = $1 AND summary = $2", [ids.world, summary, savedAt]);
      }
    }

    // Earlier episodes: one with a plan of the old shape (no cover), and the latest, whose plan shows a still by its stored id.
    await q(`INSERT INTO app.episode (id, organization_id, environment_id, local_date, status, day_number, title, summary, plan, video_key) VALUES
      ($1, $3, $4, '2026-11-18', 'approved', 1, 'The Gate', 'It was shut.', '{"shots": [{"materialId": "still01"}]}', 'day-test/1.mp4'),
      ($2, $3, $4, '2026-11-19', 'draft', 2, 'The Deer', 'A deer came.', $5::jsonb, 'day-test/2.mp4')`,
    [ids.episodeOld, ids.episodeRecent, org, ids.world, JSON.stringify({
      shots: [{ part: "title", captureId: null }, { part: "hook", captureId: ids.seen }, { part: "moment", captureId: ids.cover }],
      openQuestions: [{ text: "Will the deer come back?", cites: ["t1"] }, "Who opened the gate?"],
      story: { throughline: "The deer came back.", noThroughline: false, moments: [], centre: [], changed: [], open: [], tone: "story" },
    })]);
  });

  afterAll(async () => {
    await cleanup();
    await pool.query("DELETE FROM app.service_principal_environment WHERE environment_id = ANY($1::uuid[])", [[ids.world, ids.otherWorld]]);
    await pool.query("DELETE FROM app.environment WHERE id = ANY($1::uuid[])", [[ids.world, ids.otherWorld]]);
    await pool.end();
  });

  it("reads the World, its Crew with profiles and Bodies, and its members' names", async () => {
    const day = await loadDay(agent("episode_write"));
    expect(day?.environment).toEqual({
      id: ids.world, organizationId: seed.organization, name: "Day test world",
      description: "A cottage its devices keep an eye on.", scenario: "Autumn at the lake.", timeZone: "Asia/Tokyo",
    });
    expect(day?.day).toEqual({ localDate: DAY, from: "2026-11-19T15:00:00.000Z", to: "2026-11-20T15:00:00.000Z" });
    expect(day?.crew.map((mate) => mate.name)).toEqual(["Wanderer", "Watcher"]);
    const watcher = day!.crew.find((mate) => mate.id === ids.watcher)!;
    expect(watcher.profile).toMatchObject({ identitySummary: "Keeps watch on the gate.", speechVoice: "Matthew", sampleLines: ["Still there."] });
    expect(watcher.body).toEqual({ alias: "Gate cam", capabilities: [
      { name: "gate.see", kind: "read", summary: "gate.see" },
      { name: "gate.turn", kind: "physical_action", summary: "gate.turn" },
    ] });
    expect(day!.crew.find((mate) => mate.id === ids.wanderer)?.body).toBeNull();
    expect(day?.members).toEqual([{ userId: seed.owner, name: "Sam" }]);
  });

  it("reads the day's lines, Thoughts said and unsaid, and the action linked to its lines and result", async () => {
    const day = (await loadDay(agent("episode_write")))!;
    expect(day.lines.map((line) => [line.id, line.senderKind])).toEqual([
      [ids.mateLine, "mate"], [ids.memberLine, "member"], [ids.card, "card"],
    ]);
    expect(day.lines[0]).toMatchObject({
      mateId: ids.watcher, memberId: null, label: "Watcher", mediaIds: [ids.still], observationIds: [ids.seen],
      picture: "A deer by the gate, looking at the camera.", at: "2026-11-20T00:05:00.000Z",
    });
    expect(day.lines[1]).toMatchObject({ mateId: null, memberId: seed.owner, label: "Sam", picture: null });
    expect(day.thoughts.map((thought) => [thought.id, thought.spoke, thought.lineId])).toEqual([
      [ids.hiddenThought, false, null], [ids.saidThought, true, ids.mateLine], [ids.unsaidThought, false, null],
    ]);
    expect(day.thoughts.find((thought) => thought.id === ids.unsaidThought)).toMatchObject({
      mateId: ids.wanderer, perceptionId: ids.mateLine, perceptionKind: "told", momentId: ids.moment, text: "I would have chased it.", importance: 4,
    });
    expect(day.actions).toEqual([{
      id: ids.action, at: "2026-11-20T00:07:00.000Z", mateId: ids.watcher, requestedBy: "mate", providerAlias: "Gate cam", capability: "gate.turn",
      purpose: "Turn to follow the deer", lineId: ids.mateLine, askedInLineId: ids.memberLine, approvalStatus: "approved", commandStatus: "sent",
      outcome: "successful", outcomeReason: "It turned left.", blockedReason: null, resultObservationId: ids.seen,
    }]);
  });

  it("keeps a heard reading and a hidden capability out, listing them only among the excluded ids", async () => {
    const day = (await loadDay(agent("episode_write")))!;
    expect(day.observations.map((observation) => observation.id)).toEqual([ids.seen]);
    expect(day.observations[0]!.media.map((media) => media.id)).toEqual([ids.still]);
    // The day's own, and the hidden one of the day before that a Thought and a Belief refer to; never last week's or another World's.
    expect([...day.excludedObservationIds].sort()).toEqual([ids.heard, ids.hidden, ids.hiddenYesterday].sort());
    const text = JSON.stringify(day);
    expect(text).not.toContain("a private word");
    expect(text).not.toContain("hidden today");
  });

  it("reads the facts that held or changed, the Memories of the day and those bearing on it, and Beliefs with their history", async () => {
    const day = (await loadDay(agent("episode_write")))!;
    expect(day.facts.map((fact) => [fact.statement, fact.changedToday, fact.before])).toEqual([
      ["The cottage faces the lake.", false, null],
      ["The gate is open.", true, "The gate is shut."],
    ]);
    expect(day.memories.map((memory) => [memory.id, memory.keptToday])).toEqual([["mem-bears", false], ["mem-today", true]]);
    expect(day.memories.find((memory) => memory.id === "mem-today")).toMatchObject({
      mateId: ids.watcher, title: "The deer", account: "A deer stood by the gate.", take: "It looked lost.", observationIds: [ids.seen],
    });
    expect(day.beliefs.map((belief) => [belief.id, belief.changedToday])).toEqual([["belief-changed", true], ["belief-old", false]]);
    expect(day.beliefs[0]).toMatchObject({
      formedAt: "2026-11-14T22:00:00.000Z", changedAt: "2026-11-20T00:20:00.000Z",
      earlier: [{ summary: "Something comes at night.", disposition: "wonders", until: "2026-11-20T00:20:00.000Z" }],
    });
    // A Belief stored before its history began has no times.
    expect(day.beliefs[1]).toMatchObject({ formedAt: null, changedAt: null, earlier: [] });
  });

  it("gives the summary as it stood at local midnight, or as it stands now for a day before its history", async () => {
    expect((await loadDay(agent("episode_write")))!.summaryAtStart).toBe("Before the day.");
    expect((await loadDay(agent("episode_write"), "2026-11-10"))!.summaryAtStart).toBe("Now.");
  });

  it("gives earlier episodes with their Open_Questions and covers", async () => {
    const day = (await loadDay(agent("episode_write")))!;
    expect(day.previousEpisodes).toEqual([
      { localDate: "2026-11-18", dayNumber: 1, title: "The Gate", summary: "It was shut.", openQuestions: [], cover: null },
      {
        localDate: "2026-11-19", dayNumber: 2, title: "The Deer", summary: "A deer came.",
        openQuestions: ["Will the deer come back?", "Who opened the gate?"],
        cover: { id: ids.cover, kind: "still", mimeType: "image/jpeg", objectKey: "day-test/cover.jpg", capturedAt: "2026-11-19T00:00:00.000Z" },
      },
    ]);
  });

  it("lists an episode with its throughline and Open_Questions for reviewers, and none for a plan made before them", async () => {
    const owner: VerifiedPrincipalContext = {
      principalId: seed.owner, principalType: "interactive_user", organizationId: seed.organization,
      environmentIds: [ids.world], operation: "tenant_read", organizationRole: "administrator",
    };
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      await establishContext(client, owner);
      const listed = await new PgEpisodeRepository(client as unknown as RepositoryTransactionClient, owner).list(ids.world);
      expect(listed.map((episode) => [episode.dayNumber, episode.story])).toEqual([
        [2, { throughline: "The deer came back.", noThroughline: false, openQuestions: ["Will the deer come back?", "Who opened the gate?"] }],
        [1, null],
      ]);
    } finally {
      await client.query("ROLLBACK");
      client.release();
    }
  });

  it("reads no Thoughts for a principal other than the character agent, and nothing of another World", async () => {
    // A member under an operation that Character continuity views' policy (migration 090, tenant_read and tenant_admin) does
    // not cover: this story gives a member no Thought.
    const owner: VerifiedPrincipalContext = {
      principalId: seed.owner, principalType: "interactive_user", organizationId: seed.organization,
      environmentIds: [ids.world], operation: "channel_speak", organizationRole: "administrator",
    };
    const asOwner = (await loadDay(owner))!;
    expect(asOwner.thoughts).toEqual([]);
    expect(asOwner.lines).toHaveLength(3);
    const day = (await loadDay(agent("episode_write")))!;
    const text = JSON.stringify(day);
    for (const foreign of [ids.otherSeen, ids.otherLine, ids.otherThought, ids.otherMate, "Elsewhere", "Not this World's."]) {
      expect(text).not.toContain(foreign);
    }
    // Outside the session's Worlds, nothing is read.
    expect(await loadDay(agent("episode_write", [ids.otherWorld]))).toBeNull();
  });

  it("finds what a Thought's citations, a fact's sources and earlier lines rest on, and lists what was heard or hidden", async () => {
    const q = (sql: string, values: unknown[] = []) => pool.query(sql, values);
    const org = seed.organization;
    const observation = (obsId: string, type: string, fact: unknown, receivedAt: string) => q(`
      INSERT INTO app.observation (id, organization_id, environment_id, provider_id, provider_kind, source_identity, source_time_status,
        observation_type, fact, idempotency_key, received_at)
      VALUES ($1, $2, $3, $4, 'installed_device', 'day-test', 'unavailable', $5, $6::jsonb, $7, $8)`,
    [obsId, org, ids.world, ids.device, type, JSON.stringify(fact), `day-test-${obsId}`, receivedAt]);
    await observation(ids.citedHidden, "gate.secret", { summary: "cited only" }, at("08:00", "2026-11-18"));
    await observation(ids.factHidden, "gate.secret", { summary: "a fact's source" }, at("08:00", "2026-11-17"));
    await observation(ids.olderHeard, "gate.see", { heard: true }, at("08:00", "2026-11-18"));
    await observation(ids.olderHidden, "gate.secret", { summary: "older" }, at("08:01", "2026-11-18"));
    const earlierLine = (lineId: string, observations: string[], createdAt: string) => q(`
      INSERT INTO app.channel_message (id, organization_id, environment_id, sender_kind, sender_mate_id, sender_label, body, observation_ids, created_at)
      VALUES ($1, $2, $3, 'mate', $4, 'Watcher', 'Earlier.', $5::uuid[], $6)`, [lineId, org, ids.world, ids.watcher, observations, createdAt]);
    await earlierLine(ids.earlierLineA, [ids.olderHidden], at("09:00", "2026-11-18"));
    await earlierLine(ids.earlierLineB, [], at("09:01", "2026-11-18"));
    await earlierLine(ids.earlierLineC, [], at("09:02", "2026-11-18"));
    const insertThought = (thoughtId: string, mate: string, perception: string, cites: string[], spoke: string | null, createdAt: string) => q(`
      INSERT INTO app.mate_thought (id, organization_id, environment_id, mate_id, perception_id, perception_kind, moment_id, urge, scaled_urge,
        importance, reason, thought, cited_ids, spoke, channel_message_id, created_at)
      VALUES ($1, $2, $3, $4, $5, 'sensed', $1, 0.5, 0.5, 3, 'r', 'Citing.', $6::text[], $7, $8, $9)`,
    [thoughtId, org, ids.world, mate, perception, cites, spoke !== null, spoke, createdAt]);
    // Yesterday's line B came from a Thought about something heard, though the line itself cites nothing.
    await insertThought(ids.earlierThought, ids.watcher, ids.olderHeard, [], ids.earlierLineB, at("09:00", "2026-11-18"));
    await insertThought(ids.citingThought, ids.wanderer, ids.seen,
      [ids.citedHidden, ids.earlierLineA, ids.earlierLineB, ids.earlierLineC, "mem-unrelated", "mem-today"], null, at("11:00"));
    await q(`INSERT INTO app.world_fact (id, organization_id, environment_id, statement, sources, established_at)
      VALUES ($1, $2, $3, 'The secret is kept.', $4::jsonb, $5)`,
    [ids.factRests, org, ids.world, JSON.stringify([{ kind: "sensed", observationId: ids.factHidden }]), at("11:00")]);

    const day = (await loadDay(agent("episode_write")))!;
    expect(day.thoughts.find((item) => item.id === ids.citingThought)?.cites)
      .toEqual([ids.citedHidden, ids.earlierLineA, ids.earlierLineB, ids.earlierLineC, "mem-unrelated", "mem-today"]);
    expect(day.facts.find((fact) => fact.id === ids.factRests)).toMatchObject({ observationIds: [ids.factHidden], lineIds: [] });
    expect([...day.excludedObservationIds].sort()).toEqual([
      ids.heard, ids.hidden, ids.hiddenYesterday, ids.citedHidden, ids.factHidden, ids.olderHeard, ids.olderHidden,
    ].sort());
    expect([...day.excludedLineIds].sort()).toEqual([ids.earlierLineA, ids.earlierLineB].sort());
    // A Memory the day only cites comes with what its sources cite, so its Thought can be judged.
    expect(day.citedMemories).toEqual([{ id: "mem-unrelated", observationIds: [ids.lastWeek], lineIds: [] }]);
    // Earlier lines are read only to judge them: they are not among the day's lines.
    expect(day.lines.map((line) => line.id)).not.toContain(ids.earlierLineC);
  });

  it("reads the same day with an administrator's connection in a read-only transaction, and writes nothing", async () => {
    const asAgent = await loadDay(agent("episode_write"));
    const client = new Client({ connectionString: databaseUrl });
    await client.connect();
    try {
      const asAdministrator = await loadDayReadOnly(client, seed.organization, ids.world, DAY);
      expect(asAdministrator).toEqual(asAgent);
      // The session stays read-only afterwards: no write can follow on this connection.
      await expect(client.query("INSERT INTO app.world_summary (organization_id, environment_id, summary, through_sequence) VALUES ($1, $2, 'x', 1)",
        [seed.organization, ids.otherWorld])).rejects.toThrow(/read-only transaction/u);
      // With no date, the World's today so far.
      expect((await loadDayReadOnly(client, seed.organization, ids.world))?.day.localDate)
        .toBe((await pool.query<{ day: string }>("SELECT (now() AT TIME ZONE 'Asia/Tokyo')::date::text AS day")).rows[0]!.day);
      // A role that does not bypass row security would read nothing, so it is refused.
      await client.query("SET ROLE dead_reckoning_runtime");
      await expect(loadDayReadOnly(client, seed.organization, ids.world, DAY)).rejects.toThrow(/does not bypass row security/u);
    } finally {
      await client.end();
    }
  });
});
