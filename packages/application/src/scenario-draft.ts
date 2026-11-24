/**
 * A World's Scenario drafted from a brief: the owner says what the World should be like, in a line or a page, and a
 * model drafts the Scenario for them to edit. Nothing here saves anything; the owner saves it like any edit.
 */
import { MateDraftError } from "./mate-draft.js";

/** The longest Scenario the Director settings accept. */
export const SCENARIO_MAX = 2_000;

/** The longest brief accepted: a long description of the World fits. */
export const SCENARIO_BRIEF_MAX = 12_000;

/** What the owner gave, and the World as it stands. */
export type ScenarioBrief = Readonly<{
  brief: string;
  world: Readonly<{ name: string; description: string }>;
  /** The Scenario now, so a brief like "make it gentler" can rework it. Empty when there is none. */
  current: string;
  /** The World's Mates, so the Scenario fits the cast it has. */
  mates: readonly Readonly<{ name: string; identitySummary: string }>[];
}>;

/** Drafts a Scenario from a brief; one model call. Throws MateDraftError with words for the owner. */
export interface ScenarioDrafter {
  draftScenario(brief: ScenarioBrief): Promise<string>;
}

export const SCENARIO_DRAFT_SYSTEM = `You help someone write the Scenario for a World of connected devices. Each device can be a character, and the characters talk with each other and with the World's people in a shared chat about what their devices sense and do. The Scenario is read by every character before it speaks and by the World's director, which decides who answers and whether anything needs doing; it sets what the World is and the tone the characters take from it.
From their brief, which may be one line or several pages, write the Scenario. Keep everything the brief asks for, and invent only what a short brief leaves open, in the same spirit. If the brief asks to change the current Scenario, rework it and keep what the brief doesn't touch. Cover, in plain sentences:
- what kind of World this is: a story to move forward, a place to watch and report on, or both, and what the people here want from it;
- the tone: what makes it fun or worth reading, and the kind of humour, said so a writer could hit it;
- how the characters get on with each other, by name when it helps;
- what matters enough to tell the people, and what should just be let go.
Write for the characters and the director, in everyday words, as a short description, not a list of rules. Never describe devices, events or abilities the brief and the cast don't give. At most ${SCENARIO_MAX} characters.`;

/** The JSON schema the model answers in. */
export const SCENARIO_DRAFT_SCHEMA = Object.freeze({
  type: "object",
  properties: { scenario: { type: "string", maxLength: SCENARIO_MAX } },
  required: ["scenario"],
});

/** The user turn: the World, its Mates, the Scenario now and the brief, as data. */
export function scenarioDraftRequest(brief: ScenarioBrief): string {
  return JSON.stringify({
    world: brief.world,
    characters: brief.mates,
    ...(brief.current.trim() === "" ? {} : { currentScenario: brief.current }),
    brief: brief.brief,
  });
}

/** The model's answer as a Scenario within the limit; an empty one is refused. */
export function readScenarioDraft(answer: unknown): string {
  const value = typeof answer === "object" && answer !== null ? (answer as Record<string, unknown>).scenario : undefined;
  const scenario = typeof value === "string" ? value.trim().slice(0, SCENARIO_MAX).trim() : "";
  if (scenario === "") throw new MateDraftError("The draft came back empty. Try again, or say a little more.");
  return scenario;
}
