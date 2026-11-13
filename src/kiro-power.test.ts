import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

// The kiro-epics power ships copies of the epic-layer skills. These checks keep
// the copies identical to .kiro/skills/ and the manifest valid for Kiro.

const ROOT = join(import.meta.dirname, "..");
const POWER = join(ROOT, "powers/kiro-epics");
const SKILLS = ["epic-page", "story", "good-vibes"];

function filesUnder(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? filesUnder(path) : [path];
  });
}

function frontmatter(text: string): Record<string, string> {
  const match = text.match(/^---\n([\s\S]*?)\n---\n/u);
  if (!match) return {};
  return Object.fromEntries(match[1]!.split("\n").map((line) => {
    const at = line.indexOf(":");
    return [line.slice(0, at).trim(), line.slice(at + 1).trim()];
  }));
}

describe("the kiro-epics power", () => {
  it("has a manifest with the fields Kiro requires", () => {
    const manifest = JSON.parse(readFileSync(join(POWER, "plugin.json"), "utf8")) as Record<string, unknown>;
    expect(manifest.$schema).toBe("https://agent-plugins.org/schemas/1.0.0/plugin.schema.json");
    expect(manifest.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
    expect(manifest.version).toMatch(/^\d+\.\d+\.\d+$/u);
    expect(String(manifest.description).length).toBeGreaterThan(0);
    expect((manifest.author as { name?: string }).name).toBeTruthy();
    expect(Array.isArray(manifest.keywords) && manifest.keywords.length > 0).toBe(true);
  });

  it.each(SKILLS)("ships an exact copy of the %s skill; run npm run power:build after changing it", (skill) => {
    const source = join(ROOT, ".kiro/skills", skill);
    const copy = join(POWER, "skills", skill);
    expect(existsSync(copy)).toBe(true);
    const sourceFiles = filesUnder(source).map((file) => relative(source, file)).sort();
    const copyFiles = filesUnder(copy).map((file) => relative(copy, file)).sort();
    expect(copyFiles).toEqual(sourceFiles);
    for (const file of sourceFiles) {
      expect(readFileSync(join(copy, file), "utf8"), file).toBe(readFileSync(join(source, file), "utf8"));
    }
  });

  it.each(SKILLS)("gives the %s skill frontmatter that follows the Agent Skills rules", (skill) => {
    const meta = frontmatter(readFileSync(join(POWER, "skills", skill, "SKILL.md"), "utf8"));
    expect(meta.name).toBe(skill);
    expect(meta.name!.length).toBeLessThanOrEqual(64);
    expect(meta.name).toMatch(/^[a-z0-9]+(?:-[a-z0-9]+)*$/u);
    expect(meta.description!.length).toBeGreaterThan(0);
    expect(meta.description!.length).toBeLessThanOrEqual(1024);
  });

  it("carries nothing specific to this project", () => {
    for (const file of filesUnder(join(POWER, "skills"))) {
      expect(readFileSync(file, "utf8"), relative(POWER, file)).not.toMatch(/animates|dead.reckoning|moulder|scullery|kiroween|cottage|product-vision\.md/iu);
    }
  });
});
