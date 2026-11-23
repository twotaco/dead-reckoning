/**
 * A Mate's portrait: a square picture of the Mate as a character, painted by
 * an image model in the style of the Animates homepage art, from the Mate's
 * own description and the device it is.
 */

/** Paints a portrait from a prompt and style references; returns a JPEG. */
export interface PortraitPainter {
  paint(prompt: string, styleReferences: readonly Uint8Array[]): Promise<Uint8Array>;
}

/** Thrown when the painter answers but will not paint, or fails; the message is for the owner. */
export class PortraitError extends Error {
  override readonly name = "PortraitError";
}

/** The fixed style line every portrait prompt starts with. */
export const PORTRAIT_STYLE =
  "High-end 3D animated feature-film character portrait, polished stylised realism: real materials (plastic, rubber, " +
  "glass, metal, fabric) with appealing cartoon proportions and big expressive eyes, soft global illumination, warm key " +
  "light with a cool rim light, shallow depth of field, square framing with the character centred. No text, no letters, " +
  "no numbers, no logos, no watermark, no brand names.";

const REFERENCE_NOTE =
  "The reference pictures show only the rendering style, lighting and finish to match. Do not copy their subjects.";

/** The longest prompt a portrait request sends. */
export const MAX_PORTRAIT_PROMPT = 1500;

export type PortraitSubject = Readonly<{
  name: string;
  identitySummary: string;
  traits: readonly string[];
  /** The registry model of the Mate's Body, such as "iRobot Roomba 960", or null without one. */
  deviceModel: string | null;
  /** The owner's optional note for this portrait. */
  note: string | null;
  /** The World's skin colours, for the background mood; null for the default look. */
  accent: string | null;
  background: string | null;
}>;

/** Free text from a Mate or an owner: one line, no quotes to break out of, cut to a length. */
function quoted(text: string, max: number): string {
  const clean = Array.from(text)
    .map((char) => {
      const code = char.codePointAt(0) ?? 0;
      return code < 32 || code === 127 || char === "\"" || char === "“" || char === "”" ? " " : char;
    })
    .join("")
    .replace(/\s+/gu, " ")
    .trim();
  const cut = Array.from(clean).slice(0, max).join("");
  return `"${cut}"`;
}

const HEX = /^#[0-9a-f]{6}$/iu;

/**
 * The prompt for a Mate's portrait. Always starts with the fixed style and stays under MAX_PORTRAIT_PROMPT.
 *
 * Without a note it paints the Mate from its own description and the device it is. With a note, the owner's words
 * lead: they come straight after the style, and the device and description are only a fallback for whatever the note
 * leaves open, so the picture follows what the owner asked for and not mostly the device.
 */
export function matePortraitPrompt(subject: PortraitSubject): string {
  const note = subject.note === null ? "" : subject.note.trim();
  if (note !== "") return ownersPortraitPrompt(subject, note);
  const body = subject.deviceModel === null
    ? "a small friendly household robot with no particular model"
    : `a ${quoted(subject.deviceModel, 80)} household device, recognisably that device, given a face and expressive eyes but no added arms or legs`;
  const traits = subject.traits.slice(0, 6).map((trait) => quoted(trait, 30)).join(", ");
  const mood = subject.accent !== null && HEX.test(subject.accent) && subject.background !== null && HEX.test(subject.background)
    ? `Soft studio background in the colour ${subject.background} with an accent of ${subject.accent}.`
    : "Soft warm-grey studio background.";
  const parts = [
    PORTRAIT_STYLE,
    REFERENCE_NOTE,
    `The character is named ${quoted(subject.name, 40)}. It is ${body}.`,
    `Who it is: ${quoted(subject.identitySummary, 300)}.`,
    traits === "" ? "" : `Its personality: ${traits}. Show this in its expression and pose.`,
    subject.note === null || subject.note.trim() === "" ? "" : `The owner adds: ${quoted(subject.note, 200)}.`,
    mood,
  ].filter((part) => part !== "");
  const prompt = parts.join(" ");
  return Array.from(prompt).slice(0, MAX_PORTRAIT_PROMPT).join("");
}

/** A portrait led by the owner's note: the device and the Mate's description fill in only what the note leaves open. */
function ownersPortraitPrompt(subject: PortraitSubject, note: string): string {
  const traits = subject.traits.slice(0, 6).map((trait) => quoted(trait, 30)).join(", ");
  const fallback = subject.deviceModel === null
    ? "a small friendly household robot"
    : `a character based on a ${quoted(subject.deviceModel, 80)}`;
  const mood = subject.accent !== null && HEX.test(subject.accent) && subject.background !== null && HEX.test(subject.background)
    ? `a soft studio background in the colour ${subject.background} with an accent of ${subject.accent}`
    : "a soft warm-grey studio background";
  const prompt = [
    PORTRAIT_STYLE,
    REFERENCE_NOTE,
    `Paint exactly what the owner asks for: ${quoted(note, 200)}.`,
    "Follow it fully: the character's form, costume, setting, pose and mood are the owner's choice, and it does not have to look like a household device.",
    `The character is named ${quoted(subject.name, 40)}.`,
    `Only where the owner's words leave something open: the character may be ${fallback}, given big expressive eyes.`,
    traits === "" ? "" : `Its personality, for its expression: ${traits}.`,
    `If the owner names no setting, use ${mood}.`,
  ].filter((part) => part !== "").join(" ");
  return Array.from(prompt).slice(0, MAX_PORTRAIT_PROMPT).join("");
}

/** The longest description a member gives for their own portrait. */
export const MAX_MEMBER_PORTRAIT_DESCRIPTION = 300;

/** A member's portrait: drawn as a person, in the same style and the World's colours as its Mates. */
export type MemberPortraitSubject = Readonly<{
  name: string;
  /** The member's short description of how they want to look. */
  description: string;
  /** The World's skin colours, for the background mood; null for the default look. */
  accent: string | null;
  background: string | null;
}>;

/** The prompt for a member's portrait. Always starts with the fixed style and stays under MAX_PORTRAIT_PROMPT. */
export function memberPortraitPrompt(subject: MemberPortraitSubject): string {
  const mood = subject.accent !== null && HEX.test(subject.accent) && subject.background !== null && HEX.test(subject.background)
    ? `Soft studio background in the colour ${subject.background} with an accent of ${subject.accent}.`
    : "Soft warm-grey studio background.";
  const prompt = [
    PORTRAIT_STYLE,
    REFERENCE_NOTE,
    `The character is a person named ${quoted(subject.name, 40)}, shown from the shoulders up.`,
    `How they describe themselves: ${quoted(subject.description, MAX_MEMBER_PORTRAIT_DESCRIPTION)}.`,
    mood,
  ].join(" ");
  return Array.from(prompt).slice(0, MAX_PORTRAIT_PROMPT).join("");
}
