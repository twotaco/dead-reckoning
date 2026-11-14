/**
 * Lockfile and version checks (task 8.3): the MCP SDK is pinned exactly
 * wherever it is declared, the lockfile resolves one copy at that version,
 * and the installed copy matches.
 */
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import { REQUIRED_MCP_SDK_VERSION } from "./version-guard.js";

const root = new URL("../../../../", import.meta.url);
const read = (path: string): Record<string, any> => JSON.parse(readFileSync(new URL(path, root), "utf8")); // eslint-disable-line @typescript-eslint/no-explicit-any
const SDK = "@modelcontextprotocol/sdk";

describe("MCP SDK pin", () => {
  it("is declared with the exact version in every workspace that uses it", () => {
    const manifests = ["package.json", "apps/api/package.json", "packages/postgres/package.json", "packages/domain/package.json", "packages/application/package.json"];
    const declared = manifests
      .map((path) => read(path))
      .flatMap((manifest) => [manifest.dependencies?.[SDK], manifest.devDependencies?.[SDK], manifest.peerDependencies?.[SDK]])
      .filter((range): range is string => typeof range === "string");
    expect(declared.length).toBeGreaterThan(0);
    for (const range of declared) expect(range).toBe(REQUIRED_MCP_SDK_VERSION);
  });

  it("resolves to one copy in the lockfile, at that version", () => {
    const packages = read("package-lock.json").packages as Record<string, { version?: string }>;
    const copies = Object.entries(packages).filter(([path]) => path === `node_modules/${SDK}` || path.endsWith(`/node_modules/${SDK}`));
    expect(copies.map(([path]) => path)).toEqual([`node_modules/${SDK}`]);
    expect(copies[0]![1].version).toBe(REQUIRED_MCP_SDK_VERSION);
  });

  it("is installed at that version", () => {
    expect(read(`node_modules/${SDK}/package.json`).version).toBe(REQUIRED_MCP_SDK_VERSION);
  });
});
