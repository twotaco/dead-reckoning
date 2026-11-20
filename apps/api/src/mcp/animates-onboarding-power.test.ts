import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { ACCESS_MANIFEST_TOOL_NAME } from "./mcp-dispatch.js";
import { SETUP_TOOLS } from "./setup-tools.js";

// The animates-onboarding power is text and configuration. These checks keep it
// consistent with the tools Animates offers. They cannot show that Kiro follows
// the skill; that is the owner's live run.

const POWER = join(import.meta.dirname, "..", "..", "..", "..", "powers/animates-onboarding");
const SKILL_NAME = "add-device-and-mate";
const SETUP_NAMES: string[] = SETUP_TOOLS.map((tool) => tool.name);
const OFFERED = new Set<string>([...SETUP_NAMES, ACCESS_MANIFEST_TOOL_NAME]);
const NOT_USED = ["draft_device_model", "request_device_check"];

const read = (path: string) => readFileSync(join(POWER, path), "utf8");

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

/** Problems with a manifest, as the Agent Plugins 1.0.0 required fields. */
function manifestProblems(manifest: Record<string, unknown>): string[] {
  const problems: string[] = [];
  if (manifest.$schema !== "https://agent-plugins.org/schemas/1.0.0/plugin.schema.json") problems.push("$schema");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(String(manifest.name))) problems.push("name");
  if (!/^\d+\.\d+\.\d+$/u.test(String(manifest.version))) problems.push("version");
  if (String(manifest.description ?? "").length === 0) problems.push("description");
  if (!(manifest.author as { name?: string } | undefined)?.name) problems.push("author");
  if (!Array.isArray(manifest.keywords) || manifest.keywords.length === 0) problems.push("keywords");
  return problems;
}

/** Problems with a skill's frontmatter against its folder name, as the Agent Skills rules. */
function skillProblems(text: string, folder: string): string[] {
  const meta = frontmatter(text);
  const problems: string[] = [];
  if (meta.name !== folder) problems.push("name differs from folder");
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(meta.name ?? "") || (meta.name ?? "").length > 64) problems.push("name form");
  const length = (meta.description ?? "").length;
  if (length < 1 || length > 1024) problems.push("description length");
  return problems;
}

type McpConfig = { $schema?: string; mcpServers?: Record<string, { type?: string; url?: string; headers?: Record<string, string> }> };

/**
 * Problems with the MCP configuration: the Agent Plugins MCP schema at the manifest's version (Kiro loads no
 * server without it), only the animates server, streamable HTTP over https, with the exact header.
 */
function mcpProblems(config: McpConfig): string[] {
  const problems: string[] = [];
  if (config.$schema !== "https://agent-plugins.org/schemas/1.0.0/mcp.schema.json") problems.push("$schema");
  if (Object.keys(config).some((key) => key !== "$schema" && key !== "mcpServers")) problems.push("fields");
  const servers = config.mcpServers ?? {};
  if (Object.keys(servers).join() !== "animates") problems.push("servers");
  const server = servers.animates;
  if (server?.type !== "streamable-http") problems.push("type");
  if (!server?.url?.startsWith("https://")) problems.push("url");
  if (JSON.stringify(server?.headers) !== JSON.stringify({ Authorization: "Bearer ${ANIMATES_AGENT_TOKEN}" })) problems.push("header");
  return problems;
}

/** Backticked snake_case names that are not an offered tool, ignoring those in a sentence that says Kiro does not use them. */
function unknownTools(text: string): string[] {
  const unknown: string[] = [];
  for (const line of text.split("\n")) {
    for (const match of line.matchAll(/`([a-z]+(?:_[a-z]+)+)`/gu)) {
      const name = match[1]!;
      if (OFFERED.has(name)) continue;
      if (NOT_USED.includes(name) && /does not use/iu.test(line)) continue;
      unknown.push(name);
    }
  }
  return unknown;
}

const missingTools = (text: string) => [...OFFERED].filter((name) => !text.includes(`\`${name}\``));
const credentialShaped = (text: string) => /anm1\.[^.\s`"']+\.[^.\s`"']+/u.test(text);
const cottageNames = (text: string) => text.match(/moulder|scullery|deep focus|roomba|tapo/giu) ?? [];

describe("the animates-onboarding power", () => {
  const skill = read(`skills/${SKILL_NAME}/SKILL.md`);
  const readme = read("README.md");

  it("has a valid manifest", () => {
    expect(manifestProblems(JSON.parse(read("plugin.json")) as Record<string, unknown>)).toEqual([]);
    expect(manifestProblems({ name: "Bad Name" })).toEqual(["$schema", "name", "version", "description", "author", "keywords"]);
  });

  it("keeps its rules in the skill, because Kiro loads no steering folder from a plugin", () => {
    expect(existsSync(join(POWER, "steering"))).toBe(false);
    expect(skill).toContain("## Rules for this connection");
  });

  it("has skill frontmatter that follows the Agent Skills rules", () => {
    expect(skillProblems(skill, SKILL_NAME)).toEqual([]);
    expect(skillProblems("---\nname: Other\ndescription:\n---\n", SKILL_NAME)).toEqual(["name differs from folder", "name form", "description length"]);
  });

  it("configures only the animates server with the token read from the environment", () => {
    expect(mcpProblems(JSON.parse(read("mcp.json")))).toEqual([]);
    const bad = { extra: 1, mcpServers: { animates: { url: "http://x/mcp", headers: { Authorization: "Bearer anm1.a.b" } }, other: {} } };
    expect(mcpProblems(bad as McpConfig)).toEqual(["$schema", "fields", "servers", "type", "url", "header"]);
  });

  it("names only tools that Animates offers", () => {
    expect(unknownTools(skill)).toEqual([]);
    expect(unknownTools("Call `draft_device_model` now.")).toEqual(["draft_device_model"]);
    expect(unknownTools("Kiro does not use `draft_device_model`.")).toEqual([]);
    expect(unknownTools("Call `delete_world`.")).toEqual(["delete_world"]);
  });

  it("names every setup tool and the access manifest tool in the skill", () => {
    expect(missingTools(skill)).toEqual([]);
    expect(missingTools("`inspect_world_setup`")).toHaveLength(OFFERED.size - 1);
  });

  it("holds no text shaped like a credential", () => {
    for (const file of filesUnder(POWER)) expect(credentialShaped(readFileSync(file, "utf8")), relative(POWER, file)).toBe(false);
    expect(credentialShaped("Bearer anm1.abc123.def456")).toBe(true);
  });

  it("names nothing from the cottage World", () => {
    for (const [name, text] of [["skill", skill], ["readme", readme]] as const) expect(cottageNames(text), name).toEqual([]);
    expect(cottageNames("Moulder asks the Roomba.")).toEqual(["Moulder", "Roomba"]);
  });
});
