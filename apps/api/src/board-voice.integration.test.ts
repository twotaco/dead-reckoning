/**
 * A board's voice and sense of motion (tasks 2.7 and 3.3), against PostgreSQL: a Mate's line said aloud, the speech
 * route, the owner's settings, and what a board hears reaching its Mate. Runs only when POSTGRES_TEST_DATABASE_URL points
 * at an isolated PostgreSQL with every migration applied. The speech service, the storage and the sign-in are stand-ins:
 * no real Polly or Vertex call is made.
 */
import { createHash, randomBytes } from "node:crypto";

import type { ChannelModel, SpeechService } from "@dead-reckoning/application";
import { speechObjectKey } from "@dead-reckoning/application";
import { PgTenantTransactionRunner, type ClaimedWork, type VerifiedPrincipalContext } from "@dead-reckoning/postgres";
import { Pool } from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { PgWorldService } from "./animates-world.js";
import { createApi } from "./app.js";
import { channelWorkHandlers, crewMember } from "./channel-work.js";
import { ControllerService, type BoardVoice } from "./controllers.js";
import { LocalMissionControlService } from "./mission-control.js";
import { PgWorldDirectory, UserWorldsService, type SessionVerifier } from "./user-worlds.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "7b100000-0000-4000-8000-000000000001",
  world: "7b100000-0000-4000-8000-000000000002",
  otherWorld: "7b100000-0000-4000-8000-000000000003",
  admin: "7b100000-0000-4000-8000-000000000011",
  operator: "7b100000-0000-4000-8000-000000000012",
  agent: "7b100000-0000-4000-8000-000000000013",
  hearer: "7b100000-0000-4000-8000-000000000021",
  plain: "7b100000-0000-4000-8000-000000000022",
  loose: "7b100000-0000-4000-8000-000000000023",
});
const SPEAK = "respeaker.speaker.speak";
const HEARD = "respeaker.microphone.transcript";
const LIGHTS = "respeaker.leds.show";
const subjects: Record<string, string> = { "token-admin": "voice-api-admin", "token-operator": "voice-api-operator" };
const verifier: SessionVerifier = {
  verify: async (token) => {
    const subject = subjects[token];
    if (subject === undefined) throw new Error("bad token");
    return { subject };
  },
};
const asMember = (who: string) => ({ authorization: `Bearer token-${who}` });
const asBoard = (token: string) => ({ authorization: `Bearer ${token}` });
const sha = (value: string) => createHash("sha256").update(value).digest();
const owner = (operation = "tenant_admin"): VerifiedPrincipalContext => ({
  principalId: ids.admin, principalType: "interactive_user", organizationRole: "administrator",
  organizationId: ids.organization, environmentIds: [ids.world], operation,
});
const as = (operation: string): VerifiedPrincipalContext => ({
  principalId: ids.agent, principalType: "background_agent", organizationId: ids.organization, environmentIds: [ids.world], operation,
});
const job = (kind: ClaimedWork["kind"], payload: Record<string, unknown>): ClaimedWork => ({
  id: "job", organizationId: ids.organization, environmentId: ids.world, kind, payload, attempts: 1, agentPrincipalId: ids.agent,
});

/** A recording of 16-bit PCM, `seconds` long. */
const pcm = (seconds: number) => new Uint8Array(Math.round(seconds * 32_000)).fill(1);

/** The speech service stand-in: records what it was asked, and answers what the test says. */
function standInSpeech() {
  const calls = { synthesize: [] as { text: string; voice: string }[], transcribe: 0, names: [] as (readonly string[] | undefined)[] };
  let audio: Uint8Array | null = pcm(1);
  let words: string | null = "Is anyone home?";
  let gate: Promise<void> | null = null;
  const speech: SpeechService = {
    voices: () => ["Matthew", "Amy"],
    synthesize: async (text, voice) => {
      calls.synthesize.push({ text, voice });
      return audio;
    },
    transcribe: async (_audio, hint) => {
      calls.transcribe += 1;
      calls.names.push(hint?.names);
      if (gate !== null) await gate;
      return words;
    },
  };
  return {
    speech, calls,
    makes: (next: Uint8Array | null) => { audio = next; },
    hears: (next: string | null) => { words = next; },
    /** Holds the next transcription until `let go` is called. */
    /** Holds every transcription until the returned function is called. */
    hold: () => {
      let open: () => void = () => undefined;
      gate = new Promise<void>((resolve) => { open = resolve; });
      return () => { gate = null; open(); };
    },
  };
}

function standInStore() {
  const objects = new Map<string, Uint8Array>();
  const log = { put: [] as string[], deleted: [] as string[] };
  return {
    objects, log,
    store: {
      put: async (key: string, bytes: Uint8Array) => { log.put.push(key); objects.set(key, bytes); },
      read: async (key: string) => objects.get(key) ?? null,
      delete: async (key: string) => { log.deleted.push(key); objects.delete(key); },
    },
  };
}

describeDatabase("A board's voice and sense of motion: the API and the worker against PostgreSQL", () => {
  let pool: Pool;
  let runner: PgTenantTransactionRunner;
  let controllers: ControllerService;
  let api: ReturnType<typeof createApi>;
  const devices = { robot: "", plainRobot: "", foreign: "", loose: "" };
  const boards = { robot: "", plainRobot: "", loose: "" };
  const voice = standInSpeech();
  const storage = standInStore();
  const logs: string[] = [];
  let model: ChannelModel;
  let say = "Hello, cottage. I can hear the rain.";
  /**
   * A Mate knows its Body replaced Requirement 2.1 and 2.2: only words a Mate chooses to say aloud are spoken. The
   * stand-in Mate says `say` aloud unless a test makes it say it only in the Channel.
   */
  let aloud = true;

  const handlers = () => channelWorkHandlers({
    runner, model, speech: voice.speech, speechAudio: storage.store, log: (message) => logs.push(message),
  });
  const pending = async (kind: string) => (await pool.query(
    "SELECT payload, dedupe_key, run_after FROM app.pending_work WHERE environment_id = $1 AND kind = $2 AND status = 'pending' ORDER BY created_at",
    [ids.world, kind])).rows as { payload: Record<string, unknown>; dedupe_key: string; run_after: Date }[];
  const clearWork = () => pool.query("DELETE FROM app.pending_work WHERE environment_id = $1", [ids.world]);
  const actions = async () => (await pool.query(
    "SELECT id, command, approval_status, command_status, outcome, outcome_reason, finished_at FROM app.action_record WHERE provider_id = $1 ORDER BY created_at",
    [devices.robot])).rows;
  const clearActions = () => pool.query("DELETE FROM app.action_record WHERE provider_id = ANY($1)", [[devices.robot, devices.plainRobot]]);
  const setUse = (provider: string, name: string, use: "in_use" | "not_using") =>
    runner.run(owner("action_approval"), (repositories) => repositories.worldSetup.setCapabilityUse(ids.world, provider, name, use));
  const setVoice = (settings: Record<string, unknown>) =>
    runner.run(owner("action_approval"), (repositories) => repositories.voice.setSettings(ids.world, devices.robot, settings));
  /** A Mate's turn, through the worker, that says `say`. */
  const mateSays = async (mateId: string) => {
    await handlers().mate_turn!(job("mate_turn", { mateId, wake: "director", chain: 0 }), as);
    return (await pool.query("SELECT id FROM app.channel_message WHERE environment_id = $1 AND sender_mate_id = $2 ORDER BY created_at DESC LIMIT 1",
      [ids.world, mateId])).rows[0]?.id as string;
  };
  const speakLine = (messageId: string) => handlers().speak!(job("speak", { messageId }), as);

  async function pairBoard(providerId: string): Promise<string> {
    const code = randomBytes(18).toString("base64url");
    await runner.run(owner(), (repositories) => repositories.worldSetup.createPairing(ids.world, providerId, sha(code), new Date(Date.now() + 60_000)));
    return (await controllers.pair({ code, board: "Raspberry Pi Zero W Rev 1.1" })).token;
  }

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 4 });
    runner = new PgTenantTransactionRunner(pool);
    await cleanup(pool);
    await pool.query("INSERT INTO app.organization (id, name) VALUES ($1, 'Voice API Org')", [ids.organization]);
    for (const [id, name] of [[ids.world, "Voice API World"], [ids.otherWorld, "Voice API other World"]] as const) {
      await pool.query("INSERT INTO app.environment (id, organization_id, name) VALUES ($1, $2, $3)", [id, ids.organization, name]);
    }
    for (const [key, id, role] of [["admin", ids.admin, "administrator"], ["operator", ids.operator, "operator"]] as const) {
      await pool.query("INSERT INTO app.app_user (id, auth_subject) VALUES ($1, $2)", [id, `voice-api-${key}`]);
      await pool.query("INSERT INTO app.membership (organization_id, user_id, role) VALUES ($1, $2, $3)", [ids.organization, id, role]);
    }
    await pool.query(`INSERT INTO app.service_principal (id, organization_id, kind, token_subject)
                      VALUES ($1, $2, 'background_agent', 'voice-api-background-agent')`, [ids.agent, ids.organization]);
    await pool.query("INSERT INTO app.service_principal_environment (organization_id, service_principal_id, environment_id) VALUES ($1, $2, $3)",
      [ids.organization, ids.agent, ids.world]);
    const parts = ["raspberry-pi-zero-w", "respeaker-2mics-hat-v2", "adxl345"];
    devices.robot = await runner.run(owner(), (repositories) =>
      repositories.worldSetup.addDevice(ids.world, { alias: "Voice API robot", model: "irobot-roomba-960", parts }));
    devices.plainRobot = await runner.run(owner(), (repositories) =>
      repositories.worldSetup.addDevice(ids.world, { alias: "Voice API plain robot", model: "irobot-roomba-960", parts: ["raspberry-pi-zero-w"] }));
    devices.foreign = await runner.run({ ...owner(), environmentIds: [ids.otherWorld] }, (repositories) =>
      repositories.worldSetup.addDevice(ids.otherWorld, { alias: "Voice API foreign robot", model: "irobot-roomba-960", parts }));
    for (const [id, name, device] of [[ids.hearer, "Hearer", devices.robot], [ids.plain, "Plain", devices.plainRobot], [ids.loose, "Loose", null]] as const) {
      await pool.query(`INSERT INTO app.mate (id, organization_id, environment_id, display_name, profile, continuity)
                        VALUES ($1, $2, $3, $4, '{}'::jsonb, '{}'::jsonb)`, [id, ids.organization, ids.world, name]);
      if (device !== null) {
        await pool.query("INSERT INTO app.embodiment (organization_id, environment_id, mate_id, provider_id) VALUES ($1, $2, $3, $4)",
          [ids.organization, ids.world, id, device]);
      }
    }
    await pool.query("UPDATE app.provider_capability SET status = 'available' WHERE provider_id = $1 AND name IN ($2, $3)", [devices.robot, SPEAK, LIGHTS]);
    const boardVoice: BoardVoice = { audio: storage.store, speech: voice.speech, log: (message) => logs.push(message) };
    controllers = new ControllerService(pool, runner, undefined, boardVoice);
    boards.robot = await pairBoard(devices.robot);
    boards.plainRobot = await pairBoard(devices.plainRobot);
    // The same parts on a device no Mate is: a Shared Tool, which must hear nothing.
    devices.loose = await runner.run(owner(), (repositories) =>
      repositories.worldSetup.addDevice(ids.world, { alias: "Voice API loose robot", model: "irobot-roomba-960", parts }));
    boards.loose = await pairBoard(devices.loose);
    model = {
      think: vi.fn(),
      speak: vi.fn(async () => (aloud ? { say: null, sayAloud: say, addressMateIds: [], showImage: false, picture: null, propose: null }
        : { say, addressMateIds: [], showImage: false, picture: null, propose: null })),
      summarize: vi.fn(async () => "Quiet."),
    } as unknown as ChannelModel;
    const users = new UserWorldsService(verifier, new PgWorldDirectory(pool), runner);
    api = createApi({
      missionControl: new LocalMissionControlService(), users, controllers,
      publicConfig: { supabaseUrl: "https://example.supabase.co", supabasePublishableKey: "sb_publishable_test" },
      publicOrigin: "https://animates.test",
    });
  });

  afterAll(async () => {
    await api?.close();
    await cleanup(pool);
    await pool.end();
  });

  beforeEach(async () => {
    await clearWork();
    await clearActions();
    voice.calls.synthesize.length = 0;
    voice.calls.transcribe = 0;
    voice.makes(pcm(1));
    voice.hears("Is anyone home?");
    storage.log.put.length = 0;
    storage.log.deleted.length = 0;
    logs.length = 0;
    say = "Hello, cottage. I can hear the rain.";
    await setVoice({});
  });

  describe("saying a Mate's line aloud (task 2.7)", () => {
    it("says a Mate's line aloud within its turn, once, and nothing for a Mate with no speaker, a member, the Director or a card", async () => {
      const notes = async () => (await pool.query(
        "SELECT count(*)::int AS n FROM app.channel_message WHERE environment_id = $1 AND request ? 'refused'", [ids.world])).rows[0].n as number;
      const notesBefore = await notes();
      const line = await mateSays(ids.hearer);
      // Queued before the turn's handler returned: no speak job waits for it, only the sweep that deletes its audio.
      const [spoken] = await actions();
      expect(spoken).toMatchObject({ approval_status: "approved", command: { action: "speak" } });
      expect(await pending("speak")).toEqual([expect.objectContaining({ payload: { sweep: spoken.id, round: 0 } })]);
      expect(voice.calls.synthesize).toHaveLength(1);
      // A late or retried speak job for the same line makes no audio, queues nothing and tells the Mate nothing.
      await speakLine(line);
      expect(voice.calls.synthesize).toHaveLength(1);
      expect(storage.log.put).toHaveLength(1);
      expect(await actions()).toHaveLength(1);
      expect(await notes()).toBe(notesBefore);
      expect(logs.join("\n")).not.toContain("rain");
      await clearWork();
      await clearActions();
      voice.calls.synthesize.length = 0;
      // A Mate knows its Body: a line said only in the Channel is never spoken, even if a job were queued for it.
      aloud = false;
      const channelOnly = await mateSays(ids.hearer);
      aloud = true;
      expect(await pending("speak")).toEqual([]);
      await speakLine(channelOnly);
      expect(voice.calls.synthesize).toEqual([]);
      await mateSays(ids.plain);
      await mateSays(ids.loose);
      await runner.run(as("character_write"), async (repositories) => {
        await repositories.channel.post({ environmentId: ids.world, senderKind: "card", senderLabel: "Voice API robot", body: "It docked." });
        await repositories.channel.post({ environmentId: ids.world, senderKind: "director", senderLabel: "Director", body: "Quiet now." });
      });
      expect(await pending("speak")).toEqual([]);
      // Even if one were queued for them, the handler says nothing for a line that is not a Mate's own on its own speaker.
      const card = (await pool.query("SELECT id FROM app.channel_message WHERE environment_id = $1 AND sender_kind = 'card' LIMIT 1", [ids.world])).rows[0].id;
      const plainLine = (await pool.query("SELECT id FROM app.channel_message WHERE environment_id = $1 AND sender_mate_id = $2 LIMIT 1", [ids.world, ids.plain])).rows[0].id;
      await speakLine(card);
      await speakLine(plainLine);
      expect(voice.calls.synthesize).toEqual([]);
      expect(await actions()).toEqual([]);
    });

    it("makes the audio in the Mate's voice, keeps it, and queues one Speak_Action carrying its key, claimed once", async () => {
      await pool.query("UPDATE app.mate SET profile = profile || '{\"speechVoice\":\"Amy\"}'::jsonb WHERE id = $1", [ids.hearer]);
      say = "Look at [the map](https://example.com/map). **Now**, please! " + "And then some more words. ".repeat(30);
      const line = await mateSays(ids.hearer);
      await speakLine(line);
      expect(voice.calls.synthesize).toHaveLength(1);
      const asked = voice.calls.synthesize[0]!;
      expect(asked.voice).toBe("Amy");
      expect(asked.text.startsWith("Look at the map. Now, please!")).toBe(true);
      expect(asked.text.length).toBeLessThanOrEqual(400);
      expect(asked.text).not.toContain("http");
      const [queued] = await actions();
      expect(queued).toMatchObject({ approval_status: "approved", command_status: "not_claimed", command: { action: "speak", bytes: 32_000 } });
      const key = speechObjectKey(ids.organization, ids.world, queued.command.audio);
      expect(storage.log.put).toEqual([key]);
      // Its sweep is queued for after it would have expired.
      const sweep = (await pending("speak")).find((item) => item.payload.sweep === queued.id);
      expect(sweep).toMatchObject({ payload: { sweep: queued.id, round: 0 } });
      expect(new Date(sweep!.run_after).getTime()).toBeGreaterThan(Date.now() + 10 * 60_000);
      // The same line again says nothing new: its job is keyed by the line, and an action is claimed once.
      const claimed = await controllers.claimAction(boards.robot);
      expect(claimed).toMatchObject({ actionId: queued.id, command: { action: "speak", audio: queued.command.audio } });
      expect(await controllers.claimAction(boards.robot)).toBeNull();
      await pool.query("UPDATE app.mate SET profile = profile - 'speechVoice' WHERE id = $1", [ids.hearer]);
    });

    it("asks the speech service for nothing with speaking switched off, in quiet hours, or for a line with no words; and queues nothing when no audio comes", async () => {
      // Each refusal holds both in the turn and in a speak job for the same line.
      await setUse(devices.robot, SPEAK, "not_using");
      const line = await mateSays(ids.hearer);
      await speakLine(line);
      await setUse(devices.robot, SPEAK, "in_use");
      // Quiet hours around now, in the World's time zone (UTC here), crossing midnight when they must.
      const minutes = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
      const at = (offset: number) => { const m = (minutes + offset + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
      await setVoice({ quietFrom: at(-30), quietTo: at(30) });
      await speakLine(line);
      await speakLine(await mateSays(ids.hearer));
      await setVoice({});
      say = "https://example.com/only-a-link";
      await speakLine(await mateSays(ids.hearer));
      expect(voice.calls.synthesize).toEqual([]);
      expect(await pending("speak")).toEqual([]);
      // A failed synthesis: no audio stored, no action, no job to try again, and a log line without the text.
      say = "Hello, cottage. I can hear the rain.";
      voice.makes(null);
      await mateSays(ids.hearer);
      expect(voice.calls.synthesize).toHaveLength(1);
      expect(await pending("speak")).toEqual([]);
      expect(storage.log.put).toEqual([]);
      expect(await actions()).toEqual([]);
      expect(logs.join("\n")).not.toContain("rain");
    });

    it("leaves one speak job when its turn could not say a line aloud, and that job says it once", async () => {
      const put = storage.store.put;
      storage.store.put = async () => { storage.store.put = put; throw new Error("storage unavailable"); };
      const line = await mateSays(ids.hearer);
      expect(await actions()).toEqual([]);
      expect(await pending("speak")).toEqual([expect.objectContaining({ payload: { messageId: line }, dedupe_key: `speak:${line}` })]);
      await clearWork();
      await speakLine(line);
      const [queued] = await actions();
      expect(queued).toMatchObject({ approval_status: "approved", command: { action: "speak" } });
      await speakLine(line);
      expect(await actions()).toHaveLength(1);
      expect(voice.calls.synthesize).toHaveLength(2);
      expect(logs.join("\n")).not.toContain("rain");
    });

    it("lets the speak route serve a line only to its own board, only once claimed and only until it is finished", async () => {
      await speakLine(await mateSays(ids.hearer));
      const [queued] = await actions();
      const fetch = (token: string) => api.inject({ method: "GET", url: `/api/controller/speech/${queued.id}`, headers: asBoard(token) });
      expect((await fetch(boards.robot)).statusCode).toBe(404);
      const claimed = await controllers.claimAction(boards.robot);
      const served = await fetch(boards.robot);
      expect(served.statusCode).toBe(200);
      expect(served.headers["content-type"]).toContain("audio/L16");
      expect(served.rawPayload.byteLength).toBe(32_000);
      expect((await fetch(boards.plainRobot)).statusCode).toBe(404);
      expect((await api.inject({ method: "GET", url: `/api/controller/speech/${queued.id}` })).statusCode).toBe(401);
      await controllers.finishAction(boards.robot, queued.id, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: { summary: "Played the line." } });
      expect((await fetch(boards.robot)).statusCode).toBe(404);
    });

    it("settles a finished line without a Channel line or a wake, deletes its audio, and still reports every other action", async () => {
      await speakLine(await mateSays(ids.hearer));
      const [queued] = await actions();
      const key = speechObjectKey(ids.organization, ids.world, queued.command.audio);
      const claimed = await controllers.claimAction(boards.robot);
      await controllers.finishAction(boards.robot, queued.id, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: {
        summary: "Played the line through the speaker.", startedAt: new Date().toISOString(),
        evidence: { capability: "respeaker.speaker.speak", before: "not played", value: "played", wanted: "played", at: new Date().toISOString() },
      } });
      const perceptionsBefore = (await pending("perceive")).length;
      await handlers().action_outcome!(job("action_outcome", { actionId: queued.id }), as);
      const [settled] = await actions();
      // The board's own reading of its speaker settles it as played; never "heard": nothing shows a person heard it.
      expect(settled).toMatchObject({ command_status: "sent", outcome: "successful" });
      expect(settled.outcome_reason).toBe("A reading after the command showed respeaker.speaker.speak as played.");
      expect(settled.outcome_reason).not.toMatch(/heard/iu);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.channel_message WHERE request->>'outcomeOf' = $1", [queued.id])).rows[0].n).toBe(0);
      expect((await pending("perceive")).length).toBe(perceptionsBefore);
      expect(storage.log.deleted).toEqual([key]);
      // A Mate knows its Body (Requirement 7.1): each step's time, from the Mate's choice to the board starting to play.
      expect(logs).toContainEqual(expect.stringMatching(
        new RegExp(`^voice latency: choice→audio \\d+ms, audio→claim \\d+ms, claim→play \\d+ms, total \\d+ms \\(action ${queued.id}\\)$`, "u")));
      expect(logs.some((line) => /^voice audio: line .+ made in \d+ms$/u.test(line))).toBe(true);

      // The owner's lights Try it still gets its Outcome_Line.
      const tried = await runner.run(owner("action_approval"), (repositories) =>
        repositories.deviceActions.tryAction(ids.world, devices.robot, LIGHTS, { colour: "listening" }));
      const lights = await controllers.claimAction(boards.robot);
      await controllers.finishAction(boards.robot, tried, { claimId: lights!.claimId, sent: "sent", outcome: "successful", response: { summary: "Sent the colour to the lights." } });
      await handlers().action_outcome!(job("action_outcome", { actionId: tried }), as);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.channel_message WHERE request->>'outcomeOf' = $1", [tried])).rows[0].n).toBe(1);
    });

    it("claims a line queued while the board waits, within about half a second, through the route (A Mate knows its Body, 7.3)", async () => {
      await clearActions();
      const asked = Date.now();
      const waiting = api.inject({ method: "POST", url: "/api/controller/actions/claim", headers: asBoard(boards.robot), payload: { wait: 10 } });
      await new Promise((resolve) => { setTimeout(resolve, 800); });
      const queuedAt = Date.now();
      await speakLine(await mateSays(ids.hearer));
      const answered = await waiting;
      expect(answered.statusCode).toBe(200);
      expect(answered.json().action).toMatchObject({ command: { action: "speak" } });
      expect(Date.now() - queuedAt).toBeLessThan(3_000);
      expect(Date.now() - asked).toBeLessThan(8_000);
      // The board's two loops (the owner's decision Q2): with only a line waiting, the main loop's claim takes nothing and
      // the speech loop's takes the line.
      await speakLine(await mateSays(ids.hearer));
      const claimAs = (only: string) => api.inject({ method: "POST", url: "/api/controller/actions/claim", headers: asBoard(boards.robot), payload: { only } });
      expect((await claimAs("other")).json().action).toBeNull();
      expect((await claimAs("speak")).json().action).toMatchObject({ command: { action: "speak" } });
      // Nothing waiting: it answers nothing once the wait is over, and at once without one.
      const before = Date.now();
      expect((await api.inject({ method: "POST", url: "/api/controller/actions/claim", headers: asBoard(boards.robot), payload: {} })).json().action).toBeNull();
      expect(Date.now() - before).toBeLessThan(1_000);
    });

    it("settles a played line from a board without the speaker's reading as inconclusive", async () => {
      await speakLine(await mateSays(ids.hearer));
      const [queued] = await actions();
      const claimed = await controllers.claimAction(boards.robot);
      await controllers.finishAction(boards.robot, queued.id, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: { summary: "Played the line." } });
      await handlers().action_outcome!(job("action_outcome", { actionId: queued.id }), as);
      const [settled] = await actions();
      expect(settled).toMatchObject({ command_status: "sent", outcome: "inconclusive" });
      expect(settled.outcome_reason).toMatch(/^The device said it worked, but nothing showed it\./u);
    });
    it("sweeps a line nobody played once it has expired, and looks again later at one still playing", async () => {
      await speakLine(await mateSays(ids.hearer));
      const [queued] = await actions();
      const key = speechObjectKey(ids.organization, ids.world, queued.command.audio);
      await controllers.claimAction(boards.robot);
      await clearWork();
      await handlers().speak!(job("speak", { sweep: queued.id, round: 0 }), as);
      expect(storage.log.deleted).toEqual([]);
      expect(await pending("speak")).toEqual([expect.objectContaining({ payload: { sweep: queued.id, round: 1 } })]);
      await clearActions();

      await speakLine(await mateSays(ids.hearer));
      const [lapsed] = await actions();
      await pool.query("UPDATE app.action_record SET expires_at = now() - interval '1 second' WHERE id = $1", [lapsed.id]);
      await handlers().speak!(job("speak", { sweep: lapsed.id, round: 0 }), as);
      expect(storage.log.deleted).toEqual([speechObjectKey(ids.organization, ids.world, lapsed.command.audio)]);
      expect(storage.objects.has(key)).toBe(true);
    });

    it("gives the Mate neither the speaker nor the lights as an action", async () => {
      const crew = await runner.run(as("character_write"), (repositories) => repositories.channel.crew(ids.world));
      const hearer = crew.find((mate) => mate.id === ids.hearer)!;
      const names = hearer.body!.capabilities.map((capability) => capability.name);
      expect(names).toEqual(expect.arrayContaining([SPEAK, LIGHTS]));
      const given = crewMember(hearer).actions.map((action) => action.id);
      expect(given).not.toContain(SPEAK);
      expect(given).not.toContain(LIGHTS);
      expect(given).toContain("local.action.bounded-start-stop");
    });

    it("lets only the owner set a device's voice settings and a Mate's voice, from the list", async () => {
      const url = `/api/worlds/${ids.world}/devices/${devices.robot}/voice-settings`;
      const ok = await api.inject({ method: "PUT", url, headers: asMember("admin"), payload: { quietFrom: "22:00", quietTo: "07:00", listening: "always", keepAudio: false } });
      expect(ok.statusCode).toBe(200);
      expect((await pool.query("SELECT voice_settings FROM app.installed_device WHERE provider_id = $1", [devices.robot])).rows[0].voice_settings)
        .toEqual({ quietFrom: "22:00", quietTo: "07:00", listening: "always", keepAudio: false });
      expect((await api.inject({ method: "PUT", url, headers: asMember("operator"), payload: { listening: "button" } })).statusCode).toBe(403);
      expect((await api.inject({ method: "PUT", url, headers: asMember("admin"), payload: { listening: "loud" } })).statusCode).toBe(400);
      expect((await api.inject({ method: "PUT", url, headers: asMember("admin"), payload: { quietFrom: "22:00" } })).statusCode).toBe(400);
      const foreign = await api.inject({ method: "PUT", url: `/api/worlds/${ids.world}/devices/${devices.foreign}/voice-settings`, headers: asMember("admin"), payload: { listening: "button" } });
      expect(foreign.statusCode).toBe(403);
      // Clearing quiet hours with empty fields.
      await api.inject({ method: "PUT", url, headers: asMember("admin"), payload: { quietFrom: "", quietTo: "", listening: "button", keepAudio: false } });
      expect((await pool.query("SELECT voice_settings FROM app.installed_device WHERE provider_id = $1", [devices.robot])).rows[0].voice_settings)
        .toEqual({ listening: "button", keepAudio: false });

      const mateUrl = `/api/worlds/${ids.world}/mates/${ids.hearer}`;
      const edit = { name: "Hearer", identitySummary: "Listens.", traits: [] };
      expect((await api.inject({ method: "PATCH", url: mateUrl, headers: asMember("admin"), payload: { ...edit, speechVoice: "Gandalf" } })).statusCode).toBe(400);
      expect((await api.inject({ method: "PATCH", url: mateUrl, headers: asMember("admin"), payload: { ...edit, speechVoice: "Amy" } })).statusCode).toBe(200);
      expect((await pool.query("SELECT profile->>'speechVoice' AS voice FROM app.mate WHERE id = $1", [ids.hearer])).rows[0].voice).toBe("Amy");
      expect((await api.inject({ method: "PATCH", url: mateUrl, headers: asMember("operator"), payload: { ...edit, speechVoice: "Matthew" } })).statusCode).toBe(403);
      expect((await api.inject({ method: "PATCH", url: mateUrl, headers: asMember("admin"), payload: { ...edit, speechVoice: null } })).statusCode).toBe(200);
      expect((await pool.query("SELECT profile ? 'speechVoice' AS has FROM app.mate WHERE id = $1", [ids.hearer])).rows[0].has).toBe(false);

      // The Mate page's character: saved through the same route, and shown to the World's members.
      const character = { voice: "Soft and slow.", background: "Woke in a storm.", sampleLines: ["Hello there."] };
      expect((await api.inject({ method: "PATCH", url: mateUrl, headers: asMember("admin"), payload: { ...edit, character } })).statusCode).toBe(200);
      const shown = (await api.inject({ method: "GET", url: `/api/worlds/${ids.world}`, headers: asMember("operator") })).json();
      expect(shown.smallWorld.mates.find((mate: { id: string }) => mate.id === ids.hearer).character).toEqual(character);
      expect((await api.inject({ method: "PATCH", url: mateUrl, headers: asMember("admin"), payload: { ...edit, character: { voice: "v".repeat(1_501) } } })).statusCode).toBe(400);
    });

    it("shows members the device's voice and the voices to choose from, and gives the board its part's wiring", async () => {
      await setVoice({ quietFrom: "22:00", quietTo: "07:00" });
      const world = (await api.inject({ method: "GET", url: `/api/worlds/${ids.world}`, headers: asMember("operator") })).json();
      const deviceOf = (id: string) => world.smallWorld.devices.find((device: { id: string }) => device.id === id);
      expect(deviceOf(devices.robot).voice).toMatchObject({ speaker: SPEAK, microphones: HEARD, listening: "off", quietFrom: "22:00", quietTo: "07:00" });
      expect(deviceOf(devices.plainRobot).voice).toBeNull();
      expect(world.speechVoices).toEqual(expect.arrayContaining(["Matthew", "Amy"]));
      const rules = (await api.inject({ method: "GET", url: "/api/controller/recognition", headers: asBoard(boards.robot) })).json().rules;
      expect(rules).toContainEqual({ model: "respeaker-2mics-hat-v2", via: "audio", protocol: null, match: { soundCard: "seeed2micvoicec" },
        wiring: { buttonGpio: 17, ledSpi: "/dev/spidev0.0", ledCount: 3 } });
      expect(rules).toContainEqual({ model: "adxl345", via: "i2c", protocol: null, match: { i2cAddresses: [83, 29] } });
    });

    it("gives the board its own switches and settings", async () => {
      await setVoice({ listening: "always", keepAudio: true });
      const read = await api.inject({ method: "GET", url: "/api/controller/voice-settings", headers: asBoard(boards.robot) });
      expect(read.json().voiceSettings).toEqual({
        speak: { present: true, enabled: true, working: true }, listen: { present: true, enabled: false, capability: HEARD },
        listening: "always", keepAudio: true, quietFrom: null, quietTo: null, quietNow: false, embodied: true, mateName: "Hearer",
        // A Mate knows its Body: this server claims lines said aloud on their own, so a 0.6.0 board runs its speech loop.
        speechClaim: true,
      });
      const plain = await api.inject({ method: "GET", url: "/api/controller/voice-settings", headers: asBoard(boards.plainRobot) });
      expect(plain.json().voiceSettings).toMatchObject({ speak: { present: false, enabled: false }, listen: { present: false, enabled: false } });
    });
  });

  describe("hearing a person (task 3.3)", () => {
    const send = (token: string | null, body: Uint8Array, type = "audio/L16;rate=16000") => api.inject({
      method: "POST", url: "/api/controller/audio", payload: Buffer.from(body),
      headers: { "content-type": type, ...(token === null ? {} : asBoard(token)) },
    });
    const heard = async () => (await pool.query(
      "SELECT id, observation_type, fact, media_ids FROM app.observation WHERE provider_id = $1 AND observation_type = $2 ORDER BY received_at", [devices.robot, HEARD])).rows;
    const listen = (use: "in_use" | "not_using") => setUse(devices.robot, HEARD, use);
    const hear = async (audio = pcm(2)) => (await (await controllers.hear(boards.robot, "audio/L16;rate=16000", audio)).done);

    beforeEach(async () => {
      await pool.query("DELETE FROM app.observation WHERE provider_id = $1", [devices.robot]);
      await pool.query("DELETE FROM app.media_object WHERE environment_id = $1 AND media_kind = 'audio'", [ids.world]);
      await listen("not_using");
    });

    it("refuses a recording while listening is off, an oversize one, one in another format, and one from a board that is not paired", async () => {
      const off = await send(boards.robot, pcm(2));
      expect(off.statusCode).toBe(400);
      expect(off.json().message).toContain("turned off by the owner");
      await listen("in_use");
      expect((await send(boards.robot, pcm(15.5))).statusCode).toBe(413);
      expect((await send(boards.robot, pcm(2), "audio/wav")).statusCode).toBe(415);
      expect((await send(boards.robot, pcm(2), "audio/L16;rate=8000")).statusCode).toBe(400);
      expect((await send(boards.robot, new Uint8Array(3))).statusCode).toBe(400);
      expect((await send(null, pcm(2))).statusCode).toBe(401);
      expect((await send("not-a-board-token-that-is-long-enough-xxxxxx", pcm(2))).statusCode).toBe(401);
      // A board without the parts has no listening to turn on.
      expect((await send(boards.plainRobot, pcm(2))).statusCode).toBe(400);
      expect(voice.calls.transcribe).toBe(0);
      expect(await heard()).toEqual([]);
    });

    it("answers 202 before the words are ready, and makes one Observation, labelled as the speech service's, that reaches only its own Mate as something told", async () => {
      await listen("in_use");
      const release = voice.hold();
      const accepted = await send(boards.robot, pcm(2));
      expect(accepted.statusCode).toBe(202);
      // A second recording while the first is being heard is refused for now.
      expect((await send(boards.robot, pcm(1))).statusCode).toBe(429);
      expect(await heard()).toEqual([]);
      release();
      await vi.waitFor(async () => expect(await heard()).toHaveLength(1));
      const [observation] = await heard();
      expect(observation.fact).toMatchObject({
        capability: HEARD, words: "Is anyone home?", seconds: 2, madeBy: "speech-service",
        // The words are never in the summary, which other places show.
        summary: "Someone spoke to the board.",
      });
      expect(observation.fact).not.toHaveProperty("keptAudioId");
      expect(storage.log.put).toEqual([]);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.media_object WHERE environment_id = $1 AND media_kind = 'audio'", [ids.world])).rows[0].n).toBe(0);

      // The reading path: its trigger fires, and only the Mate whose Body heard it perceives it, as told.
      await handlers().observation!(job("observation", { observationId: observation.id }), as);
      const [perceive] = await pending("perceive");
      expect(perceive!.payload).toMatchObject({
        receiverMateIds: [ids.hearer],
        // A Mate knows its Body replaced the Heard_Line's words (Requirement 5.1): a person near it spoke to it.
        perception: { id: observation.id, kind: "told", from: "reading", source: "a person near you" },
      });
      expect(String((perceive!.payload.perception as { summary: string }).summary))
        .toBe('A person near your Body spoke to you. As the speech service made it out, they said (it may be wrong): "Is anyone home?" You can answer aloud.');
      expect(String((perceive!.payload.perception as { reported?: string }).reported)).toContain("speech-service");
    });

    it("in always, takes only a phrase that names the Mate, the way a person wakes a speaker by its name", async () => {
      await listen("in_use");
      await setVoice({ listening: "always", keepAudio: true });
      try {
        voice.calls.names.length = 0;
        voice.hears("Is anyone home?");
        expect(await hear()).toEqual({ observationId: null });
        // Not named: nothing reaches the Mate, and nothing is kept, though Keep_Audio is on.
        expect(await heard()).toEqual([]);
        expect(storage.log.put).toEqual([]);
        // The transcriber is told the name, so it spells it as written; a near spelling still counts.
        expect(voice.calls.names).toEqual([["Hearer"]]);
        voice.hears("Hey, hearrer, is anyone home?");
        expect((await hear()).observationId).not.toBeNull();
        expect((await heard()).map((row) => row.fact.words)).toEqual(["Hey, hearrer, is anyone home?"]);
      } finally {
        voice.hears("Is anyone home?");
        await setVoice({ listening: "button", keepAudio: false });
        await pool.query("DELETE FROM app.media_object WHERE environment_id = $1 AND media_kind = 'audio'", [ids.world]);
        storage.log.put.length = 0;
      }
    });

    it("held to the button, takes a phrase without the Mate's name, and gives the transcriber no name", async () => {
      await listen("in_use");
      voice.calls.names.length = 0;
      expect((await hear()).observationId).not.toBeNull();
      expect(voice.calls.names).toEqual([undefined]);
    });

    it("never shows what was heard to the public, to other members' timeline, or to a Daily Episode", async () => {
      await listen("in_use");
      voice.hears("The spare key is under the blue pot");
      const { observationId } = await hear();
      expect(observationId).not.toBeNull();
      const secret = /spare key|blue pot/iu;
      // The public World, as the site shows it.
      const viewer: VerifiedPrincipalContext = { principalId: ids.operator, principalType: "interactive_user", organizationRole: "operator",
        organizationId: ids.organization, environmentIds: [ids.world], operation: "tenant_read" };
      const publicApi = createApi({ missionControl: new LocalMissionControlService(), world: new PgWorldService(runner, viewer, ids.world) });
      const shown = await publicApi.inject({ method: "GET", url: "/api/world" });
      expect(shown.statusCode).toBe(200);
      expect(shown.body).not.toMatch(secret);
      expect(JSON.stringify(shown.json().smallWorld.timeline)).not.toContain(observationId);
      await publicApi.close();
      // A member's view of the World.
      const member = await api.inject({ method: "GET", url: `/api/worlds/${ids.world}`, headers: asMember("operator") });
      expect(member.body).not.toMatch(secret);
      // The day's input to its Daily Episode.
      const today = new Date().toISOString().slice(0, 10);
      const day = await runner.run(owner("tenant_read"), (repositories) => repositories.episodes.loadDay(ids.world, today));
      expect(JSON.stringify(day)).not.toMatch(secret);
      // Nor after the part that heard it is taken off the device: the Observation itself carries the mark.
      const part = await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = $1 AND device_model_id = (SELECT id FROM catalog.device_model WHERE slug = 'respeaker-2mics-hat-v2') RETURNING *", [devices.robot]);
      try {
        const after = await api.inject({ method: "GET", url: `/api/worlds/${ids.world}`, headers: asMember("operator") });
        expect(JSON.stringify(after.json().smallWorld.timeline)).not.toContain(observationId);
      } finally {
        await pool.query("INSERT INTO app.installed_device_part (organization_id, environment_id, provider_id, device_model_id) VALUES ($1, $2, $3, $4)",
          [part.rows[0].organization_id, part.rows[0].environment_id, part.rows[0].provider_id, part.rows[0].device_model_id]);
      }
      // An owner's agent with read_diagnostics sees that someone spoke, but never the words or a kept recording.
      const connection = "7b100000-0000-4000-8000-0000000000c1";
      await pool.query(`INSERT INTO app.agent_connection (id, organization_id, environment_id, owner_user_id, name, state, setup_submission_id, expires_at)
        VALUES ($1, $2, $3, $4, 'voice-test-agent', 'active', 'voice-test-setup', now() + interval '1 day')`, [connection, ids.organization, ids.world, ids.admin]);
      await pool.query("INSERT INTO app.agent_connection_permission (organization_id, connection_id, permission) VALUES ($1, $2, 'read_diagnostics'), ($1, $2, 'read_channel')",
        [ids.organization, connection]);
      const asAgentClient = async (operation: string, sql: string, values: unknown[]) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query("SET LOCAL ROLE dead_reckoning_runtime");
          for (const [name, value] of [["app.principal_id", connection], ["app.principal_type", "agent_client"], ["app.organization_id", ids.organization],
            ["app.environment_ids", JSON.stringify([ids.world])], ["app.operation", operation]]) {
            await client.query("SELECT set_config($1, $2, true)", [name, value]);
          }
          return (await client.query(sql, values)).rows;
        } finally {
          await client.query("ROLLBACK");
          client.release();
        }
      };
      const events = JSON.stringify(await asAgentClient("read_events_since", "SELECT * FROM app.agent_read_events(0, 500)", []));
      expect(events).toContain(observationId);
      expect(events).toContain("Someone spoke to the board.");
      expect(events).not.toMatch(secret);
      const health = JSON.stringify(await asAgentClient("read_diagnostics_health", "SELECT app.agent_read_health(50) AS health", []));
      expect(health).toContain("Someone spoke to the board.");
      expect(health).not.toMatch(secret);
    });

    it("takes no recording on a device that is no Mate's Body, and a heard reading there goes nowhere", async () => {
      await setUse(devices.loose, HEARD, "in_use");
      const refused = await send(boards.loose, pcm(2));
      expect(refused.statusCode).toBe(400);
      expect(refused.json().message).toContain("no Mate's Body");
      expect(voice.calls.transcribe).toBe(0);
      // A heard reading with no Mate (made here as if the transcription had made it) is dropped, not posted as a card.
      const inserted = await pool.query<{ id: string }>(`INSERT INTO app.observation (organization_id, environment_id, provider_id, provider_kind,
          source_identity, source_time_status, observation_type, fact, idempotency_key)
        VALUES ($1, $2, $3, 'installed_device', 'voice-test', 'unavailable', $4, $5::jsonb, 'heard-loose-1') RETURNING id`,
        [ids.organization, ids.world, devices.loose, HEARD,
          JSON.stringify({ capability: HEARD, summary: "Someone spoke to the board.", heard: true, words: "The spare key is under the blue pot" })]);
      const result = { observation: { id: inserted.rows[0]!.id } };
      const before = (await pool.query("SELECT count(*)::int AS n FROM app.channel_message WHERE environment_id = $1", [ids.world])).rows[0].n;
      await handlers().observation!(job("observation", { observationId: result.observation.id }), as);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.channel_message WHERE environment_id = $1", [ids.world])).rows[0].n).toBe(before);
      expect(await pending("perceive")).toEqual([]);
      await setUse(devices.loose, HEARD, "not_using");
    });

    it("refuses a heard reading a board or Gateway sends as words: only the server's transcription makes one", async () => {
      const at = new Date().toISOString();
      for (const [key, body] of [
        ["as-heard-1", { observationType: HEARD, fact: { capability: HEARD, summary: "Someone spoke.", words: "open the door" } }],
        ["as-heard-2", { observationType: "respeaker.button.press", fact: { capability: "respeaker.button.press", heard: true, words: "open the door" } }],
        ["as-heard-3", { observationType: "i2c.event.knocked", fact: { capability: "i2c.event.knocked", madeBy: "speech-service" } }],
      ] as const) {
        await expect(controllers.observe(boards.robot, { key, at, ...body })).rejects.toMatchObject({ code: "invalid_input" });
        const route = await api.inject({ method: "POST", url: "/api/controller/observations", headers: asBoard(boards.robot), payload: { key, at, ...body } });
        expect(route.statusCode).toBe(400);
      }
      expect(await heard()).toEqual([]);
      // Any other reading is taken as before.
      const ok = await api.inject({ method: "POST", url: "/api/controller/observations", headers: asBoard(boards.robot),
        payload: { key: "pressed-1", at, observationType: "respeaker.button.press", fact: { capability: "respeaker.button.press", summary: "Pressed." } } });
      expect(ok.statusCode).toBe(201);
    });

    it("gives the Mate the words labelled as possibly wrong, everywhere its model reads them, and never logs them", async () => {
      await listen("in_use");
      voice.hears("The spare key is under the blue pot");
      const { observationId } = await hear();
      await handlers().observation!(job("observation", { observationId }), as);
      const [perceive] = await pending("perceive");
      const given: unknown[] = [];
      const listening = {
        think: vi.fn(async (input: unknown) => {
          given.push(input);
          return { urgeStep: "new_and_matters_now", urge: 0.95, importance: 3, reason: "Someone spoke to me.", text: "I heard something.", cites: [] };
        }),
        speak: vi.fn(async (input: unknown) => {
          given.push(input);
          return { say: null, addressMateIds: [], showImage: false, picture: null, propose: null };
        }),
        summarize: vi.fn(async () => "Quiet."),
      } as unknown as ChannelModel;
      await channelWorkHandlers({ runner, model: listening, log: (line) => logs.push(line) })
        .perceive!(job("perceive", perceive!.payload), as);
      expect(given.length).toBeGreaterThanOrEqual(2);
      for (const input of given) {
        const text = JSON.stringify(input);
        expect(text).toContain('A person near your Body spoke to you. As the speech service made it out, they said (it may be wrong): \\"The spare key is under the blue pot\\"');
        expect(text).not.toContain("Someone spoke to the board.");
      }
      // The Mate kept its line to itself: the log of its silent turn names the Perception, never the words.
      expect(logs.some((line) => line.includes(observationId!))).toBe(true);
      expect(logs.join("\n")).not.toMatch(/spare key|blue pot/iu);
    });

    it("makes no Observation and wakes no one when no words were found or the speech service failed, and logs no words", async () => {
      await listen("in_use");
      voice.hears(null);
      expect(await hear()).toEqual({ observationId: null });
      voice.hears("   ");
      expect(await hear()).toEqual({ observationId: null });
      expect(await heard()).toEqual([]);
      expect(await pending("perceive")).toEqual([]);
      expect(storage.log.put).toEqual([]);
      expect(logs.join("\n")).not.toMatch(/anyone home/u);
    });

    it("keeps the recording as audio media linked from its Observation only when the owner turned Keep_Audio on", async () => {
      await listen("in_use");
      await setVoice({ keepAudio: true });
      const { observationId } = await hear(pcm(1));
      const [observation] = await heard();
      expect(observation.id).toBe(observationId);
      const kept = observation.fact.keptAudioId as string;
      const media = await pool.query("SELECT media_kind, mime_type, byte_size, object_key FROM app.media_object WHERE id = $1", [kept]);
      expect(media.rows[0]).toMatchObject({ media_kind: "audio", mime_type: "audio/L16" });
      expect(Number(media.rows[0].byte_size)).toBe(32_000);
      expect(storage.log.put).toEqual([media.rows[0].object_key]);
      expect(observation.media_ids).toEqual([]);
      // What the Mate is given does not include the id of the kept recording.
      await handlers().observation!(job("observation", { observationId }), as);
      const [perceive] = await pending("perceive");
      expect(String((perceive!.payload.perception as { reported?: string }).reported)).not.toContain(kept);
    });
  });
});

async function cleanup(pool: Pool): Promise<void> {
  const worlds = [[ids.world, ids.otherWorld]];
  const providers = await pool.query<{ id: string }>("SELECT id FROM app.provider WHERE environment_id = ANY($1)", worlds);
  const devices = [providers.rows.map((row) => row.id)];
  await pool.query("DELETE FROM app.pending_work WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.action_record WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.mate_thought WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.turn_input_record WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.model_usage_record WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.channel_message WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.observation WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.media_object WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.embodiment WHERE environment_id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.mate WHERE environment_id = ANY($1)", worlds);
  const boards = await pool.query<{ service_principal_id: string }>("SELECT service_principal_id FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.device_inventory WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.controller_pairing WHERE provider_id = ANY($1)", devices);
  const principals = [[...boards.rows.map((row) => row.service_principal_id), ids.agent]];
  await pool.query("DELETE FROM app.service_principal_environment WHERE service_principal_id = ANY($1)", principals);
  await pool.query("DELETE FROM app.service_principal WHERE id = ANY($1)", principals);
  await pool.query("DELETE FROM app.provider_capability WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device_part WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = ANY($1)", devices);
  await pool.query("DELETE FROM app.provider WHERE id = ANY($1)", devices);
  await pool.query("DELETE FROM app.agent_connection_permission WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.agent_connection WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.admin, ids.operator]]);
  await pool.query("DELETE FROM app.environment WHERE id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}
