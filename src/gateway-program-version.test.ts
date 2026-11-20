import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A gateway only learns it is out of date when Animates offers a higher VERSION than the
 * one it runs, so every change to the program must raise VERSION (Home gateway 9.10).
 * `program-version.txt` records the VERSION and a hash of the rest of the program.
 */
const DIR = join(import.meta.dirname, "..", "packages", "gateway");
const program = readFileSync(join(DIR, "animates_gateway.py"), "utf8");
const recorded = readFileSync(join(DIR, "program-version.txt"), "utf8").trim().split(/\s+/u);

const version = /^VERSION = "(\d+(?:\.\d+)*)"$/mu.exec(program)?.[1];
const withoutVersion = program.replace(/^VERSION = .*$/mu, "");
const hash = createHash("sha256").update(withoutVersion).digest("hex");

describe("the gateway program's VERSION", () => {
  it("is raised whenever the program changes", () => {
    expect(version, "animates_gateway.py must declare VERSION = \"x.y.z\"").toMatch(/^\d+\.\d+\.\d+$/u);
    const [recordedVersion, recordedHash] = recorded;
    if (hash !== recordedHash) {
      expect(version, "The gateway program changed: raise VERSION in packages/gateway/animates_gateway.py first.")
        .not.toBe(recordedVersion);
      expect.fail(`The gateway program changed and VERSION is now ${version}. Put this line in packages/gateway/program-version.txt:\n${version} ${hash}`);
    }
    expect(version, `VERSION changed without a program change, or program-version.txt was not updated. Put:\n${version} ${hash}`)
      .toBe(recordedVersion);
  });
});
