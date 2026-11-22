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
  const calls = { synthesize: [] as { text: string; voice: string }[], transcribe: 0 };
  let audio: Uint8Array | null = pcm(1);
  let words: string | null = "Is anyone home?";
  let gate: Promise<void> | null = null;
  const speech: SpeechService = {
    voices: () => ["Matthew", "Amy"],
    synthesize: async (text, voice) => {
      calls.synthesize.push({ text, voice });
      return audio;
    },
    transcribe: async () => {
      calls.transcribe += 1;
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
  const devices = { robot: "", plainRobot: "", foreign: "" };
  const boards = { robot: "", plainRobot: "" };
  const voice = standInSpeech();
  const storage = standInStore();
  const logs: string[] = [];
  let model: ChannelModel;
  let say = "Hello, cottage. I can hear the rain.";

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
    model = {
      think: vi.fn(),
      speak: vi.fn(async () => ({ say, addressMateIds: [], showImage: false, picture: null, propose: null })),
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
    it("queues one speak job for a Mate's line, and none for a Mate with no speaker, a member, the Director or a card", async () => {
      const line = await mateSays(ids.hearer);
      expect(await pending("speak")).toEqual([expect.objectContaining({ payload: { messageId: line }, dedupe_key: `speak:${line}` })]);
      await clearWork();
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
      const line = await mateSays(ids.hearer);
      await setUse(devices.robot, SPEAK, "not_using");
      await speakLine(line);
      await setUse(devices.robot, SPEAK, "in_use");
      // Quiet hours around now, in the World's time zone (UTC here), crossing midnight when they must.
      const minutes = new Date().getUTCHours() * 60 + new Date().getUTCMinutes();
      const at = (offset: number) => { const m = (minutes + offset + 1440) % 1440; return `${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}`; };
      await setVoice({ quietFrom: at(-30), quietTo: at(30) });
      await speakLine(line);
      await setVoice({});
      say = "https://example.com/only-a-link";
      await speakLine(await mateSays(ids.hearer));
      expect(voice.calls.synthesize).toEqual([]);
      // A failed synthesis: no audio stored, no action, and a log line without the text.
      say = "Hello, cottage. I can hear the rain.";
      voice.makes(null);
      await speakLine(await mateSays(ids.hearer));
      expect(voice.calls.synthesize).toHaveLength(1);
      expect(storage.log.put).toEqual([]);
      expect(await actions()).toEqual([]);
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
      await controllers.finishAction(boards.robot, queued.id, { claimId: claimed!.claimId, sent: "sent", outcome: "successful", response: { summary: "Played the line." } });
      const perceptionsBefore = (await pending("perceive")).length;
      await handlers().action_outcome!(job("action_outcome", { actionId: queued.id }), as);
      const [settled] = await actions();
      // Played, never "heard": nothing the board senses shows a person heard it.
      expect(settled).toMatchObject({ command_status: "sent", outcome: "inconclusive" });
      expect(settled.outcome_reason).not.toMatch(/heard/iu);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.channel_message WHERE request->>'outcomeOf' = $1", [queued.id])).rows[0].n).toBe(0);
      expect((await pending("perceive")).length).toBe(perceptionsBefore);
      expect(storage.log.deleted).toEqual([key]);

      // The owner's lights Try it still gets its Outcome_Line.
      const tried = await runner.run(owner("action_approval"), (repositories) =>
        repositories.deviceActions.tryAction(ids.world, devices.robot, LIGHTS, { colour: "listening" }));
      const lights = await controllers.claimAction(boards.robot);
      await controllers.finishAction(boards.robot, tried, { claimId: lights!.claimId, sent: "sent", outcome: "successful", response: { summary: "Sent the colour to the lights." } });
      await handlers().action_outcome!(job("action_outcome", { actionId: tried }), as);
      expect((await pool.query("SELECT count(*)::int AS n FROM app.channel_message WHERE request->>'outcomeOf' = $1", [tried])).rows[0].n).toBe(1);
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
    });

    it("gives the board its own switches and settings", async () => {
      await setVoice({ listening: "always", keepAudio: true });
      const read = await api.inject({ method: "GET", url: "/api/controller/voice-settings", headers: asBoard(boards.robot) });
      expect(read.json().voiceSettings).toEqual({
        speak: { present: true, enabled: true, working: true }, listen: { present: true, enabled: false, capability: HEARD },
        listening: "always", keepAudio: true, quietFrom: null, quietTo: null,
      });
      const plain = await api.inject({ method: "GET", url: "/api/controller/voice-settings", headers: asBoard(boards.plainRobot) });
      expect(plain.json().voiceSettings).toMatchObject({ speak: { present: false, enabled: false }, listen: { present: false, enabled: false } });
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
  await pool.query("DELETE FROM app.membership WHERE organization_id = $1", [ids.organization]);
  await pool.query("DELETE FROM app.app_user WHERE id = ANY($1)", [[ids.admin, ids.operator]]);
  await pool.query("DELETE FROM app.environment WHERE id = ANY($1)", worlds);
  await pool.query("DELETE FROM app.organization WHERE id = $1", [ids.organization]);
}
