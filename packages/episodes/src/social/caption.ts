import type { PlatformFacts, PostFormat } from "./platforms.js";

/** What a Platform's text rules need: no model call, no new words. */
export type CaptionRules = Pick<PlatformFacts, "captionLimit" | "hashtagLimit"> & Readonly<{ format: PostFormat }>;

export type PostDraft = Readonly<{ caption: string; hashtags: readonly string[]; format: PostFormat }>;

/**
 * The caption and its hashtags go out as one text: the caption, a blank line, then the hashtags, as the episode
 * pipeline writes `post.txt`. The limit counts all of it, so the blank line counts as two characters, which is
 * stricter than the single space the design allowed for and still fits.
 */
const SEPARATOR = "\n\n";

const length = (text: string) => [...text].length;
const isSpace = (char: string) => /\s/u.test(char);

/** The text as sent: caption, a blank line, hashtags separated by spaces. */
export function joinPost(caption: string, hashtags: readonly string[]): string {
  if (hashtags.length === 0) return caption;
  return caption === "" ? hashtags.join(" ") : `${caption}${SEPARATOR}${hashtags.join(" ")}`;
}

/** True when the text fits the Platform: within its character limit and its hashtag limit. */
export function fitsLimit(caption: string, hashtags: readonly string[], platform: CaptionRules): boolean {
  if (platform.hashtagLimit !== undefined && hashtags.length > platform.hashtagLimit) return false;
  return length(joinPost(caption, hashtags)) <= platform.captionLimit;
}

/** Splits the pipeline's text into the caption and the hashtags of its last paragraph. */
function splitPostText(postText: string): { caption: string; hashtags: string[] } {
  const text = postText.trim();
  const cut = text.lastIndexOf("\n\n");
  const lastParagraph = cut === -1 ? text : text.slice(cut + 2);
  const words = lastParagraph.split(/\s+/u).filter((word) => word !== "");
  const onlyHashtags = words.length > 0 && words.every((word) => word.startsWith("#") && word.length > 1);
  if (!onlyHashtags) return { caption: text, hashtags: [] };
  return { caption: cut === -1 ? "" : text.slice(0, cut).trim(), hashtags: words };
}

/** Cuts at a word boundary so that the result is at most `room` characters; empty when not even the first word fits. */
function trimAtWord(text: string, room: number): string {
  const chars = [...text];
  if (chars.length <= room) return text;
  if (room <= 0) return "";
  // The cut falls between words when the character after the kept part is a space.
  let end = isSpace(chars[room]!) ? room : room - 1;
  while (end > 0 && !isSpace(chars[end]!)) end -= 1;
  return chars.slice(0, end).join("").trimEnd();
}

/**
 * Drafts one Platform's post from the episode's `postText`. The caption is cut at a word boundary, hashtags beyond the
 * Platform's limit are left out, and whole hashtags are dropped from the end when the caption would otherwise shrink
 * to nothing. It adds no words and no hashtags (Requirement 5.6).
 *
 * shortcut: hashtags written inside the caption text are not counted against the hashtag limit. Count them when
 * the episode plan starts to put hashtags in its caption.
 */
export function draftPost(postText: string, platform: CaptionRules): PostDraft {
  const { caption, hashtags: found } = splitPostText(postText);
  const allowed = platform.hashtagLimit === undefined ? found : found.slice(0, platform.hashtagLimit);
  for (let keep = allowed.length; keep >= 0; keep -= 1) {
    const tags = allowed.slice(0, keep);
    const tagsLength = tags.length === 0 ? 0 : length(tags.join(" ")) + (caption === "" ? 0 : SEPARATOR.length);
    const room = platform.captionLimit - tagsLength;
    if (room < 0) continue;
    const trimmed = trimAtWord(caption, room);
    // Keep as many hashtags as leave a caption; with none left, the caption alone is cut to fit.
    if (trimmed !== "" || caption === "" || keep === 0) {
      return { caption: trimmed, hashtags: tags, format: platform.format };
    }
  }
  return { caption: "", hashtags: [], format: platform.format };
}
