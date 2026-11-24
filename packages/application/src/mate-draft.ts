/**
 * A Mate drafted from a brief: the owner writes one line or a whole character description, and a model drafts every
 * field of the Mate page for them to edit. Nothing here saves anything; the owner saves the draft like any edit.
 */
import { CHARACTER_LIMITS } from "@dead-reckoning/domain";

/** What the owner gave, and the World the Mate will live in. */
export type MateBrief = Readonly<{
  brief: string;
  /** The name the owner already chose, if any; the draft keeps it. */
  name?: string;
  world: Readonly<{ name: string; description: string; scenario: string }>;
  /** What the Mate's device is, when the owner is drafting for one. */
  device?: string;
  /** The World's other Mates, so the draft is someone different. */
  others: readonly Readonly<{ name: string; identitySummary: string }>[];
}>;

export type MateDraft = Readonly<{
  name: string;
  identitySummary: string;
  traits: readonly string[];
  voice: string;
  background: string;
  sampleLines: readonly string[];
}>;

/** Drafts a Mate from a brief; one model call. Throws MateDraftError with words for the owner. */
export interface MateDrafter {
  draft(brief: MateBrief): Promise<MateDraft>;
}

export class MateDraftError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MateDraftError";
  }
}

/** The longest brief accepted: a long character bible for one Mate fits. */
export const MATE_BRIEF_MAX = 12_000;

export const MATE_DRAFT_SYSTEM = `You help someone create a character for a World of connected devices, where each character lives in one device (or none yet) and talks with the others and with the World's people in a shared chat.
From their brief, which may be one line or several pages, draft the character's fields. Keep everything the brief says that matters and invent only what a short brief leaves open, in the same spirit. Write for a model that will play the character, in plain words.
- name: the name the brief or the owner gives; otherwise a short, memorable one.
- identitySummary: who they are, in one or two short paragraphs: what they are, their situation, what they want, and how the others see them.
- traits: three to eight short personality traits.
- voice: how they talk: rhythm, register, habits, the kind of humour, and what they never do. Not a list of catchphrases.
- background: everything else worth knowing: history, how they see the world, relationships, running jokes to use now and then. Empty when there is nothing more.
- sampleLines: two to five short lines in their voice, each different, as examples of how they sound.
Make them distinct from the World's other characters, and suited to the World's description and scenario. Never describe abilities the device does not have.`;

/** The JSON schema the model answers in, with the page's own limits. */
export const MATE_DRAFT_SCHEMA = Object.freeze({
  type: "object",
  properties: {
    name: { type: "string", maxLength: CHARACTER_LIMITS.name },
    identitySummary: { type: "string", maxLength: CHARACTER_LIMITS.identitySummary },
    traits: { type: "array", maxItems: CHARACTER_LIMITS.traits, items: { type: "string", maxLength: CHARACTER_LIMITS.trait } },
    voice: { type: "string", maxLength: CHARACTER_LIMITS.voice },
    background: { type: "string", maxLength: CHARACTER_LIMITS.background },
    sampleLines: { type: "array", maxItems: CHARACTER_LIMITS.sampleLines, items: { type: "string", maxLength: CHARACTER_LIMITS.sampleLine } },
  },
  required: ["name", "identitySummary", "traits", "voice", "background", "sampleLines"],
});

/** The user turn: the World, the other Mates, the device and the brief, as data. */
export function mateDraftRequest(brief: MateBrief): string {
  return JSON.stringify({
    world: brief.world,
    otherCharacters: brief.others,
    ...(brief.device === undefined ? {} : { device: brief.device }),
    ...(brief.name === undefined || brief.name.trim() === "" ? {} : { name: brief.name.trim() }),
    brief: brief.brief,
  });
}

/**
 * The model's answer as a draft within the page's limits: text clipped, lists trimmed, empty items dropped. A draft
 * with no name or no "who they are" is refused, since the page needs both.
 */
export function readMateDraft(answer: unknown, chosenName?: string): MateDraft {
  const record = typeof answer === "object" && answer !== null ? answer as Record<string, unknown> : {};
  const clip = (value: unknown, max: number) => (typeof value === "string" ? value.trim().slice(0, max).trim() : "");
  const list = (value: unknown, count: number, max: number) => (Array.isArray(value) ? value : [])
    .map((item) => clip(item, max)).filter((item) => item !== "").slice(0, count);
  const name = clip(chosenName ?? "", CHARACTER_LIMITS.name) || clip(record.name, CHARACTER_LIMITS.name);
  const identitySummary = clip(record.identitySummary, CHARACTER_LIMITS.identitySummary);
  if (name === "" || identitySummary === "") throw new MateDraftError("The draft came back empty. Try again, or say a little more.");
  return {
    name,
    identitySummary,
    traits: list(record.traits, CHARACTER_LIMITS.traits, CHARACTER_LIMITS.trait),
    voice: clip(record.voice, CHARACTER_LIMITS.voice),
    background: clip(record.background, CHARACTER_LIMITS.background),
    sampleLines: list(record.sampleLines, CHARACTER_LIMITS.sampleLines, CHARACTER_LIMITS.sampleLine),
  };
}
