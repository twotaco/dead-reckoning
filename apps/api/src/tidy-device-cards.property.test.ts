import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import { parseInventory } from "./controllers.js";

const via = fc.constantFrom("board", "camera", "usb", "i2c", "wifi");
const model = fc.constantFrom("irobot-roomba-960", "raspberry-pi-camera", "bme280", "raspberry-pi-zero-w");
const check = fc.record({ capability: fc.constantFrom("local.telemetry.robot-state", "local.video.still"), ok: fc.boolean(),
  result: fc.string({ maxLength: 40 }), reason: fc.constantFrom(undefined, "unreachable", "login", "other") });
const part = fc.record({ via, model, description: fc.constant("A part"), checks: fc.array(check, { maxLength: 4 }) });

describe("Property 2: the signature holds what is attached, never a check", () => {
  it("is the same for the same parts whatever their checks say", () => {
    fc.assert(fc.property(fc.array(part, { minLength: 1, maxLength: 4 }), fc.array(fc.array(check, { maxLength: 4 }), { maxLength: 4 }), (parts, other) => {
      const changed = parts.map((item, index) => ({ ...item, checks: other[index] ?? [] }));
      expect(parseInventory({ parts: changed }).signature).toBe(parseInventory({ parts }).signature);
    }));
  });

  it("differs when a part is added, removed, or another model", () => {
    fc.assert(fc.property(fc.array(part, { minLength: 1, maxLength: 3 }), part, (parts, extra) => {
      const base = parseInventory({ parts }).signature;
      expect(parseInventory({ parts: [...parts, extra] }).signature).not.toBe(base);
      expect(parseInventory({ parts: parts.slice(0, -1) }).signature).not.toBe(base);
      const first = parts[0]!;
      const swapped = { ...first, model: first.model === "bme280" ? "irobot-roomba-960" : "bme280" };
      expect(parseInventory({ parts: [swapped, ...parts.slice(1)] }).signature).not.toBe(base);
    }));
  });

  it("keeps only the reasons unreachable and login, and only on a failed check", () => {
    fc.assert(fc.property(check, (one) => {
      const [kept] = parseInventory({ parts: [{ via: "wifi", model: "bme280", description: "x", checks: [one] }] }).parts[0]!.checks;
      const allowed = !one.ok && (one.reason === "unreachable" || one.reason === "login");
      expect(kept?.reason).toBe(allowed ? one.reason : undefined);
    }));
  });
});
