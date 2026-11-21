import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { cardSummary } from "./device-summary.js";
import { device } from "./device-summary-fixtures.js";
import { VERBS } from "./registry-find.js";
import type { SummaryCapability } from "./device-summary.js";

const NOW = new Date("2026-11-20T10:00:00.000Z");
const slugs = VERBS.map((verb) => verb.slug);
const capabilityArb = fc.record({
  name: fc.uuid(),
  kind: fc.constantFrom("sense", "action"),
  status: fc.constantFrom("available", "unverified", "unavailable", "not_connected"),
  use: fc.constantFrom("in_use", "not_using", "not_on_device"),
  verbs: fc.array(fc.constantFrom(...slugs), { maxLength: 3 }),
  summary: fc.string({ minLength: 1, maxLength: 10 }),
  latestValue: fc.option(fc.string({ maxLength: 6 }), { nil: null }),
  readingAt: fc.option(fc.integer({ min: 0, max: 5000 }).map((m) => new Date(NOW.getTime() - m * 60_000).toISOString()), { nil: null }),
}) as unknown as fc.Arbitrary<SummaryCapability>;
const capabilities = fc.array(capabilityArb, { maxLength: 12 });
const count = (line: string | null) => [...(line ?? "").matchAll(/(\d+) of (\d+)/g)].map((m) => [Number(m[1]), Number(m[2])] as const);

describe("device summary (properties)", () => {
  // Property 2: allowed <= actions <= all and tested <= all for any capability list
  // Validates: Requirements 3.3, 3.4
  it("keeps allowed <= actions <= all and tested <= all", () => {
    fc.assert(fc.property(capabilities, (list) => {
      const line = cardSummary(device({ capabilities: list }), NOW).count;
      const visible = list.filter((c) => c.use !== "not_on_device");
      if (visible.length === 0) {
        expect(line).toBeNull();
        return;
      }
      const pairs = count(line);
      const tested = pairs[pairs.length - 1]!;
      expect(tested[1]).toBe(visible.length);
      expect(tested[0]).toBeLessThanOrEqual(visible.length);
      if (pairs.length === 2) {
        expect(pairs[0]![1]).toBe(visible.filter((c) => c.kind === "action").length);
        expect(pairs[0]![0]).toBeLessThanOrEqual(pairs[0]![1]);
        expect(pairs[0]![1]).toBeLessThanOrEqual(visible.length);
      }
    }));
  });

  // Property 3: The chips are the distinct verbs of In use capabilities, in VERBS order
  // Validates: Requirements 3.2
  it("shows exactly the distinct verbs of In use capabilities, in order", () => {
    fc.assert(fc.property(capabilities, (list) => {
      const held = new Set(list.filter((c) => c.use === "in_use").flatMap((c) => c.verbs ?? []));
      expect(cardSummary(device({ capabilities: list }), NOW).chips).toEqual(slugs.filter((slug) => held.has(slug)));
    }));
  });

  // Property 4: The Status_Line depends only on paused, connected and the newest time
  // Validates: Requirements 1.2 to 1.5
  it("depends only on paused, connected and the newest time heard", () => {
    const time = fc.option(fc.integer({ min: 0, max: 9000 }).map((m) => new Date(NOW.getTime() - m * 60_000).toISOString()), { nil: null });
    fc.assert(fc.property(fc.boolean(), fc.boolean(), time, time, time, capabilities, (paused, connected, seen, gateway, reported, list) => {
      const base = { paused, connected, lastReportedAt: reported, gateway: { lastSeenAt: gateway } as never, board: { online: false, lastSeenAt: seen } as never };
      expect(cardSummary(device({ ...base, capabilities: list }), NOW).status).toBe(cardSummary(device(base), NOW).status);
    }));
  });

  // Property 5: The last event is never a reading from a capability with no verbs or one that is Not on this device
  // Validates: Requirements 4.1, 4.2, 4.4
  it("never takes the last event from a housekeeping or Not on this device reading", () => {
    fc.assert(fc.property(capabilities, (list) => {
      const last = cardSummary(device({ capabilities: list }), NOW).last;
      if (last === null) return;
      const sources = list.filter((c) => c.use !== "not_on_device" && (c.verbs ?? []).length > 0 && c.readingAt === last.at);
      expect(sources.length).toBeGreaterThan(0);
    }));
  });
});
