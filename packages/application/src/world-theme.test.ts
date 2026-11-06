import { describe, expect, it } from "vitest";

import {
  contrastRatio,
  generateBackdropImage,
  generateWorldTheme,
  parseWorldTheme,
  repairThemeContrast,
  validateWorldTheme,
  type WorldTheme,
} from "./world-theme.js";

const theme: WorldTheme = {
  schemaVersion: 2,
  name: "Lanterns in the Fog",
  colors: {
    background: "#0b1024", surface: "#151a33", field: "#1b2140", text: "#f4efe6", textSoft: "#c9c2dc",
    muted: "#a8a0c2", border: "#394065", rule: "#232944", accent: "#ff9f1c", accentText: "#241100",
    positive: "#7ee787", caution: "#ff5d7a",
  },
  headingFont: "Creepster",
  bodyFont: "Nunito",
  headingCase: "normal",
  radius: 14,
  backdrop: { imageId: "6f1c2a4e-9b7d-4c3a-8e21-5d0f3b9a7c11" },
};

describe("world themes", () => {
  it("accepts a readable theme with any font name and a generated backdrop", () => {
    expect(validateWorldTheme(theme)).toEqual([]);
    expect(parseWorldTheme(theme)).toEqual(theme);
    expect(parseWorldTheme({ ...theme, headingFont: "Butcherman", backdrop: null })?.headingFont).toBe("Butcherman");
  });

  it("refuses anything that could become CSS or a URL", () => {
    const problems = validateWorldTheme({
      ...theme,
      headingFont: "x\"); background: url(https://example.com",
      backdrop: { imageId: "../../other-world/skins/a" },
      colors: { ...theme.colors, accent: "red; display:none" },
    });
    expect(problems).toEqual(expect.arrayContaining([
      "colors.accent must be a hex color like #1a2b3c.",
      "headingFont must be a font family name.",
      "backdrop must be null or { imageId } with a generated image's id.",
    ]));
    expect(parseWorldTheme({ ...theme, radius: 99 })).toBeNull();
    expect(parseWorldTheme({ ...theme, schemaVersion: 1 })).toBeNull();
  });

  it("refuses unreadable text and repairs it while keeping hues", () => {
    const murky = { ...theme.colors, muted: "#3a3f5a", accentText: "#ff9f1c" };
    expect(validateWorldTheme({ ...theme, colors: murky }).some((problem) => problem.startsWith("muted on surface"))).toBe(true);
    const repaired = repairThemeContrast(murky);
    expect(validateWorldTheme({ ...theme, colors: repaired })).toEqual([]);
    expect(contrastRatio(repaired.muted, repaired.surface)).toBeGreaterThanOrEqual(4.5);
  });

  it("repairs a pale page with dark cards", () => {
    const mixed = { ...theme.colors, background: "#f6ead8", text: "#c9b9a0", textSoft: "#d8c8b0", muted: "#bfae95" };
    expect(validateWorldTheme({ ...theme, colors: repairThemeContrast(mixed) })).toEqual([]);
  });

  it("designs a skin and its picture prompt, fixing contrast and checking fonts", async () => {
    const answer = {
      name: theme.name, imagePrompt: "A foggy forest at midnight lit by paper lanterns",
      colors: { ...theme.colors, muted: "#3a3f5a" }, headingFont: "Creepster", bodyFont: "Nunito", headingCase: "normal", radius: 14,
    };
    const send = async () => ({ output: { message: { content: [{ text: JSON.stringify(answer) }] } } });
    const designed = await generateWorldTheme(
      { prompt: "Halloween forest at midnight", worldName: "Cottage", worldDescription: "" },
      { region: "us-east-1", modelId: "m", client: { send }, fontExists: async () => true },
    );
    expect(validateWorldTheme(designed.theme)).toEqual([]);
    expect(designed.theme.backdrop).toBeNull();
    expect(designed.imagePrompt).toContain("lanterns");
    await expect(generateWorldTheme({ prompt: " ", worldName: "c", worldDescription: "" },
      { region: "r", modelId: "m", client: { send } })).rejects.toThrow("Describe the look");
  });

  it("asks again when a font does not exist", async () => {
    let calls = 0;
    const send = async () => {
      calls += 1;
      return { output: { message: { content: [{ text: JSON.stringify({
        name: "Haunted", imagePrompt: "A haunted hall", colors: theme.colors, headingCase: "normal", radius: 4,
        headingFont: calls === 1 ? "Spooky Made Up" : "Creepster", bodyFont: "Lora",
      }) }] } } };
    };
    const designed = await generateWorldTheme(
      { prompt: "haunted house", worldName: "c", worldDescription: "" },
      { region: "r", modelId: "m", client: { send }, fontExists: async (family) => family !== "Spooky Made Up" },
    );
    expect(calls).toBe(2);
    expect(designed.theme.headingFont).toBe("Creepster");
  });

  it("paints a backdrop and reports a filtered picture plainly", async () => {
    const reply = (body: unknown) => async () => ({ body: new TextEncoder().encode(JSON.stringify(body)) });
    const image = await generateBackdropImage("a hall", {
      region: "us-west-2", modelId: "m", client: { send: reply({ images: [Buffer.from("jpeg").toString("base64")], finish_reasons: [null] }) },
    });
    expect(Buffer.from(image).toString()).toBe("jpeg");
    await expect(generateBackdropImage("x", {
      region: "us-west-2", modelId: "m", client: { send: reply({ images: [], finish_reasons: ["Filter reason: prompt"] }) },
    })).rejects.toThrow("wouldn't paint");
  });
});
