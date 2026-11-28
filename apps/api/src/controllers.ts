import { createHash, randomBytes, randomUUID } from "node:crypto";

import {
  keptAudioObjectKey, MAX_RECORDING_BYTES, namesTheMate, recordingSeconds, speechObjectKey, type SpeechService,
} from "@dead-reckoning/application";
import { validDeviceEvidence } from "@dead-reckoning/domain";

import {
  DeviceActionError,
  MovementCapabilityError,
  ReturnPolicyError,
  VoiceError,
  ObservationIngestError,
  ObservationIngestService,
  type CameraPreset,
  type ClaimedDeviceAction,
  type ClaimKind,
  type DeviceInventory,
  type InventoryPart,
  type ObservationIngestResult,
  type RecognitionRule,
  type TenantTransactionRunner,
  type BoardVoiceSettings,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import {
  controllerReturnConfiguration,
  parseControllerReturnStatus,
  returnPolicyFor,
  ReturnPolicyInputError,
  type ControllerReturnConfiguration,
} from "./return-policy.js";
import {
  controllerMovementConfiguration,
  movementPolicyFor,
  MovementCapabilityInputError,
  parseControllerMovementStatus,
  type ControllerMovementConfiguration,
} from "./movement-capability.js";

/** How long a pairing code works. */
export const PAIRING_MINUTES = 15;

export type ControllerErrorCode = "unauthenticated" | "invalid_input" | "busy" | "forbidden";

export class ControllerError extends Error {
  constructor(readonly code: ControllerErrorCode, message: string) {
    super(message);
    this.name = "ControllerError";
  }
}

type QueryExecutor = {
  query<Row extends object>(sql: string, values: readonly unknown[]): Promise<{ rows: Row[] }>;
};

export type PairingCode = Readonly<{ code: string; codeHash: Uint8Array; expiresAt: Date }>;

/** The longest a board's claim may wait for an action, and how often it looks meanwhile (A Mate knows its Body). */
export const CLAIM_WAIT_MAX_SECONDS = 50; // the load balancer closes a quiet connection after 60 s
export const CLAIM_LOOK_MS = 500;

/** A fresh one-time code. Only its hash is stored; the owner sees the code once. */
export function newPairingCode(now: Date = new Date()): PairingCode {
  const code = randomBytes(18).toString("base64url");
  return { code, codeHash: sha256(code), expiresAt: new Date(now.getTime() + PAIRING_MINUTES * 60_000) };
}

/** The one line the owner pastes on the board. */
export function installCommand(origin: string, code: string): string {
  return `curl -fsSL ${origin}/pi | sh -s -- ${code}`;
}

/** held: a different board was online, so this one waits until the owner chooses it on the device card. */
export type PairedController = Readonly<{ token: string; worldName: string; deviceAlias: string; held: boolean }>;

/**
 * What a paired board talks to. Pairing has no session yet, so it goes
 * through a definer function that takes only hashes; after that the board
 * authenticates with its controller token and every read and write runs as
 * its own principal under RLS, limited to the one device it was paired to.
 */
/** Where a board's stills are kept: the World's private evidence bucket. */
/** Where a board's or Gateway's media is kept: a still as `image/jpeg` (the default), a clip as `video/mp4`. */
export type StillStore = Readonly<{ put(objectKey: string, bytes: Uint8Array, contentType?: "image/jpeg" | "video/mp4"): Promise<void> }>;

/** The largest still a board may send. */
export const MAX_STILL_BYTES = 1_500_000;

/** The largest clip a gateway may send (enforced at the HTTP layer). */
export const MAX_CLIP_BYTES = 100 * 1_048_576;

/** A board's voice: what one recording became, once it was heard. */
export type HeardResult = Readonly<{ observationId: string | null }>;

/** The one content type a recording may have: raw 16-bit mono PCM at 16 kHz. */
const RECORDING_TYPE = /^audio\/l16;rate=16000(;channels=1)?$/iu;

/**
 * A board's voice and sense of motion: where spoken lines' audio waits and kept recordings are stored (the World's
 * private evidence bucket), and the World's speech service, which transcribes what a board heard.
 */
export type BoardVoice = Readonly<{
  audio: Readonly<{
    read(objectKey: string): Promise<Uint8Array | null>;
    put(objectKey: string, audio: Uint8Array): Promise<void>;
  }>;
  speech?: SpeechService;
  log?: (message: string) => void;
}>;

/**
 * The one device a request may speak for and how to run it: a board's own
 * device, or the device a Gateway's request names. Built by whoever
 * authenticated the request.
 */
export type DeviceScope = Readonly<{
  context: VerifiedPrincipalContext;
  providerId: string;
  /** Names the reporter in an Observation's source and idempotency key. */
  source?: "controller" | "gateway";
}>;

export class ControllerService {
  constructor(
    private readonly database: QueryExecutor,
    private readonly runner: TenantTransactionRunner,
    private readonly stills?: StillStore,
    private readonly voice?: BoardVoice,
    /** The clock and the wait between a long poll's looks; real time unless a test plays it. */
    private readonly clock: () => number = Date.now,
    private readonly pause: (ms: number) => Promise<void> = (ms) => new Promise((resolve) => { setTimeout(resolve, ms); }),
  ) {}

  /**
   * A board's voice: the speak and listen switches and the owner's settings for the board's own device. `speechClaim`
   * tells a board (0.6.0 and later) that this server claims Speak_Actions on their own, so it may run its speech loop.
   */
  async voiceSettings(token: string | undefined): Promise<BoardVoiceSettings & Readonly<{ speechClaim: true }>> {
    const { context } = await this.#authenticate(token);
    const settings = await this.#voice(() => this.runner.run(context, (repositories) => repositories.voice.boardSettings()));
    return { ...settings, speechClaim: true };
  }

  /**
   * The audio of a line the board has claimed and not finished, and of no other action; null when there is none, or
   * when it was already deleted.
   */
  async spokenAudio(token: string | undefined, actionId: string): Promise<Uint8Array | null> {
    const scope = await this.#authenticate(token, "action_claim");
    if (this.voice === undefined) throw new ControllerError("invalid_input", "This server doesn't say lines aloud.");
    const audioId = await this.#voice(() => this.runner.run(scope.context, (repositories) => repositories.voice.claimedSpeech(actionId)));
    if (audioId === null) return null;
    return this.voice.audio.read(speechObjectKey(scope.context.organizationId, scope.context.environmentIds[0]!, audioId));
  }

  /**
   * A board's voice: a recording the board made while listening was allowed. Refused unless the owner's Listen_Switch is
   * on at this moment, it is raw 16-bit mono PCM at 16 kHz of at most 15 seconds, and no other recording of this board is
   * being transcribed. Accepted, it is transcribed in memory, after the reply (`done`): with words, one Observation from
   * the board's own device reaches its Mate; with none, nothing does. The audio is written nowhere unless the owner
   * turned Keep_Audio on, and neither it nor its words are logged.
   */
  async hear(token: string | undefined, contentType: string | undefined, audio: Uint8Array): Promise<Readonly<{ done: Promise<HeardResult> }>> {
    const scope = await this.#authenticate(token, "observation_ingest");
    const voice = this.voice;
    if (voice?.speech === undefined) throw new ControllerError("invalid_input", "This server doesn't take recordings.");
    if (!RECORDING_TYPE.test((contentType ?? "").replace(/\s+/gu, ""))) {
      throw new ControllerError("invalid_input", "A recording is sent as audio/L16;rate=16000: raw 16-bit mono PCM at 16 kHz.");
    }
    if (audio.byteLength < 2 || audio.byteLength > MAX_RECORDING_BYTES || audio.byteLength % 2 !== 0) {
      throw new ControllerError("invalid_input", "A recording is at most 15 seconds of 16-bit audio.");
    }
    const settings = await this.#voice(() => this.runner.run(scope.context, (repositories) => repositories.voice.boardSettings()));
    if (!settings.listen.present || !settings.listen.enabled || settings.listen.capability === null) {
      throw new ControllerError("invalid_input", "Listening is turned off by the owner, so the recording was not taken.");
    }
    // What a board hears is only for the Mate whose Body it is; a device with no Mate takes no recording.
    if (!settings.embodied) throw new ControllerError("invalid_input", "This device is no Mate's Body, so the recording was not taken.");
    if (this.#hearing.has(scope.providerId)) throw new ControllerError("busy", "Another recording from this board is still being heard.");
    this.#hearing.add(scope.providerId);
    const capability = settings.listen.capability;
    // In `always`, a phrase is for the Mate only when it names the Mate, as a person wakes a speaker by its name; held
    // to the button, the press is the call.
    const nameNeeded = settings.listening === "always" ? settings.mateName ?? "" : null;
    const done = this.#transcribe(scope, voice, voice.speech, capability, settings.keepAudio, audio, nameNeeded)
      .catch((error: unknown) => {
        voice.log?.(`Speech: a recording was dropped (${error instanceof Error ? error.name : "unknown"}).`);
        return { observationId: null } as HeardResult;
      })
      .finally(() => { this.#hearing.delete(scope.providerId); });
    return { done };
  }

  readonly #hearing = new Set<string>();

  async #transcribe(scope: DeviceScope, voice: BoardVoice, speech: SpeechService, capability: string, keep: boolean,
    audio: Uint8Array, nameNeeded: string | null): Promise<HeardResult> {
    const words = await speech.transcribe(audio, nameNeeded === null || nameNeeded === "" ? {} : { names: [nameNeeded] });
    if (words === null || words.trim() === "") return { observationId: null };
    // A phrase that doesn't name the Mate is dropped here, before anything is kept, and nothing about it is logged.
    if (nameNeeded !== null && !namesTheMate(words, nameNeeded)) return { observationId: null };
    const heardAt = new Date();
    let keptAudioId: string | undefined;
    if (keep) {
      keptAudioId = randomUUID();
      const objectKey = keptAudioObjectKey(scope.context.organizationId, scope.context.environmentIds[0]!, keptAudioId);
      await voice.audio.put(objectKey, audio);
      const id = keptAudioId;
      await this.runner.run({ ...scope.context, operation: "media_upload" }, (repositories) => repositories.controller.registerAudio({
        mediaId: id, objectKey, byteSize: audio.byteLength, sha256: createHash("sha256").update(audio).digest("hex"), capturedAt: heardAt,
      }));
    }
    const said = words.replace(/\s+/gu, " ").trim().slice(0, 1_000);
    const result = await this.observeFor(scope, {
      key: `heard-${randomUUID()}`,
      observationType: capability,
      at: heardAt.toISOString(),
      fact: {
        capability,
        // The words are kept out of the summary, which other places show; only the Mate is given them, labelled as the
        // speech service's: what a person said as it made it out, never certainly their words.
        summary: "Someone spoke to the board.",
        // The mark that keeps it out of every view but its own Mate's, whatever later happens to the device's parts.
        heard: true,
        words: said,
        seconds: recordingSeconds(audio.byteLength),
        madeBy: "speech-service",
        ...(keptAudioId === undefined ? {} : { keptAudioId }),
      },
      mediaIds: [],
    }, true);
    return { observationId: result.observation.id };
  }

  async #voice<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (error) {
      if (error instanceof VoiceError && error.code !== "not_allowed") throw new ControllerError("invalid_input", error.message);
      throw error;
    }
  }

  /** A still the board took of what its device sees; returns the id to put on an Observation. */
  async addStill(token: string | undefined, jpeg: Uint8Array): Promise<string> {
    this.#checkStill(jpeg);
    return this.addStillFor(await this.#authenticate(token, "media_upload"), jpeg);
  }

  #checkStill(jpeg: Uint8Array): StillStore {
    if (this.stills === undefined) throw new ControllerError("invalid_input", "This server doesn't keep pictures.");
    if (jpeg.length < 100 || jpeg.length > MAX_STILL_BYTES || jpeg[0] !== 0xff || jpeg[1] !== 0xd8) {
      throw new ControllerError("invalid_input", "A still must be a JPEG of at most 1.5 MB.");
    }
    return this.stills;
  }

  /** The same, for a device already authenticated; the scope's operation must be media_upload. */
  async addStillFor({ context }: DeviceScope, jpeg: Uint8Array): Promise<string> {
    const stills = this.#checkStill(jpeg);
    const mediaId = randomUUID();
    const objectKey = `org/${context.organizationId}/env/${context.environmentIds[0]}/stills/${mediaId}.jpg`;
    await stills.put(objectKey, jpeg);
    await this.runner.run(context, (repositories) => repositories.controller.registerStill({
      mediaId, objectKey, byteSize: jpeg.length, sha256: createHash("sha256").update(jpeg).digest("hex"), capturedAt: new Date(),
    }));
    return mediaId;
  }

  /** When the device's own Observation arrived, read under the Gateway's context so row security applies; null if not its own. */
  async observationArrival({ context }: DeviceScope, observationId: string, providerId: string): Promise<Date | null> {
    return this.runner.run(context, (repositories) => repositories.controller.observationArrival(observationId, providerId));
  }

  async addClipFor(
    { context }: DeviceScope, mp4: Uint8Array, observationId?: string, capturedOffsetSeconds?: number, capturedAt = new Date(),
  ): Promise<string> {
    if (this.stills === undefined) throw new ControllerError("invalid_input", "This server doesn't keep media.");
    if (mp4.length === 0) throw new ControllerError("invalid_input", "A clip must not be empty.");
    const mediaId = randomUUID();
    const objectKey = `org/${context.organizationId}/env/${context.environmentIds[0]}/clips/${mediaId}.mp4`;
    await this.stills.put(objectKey, mp4, "video/mp4");
    await this.runner.run(context, (repositories) => repositories.controller.registerClip({
      mediaId, objectKey, byteSize: mp4.length, sha256: createHash("sha256").update(mp4).digest("hex"),
      capturedAt, ...(observationId !== undefined ? { observationId } : {}),
      ...(capturedOffsetSeconds !== undefined ? { capturedOffsetSeconds } : {}),
    }));
    return mediaId;
  }

  async pair(input: Readonly<{ code?: unknown; board?: unknown; host?: unknown; login?: unknown }>): Promise<PairedController> {
    const code = typeof input.code === "string" ? input.code.trim() : "";
    if (code.length < 16 || code.length > 64) throw new ControllerError("invalid_input", "That code has expired or was already used.");
    const token = randomBytes(32).toString("base64url");
    let row: { world_name: string; device_alias: string; held: boolean } | undefined;
    try {
      const result = await this.database.query<{ world_name: string; device_alias: string; held: boolean }>(
        "SELECT world_name, device_alias, held FROM app.pair_controller($1, $2, $3, $4, $5)",
        [Buffer.from(sha256(code)), Buffer.from(sha256(token)), shortText(input.board, 120),
         matching(input.host, HOST, 64), matching(input.login, LOGIN, 32)],
      );
      row = result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "22023") {
        throw new ControllerError("invalid_input", "That code has expired or was already used. Press Connect on the device card for a new one.");
      }
      throw error;
    }
    if (row === undefined) throw new Error("Pairing returned no device");
    return { token, worldName: row.world_name, deviceAlias: row.device_alias, held: row.held === true };
  }

  /** Whether a board is active, still waiting for the owner, or gone (refused or replaced). */
  async state(token: string | undefined): Promise<"active" | "held" | "gone"> {
    if (token === undefined || token.length < 32 || token.length > 128) return "gone";
    const result = await this.database.query<{ state: string }>(
      "SELECT app.controller_state($1) AS state", [Buffer.from(sha256(token))]);
    const state = result.rows[0]?.state;
    return state === "active" || state === "held" ? state : "gone";
  }

  async recognition(token: string | undefined): Promise<readonly RecognitionRule[]> {
    const { context } = await this.#authenticate(token);
    return this.runner.run(context, (repositories) => repositories.controller.recognition());
  }

  async report(token: string | undefined, body: unknown): Promise<void> {
    await this.reportFor(await this.#authenticate(token), parseInventory(body));
  }

  /** Records what a device's reporter found, for a device already authenticated. */
  async reportFor({ context, providerId }: DeviceScope, inventory: DeviceInventory, presets?: readonly CameraPreset[]): Promise<void> {
    await this.runner.run(context, async (repositories) => {
      await repositories.controller.report(providerId, inventory);
      // Steer gateway cameras: a camera's own presets, read with its checks, in the same transaction.
      if (presets !== undefined) await repositories.deviceActions.recordPresets(providerId, presets);
    });
  }

  /**
   * An Observation from the board's own device, such as the state of the
   * Roomba it rides on. The device is always the one the board was paired
   * to; the board can't name another.
   */
  async observe(token: string | undefined, body: unknown): Promise<ObservationIngestResult> {
    return this.observeFor(await this.#authenticate(token, "observation_ingest"), body);
  }

  /** The same, for a device already authenticated; the scope's operation must be observation_ingest. */
  async observeFor({ context, providerId, source = "controller" }: DeviceScope, body: unknown,
    transcribed = false): Promise<ObservationIngestResult> {
    const input = parseControllerObservation(body);
    // What a board heard reaches Animates only as a recording, which the server checks and transcribes itself: a board
    // or a Gateway never sends it as words, so it can never get round the owner's switch, the Mate or the labels.
    if (!transcribed) {
      const heard = input.fact.heard === true || input.fact.madeBy === "speech-service"
        || (await this.runner.run(context, (repositories) => repositories.voice.heardCapabilities(providerId))).includes(input.observationType);
      if (heard) throw new ControllerError("invalid_input", "What a board hears is sent as a recording, never as words.");
    }
    try {
      return await new ObservationIngestService(this.runner).ingest(context, {
        schemaVersion: 1,
        idempotencyKey: `${source}:${context.principalId}:${input.key}`,
        providerId,
        providerKind: "installed_device",
        sourceIdentity: `${source}:${context.principalId}`,
        sourceTimeStatus: "available",
        sourceTime: input.sourceTime,
        observationType: input.observationType,
        fact: input.fact,
        mediaIds: input.mediaIds,
      });
    } catch (error) {
      if (error instanceof ObservationIngestError && error.code !== "principal_not_authorized") {
        throw new ControllerError("invalid_input", error.code === "idempotency_conflict"
          ? "That report was already sent with different contents."
          : error.message);
      }
      throw error;
    }
  }

  /** The next approved action for the board's own device, claimed once; null when there is none. */
  /**
   * The board claims its next action. With `wait` (0 to 20 seconds; anything else is no wait), it is a long poll (A Mate
   * knows its Body, Requirement 7.3): the server looks again every half second, each look its own transaction with no
   * lock held between, until one is found or the time is up, so a line queued while the board waits is claimed at once.
   * A look that fails mid-wait answers as nothing found, and the board waits as it always has. Older boards send no
   * `wait` and are answered at once, as before. Once `gone` is aborted (the board's connection closed), no further look
   * is made, so nothing is claimed for a board that is no longer listening. `only` ("speak" or "other") limits the claim
   * to Speak_Actions or to everything else, for a board that runs a speech loop beside its main one (board 0.6.0, which
   * starts it only when its voice settings say `speechClaim`); anything else claims as before.
   */
  async claimAction(token: string | undefined, wait?: unknown, gone?: AbortSignal, only?: unknown): Promise<ClaimedDeviceAction | null> {
    const scope = await this.#authenticate(token, "action_claim");
    const which: ClaimKind | undefined = only === "speak" || only === "other" ? only : undefined;
    const seconds = typeof wait === "number" && Number.isFinite(wait) ? Math.min(CLAIM_WAIT_MAX_SECONDS, Math.max(0, wait)) : 0;
    const deadline = this.clock() + seconds * 1_000;
    let first = true;
    for (;;) {
      if (gone?.aborted === true) return null;
      let found: ClaimedDeviceAction | null;
      try {
        found = await this.claimActionFor(scope, which);
      } catch (error) {
        if (first) throw error;
        return null;
      }
      first = false;
      if (found !== null || this.clock() + CLAIM_LOOK_MS > deadline) return found;
      await this.pause(CLAIM_LOOK_MS);
    }
  }

  /** The same, for a device already authenticated; the scope's operation must be action_claim. */
  async claimActionFor({ context }: DeviceScope, which?: ClaimKind): Promise<ClaimedDeviceAction | null> {
    return this.runner.run(context, (repositories) => (which === undefined ? repositories.deviceActions.claimNext() : repositories.deviceActions.claimNext(which)));
  }

  /** The movement settings a board should apply for its own device, and no other. */
  async movementConfiguration(token: string | undefined): Promise<ControllerMovementConfiguration> {
    const { context } = await this.#authenticate(token);
    const state = await this.runner.run(context, (repositories) => repositories.movementCapability.controllerState());
    if (state === null) throw new ControllerError("invalid_input", "This board's device has no movement settings.");
    return controllerMovementConfiguration(state);
  }

  /** The return policy and owner choices a board should apply for its own device, and no other. */
  async returnPolicyConfiguration(token: string | undefined): Promise<ControllerReturnConfiguration> {
    const { context } = await this.#authenticate(token);
    const state = await this.runner.run(context, (repositories) => repositories.returnPolicy.controllerState());
    if (state === null) throw new ControllerError("invalid_input", "This board has no installed device.");
    return controllerReturnConfiguration(state);
  }

  /** The board's Safe Return Home status, as it says it is; the cloud gains no authority from it. */
  async reportReturnStatus(token: string | undefined, body: unknown): Promise<void> {
    const { context } = await this.#authenticate(token);
    try {
      await this.runner.run(context, async (repositories) => {
        const state = await repositories.returnPolicy.controllerState();
        const policy = state === null ? null : returnPolicyFor(state.modelSlug);
        if (policy === null) throw new ControllerError("invalid_input", "This board's device has no return policy.");
        const report = parseControllerReturnStatus(body, policy);
        await repositories.returnPolicy.reportStatus(report.appliedRevision, report.status);
      });
    } catch (error) {
      if (error instanceof ReturnPolicyInputError) throw new ControllerError("invalid_input", error.message);
      if (error instanceof ReturnPolicyError && error.code !== "not_allowed") throw new ControllerError("invalid_input", error.message);
      throw error;
    }
  }

  /** What the board applied and how ready it is. Only the revision the owner wants now is ever applied. */
  async reportMovementStatus(token: string | undefined, body: unknown): Promise<void> {
    const { context } = await this.#authenticate(token);
    try {
      await this.runner.run(context, async (repositories) => {
        const state = await repositories.movementCapability.controllerState();
        const policy = state === null ? null : movementPolicyFor(state.modelSlug);
        if (policy === null) throw new ControllerError("invalid_input", "This board's device has no bounded movement.");
        await repositories.movementCapability.reportStatus(parseControllerMovementStatus(body, policy));
      });
    } catch (error) {
      if (error instanceof MovementCapabilityInputError) throw new ControllerError("invalid_input", error.message);
      if (error instanceof MovementCapabilityError && error.code !== "not_allowed") throw new ControllerError("invalid_input", error.message);
      throw error;
    }
  }

  /** How a claimed action went, as the board saw it. */
  async finishAction(token: string | undefined, actionId: unknown, body: unknown): Promise<void> {
    await this.finishActionFor(await this.#authenticate(token, "action_result"), actionId, body);
  }

  /** The same, for a device already authenticated; the scope's operation must be action_result. */
  async finishActionFor({ context }: DeviceScope, actionId: unknown, body: unknown): Promise<void> {
    const input = (body ?? {}) as Record<string, unknown>;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
    const sent = input.sent === "sent" || input.sent === "not_sent" || input.sent === "uncertain" ? input.sent : null;
    // The board's own word is kept for older programs and never refused; the server decides the outcome from the evidence.
    const said = input.outcome === "successful" || input.outcome === "failed" || input.outcome === "inconclusive" ? input.outcome : undefined;
    const given = input.response !== null && typeof input.response === "object" && !Array.isArray(input.response)
      ? input.response as Record<string, unknown> : {};
    // The device's own before-and-after reading, only in the shape the classifier reads; a malformed one is dropped.
    const { evidence, ...rest } = given;
    const response = evidence === undefined || validDeviceEvidence(evidence) === null ? rest : { ...rest, evidence };
    if (typeof actionId !== "string" || !uuid.test(actionId) || typeof input.claimId !== "string" || !uuid.test(input.claimId)
        || sent === null || JSON.stringify(response).length > 4_000) {
      throw new ControllerError("invalid_input", "That isn't a result for an action.");
    }
    try {
      await this.runner.run(context, (repositories) =>
        repositories.deviceActions.finish(actionId, input.claimId as string, { sent, ...(said === undefined ? {} : { outcome: said }), response }));
    } catch (error) {
      if (error instanceof DeviceActionError && error.code !== "not_allowed") throw new ControllerError("invalid_input", error.message);
      throw error;
    }
  }

  async #authenticate(
    token: string | undefined,
    operation: "controller_report" | "observation_ingest" | "action_claim" | "action_result" | "media_upload" = "controller_report",
  ): Promise<DeviceScope> {
    if (token === undefined || token.length < 32 || token.length > 128) {
      throw new ControllerError("unauthenticated", "This board isn't paired. Run the line from the device card again.");
    }
    const result = await this.database.query<{ principal_id: string; organization_id: string; environment_id: string; provider_id: string }>(
      "SELECT principal_id, organization_id, environment_id, provider_id FROM app.resolve_controller($1)",
      [Buffer.from(sha256(token))],
    );
    const row = result.rows[0];
    if (row === undefined || result.rows.length !== 1) {
      throw new ControllerError("unauthenticated", "This board isn't paired any more. Press Reconnect on the device card.");
    }
    return {
      providerId: row.provider_id,
      context: {
        principalId: row.principal_id,
        principalType: "environment_gateway",
        organizationId: row.organization_id,
        environmentIds: [row.environment_id],
        operation,
      },
    };
  }
}

const OBSERVATION_TYPE = /^[a-z0-9-]+(\.[a-z0-9-]+)*$/u;
const REPORT_KEY = /^[A-Za-z0-9:._-]{1,120}$/u;
/** Room for a short run's path; a board sends facts, not media. */
const MAX_FACT_BYTES = 24 * 1024;

/** Validates an Observation a board sent. It is untrusted input, so everything is bounded. */
export function parseControllerObservation(body: unknown): Readonly<{
  key: string;
  observationType: string;
  sourceTime: string;
  fact: Record<string, unknown>;
  mediaIds: readonly string[];
}> {
  const input = (body ?? {}) as Record<string, unknown>;
  const key = typeof input.key === "string" && REPORT_KEY.test(input.key) ? input.key : null;
  if (key === null) throw new ControllerError("invalid_input", "Each report needs a short key, unique to it.");
  const observationType = typeof input.observationType === "string" && input.observationType.length <= 80
    && OBSERVATION_TYPE.test(input.observationType) ? input.observationType : null;
  if (observationType === null) throw new ControllerError("invalid_input", "observationType must be a dotted name such as local.telemetry.robot-state.");
  const at = typeof input.at === "string" ? new Date(input.at) : new Date(Number.NaN);
  if (Number.isNaN(at.valueOf())) throw new ControllerError("invalid_input", "at must be when the board saw it, as an ISO time.");
  const fact = input.fact;
  if (fact === null || typeof fact !== "object" || Array.isArray(fact)) {
    throw new ControllerError("invalid_input", "fact must be an object.");
  }
  if (Buffer.byteLength(JSON.stringify(fact), "utf8") > MAX_FACT_BYTES) {
    throw new ControllerError("invalid_input", "That report is too large.");
  }
  const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
  const mediaIds = Array.isArray(input.mediaIds)
    ? [...new Set(input.mediaIds.filter((id): id is string => typeof id === "string" && uuid.test(id)))].slice(0, 4)
    : [];
  return { key, observationType, sourceTime: at.toISOString(), fact: fact as Record<string, unknown>, mediaIds };
}

const SLUG = /^[a-z0-9-]{1,80}$/u;
const HOST = /^[A-Za-z0-9][A-Za-z0-9.-]*$/u;
const LOGIN = /^[A-Za-z0-9._-]+$/u;

function matching(value: unknown, pattern: RegExp, max: number): string | null {
  return typeof value === "string" && value.length <= max && pattern.test(value) ? value : null;
}
const CAPABILITY = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/u;
const FACINGS = new Set(["forward", "rear", "left", "right", "up", "down"]);
const VIA = new Set(["board", "camera", "usb", "i2c", "one-wire", "serial", "gpio", "wifi", "audio", "other"]);

/** Validates what a board sent. It is untrusted input, so everything is bounded. */
export function parseInventory(body: unknown): DeviceInventory {
  const input = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(input.parts) || input.parts.length > 16) {
    throw new ControllerError("invalid_input", "An inventory lists at most 16 parts.");
  }
  const parts = input.parts.map((item): InventoryPart => {
    const part = (item ?? {}) as Record<string, unknown>;
    const model = typeof part.model === "string" && SLUG.test(part.model) ? part.model : null;
    const candidates = Array.isArray(part.candidates)
      ? part.candidates.filter((slug): slug is string => typeof slug === "string" && SLUG.test(slug)).slice(0, 4)
      : [];
    const via = typeof part.via === "string" && VIA.has(part.via) ? part.via : "other";
    const checks = Array.isArray(part.checks)
      ? part.checks.slice(0, 8).flatMap((entry): InventoryPart["checks"][number][] => {
          const check = (entry ?? {}) as Record<string, unknown>;
          if (typeof check.capability !== "string" || !CAPABILITY.test(check.capability) || check.capability.length > 80) return [];
          const ok = check.ok === true;
          const said = check.reason;
          const reason = !ok && (said === "unreachable" || said === "login") ? { reason: said as "unreachable" | "login" } : {};
          return [{ capability: check.capability, ok, result: shortText(check.result, 200) ?? "", ...reason }];
        })
      : [];
    // Not in the signature: turning the camera round changes how the Mate moves, not what the board has.
    const facing = via === "camera" && typeof part.facing === "string" && FACINGS.has(part.facing)
      ? { facing: part.facing as NonNullable<InventoryPart["facing"]> } : {};
    return { model, candidates: model === null ? candidates : [], description: shortText(part.description, 200) ?? "", via, checks, ...facing };
  });
  // What is attached only, never a check or its result: a flaky check must not ask the owner again.
  const signature = parts
    .map((part) => [part.via, part.model ?? `?${part.candidates.join("|")}`, part.model === null ? part.description : ""].join(":"))
    .sort()
    .join("\n");
  return {
    board: shortText(input.board, 120),
    agentVersion: shortText(input.agentVersion, 20),
    parts,
    signature: sha256(signature).toString("hex"),
  };
}

export function shortText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // Control characters have no place in what an owner reads.
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
  return text.length === 0 ? null : text.slice(0, max);
}

export function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}
