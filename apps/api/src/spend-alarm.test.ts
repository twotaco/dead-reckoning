import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { describe, expect, it } from "vitest";

const read = (file: string) => readFileSync(fileURLToPath(new URL(file, import.meta.url)), "utf8");

describe("the Spend_Alarm stops nothing", () => {
  // Requirement 7.2: it must not stop the World, delay a step, or change how much Mates talk. The code that times work and
  // scales an Urge never reads the alarm, so passing it cannot change either. The database test (spend-alarm.integration.test.ts
  // in packages/postgres) checks the same on stored work and Thoughts.
  it.each(["channel-work.ts", "perceptions.ts", "worker.ts", "../../../packages/postgres/src/pending-work.ts", "../../../packages/application/src/channel.ts"])(
    "%s never reads the alarm or the warning", (file) => {
      expect(read(file)).not.toMatch(/spendAlarm|spendWarning|claimSpendWarning/u);
    });
});
