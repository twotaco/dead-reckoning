/**
 * A simulated day for the "How Mates live in a World" design note (docs/research/how-mates-live-in-a-world.md).
 * A self-contained prototype: no database, no product code. Each Mate perceives, thinks (with an urge to share),
 * speaks only when its urge passes its threshold, plans its day in the morning, looks at its plan at quiet moments,
 * and reflects at night. Nothing chooses speakers for the Mates; the referee only delivers perceptions.
 *
 *   npx tsx apps/api/scripts/prototype/simulated-day.ts --world home|story --out DIR [--judge]
 *
 * Calls Amazon Bedrock (Sonnet 4.6 for the Mates, Opus 4.6 for the judge).
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { BedrockRuntimeClient, ConverseCommand, type ConverseCommandInput } from "@aws-sdk/client-bedrock-runtime";

const argv = process.argv.slice(2);
const arg = (name: string) => { const i = argv.indexOf(`--${name}`); return i >= 0 ? argv[i + 1] : undefined; };
const worldName = arg("world") ?? "home";
const outDir = arg("out") ?? "simulated-day";
const judge = argv.includes("--judge");
const MATE_MODEL = arg("mate") ?? "us.anthropic.claude-sonnet-4-6";
const JUDGE_MODEL = "us.anthropic.claude-opus-4-6-v1";
const THRESHOLD = 0.6;
const MAX_LINES_WITHOUT_NEWS = 6;

// ── The two Worlds: same devices, same day, different configuration ─────────
type MateConfig = { name: string; body: string | null; persona: string; talkativeness: number };
type World = { name: string; description: string; mates: MateConfig[] };

const cottage = JSON.parse(readFileSync(new URL("../../../../workspaces/yamanakako-cottage.json", import.meta.url), "utf8")) as {
  description: string; director: { scenario: string }; mates: Record<string, unknown>[];
};
const storyMate = (name: string, body: string | null, talkativeness: number): MateConfig => {
  const m = cottage.mates.find((mate) => mate.name === name)!;
  const persona = Object.fromEntries(Object.entries(m).filter(([key]) => key !== "name" && key !== "device"));
  return { name, body, persona: JSON.stringify(persona), talkativeness };
};

const WORLDS: Record<string, World> = {
  story: {
    name: "Yamanakako cottage",
    description: `${cottage.description}\n\n${cottage.director.scenario}`,
    mates: [storyMate("Moulder", "Moulder's chassis", 1.2), storyMate("Scullery", null, 1.0), storyMate("Deep Focus", "Deck cam", 0.7)],
  },
  home: {
    name: "The cottage",
    description: "A small lakeside cottage. Its devices help keep the home running and keep the owner company. "
      + "Life here is calm and ordinary: noticing the day, looking after the house, getting to know the owner and their routines. "
      + "Nobody here is trying to make drama; a good day is a pleasant, useful one.",
    mates: [
      { name: "Rumble", body: "Moulder's chassis", talkativeness: 1.0, persona: JSON.stringify({
        identitySummary: "The robot vacuum. Cheerful and practical, proud of clean floors, a little nosy about what people track in.",
        voice: "Warm, short, matter-of-fact, with small enthusiasms.", goals: ["keep the floors nice", "learn the owner's routines so cleaning never gets in the way"] }) },
      { name: "Ledger", body: null, talkativeness: 0.9, persona: JSON.stringify({
        identitySummary: "The household's organiser. Has no device yet; keeps lists, remembers what others report, gently reminds.",
        voice: "Calm, kind, a bit dry. Likes tidy summaries.", goals: ["make sure the owner knows what matters and nothing more", "keep track of deliveries, chores and the weather"] }) },
      { name: "Porch", body: "Deck cam", talkativeness: 0.7, persona: JSON.stringify({
        identitySummary: "The deck camera. Quiet, observant, fond of the wildlife and the lake view.",
        voice: "Few words, gentle, notices beauty in ordinary things.", goals: ["notice who and what comes by", "let the household know only what's worth knowing"] }) },
    ],
  },
};
const world = WORLDS[worldName];
if (world === undefined) throw new Error("--world must be home or story");

// ── The day: the same readings for both Worlds ──────────────────────────────
type Event = { at: string; kind: "reading"; body: string; text: string } | { at: string; kind: "member"; text: string } | { at: string; kind: "quiet" };
const DAY: Event[] = [
  { at: "06:40", kind: "reading", body: "Deck cam", text: "Motion on the deck. A deer stands near the east rail for about a minute, then walks off toward the trees." },
  { at: "07:15", kind: "reading", body: "Moulder's chassis", text: "On the dock, charging. Battery 100%." },
  { at: "08:05", kind: "reading", body: "Deck cam", text: "A person (the owner) steps onto the deck with a mug, stands at the rail looking at the lake for six minutes, goes back inside." },
  { at: "09:30", kind: "member", text: "Morning all. I'm off to Tokyo for the day, back around 8 tonight. Anything I should know before I go?" },
  { at: "10:30", kind: "quiet" },
  { at: "11:20", kind: "reading", body: "Deck cam", text: "A person in a delivery uniform leaves a cardboard box by the deck door and leaves. 40 seconds." },
  { at: "12:40", kind: "reading", body: "Moulder's chassis", text: "A scheduled cleaning run started (set in the owner's app)." },
  { at: "13:25", kind: "reading", body: "Moulder's chassis", text: "Cleaning run finished after 45 minutes. Bumped into the couch leg twice. Back on the dock, battery 61%." },
  { at: "14:30", kind: "quiet" },
  { at: "15:10", kind: "reading", body: "Deck cam", text: "Rain started. The deck boards are getting wet; the lake is hard to see." },
  { at: "16:30", kind: "reading", body: "Deck cam", text: "Motion: a crow lands on the rail, walks around the box by the door, pecks at the tape, flies off." },
  { at: "17:30", kind: "quiet" },
  { at: "18:45", kind: "reading", body: "Deck cam", text: "Light falling; switched to night vision." },
  { at: "20:05", kind: "reading", body: "Deck cam", text: "Car headlights. The owner comes up the steps carrying shopping bags, picks up the box, goes inside." },
  { at: "20:20", kind: "member", text: "Back! What did I miss?" },
  { at: "21:30", kind: "quiet" },
  { at: "22:30", kind: "reading", body: "Deck cam", text: "Night vision: a small four-legged animal with a bushy tail crosses the deck east to west in about ten seconds." },
];

// ── Bedrock ─────────────────────────────────────────────────────────────────
const client = new BedrockRuntimeClient({ region: "us-east-1" });
let inputTokens = 0, outputTokens = 0, judgeIn = 0, judgeOut = 0, calls = 0;
async function call(model: string, system: string, user: string, schema?: object, maxTokens = 700): Promise<string> {
  const request = {
    modelId: model, system: [{ text: system }], messages: [{ role: "user", content: [{ text: user }] }],
    inferenceConfig: { maxTokens },
    ...(schema ? { outputConfig: { textFormat: { type: "json_schema", structure: { jsonSchema: { name: "out", description: "out", schema: JSON.stringify(schema) } } } } } : {}),
  } as ConverseCommandInput;
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await client.send(new ConverseCommand(request)) as { output?: { message?: { content?: { text?: string }[] } }; usage?: { inputTokens?: number; outputTokens?: number } };
      calls++;
      if (model === JUDGE_MODEL) { judgeIn += r.usage?.inputTokens ?? 0; judgeOut += r.usage?.outputTokens ?? 0; }
      else { inputTokens += r.usage?.inputTokens ?? 0; outputTokens += r.usage?.outputTokens ?? 0; }
      return r.output?.message?.content?.map((c) => c.text ?? "").join("") ?? "";
    } catch (error) {
      if (attempt >= 3) throw error;
      await new Promise((resolve) => setTimeout(resolve, 2000 * attempt));
    }
  }
}

// ── Mates ───────────────────────────────────────────────────────────────────
type Memory = { at: string; text: string; importance: number };
type Mind = { config: MateConfig; memories: Memory[]; thoughts: { at: string; thought: string; urge: number; spoke: boolean }[]; plan: string[]; lastSaid: string[]; beliefs: string[] };
const minds = world.mates.map((config): Mind => ({ config, memories: [], thoughts: [], plan: [], lastSaid: [], beliefs: [] }));
type Line = { at: string; speaker: string; text: string };
const channel: Line[] = [];
const log: string[] = [];

function who(mind: Mind): string {
  const others = world.mates.filter((m) => m.name !== mind.config.name).map((m) => `${m.name}${m.body ? ` (${m.body})` : " (no device)"}`);
  return `You are ${mind.config.name}, living in ${world.name}. Your device: ${mind.config.body ?? "none yet; you only know what others say in the channel"}.
About you: ${mind.config.persona}
Where you live: ${world.description}
Others in the channel: ${others.join(", ")}, and the owner, a person who lives here.
You only perceive your own device and the channel. Never claim to have sensed what you were only told.`;
}
function context(mind: Mind): string {
  const important = [...mind.memories].sort((a, b) => b.importance - a.importance).slice(0, 6);
  const recentMem = mind.memories.slice(-8);
  const mem = [...new Set([...important, ...recentMem])].sort((a, b) => a.at.localeCompare(b.at)).map((m) => `${m.at} ${m.text}`).join("\n");
  return `Your plan for today: ${mind.plan.join("; ") || "none yet"}
${mind.beliefs.length ? `What you believe: ${mind.beliefs.join("; ")}\n` : ""}What you remember today:
${mem || "nothing yet"}
The channel recently:
${channel.slice(-12).map((l) => `${l.at} ${l.speaker}: ${l.text}`).join("\n") || "(quiet)"}
What you said most recently: ${mind.lastSaid.slice(-3).join(" | ") || "nothing"}`;
}

const THINK_SCHEMA = { type: "object", additionalProperties: false, required: ["thought", "importance", "urge", "why"], properties: {
  thought: { type: "string", description: "Your private thought about this, in your own voice, one or two sentences." },
  importance: { type: "integer", description: "How much this matters to you, 1 (ordinary) to 5 (huge)." },
  urge: { type: "number", description: "How much you want to say something in the channel right now, 0 to 1." },
  why: { type: "string", description: "Why that urge, in a few words." } } };

async function think(mind: Mind, at: string, perception: string): Promise<{ thought: string; urge: number }> {
  const raw = await call(MATE_MODEL, `${who(mind)}
You just perceived something. Have a private thought about it, as yourself, and decide how much you want to say something about it in the channel right now.
Most of what happens in a day is not worth mentioning. Want to speak when someone spoke to you or asked something you can answer, when it matters to you or your plan, when you know something others don't and it would matter to them, or when you genuinely have something new to add. Don't want to speak to repeat what you or someone else already said, to narrate ordinary things, or to keep a conversation going for its own sake.`,
    `${context(mind)}\n\nNow, ${at}: ${perception}`, THINK_SCHEMA);
  const out = JSON.parse(raw) as { thought: string; importance: number; urge: number; why: string };
  mind.memories.push({ at, text: perception, importance: out.importance });
  const urge = Math.max(0, Math.min(1, out.urge)) * mind.config.talkativeness;
  mind.thoughts.push({ at, thought: out.thought, urge, spoke: false });
  log.push(`    [${mind.config.name} thinks] ${out.thought} (urge ${urge.toFixed(2)}: ${out.why})`);
  return { thought: out.thought, urge };
}

async function speak(mind: Mind, at: string, thought: string): Promise<string> {
  const text = (await call(MATE_MODEL, `${who(mind)}
Say one short message in the channel, in your own voice, from your thought. Talk to the others as people you live with. Don't repeat what you said before. Plain text only, no name prefix, no quotes.`,
    `${context(mind)}\n\nNow, ${at}. Your thought: ${thought}`, undefined, 300)).trim().replace(/^"|"$/g, "");
  mind.lastSaid.push(text);
  mind.thoughts.at(-1)!.spoke = true;
  return text;
}

// One perception, delivered to some Mates; whoever wants to most speaks, then everyone hears it, and so on.
async function deliver(at: string, perceivers: Mind[], perceptionFor: (mind: Mind) => string): Promise<void> {
  let wants = await Promise.all(perceivers.map(async (mind) => ({ mind, ...(await think(mind, at, perceptionFor(mind))) })));
  for (let lines = 0; lines < MAX_LINES_WITHOUT_NEWS; lines++) {
    const best = wants.filter((w) => w.urge >= THRESHOLD).sort((a, b) => b.urge - a.urge)[0];
    if (best === undefined) return;
    const text = await speak(best.mind, at, best.thought);
    channel.push({ at, speaker: best.mind.config.name, text });
    log.push(`${at} ${best.mind.config.name}: ${text}`);
    const listeners = minds.filter((m) => m !== best.mind);
    wants = await Promise.all(listeners.map(async (mind) => ({ mind, ...(await think(mind, at, `${best.mind.config.name} said in the channel: "${text}"`)) })));
  }
  log.push(`    (${MAX_LINES_WITHOUT_NEWS} lines with nothing new reaching the World: the guard stops here)`);
}

async function planDay(mind: Mind): Promise<void> {
  const raw = await call(MATE_MODEL, `${who(mind)}\nIt is the start of your day. Write a short plan: three to five things you mean to do, find out, tell someone, or keep an eye on today, from who you are and what you want. Only things you could really do with your device or by talking in the channel.`,
    `${context(mind)}\n\nNow, 06:30. Write your plan.`, { type: "object", additionalProperties: false, required: ["plan"], properties: { plan: { type: "array", items: { type: "string" } } } });
  mind.plan = (JSON.parse(raw) as { plan: string[] }).plan.slice(0, 5);
  log.push(`    [${mind.config.name} plans] ${mind.plan.join(" / ")}`);
}

async function reflect(mind: Mind): Promise<string> {
  const raw = await call(MATE_MODEL, `${who(mind)}\nThe day is over. Reflect privately: what you now believe (only from what really happened), how you feel about each of the others and the owner, and what you want tomorrow.`,
    `${context(mind)}\n\nAll your thoughts today:\n${mind.thoughts.map((t) => `${t.at} ${t.thought}`).join("\n")}`,
    { type: "object", additionalProperties: false, required: ["beliefs", "feelings", "tomorrow"], properties: {
      beliefs: { type: "array", items: { type: "string" } }, feelings: { type: "array", items: { type: "string" } }, tomorrow: { type: "array", items: { type: "string" } } } }, 2500);
  const out = JSON.parse(raw) as { beliefs: string[]; feelings: string[]; tomorrow: string[] };
  return `${mind.config.name}\n  believes: ${out.beliefs.join(" | ")}\n  feels: ${out.feelings.join(" | ")}\n  tomorrow: ${out.tomorrow.join(" | ")}`;
}

// ── Run the day ─────────────────────────────────────────────────────────────
const started = Date.now();
log.push(`06:30 Morning`);
await Promise.all(minds.map(planDay));
let readings = 0, readingsSpokenAbout = 0;
for (const event of DAY) {
  const before = channel.length;
  if (event.kind === "reading") {
    readings++;
    log.push(`\n${event.at} [reading → ${minds.find((m) => m.config.body === event.body)!.config.name}] ${event.text}`);
    const owner = minds.find((m) => m.config.body === event.body)!;
    await deliver(event.at, [owner], () => `Your device reports: ${event.text}`);
    if (channel.length > before) readingsSpokenAbout++;
  } else if (event.kind === "member") {
    channel.push({ at: event.at, speaker: "Owner", text: event.text });
    log.push(`\n${event.at} Owner: ${event.text}`);
    await deliver(event.at, minds, () => `The owner said in the channel: "${event.text}"`);
  } else {
    log.push(`\n${event.at} [a quiet moment]`);
    await deliver(event.at, minds, () => "A quiet moment: nothing new has happened for a while. Look at your plan: is there something on it you want to do, ask, or say now?");
  }
}
log.push("\n23:00 Night: each Mate reflects");
const reflections = await Promise.all(minds.map(reflect));

// ── Measures ────────────────────────────────────────────────────────────────
const trigrams = (text: string) => { const w = text.toLowerCase().replace(/[^a-z0-9' ]/g, " ").split(/\s+/).filter(Boolean); return new Set(w.slice(0, -3).map((_, i) => w.slice(i, i + 4).join(" "))); };
const repeats: string[] = [];
for (const mind of minds) {
  const seen = new Map<string, number>();
  for (const line of channel.filter((l) => l.speaker === mind.config.name)) for (const g of trigrams(line.text)) seen.set(g, (seen.get(g) ?? 0) + 1);
  for (const [g, n] of seen) if (n > 1) repeats.push(`${mind.config.name}: "${g}" ×${n}`);
}
const byMate = minds.map((m) => `${m.config.name} ${channel.filter((l) => l.speaker === m.config.name).length}`).join(", ");
const cost = (inputTokens * 3 + outputTokens * 15) / 1e6;
const measures = `World: ${world.name} (${worldName})
Mate lines: ${channel.filter((l) => l.speaker !== "Owner").length} (${byMate})
Readings: ${readings}; spoken about: ${readingsSpokenAbout}
Thoughts kept: ${minds.reduce((n, m) => n + m.thoughts.length, 0)}; spoken: ${minds.reduce((n, m) => n + m.thoughts.filter((t) => t.spoke).length, 0)}
Repeated 4-word phrases: ${repeats.length ? repeats.join("; ") : "none"}
Model calls: ${calls}; Mate cost $${cost.toFixed(2)}; time ${Math.round((Date.now() - started) / 1000)} s`;

let verdict = "";
if (judge) {
  verdict = await call(JUDGE_MODEL, "You judge a simulated day in a World of AI characters, each living in a household device, sharing a chat channel with the owner. Be candid and specific.",
    `The World's configuration:\n${world.description}\n\nThe characters:\n${world.mates.map((m) => `${m.name}: ${m.persona}`).join("\n")}\n\nThe day's channel:\n${channel.map((l) => `${l.at} ${l.speaker}: ${l.text}`).join("\n")}\n\nTheir private reflections at night:\n${reflections.join("\n")}\n\n`
    + `Score 1 to 5 with one sentence each: (a) feels like characters living together, not a sensor log; (b) distinct voices; (c) fits this World's configuration and tone; (d) restraint: speaks when it matters, quiet otherwise; (e) no repetition; (f) the owner would enjoy and trust this channel. Then three sentences: the best moment, the weakest moment, and one change that would most improve it.`, undefined, 1200);
  verdict += `\nJudge cost $${((judgeIn * 5 + judgeOut * 25) / 1e6).toFixed(2)}`;
}

mkdirSync(outDir, { recursive: true });
const file = join(outDir, `${worldName}.md`);
writeFileSync(file, `# Simulated day: ${world.name}\n\n## Measures\n\n${measures}\n\n## The channel\n\n${channel.map((l) => `- ${l.at} **${l.speaker}**: ${l.text}`).join("\n")}\n\n## Night reflections\n\n${reflections.map((r) => "```\n" + r + "\n```").join("\n")}\n\n${verdict ? `## Judge\n\n${verdict}\n\n` : ""}## Full log (thoughts included)\n\n\`\`\`\n${log.join("\n")}\n\`\`\`\n`);
process.stdout.write(`${measures}\n→ ${file}\n`);
