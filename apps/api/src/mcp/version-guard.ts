/**
 * Build/startup guard that rejects any resolved @modelcontextprotocol/sdk
 * version other than the exact pinned version.
 *
 * Requirements: 7.3 — exact version 1.32.2 must be in use.
 *
 * Uses Node's standard module resolution (createRequire.resolve) to locate the
 * SDK, then walks up from the resolved sub-path to the root package.json that
 * carries the package name and version.  Fails closed: any resolution failure
 * or version mismatch throws at startup.
 */

import { readFileSync } from "fs";
import { createRequire } from "module";
import { dirname, join } from "path";

/** The exact SDK version this application requires. */
export const REQUIRED_MCP_SDK_VERSION = "1.32.2" as const;

// createRequire from this file's URL gives Node's normal CJS resolver rooted
// here, which walks up through node_modules exactly as require() would.
const _require = createRequire(import.meta.url);

/**
 * Reads the resolved SDK version using Node's standard module resolution.
 *
 * The SDK does not export "./package.json" in its exports map, so
 * _require.resolve('@modelcontextprotocol/sdk/package.json') resolves to the
 * dist/cjs sub-package.json ({"type":"commonjs"}, no version).  We walk up
 * from that file until we find the root package.json that has
 * name === "@modelcontextprotocol/sdk", then read its version.
 *
 * Returns "unknown" only if resolution itself throws (package not installed).
 */
function readResolvedSdkVersion(): string {
  try {
    // This anchors Node's resolver to the installed SDK directory tree.
    const subPkgPath = _require.resolve("@modelcontextprotocol/sdk/package.json");
    let dir = dirname(subPkgPath);
    for (let depth = 0; depth < 8; depth++) {
      const candidate = join(dir, "package.json");
      try {
        const pkg = JSON.parse(readFileSync(candidate, "utf-8")) as {
          name?: unknown;
          version?: unknown;
        };
        if (pkg.name === "@modelcontextprotocol/sdk") {
          return typeof pkg.version === "string" ? pkg.version : "unknown";
        }
      } catch {
        // candidate doesn't exist or isn't valid JSON; keep walking
      }
      const parent = dirname(dir);
      if (parent === dir) break; // filesystem root
      dir = parent;
    }
    return "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Throws if the resolved @modelcontextprotocol/sdk version is not exactly the
 * pinned version. Called by createMcpTransportConfig() so any startup path
 * that constructs the transport config fails fast on a version mismatch.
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
