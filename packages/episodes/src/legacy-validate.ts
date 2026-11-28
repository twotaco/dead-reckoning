import { BEATS, SPEAKERS, type EpisodeMaterial, type EpisodePlan, type MaterialItem } from "./legacy-types.js";

export const MIN_EPISODE_SECONDS = 20;
export const MAX_EPISODE_SECONDS = 60;
export const MAX_LINE_WORDS = 24;

const CARD_BEATS = new Set(["title", "end_card"]);
const VISUAL_KINDS = new Set(["still", "clip", "reading"]);

/** Items a shot may put on screen: today's captures and earlier covers. */
export function visualItems(material: EpisodeMaterial): Map<string, MaterialItem> {
  const items = new Map<string, MaterialItem>();
  for (const item of material.items) {
    if (VISUAL_KINDS.has(item.kind)) items.set(item.id, item);
  }
  for (const episode of material.previousEpisodes) {
    if (episode.coverItem) items.set(episode.coverItem.id, episode.coverItem);
  }
  return items;
}

/**
 * Returns the problems with a plan, or an empty list. The key rule: every
 * shot except title and end cards shows a real captured item.
 */
export function validateEpisodePlan(plan: EpisodePlan, material: EpisodeMaterial): string[] {
  const problems: string[] = [];
  const visuals = visualItems(material);
  if (!plan.title.trim()) problems.push("The plan needs a title.");
  if (plan.shots.length === 0) problems.push("The plan has no shots.");

  let lastBeat = -1;
  let total = 0;
  plan.shots.forEach((shot, index) => {
    const at = `Shot ${index + 1} (${shot.beat})`;
    const beatIndex = BEATS.indexOf(shot.beat);
    if (beatIndex < 0) problems.push(`${at}: unknown beat.`);
    else if (beatIndex < lastBeat) problems.push(`${at}: beats must follow the template order.`);
    lastBeat = Math.max(lastBeat, beatIndex);

    if (!SPEAKERS.includes(shot.speaker)) problems.push(`${at}: unknown speaker.`);
    if (CARD_BEATS.has(shot.beat)) {
      if (shot.materialId !== null && !visuals.has(shot.materialId)) {
        problems.push(`${at}: ${shot.materialId} is not a captured still, clip, or reading.`);
      }
    } else if (shot.materialId === null || !visuals.has(shot.materialId)) {
      problems.push(`${at}: must show a captured still, clip, or reading from the material, not ${shot.materialId ?? "nothing"}.`);
    }

    const words = shot.line.trim() ? shot.line.trim().split(/\s+/).length : 0;
    if (shot.speaker === "none" && words > 0) problems.push(`${at}: a line needs a speaker.`);
    if (shot.speaker !== "none" && words === 0) problems.push(`${at}: the speaker has no line.`);
    if (words > MAX_LINE_WORDS) problems.push(`${at}: line has ${words} words; keep it under ${MAX_LINE_WORDS}.`);
    if (!(shot.seconds > 0)) problems.push(`${at}: seconds must be positive.`);
    total += shot.seconds;
  });

  if (plan.shots.length > 0 && (total < MIN_EPISODE_SECONDS || total > MAX_EPISODE_SECONDS)) {
    problems.push(`Shots total ${total.toFixed(1)}s; keep the episode between ${MIN_EPISODE_SECONDS} and ${MAX_EPISODE_SECONDS}s.`);
  }
  return problems;
}
