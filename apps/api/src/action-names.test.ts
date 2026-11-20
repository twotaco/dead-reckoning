import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const root = fileURLToPath(new URL("../../../", import.meta.url));
const NAMED = /local\.action\.(bounded-start-stop|find|dock)\b/u;

function sources(folder: string): string[] {
  return readdirSync(folder).flatMap((name) => {
    const path = join(folder, name);
    if (name === "node_modules" || name === "dist") return [];
    if (statSync(path).isDirectory()) return sources(path);
    return /\.(ts|tsx)$/u.test(name) && !/\.test\.tsx?$/u.test(name) ? [path] : [];
  });
}

describe("naming an action", () => {
  // V2 Mates choose to move, Requirement 4.2: no code compares a capability name to word an action.
  it("is left to the registry entry: no source line outside tests, migrations and scripts names one of the Roomba's actions", () => {
    const found = ["apps/api/src", "apps/mission-control/src", "packages/application/src", "packages/domain/src", "packages/postgres/src"]
      .flatMap((folder) => sources(join(root, folder)))
      // The owner-approved hardware proposal catalogue (Requirement 6 of the frozen spec) is its own flow, not the Channel's.
      .filter((path) => !path.endsWith("physical-action-proposal.ts"))
      .filter((path) => readFileSync(path, "utf8").split("\n").some((line) => NAMED.test(line)))
      .map((path) => path.slice(root.length));
    expect(found).toEqual([]);
  });
});
