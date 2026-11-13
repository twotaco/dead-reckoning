/**
 * Build/startup guard that rejects any resolved @modelcontextprotocol/sdk
 * version other than the exact pinned version.
 *
 * Requirements: 7.3 — exact version 1.32.2 must be in use.
 *
 * Uses readFileSync with a relative URL path from import.meta.url so it works
 * in both Node ESM and Vitest's test runner without JSON import assertions or
 * createRequire gymnastics.
 */

import { readFileSync } from "fs";
import { fileURLToPath } from "url";

/** The exact SDK version this application requires. */
export const REQUIRED_MCP_SDK_VERSION = "1.32.2" as const;

/**
 * Reads the resolved SDK version from its own package.json.
 *
 * This file lives at apps/api/src/mcp/version-guard.ts, four directories up
 * from the monorepo root where node_modules lives:
 *   apps/api/src/mcp -> apps/api/src -> apps/api -> apps -> (root)
 */
function readResolvedSdkVersion(): string {
  try {
    const sdkPkgUrl = new URL(
      "../../../../node_modules/@modelcontextprotocol/sdk/package.json",
      import.meta.url,
    );
    const sdkPkgPath = fileURLToPath(sdkPkgUrl);
    const raw = readFileSync(sdkPkgPath, "utf-8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    if (typeof pkg.version !== "string") return "unknown";
    return pkg.version;
  } catch {
    return "unknown";
  }
}

/**
 * Throws if the resolved @modelcontextprotocol/sdk version is not the exact
 * pinned version. Called by createMcpTransportConfig() so any startup path
 * that constructs the transport config will fail fast.
 */
export function assertMcpSdkVersion(): void {
  const resolved = readResolvedSdkVersion();
  if (resolved !== REQUIRED_MCP_SDK_VERSION) {
    throw new Error(
      `MCP SDK version mismatch: required exactly ${REQUIRED_MCP_SDK_VERSION}, ` +
      `resolved ${resolved}. ` +
      `Update the lockfile or pin the dependency to the exact required version.`,
    );
  }
}
