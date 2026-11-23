/**
 * A board's voice and sense of motion: the World's speech service, as the rest of Animates sees it, and the pure rules
 * for saying a Mate's line aloud. No I/O here: the service is implemented in apps/api, and tests use a stand-in.
 */

/** Raw audio as boards play and record it: 16-bit little-endian mono PCM at 16 kHz. */
export const SPEECH_SAMPLE_RATE = 16_000;
export const SPEECH_MIME_TYPE = "audio/L16;rate=16000";

export type SpeechService = Readonly<{
  /** The voices a Mate may be given. */
  voices(): readonly string[];
  /** Raw 16-bit mono PCM at 16 kHz, or null if it could not be made. Never logs the text. */
  synthesize(text: string, voice: string): Promise<Uint8Array | null>;
  /**
   * The words in a recording of raw 16-bit mono PCM at 16 kHz, or null if there were none or it failed. Never logs either.
   * `names` are names a speaker may use (the Mate's), given to the service so it spells them as written.
   */
  transcribe(audio: Uint8Array, hint?: Readonly<{ names?: readonly string[] }>): Promise<string | null>;
}>;

/** A word with its accents taken off, in lower case, letters and digits only. */
function plainWord(word: string): string {
  return word.normalize("NFKD").replace(/\p{M}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
}

/** A word's consonants after its first letter, doubles made single: "Moulder" and "Mulder" both give "mldr". */
function skeleton(word: string): string {
  return (word[0] ?? "") + word.slice(1).replace(/[aeiouyhw]/gu, "").replace(/(.)\1+/gu, "$1");
}

/** The number of single-letter edits from one word to the other, up to `limit + 1`. */
function edits(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let previous = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i += 1) {
    const row = [i];
    for (let j = 1; j <= b.length; j += 1) {
      row[j] = Math.min(previous[j]! + 1, row[j - 1]! + 1, previous[j - 1]! + (a[i - 1] === b[j - 1] ? 0 : 1));
    }
    previous = row;
  }
  return previous[b.length]!;
}

/** A word that sounds enough like the name to count: the same, or (for a name of four letters or more) a near spelling. */
function soundsLike(word: string, name: string): boolean {
  if (word === name) return true;
  if (name.length < 4 || word.length < 4 || word[0] !== name[0]) return false;
  return skeleton(word) === skeleton(name) || (name.length >= 5 && edits(word, name, 1) <= 1);
}

/**
 * In the `always` Listening_Mode, a phrase reaches the Mate only when it names the Mate, the way a person wakes a
 * speaker by its name. True when the words hold the Mate's whole name, or a word that sounds like its first name, since
 * a transcript may spell a name the way it sounds ("Mulder" for "Moulder"). A name with no letters or digits is never named.
 */
export function namesTheMate(words: string, mateName: string): boolean {
  const said = words.split(/\s+/u).map(plainWord).filter((word) => word !== "");
  const name = mateName.split(/\s+/u).map(plainWord).filter((word) => word !== "");
  if (name.length === 0 || said.length === 0) return false;
  const whole = name.join(" ");
  if (` ${said.join(" ")} `.includes(` ${whole} `)) return true;
  const first = name[0]!;
  // A short first name ("Al") only counts when said as it is; it is too easily another word.
  return said.some((word) => soundsLike(word, first));
}

/**
 * Generative English voices of the speech service, starting with the Daily Episodes' own. Fixed, so the owner picks
 * from a short list; a voice the service cannot make simply makes no audio, and the line stays in the Channel.
 */
export const SPEECH_VOICES: readonly string[] = Object.freeze(["Matthew", "Amy", "Stephen", "Ruth", "Danielle", "Olivia"]);
export const DEFAULT_SPEECH_VOICE = "Matthew";

/** The speech service's engines: generative sounds most natural, neural starts sooner (A Mate knows its Body, Requirement 7.2). */
export type SpeechEngine = "generative" | "neural";
export const DEFAULT_SPEECH_ENGINE: SpeechEngine = "neural";

/**
 * The engines each listed voice has, as the speech service lists them (Amazon Polly's voice list: to check again at the
 * live check). The default voice has both, so a line always has a voice whichever engine is chosen.
 */
export const SPEECH_VOICE_ENGINES: Readonly<Record<string, readonly SpeechEngine[]>> = Object.freeze({
  Matthew: ["generative", "neural"], Amy: ["generative", "neural"], Stephen: ["generative", "neural"],
  Ruth: ["generative", "neural"], Danielle: ["generative", "neural"], Olivia: ["generative", "neural"],
});

/** The engine named by a setting such as SPEECH_ENGINE, or the default when it names none. */
export function speechEngineOf(value: string | undefined): SpeechEngine {
  return value === "generative" || value === "neural" ? value : DEFAULT_SPEECH_ENGINE;
}

/** The listed voices that have this engine; a Mate whose voice lacks it is said in the default voice (`speechVoiceFor`). */
export function speechVoicesFor(engine: SpeechEngine): readonly string[] {
  return SPEECH_VOICES.filter((voice) => (SPEECH_VOICE_ENGINES[voice] ?? []).includes(engine));
}

/**
 * The voice latency log line for one Say_Aloud (Requirement 7.1): from the Mate's choice (its line posted) to the audio
 * made and queued, to the board's claim, to the board starting to play. A step not known is "?". Never any words.
 */
export function voiceLatencyLine(times: Readonly<{ choice: string | null; audio: string | null; claim: string | null; play: string | null }>): string {
  const at = (iso: string | null) => (iso === null ? Number.NaN : Date.parse(iso));
  const span = (from: string | null, to: string | null) => {
    const ms = at(to) - at(from);
    return Number.isFinite(ms) ? `${Math.round(ms)}ms` : "?";
  };
  return `voice latency: choice→audio ${span(times.choice, times.audio)}, audio→claim ${span(times.audio, times.claim)}, `
    + `claim→play ${span(times.claim, times.play)}, total ${span(times.choice, times.play)}`;
}

/** The voice a Mate's line is said in: its own when that is one of the list, otherwise the default. */
export function speechVoiceFor(chosen: unknown, voices: readonly string[] = SPEECH_VOICES): string {
  return typeof chosen === "string" && voices.includes(chosen) ? chosen : DEFAULT_SPEECH_VOICE;
}

/** The most characters of a line said aloud (Requirement 2.5). */
export const MAX_SPOKEN_CHARACTERS = 400;

const SENTENCE_END = /[.!?…]["'”’)\]]*(?=\s|$)/gu;
const HAS_WORDS = /[\p{L}\p{N}]/u;

/** A line with its links and markup taken out and its spaces made single: the whole of what could be said aloud. */
export function cleanLine(line: string): string {
  return line
    // [words](link) keeps its words; a bare link or address is not read out, though a full stop after it stays.
    .replace(/!?\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replace(/\b(?:https?:\/\/|www\.)\S*?(?=[.,!?;:)\]]*(?:\s|$))/giu, " ")
    .replace(/<[^>]{0,200}>/gu, " ")
    // Emphasis and code marks go; headings, quotes and table marks become spaces.
    .replace(/[*_`~]+/gu, "")
    .replace(/[#>|]+/gu, " ")
    .replace(/\s+([.,!?;:…])/gu, "$1")
    .replace(/\s+/gu, " ")
    .trim();
}

/**
 * A Mate's line as it is said aloud: links and markup taken out, and at most 400 characters, cut after the last
 * sentence end inside them. A line with no words says nothing (an empty string). When no sentence ends inside the
 * first 400 characters, it stops at the last whole word and ends with an ellipsis, so it still ends as a sentence
 * does. The Channel keeps the whole line; this is only what is spoken.
 */
export function spokenText(line: string): string {
  const text = cleanLine(line);
  if (!HAS_WORDS.test(text)) return "";
  if (text.length <= MAX_SPOKEN_CHARACTERS) return text;
  const head = text.slice(0, MAX_SPOKEN_CHARACTERS);
  let end = -1;
  for (const match of head.matchAll(SENTENCE_END)) {
    const after = match.index + match[0].length;
    // A sentence end counts only where the next character of the whole line is a space or the line ends.
    if (after <= MAX_SPOKEN_CHARACTERS && (after === text.length || /\s/u.test(text[after]!))) end = after;
  }
  const cut = end > 0 ? head.slice(0, end).trim() : "";
  if (HAS_WORDS.test(cut)) return cut;
  // No sentence end with words before it: the last whole word inside the limit, then an ellipsis.
  const room = text.slice(0, MAX_SPOKEN_CHARACTERS - 1);
  const space = room.lastIndexOf(" ");
  const words = (space > 0 ? room.slice(0, space) : room).trim().replace(/[,;:\-–—]+$/u, "");
  return `${words}…`;
}

/** Minutes since midnight of an HH:MM time, or null when it is not one. */
function minutesOf(time: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/u.exec(time);
  return match === null ? null : Number(match[1]) * 60 + Number(match[2]);
}

/** The time of day at `at` in a time zone, in minutes since midnight; UTC when the zone is not one the clock knows. */
export function minutesInZone(at: Date, timeZone: string): number {
  const read = (zone: string) => {
    const parts = new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at);
    const value = (type: string) => Number(parts.find((part) => part.type === type)?.value ?? "0");
    return value("hour") * 60 + value("minute");
  };
  try {
    return read(timeZone);
  } catch {
    return read("UTC");
  }
}

/**
 * Whether `at` falls inside the owner's quiet hours, read in the World's time zone. The span starts at `from` and ends
 * just before `to`, and crosses midnight when `to` is earlier than `from`. No span, or a span of nothing, is never quiet.
 */
export function inQuietHours(at: Date, quiet: Readonly<{ quietFrom?: string | null; quietTo?: string | null }>, timeZone: string): boolean {
  const from = typeof quiet.quietFrom === "string" ? minutesOf(quiet.quietFrom) : null;
  const to = typeof quiet.quietTo === "string" ? minutesOf(quiet.quietTo) : null;
  if (from === null || to === null || from === to) return false;
  const now = minutesInZone(at, timeZone);
  return from < to ? now >= from && now < to : now >= from || now < to;
}

/** The key a line's audio is kept under in the World's private storage, until its Speak_Action ends. */
export function speechObjectKey(organizationId: string, environmentId: string, audioId: string): string {
  return `org/${organizationId}/env/${environmentId}/speech/${audioId}.pcm`;
}

/** The key a kept recording is stored under, when the owner turned Keep_Audio on. */
export function keptAudioObjectKey(organizationId: string, environmentId: string, mediaId: string): string {
  return `org/${organizationId}/env/${environmentId}/audio/${mediaId}.pcm`;
}

/** The longest recording a board may send: 15 seconds of 16-bit mono PCM at 16 kHz (Requirement 4.4). */
export const MAX_RECORDING_BYTES = 15 * SPEECH_SAMPLE_RATE * 2;

/** A recording's length in seconds, from its size. */
export function recordingSeconds(bytes: number): number {
  return Math.round((bytes / (SPEECH_SAMPLE_RATE * 2)) * 10) / 10;
}
