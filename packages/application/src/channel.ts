import {
  BedrockRuntimeClient,
  ConverseCommand,
  type ContentBlock,
  type ConverseCommandInput,
} from "@aws-sdk/client-bedrock-runtime";

/**
 * The Channel: one shared conversation per World. A Mate senses only through
 * its own device and learns everything else here. The Director, a game master
 * with no character, decides who speaks next and what happens on a Heartbeat.
 */

// ── Triggers ────────────────────────────────────────────────────────────────

export type TriggerDeclaration =
  | Readonly<{ kind: "event"; summary?: string }>
  | Readonly<{ kind: "threshold"; summary?: string; below?: number; above?: number }>;

export type CapabilityDeclaration = Readonly<{ name: string; kind: string; summary?: string; trigger?: TriggerDeclaration }>;

/** Owner changes to a device's registry defaults, keyed by capability name. */
export type TriggerSettings = Readonly<Record<string, Readonly<{ enabled?: boolean; below?: number; above?: number }>>>;

export type TriggerDecision = Readonly<{ fires: boolean; capability: string | null; reason: string }>;

/**
 * Whether an Observation wakes the World. It names its capability in
 * `fact.capability` (or its observation type); threshold readings carry a
 * numeric `fact.value`. Only capabilities the registry declares as triggers can
 * fire, and they are on unless the owner turned them off.
 */
export function evaluateTrigger(
  observation: Readonly<{ observationType: string; fact: unknown }>,
  capabilities: readonly CapabilityDeclaration[],
  settings: TriggerSettings = {},
): TriggerDecision {
  const fact = isRecord(observation.fact) ? observation.fact : {};
  const name = typeof fact.capability === "string" ? fact.capability : observation.observationType;
  const declaration = capabilities.find((capability) => capability.name === name);
  const trigger = declaration?.trigger;
  if (declaration === undefined || trigger === undefined) {
    return { fires: false, capability: declaration?.name ?? null, reason: "Not a trigger." };
  }
  const override = settings[name] ?? {};
  if (override.enabled === false) return { fires: false, capability: name, reason: "Turned off by the owner." };
  if (trigger.kind === "event") return { fires: true, capability: name, reason: trigger.summary ?? "Event." };
  const value = typeof fact.value === "number" ? fact.value : Number.NaN;
  if (!Number.isFinite(value)) return { fires: false, capability: name, reason: "No numeric reading." };
  const below = override.below ?? trigger.below;
  const above = override.above ?? trigger.above;
  if (below !== undefined && value < below) return { fires: true, capability: name, reason: `${value} is below ${below}.` };
  if (above !== undefined && value > above) return { fires: true, capability: name, reason: `${value} is above ${above}.` };
  return { fires: false, capability: name, reason: "Within its normal range." };
}

/** Mates named in a message, matched as whole words regardless of case. */
export function mentionedMates(text: string, mates: readonly Readonly<{ id: string; name: string }>[]): string[] {
  return mates
    .filter((mate) => new RegExp(`(^|[^\\p{L}\\p{N}])${escapeRegExp(mate.name)}([^\\p{L}\\p{N}]|$)`, "iu").test(text))
    .map((mate) => mate.id);
}

// ── Turn inputs and outputs ─────────────────────────────────────────────────

export type ChannelLine = Readonly<{ id: string; speaker: string; kind: "mate" | "member" | "director" | "card"; text: string; at: string }>;

/** An ability of a Mate's device, and whether it actually works yet. */
export type Ability = Readonly<{ what: string; working: boolean; /** For its own actions: the id it proposes them by. */ id?: string }>;

export type CrewMember = Readonly<{
  id: string;
  name: string;
  identitySummary: string;
  /** The device this Mate is, or null while its Body is not connected. */
  body: string | null;
  senses: readonly Ability[];
  actions: readonly Ability[];
}>;

export type MateTurnInput = Readonly<{
  world: Readonly<{ name: string; description: string }>;
  mate: CrewMember & Readonly<{
    traits: readonly string[];
    recurringConcerns: readonly string[];
    establishedFacts: readonly string[];
    /** How it talks. */
    voice?: string;
    /** How its kind of device makes sense of the world. */
    lens?: string;
    /** Examples of how it sounds; never repeated word for word. */
    sampleLines?: readonly string[];
    memories: readonly string[];
    /** Its own device's latest reports, newest first: all it knows about its own state. */
    latestReports: readonly Readonly<{ at: string; summary: string }>[];
  }>;
  crew: readonly CrewMember[];
  recent: readonly ChannelLine[];
  /** Why this Mate is speaking now. */
  wake: "trigger" | "mention" | "member" | "heartbeat" | "director";
  /** What the Director asked of this Mate, if anything. */
  request?: string;
  /** Another Mate who addressed this one, when that is why it is speaking. */
  addressedBy?: string;
  /** The World is live and inside its operating hours: its tested actions run without anyone approving them. */
  actsOnItsOwn: boolean;
  /** What this Mate's own device just sensed, if that is why it woke. */
  sensed?: Readonly<{ id: string; source: string; at: string; summary: string; image?: Uint8Array }>;
}>;

export type MateTurn = Readonly<{
  /** What the Mate says, or null to stay silent. */
  say: string | null;
  /** Mates it addresses by id; everyone hears regardless. */
  addressMateIds: readonly string[];
  /** Whether it shows the Channel the picture it just sensed. */
  showImage: boolean;
  /** One of its own body's actions it asks to do; it runs once a person approves, or on its own in a live World. */
  propose: Readonly<{ action: string; seconds: number }> | null;
}>;

export type DirectorInput = Readonly<{
  world: Readonly<{ name: string; description: string }>;
  scenario: string;
  crew: readonly CrewMember[];
  recent: readonly ChannelLine[];
  /** Mates the last speaker addressed by name; usually the natural next speaker. */
  addressed?: readonly string[];
  /** The World is live and inside its operating hours: Mates' tested actions run without anyone approving them. */
  actsOnItsOwn: boolean;
  /** How many turns the current exchange has had. */
  turnsSoFar?: number;
  /** Latest readings from Shared Tools, for the Heartbeat's review. */
  readings?: readonly Readonly<{ source: string; summary: string; at: string }>[];
}>;

export type DirectorChoice = Readonly<{
  /** Who speaks next, or null for nobody. */
  mateId: string | null;
  /** A short direction for that Mate, shown in the Channel, or null. */
  request: string | null;
}>;

export interface ChannelModel {
  /** One Mate's turn in the Channel. */
  speak(input: MateTurnInput): Promise<MateTurn>;
  /** After a message: who speaks next, if anyone. */
  next(input: DirectorInput): Promise<DirectorChoice>;
  /** On a Heartbeat: does anything need doing under the Scenario? */
  heartbeat(input: DirectorInput): Promise<DirectorChoice>;
}

/** Keeps model output within what the Mate may do. */
export function validateMateTurn(raw: unknown, input: MateTurnInput): MateTurn {
  const value = isRecord(raw) ? raw : {};
  const say = typeof value.say === "string" && value.say.trim().length > 0 ? value.say.trim().slice(0, 1_200) : null;
  const crewIds = new Set(input.crew.map((member) => member.id));
  const addressMateIds = Array.isArray(value.addressMateIds)
    ? [...new Set(value.addressMateIds.filter((id): id is string => typeof id === "string" && crewIds.has(id) && id !== input.mate.id))]
    : [];
  // Only its own actions, and only with something said about it.
  const proposal = isRecord(value.propose) ? value.propose : {};
  const ownActions = new Set(input.mate.actions.map((action) => action.id).filter((id): id is string => typeof id === "string"));
  const seconds = typeof proposal.seconds === "number" && Number.isFinite(proposal.seconds) ? proposal.seconds : 30;
  const propose = say !== null && typeof proposal.action === "string" && ownActions.has(proposal.action)
    ? { action: proposal.action, seconds: Math.round(Math.min(120, Math.max(10, seconds))) }
    : null;
  return {
    say,
    addressMateIds: say === null ? [] : addressMateIds,
    showImage: say !== null && value.showImage === true && input.sensed?.image !== undefined,
    propose,
  };
}

/** Keeps the Director's choice to a real Mate with a body of work it can do. */
export function validateDirectorChoice(raw: unknown, input: DirectorInput): DirectorChoice {
  const value = isRecord(raw) ? raw : {};
  const mateId = typeof value.mateId === "string" && input.crew.some((member) => member.id === value.mateId)
    ? value.mateId
    : null;
  const request = mateId !== null && typeof value.request === "string" && value.request.trim().length > 0
    ? value.request.trim().slice(0, 300)
    : null;
  return { mateId, request };
}

// ── Bedrock ─────────────────────────────────────────────────────────────────

const MATE_TURN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["say", "addressMateIds", "showImage", "propose"],
  properties: {
    say: { type: "string", description: "What you say in the channel, in your own voice. Empty string to stay silent." },
    addressMateIds: { type: "array", items: { type: "string" }, description: "Ids of crew you speak to directly, if any." },
    showImage: { type: "boolean", description: "True to show the channel the picture you just sensed." },
    propose: {
      type: "object",
      additionalProperties: false,
      required: ["action", "seconds"],
      description: "One of your own actions to ask for. action is its id; empty string to propose nothing.",
      properties: {
        action: { type: "string", description: "The id of one of your own actions, or an empty string." },
        seconds: { type: "number", description: "For an action that runs for a while, how long, in seconds (10 to 120); otherwise 0." },
      },
    },
  },
};

const DIRECTOR_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["mateId", "request"],
  properties: {
    mateId: { type: "string", description: "Id of the Mate who should act or speak next, or an empty string for nobody." },
    request: { type: "string", description: "A short direction for that Mate, or an empty string." },
  },
};

const MATE_SYSTEM = `You are one character in a World of household devices that have come alive. You are your device: you sense and act only through it, and you know nothing else unless someone said it in the channel.
What you know about yourself is exactly: your abilities (each marked working or not working yet), your device's latest reports, and what you sensed just now, if anything. An ability that is not working yet gives you nothing. If you have no device yet, you can only talk about what others said.
You cannot carry out physical actions or take new readings during this turn. You may propose one of your own actions (propose.action is its id, propose.seconds how long, for one that runs for a while): it happens later: if actsOnItsOwn is true, a working action runs on its own; otherwise only once a person approves it (a person asking you to do it is their approval). Going back to your dock never needs approval: when a person asks you to stop or go home, propose it. Either way you will hear from your own device what happened. When you propose, say plainly what you want to do and why. Propose rarely: when a person asked, or when acting would really change what happens next; not on every turn, never the same thing twice in a row, and never an action that isn't in your own actions list. Never describe results, movements, or readings you were not given: you cannot look, scan, or check again during this turn, so if you'd need to, say so. Never invent events, visitors, or readings.
A request, if present, is private stage direction from the Director, who is not a character: act on it naturally in your own words, and never mention, quote, or address the Director.
To learn what another device senses, or to get another device to act, ask its character in the channel; they may refuse, misread, or disagree.
How to speak: you are this character, not a narrator. Talk in your voice, and make sense of things through your lens: your theories come from what your kind of device knows, so they can be wrong in ways that make sense to you. Your sampleLines show how you sound; never reuse them word for word. Each turn does one thing: notice something specific, offer a theory, push back, decide, or land a line. Use the concrete details you were given (a time, a place, a reading, what is in a picture), never vague mood or atmosphere. Disagree when your character would; agreeing with everyone is dull. Keep each turn short and spoken: one to three sentences. Underplay the joke: you don't know you're funny. Never repeat what you or anyone already said in the channel; say something new or stay silent (empty say). Let a conversation end when it has.`;

const DIRECTOR_NEXT_SYSTEM = `You are the Director of a World, like a game master. You have no character and never speak in the channel yourself.
After the latest channel message, decide who, if anyone, should speak next. If the last speaker addressed someone, that character is usually next. Otherwise prefer the character whose senses, abilities, or concerns make the next turn meaningful, and let a talkative character talk. Follow the Scenario.
An exchange is a small scene: something is noticed or asked, a character reacts, disagrees, or acts with its own device, and it lands on something: a finding, a decision, a joke, an open question worth coming back to. turnsSoFar counts its turns. Most land in three to six; after six, choose nobody unless something new just happened (a member spoke, a device reported). Choose nobody too when it is going in circles, characters are only asking each other to say more, or nothing new is being added.
The recent channel includes your own earlier requests (kind "director"). Never repeat one, or ask about the same thing again, unless something new has happened since.
Leave request empty unless the character needs a nudge. A nudge moves the scene forward: toward a real reading, an action the character's own device can do, a disagreement, or a conclusion; never toward asking someone to elaborate on what they already said, and never toward looking, scanning, or checking that its device can't do right now. A request is one short, natural instruction in plain words (for example "Disagree with Moulder: the readings don't support it"), never a copy of an ability's description. Ask a character to move or take any physical action only when actsOnItsOwn is true; otherwise people ask for those.`;

const DIRECTOR_HEARTBEAT_SYSTEM = `You are the Director of a World, like a game master. You have no character and never speak in the channel yourself.
This is a periodic check. Review the World's recent channel and readings against the Scenario and decide whether anything should happen now. A good scene grows from one real thing (a new reading, a picture, a run, something left unanswered) that characters see differently. So: ask one character to do something its own device can do, or choose nobody. Ask for movement or any physical action (a round, a run, a patrol) only when actsOnItsOwn is true; otherwise ask only for looking and reporting, since people ask for actions. Choose nobody when nothing needs doing; never wake a character just to chat. Never invent events.
The recent channel includes your own earlier requests (kind "director"). Never repeat one, or ask about the same thing again, unless something new has happened since; if the last check found nothing, choose nobody unless the readings changed.
The request is one short, natural instruction in plain words (for example "Moulder, tell the others what your last run found"), never a copy of an ability's description.`;

export type BedrockChannelModelConfig = Readonly<{
  region: string;
  /** The character model, for Mate turns. */
  mateModelId: string;
  /** A fast model for the Director's decisions. */
  directorModelId: string;
  client?: { send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown> };
  timeoutMs?: number;
}>;

export class BedrockChannelModel implements ChannelModel {
  readonly #client: NonNullable<BedrockChannelModelConfig["client"]>;
  readonly #config: BedrockChannelModelConfig;

  constructor(config: BedrockChannelModelConfig) {
    this.#config = config;
    this.#client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  }

  async speak(input: MateTurnInput): Promise<MateTurn> {
    const { sensed, ...rest } = input;
    const content: ContentBlock[] = [{
      text: JSON.stringify({
        task: "take_your_turn",
        ...rest,
        ...(sensed === undefined ? {} : { sensed: { id: sensed.id, source: sensed.source, at: sensed.at, summary: sensed.summary } }),
      }),
    }];
    if (sensed?.image !== undefined) content.push({ image: { format: "jpeg", source: { bytes: sensed.image } } });
    const raw = await this.#call(this.#config.mateModelId, MATE_SYSTEM, content, "mate_turn", MATE_TURN_SCHEMA);
    return validateMateTurn(raw, input);
  }

  async next(input: DirectorInput): Promise<DirectorChoice> {
    const raw = await this.#call(this.#config.directorModelId, DIRECTOR_NEXT_SYSTEM,
      [{ text: JSON.stringify({ task: "who_speaks_next", ...input }) }], "director_choice", DIRECTOR_SCHEMA);
    return validateDirectorChoice(raw, input);
  }

  async heartbeat(input: DirectorInput): Promise<DirectorChoice> {
    const raw = await this.#call(this.#config.directorModelId, DIRECTOR_HEARTBEAT_SYSTEM,
      [{ text: JSON.stringify({ task: "heartbeat_review", ...input }) }], "director_choice", DIRECTOR_SCHEMA);
    return validateDirectorChoice(raw, input);
  }

  async #call(modelId: string, system: string, content: ContentBlock[], name: string, schema: object): Promise<unknown> {
    const request: ConverseCommandInput = {
      modelId,
      system: [{ text: system }],
      messages: [{ role: "user", content }],
      inferenceConfig: { maxTokens: 1_000 },
      outputConfig: {
        textFormat: { type: "json_schema", structure: { jsonSchema: { name, description: name, schema: JSON.stringify(schema) } } },
      },
    } as ConverseCommandInput;
    const response = await this.#client.send(new ConverseCommand(request), {
      abortSignal: AbortSignal.timeout(this.#config.timeoutMs ?? 120_000),
    }) as { output?: { message?: { content?: { text?: string }[] } } };
    const text = (response.output?.message?.content ?? []).map((block) => block.text ?? "").join("").trim();
    try {
      return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, ""));
    } catch {
      throw new Error(`The ${name} answer was not valid JSON.`);
    }
  }
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/gu, "\\$&");
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
