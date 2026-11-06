import { BedrockRuntimeClient, ConverseCommand, InvokeModelCommand } from "@aws-sdk/client-bedrock-runtime";

/**
 * A world's skin: validated design tokens plus a generated background image.
 * It is data, never CSS, so a generated skin can change how a world looks but
 * cannot hide content, load outside resources, or break the page.
 */
export type WorldTheme = Readonly<{
  schemaVersion: 2;
  name: string;
  colors: Readonly<Record<ThemeColor, string>>;
  /** Any Google Fonts family, checked to exist when the skin is designed. */
  headingFont: string;
  bodyFont: string;
  headingCase: "normal" | "uppercase";
  /** Corner rounding in pixels, 0 to 20. */
  radius: number;
  /** The generated background, stored with the world's media; null for a plain color. */
  backdrop: Readonly<{ imageId: string }> | null;
}>;

export const THEME_COLORS = [
  "background", "surface", "field", "text", "textSoft", "muted",
  "border", "rule", "accent", "accentText", "positive", "caution",
] as const;
export type ThemeColor = (typeof THEME_COLORS)[number];

/** Font family names: letters, digits, and spaces only, so they are safe inside CSS and URLs. */
export const FONT_NAME = /^[A-Za-z0-9][A-Za-z0-9 ]{0,39}$/u;
const IMAGE_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

const COLOR_ROLES: Readonly<Record<ThemeColor, string>> = {
  background: "page background",
  surface: "card and panel background",
  field: "form field background",
  text: "main text",
  textSoft: "secondary paragraph text",
  muted: "small labels and hints",
  border: "card and field borders",
  rule: "subtle divider lines",
  accent: "buttons, links, and highlights",
  accentText: "text on accent buttons",
  positive: "'tested' and success status text",
  caution: "warnings, errors, and 'not from a device' notes",
};

/** Minimum contrast ratios, following WCAG AA for normal and large text. */
const CONTRAST_RULES: readonly Readonly<{ fg: ThemeColor; bg: ThemeColor; min: number }>[] = [
  { fg: "text", bg: "background", min: 4.5 },
  { fg: "text", bg: "surface", min: 4.5 },
  { fg: "text", bg: "field", min: 4.5 },
  { fg: "textSoft", bg: "surface", min: 4.5 },
  { fg: "textSoft", bg: "background", min: 4.5 },
  { fg: "muted", bg: "surface", min: 4.5 },
  { fg: "muted", bg: "background", min: 4.5 },
  { fg: "accentText", bg: "accent", min: 4.5 },
  { fg: "accent", bg: "background", min: 3 },
  { fg: "accent", bg: "surface", min: 3 },
  { fg: "positive", bg: "surface", min: 3 },
  { fg: "caution", bg: "surface", min: 3 },
  { fg: "caution", bg: "background", min: 3 },
];

/** Returns the problems with a theme, or an empty list. */
export function validateWorldTheme(value: unknown): string[] {
  const problems: string[] = [];
  if (!isRecord(value)) return ["The theme must be an object."];
  if (value.schemaVersion !== 2) problems.push("schemaVersion must be 2.");
  if (typeof value.name !== "string" || value.name.trim().length === 0 || value.name.length > 40) {
    problems.push("name must be 1 to 40 characters.");
  }
  const colors = isRecord(value.colors) ? value.colors : {};
  for (const role of THEME_COLORS) {
    if (typeof colors[role] !== "string" || !/^#[0-9a-f]{6}$/iu.test(colors[role] as string)) {
      problems.push(`colors.${role} must be a hex color like #1a2b3c.`);
    }
  }
  for (const key of ["headingFont", "bodyFont"] as const) {
    if (typeof value[key] !== "string" || !FONT_NAME.test(value[key] as string)) problems.push(`${key} must be a font family name.`);
  }
  if (value.headingCase !== "normal" && value.headingCase !== "uppercase") problems.push("headingCase must be normal or uppercase.");
  if (!Number.isInteger(value.radius) || (value.radius as number) < 0 || (value.radius as number) > 20) {
    problems.push("radius must be a whole number from 0 to 20.");
  }
  const backdrop = value.backdrop;
  if (backdrop !== null && !(isRecord(backdrop) && typeof backdrop.imageId === "string" && IMAGE_ID.test(backdrop.imageId))) {
    problems.push("backdrop must be null or { imageId } with a generated image's id.");
  }
  if (problems.length > 0) return problems;

  for (const rule of CONTRAST_RULES) {
    const ratio = contrastRatio(colors[rule.fg] as string, colors[rule.bg] as string);
    if (ratio < rule.min) {
      problems.push(`${rule.fg} on ${rule.bg} has contrast ${ratio.toFixed(2)}; it needs at least ${rule.min}.`);
    }
  }
  return problems;
}

/** The theme if valid, otherwise null. Use when reading stored themes. */
export function parseWorldTheme(value: unknown): WorldTheme | null {
  if (validateWorldTheme(value).length > 0) return null;
  const theme = value as WorldTheme;
  return {
    schemaVersion: 2,
    name: theme.name.trim(),
    colors: Object.fromEntries(THEME_COLORS.map((role) => [role, theme.colors[role].toLowerCase()])) as WorldTheme["colors"],
    headingFont: theme.headingFont,
    bodyFont: theme.bodyFont,
    headingCase: theme.headingCase,
    radius: theme.radius,
    backdrop: theme.backdrop === null ? null : { imageId: theme.backdrop.imageId },
  };
}

/**
 * Keeps each color's hue but moves failing foreground colors toward black or
 * white until every contrast rule passes, when that is possible.
 */
export function repairThemeContrast(colors: Readonly<Record<ThemeColor, string>>): Record<ThemeColor, string> {
  const fixed = { ...colors } as Record<ThemeColor, string>;
  const rulesFor = (fg: ThemeColor) => CONTRAST_RULES.filter((rule) => rule.fg === fg);
  const passes = (fg: ThemeColor, color: string) =>
    rulesFor(fg).every((rule) => contrastRatio(color, fixed[rule.bg]) >= rule.min);
  /** The smallest move toward white or black that passes, or undefined. */
  const nudge = (fg: ThemeColor, from: string): string | undefined => {
    for (let step = 0; step <= 20; step += 1) {
      for (const target of ["#ffffff", "#000000"]) {
        const candidate = mix(from, target, step / 20);
        if (passes(fg, candidate)) return candidate;
      }
    }
    return undefined;
  };
  // A pale page with dark cards (or the reverse) leaves no text color that
  // reads on both: bring the cards toward the page until one exists.
  for (let step = 1; step <= 20 && nudge("text", fixed.text) === undefined; step += 1) {
    fixed.surface = mix(colors.surface, colors.background, step / 20);
    fixed.field = mix(colors.field, colors.background, step / 20);
  }
  // The accent settles before the text drawn on it.
  const order = [...new Set(CONTRAST_RULES.map((rule) => rule.fg))].sort((a, b) =>
    Number(a === "accentText") - Number(b === "accentText"));
  for (const fg of order) {
    fixed[fg] = nudge(fg, fixed[fg]) ?? fixed[fg];
  }
  // A mid-tone accent can defeat both black and white text: shift the accent
  // itself in small steps, keeping its own contrast with the page.
  for (let step = 1; step <= 10 && !passes("accentText", fixed.accentText); step += 1) {
    for (const target of ["#000000", "#ffffff"]) {
      const accent = mix(colors.accent, target, step / 20);
      const trial = { ...fixed, accent };
      const accentOk = rulesFor("accent").every((rule) => contrastRatio(accent, trial[rule.bg]) >= rule.min);
      const text = ["#ffffff", "#000000", colors.accentText].find((candidate) => contrastRatio(candidate, accent) >= 4.5);
      if (accentOk && text !== undefined) {
        fixed.accent = accent;
        fixed.accentText = text;
        break;
      }
    }
  }
  return fixed;
}

function mix(from: string, to: string, amount: number): string {
  const channel = (hex: string, start: number) => Number.parseInt(hex.slice(start, start + 2), 16);
  return `#${[1, 3, 5].map((start) => Math.round(channel(from, start) + (channel(to, start) - channel(from, start)) * amount)
    .toString(16).padStart(2, "0")).join("")}`;
}

export function contrastRatio(foreground: string, background: string): number {
  const [light, dark] = [luminance(foreground), luminance(background)].sort((a, b) => b - a) as [number, number];
  return (light + 0.05) / (dark + 0.05);
}

function luminance(hex: string): number {
  const channels = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16) / 255)
    .map((value) => (value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4));
  return 0.2126 * channels[0]! + 0.7152 * channels[1]! + 0.0722 * channels[2]!;
}

const DESIGN_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["name", "imagePrompt", "colors", "headingFont", "bodyFont", "headingCase", "radius"],
  properties: {
    name: { type: "string", description: "A short evocative name for the skin, at most 40 characters." },
    imagePrompt: {
      type: "string",
      description: "A prompt for an image model that paints the page's full background, at most 350 characters.",
    },
    colors: {
      type: "object",
      additionalProperties: false,
      required: [...THEME_COLORS],
      properties: Object.fromEntries(THEME_COLORS.map((role) => [role, {
        type: "string",
        description: `Hex color #rrggbb for ${COLOR_ROLES[role]}.`,
      }])),
    },
    headingFont: { type: "string", description: "A Google Fonts family name for headings, spelled exactly as on fonts.google.com." },
    bodyFont: { type: "string", description: "A readable Google Fonts family name for body text, spelled exactly as on fonts.google.com." },
    headingCase: { type: "string", enum: ["normal", "uppercase"] },
    radius: { type: "integer", description: "Corner rounding in pixels, 0 to 20." },
  },
};

const SYSTEM_PROMPT = `You design skins for pages on Animates, where a maker's household devices come alive as characters.
Turn the maker's request into a complete look: a background picture, a palette taken from that picture, two Google Fonts, heading case, and corner radius.
The request is the theme. Follow it fully and literally, and push its mood further rather than softening it. The world's name and description are only context; do not paint the world's real place unless the request asks for it.

imagePrompt: one vivid scene that fills the whole page behind the content and is unmistakably the request. At most 350 characters, plain words, no hex codes. Name the subject, setting, lighting, and two or three dominant colors by name. Ask for an uncluttered middle, because cards and text sit on top. Never ask for text, letters, logos, watermarks, or real people.

Colors: every value is #rrggbb for the role described, and the palette must look like the picture: background and surface are the picture's dominant dark (or light) tones, and accent is its most striking highlight color. The background color is laid over the picture as a tint. Text must stay easy to read: main, secondary, and muted text need a contrast ratio of at least 4.5 against both the background and surface colors; accentText needs 4.5 against accent; accent, positive, and caution need at least 3 against the background and surface. Positive should read as "good" and caution as "warning" within the palette.

Fonts: any Google Fonts family whose character fits the request, spelled exactly as Google Fonts lists it. The heading font should be expressive and on-theme. The body font must be comfortable for paragraphs at small sizes. Use uppercase headings only with fonts that stay readable in capitals, never with script or handwriting fonts.

Never include brand names or trademarks in the skin name or the image prompt.`;

export class WorldThemeError extends Error {
  constructor(message: string, readonly problems: readonly string[] = []) {
    super(message);
    this.name = "WorldThemeError";
  }
}

type BedrockLike = { send(command: ConverseCommand | InvokeModelCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown> };

export type ThemeModelConfig = Readonly<{
  region: string;
  modelId: string;
  client?: BedrockLike;
  /** Whether a Google Fonts family exists; defaults to asking Google Fonts. */
  fontExists?: (family: string) => Promise<boolean>;
}>;

/** A designed skin before its picture is painted. */
export type WorldThemeDesign = Readonly<{ theme: WorldTheme; imagePrompt: string }>;

/** One structured-output call, validated; regenerates once with the problems. */
export async function generateWorldTheme(
  request: Readonly<{ prompt: string; worldName: string; worldDescription: string }>,
  config: ThemeModelConfig,
): Promise<WorldThemeDesign> {
  const prompt = request.prompt.trim();
  if (prompt.length === 0 || prompt.length > 300) throw new WorldThemeError("Describe the look in 1 to 300 characters.");
  const client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  const fontExists = config.fontExists ?? googleFontExists;
  let feedback: string[] = [];
  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const body = {
      task: "design_world_skin",
      request: prompt,
      world: { name: request.worldName, description: request.worldDescription },
      ...(feedback.length > 0 ? { previousProblems: feedback } : {}),
    };
    const response = await client.send(new ConverseCommand({
      modelId: config.modelId,
      system: [{ text: SYSTEM_PROMPT }],
      messages: [{ role: "user", content: [{ text: JSON.stringify(body) }] }],
      inferenceConfig: { maxTokens: 2_000 },
      outputConfig: {
        textFormat: {
          type: "json_schema",
          structure: { jsonSchema: { name: "world_skin", description: "A world page skin", schema: JSON.stringify(DESIGN_SCHEMA) } },
        },
      },
    } as ConstructorParameters<typeof ConverseCommand>[0]), { abortSignal: AbortSignal.timeout(90_000) });
    const raw = parseResponse(response);
    if (!isRecord(raw)) {
      feedback = ["The answer was not the requested JSON object."];
      continue;
    }
    const imagePrompt = typeof raw.imagePrompt === "string" ? raw.imagePrompt.trim().slice(0, 1_000) : "";
    const draft: Record<string, unknown> = {
      schemaVersion: 2,
      name: raw.name,
      colors: raw.colors,
      headingFont: typeof raw.headingFont === "string" ? raw.headingFont.trim() : raw.headingFont,
      bodyFont: typeof raw.bodyFont === "string" ? raw.bodyFont.trim() : raw.bodyFont,
      headingCase: raw.headingCase,
      radius: raw.radius,
      backdrop: null,
    };
    // The model picks the mood; contrast is fixed here rather than trusted.
    if (validateWorldTheme(draft).every((problem) => problem.includes("contrast"))) {
      draft.colors = repairThemeContrast(draft.colors as Record<ThemeColor, string>);
    }
    const problems = validateWorldTheme(draft);
    if (imagePrompt.length === 0) problems.push("imagePrompt must describe the background picture.");
    for (const key of ["headingFont", "bodyFont"] as const) {
      const family = draft[key];
      if (typeof family === "string" && FONT_NAME.test(family) && !(await fontExists(family).catch(() => false))) {
        problems.push(`${key} "${family}" is not a Google Fonts family.`);
      }
    }
    if (problems.length === 0) return { theme: parseWorldTheme(draft)!, imagePrompt };
    feedback = problems;
  }
  throw new WorldThemeError("The designer couldn't make a readable skin from that. Try describing it differently.", feedback);
}

/** Google Fonts answers 400 for a family it does not have. */
export async function googleFontExists(family: string): Promise<boolean> {
  if (!FONT_NAME.test(family)) return false;
  const response = await fetch(`https://fonts.googleapis.com/css2?family=${encodeURIComponent(family).replaceAll("%20", "+")}`, {
    signal: AbortSignal.timeout(5_000),
  });
  return response.ok;
}

const PALETTE_SCHEMA = {
  type: "object",
  additionalProperties: false,
  required: ["colors"],
  properties: { colors: DESIGN_SCHEMA.properties.colors },
};

const PALETTE_PROMPT = `You are given a page background picture and the skin designed for it. Choose the page colors from the picture itself so the page and picture look like one piece.
background and surface: the picture's dominant deep tones (or its dominant pale tones for a bright picture); the background color is laid over the picture as a tint. field sits close to surface.
accent: the picture's most striking highlight color. border and rule: muted tones from the picture.
text, textSoft, muted: readable over background and surface, tinted toward the picture. Main, secondary, and muted text need contrast of at least 4.5 against background and surface; accentText needs 4.5 against accent; accent, positive, and caution need at least 3 against background and surface. Positive reads as "good", caution as "warning".
Every value is #rrggbb.`;

/**
 * Re-picks a skin's colors by looking at its painted background, so the page
 * matches the picture. Keeps the original colors if the answer is unusable.
 */
export async function matchPaletteToImage(
  theme: WorldTheme,
  jpeg: Uint8Array,
  config: Readonly<{ region: string; modelId: string; client?: BedrockLike }>,
): Promise<WorldTheme> {
  const client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  try {
    const response = await client.send(new ConverseCommand({
      modelId: config.modelId,
      system: [{ text: PALETTE_PROMPT }],
      messages: [{
        role: "user",
        content: [
          { image: { format: "jpeg", source: { bytes: jpeg } } },
          { text: JSON.stringify({ skin: theme.name, roles: COLOR_ROLES }) },
        ],
      }],
      inferenceConfig: { maxTokens: 1_000 },
      outputConfig: {
        textFormat: {
          type: "json_schema",
          structure: { jsonSchema: { name: "skin_palette", description: "Colors taken from the picture", schema: JSON.stringify(PALETTE_SCHEMA) } },
        },
      },
    } as ConstructorParameters<typeof ConverseCommand>[0]), { abortSignal: AbortSignal.timeout(30_000) });
    const raw = parseResponse(response);
    if (!isRecord(raw) || !isRecord(raw.colors)) return theme;
    const candidate = { ...theme, colors: raw.colors };
    if (!validateWorldTheme(candidate).every((problem) => problem.includes("contrast"))) return theme;
    const repaired = { ...theme, colors: repairThemeContrast(raw.colors as Record<ThemeColor, string>) };
    return parseWorldTheme(repaired) ?? theme;
  } catch {
    return theme;
  }
}

export type BackdropModelConfig = Readonly<{
  /** Stable Diffusion 3.5 Large is offered in us-west-2. */
  region: string;
  modelId: string;
  client?: BedrockLike;
}>;

/** Paints a skin's background as a 16:9 JPEG. */
export async function generateBackdropImage(imagePrompt: string, config: BackdropModelConfig): Promise<Uint8Array> {
  const client = config.client ?? new BedrockRuntimeClient({ region: config.region });
  const response = await client.send(new InvokeModelCommand({
    modelId: config.modelId,
    contentType: "application/json",
    accept: "application/json",
    body: JSON.stringify({
      prompt: imagePrompt,
      negative_prompt: "text, letters, words, captions, watermark, signature, logo, frame, border, user interface",
      mode: "text-to-image",
      aspect_ratio: "16:9",
      output_format: "jpeg",
    }),
  }), { abortSignal: AbortSignal.timeout(45_000) }) as { body?: Uint8Array };
  const result = JSON.parse(new TextDecoder().decode(response.body ?? new Uint8Array())) as {
    images?: string[];
    finish_reasons?: (string | null)[];
  };
  const image = result.images?.[0];
  if (result.finish_reasons?.[0] || image === undefined) {
    throw new WorldThemeError("The image designer wouldn't paint that one. Try describing the scene differently.");
  }
  return Uint8Array.from(Buffer.from(image, "base64"));
}

function parseResponse(response: unknown): unknown {
  const content = (response as { output?: { message?: { content?: { text?: string }[] } } })
    .output?.message?.content ?? [];
  const text = content.map((block) => block.text ?? "").join("").trim();
  try {
    return JSON.parse(text.replace(/^```(?:json)?\s*|\s*```$/gu, ""));
  } catch {
    return null;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}
