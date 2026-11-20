import * as fc from "fast-check";
import { describe, expect, it } from "vitest";

import type { DeviceModel } from "./Platform.js";
import { DEVICE_TYPES, findModels, modelType, modelTypes, modelVerbs, NO_FINDER, VERBS, type Finder } from "./registry-find.js";

const word = fc.constantFrom("Tuya", "Roomba", "BME280", "GPIO", "I2C", "camera", "lock", "Home Assistant", "temperature", "doorbell", "Acme", "zeta");
const verbSlugs = VERBS.map((verb) => verb.slug);
const model = fc.record({
  id: fc.uuid(),
  manufacturer: fc.array(word, { maxLength: 2 }).map((w) => w.join(" ")),
  model: fc.array(word, { maxLength: 2 }).map((w) => w.join(" ")),
  category: word,
  type: fc.option(fc.constantFrom(...DEVICE_TYPES.map((type) => type.slug), "toaster"), { nil: undefined }),
  connection: fc.constantFrom("direct" as const, "vendor_cloud" as const, "local_bridge" as const, null),
  connectionDetail: word,
  connections: fc.array(fc.record({ via: fc.constantFrom("wifi", "serial"), summary: word }), { maxLength: 2 }),
  capabilities: fc.array(fc.record({
    name: fc.constantFrom("a.b", "c.d"), kind: fc.constantFrom("sense" as const, "action" as const), summary: word,
    verbs: fc.option(fc.subarray(verbSlugs, { maxLength: 3 }), { nil: undefined }),
  }), { maxLength: 3 }),
  notes: word,
  origin: fc.constantFrom("curated" as const, "proposed" as const),
  provenCapabilities: fc.integer({ min: 0, max: 2 }),
}) as fc.Arbitrary<DeviceModel>;
const models = fc.array(model, { maxLength: 12 });
const finder: fc.Arbitrary<Finder> = fc.record({
  query: fc.array(word, { maxLength: 2 }).map((w) => w.join(" ")),
  type: fc.option(fc.constantFrom(...DEVICE_TYPES.map((type) => type.slug)), { nil: null }),
  verb: fc.option(fc.constantFrom(...verbSlugs), { nil: null }),
  connection: fc.constantFrom("direct" as const, "vendor_cloud" as const, "local_bridge" as const, null),
  proven: fc.boolean(),
});

const text = (m: DeviceModel) => [m.manufacturer, m.model, DEVICE_TYPES.find((t) => t.slug === modelType(m))!.label, m.category, m.connectionDetail,
  ...(m.connections ?? []).map((c) => c.summary), ...m.capabilities.map((c) => c.summary),
  ...modelVerbs(m).map((v) => VERBS.find((x) => x.slug === v)!.label)].join("\n").toLowerCase();
const satisfies = (m: DeviceModel, f: Finder) =>
  (f.type === null || modelType(m) === f.type) && (f.verb === null || modelVerbs(m).includes(f.verb))
  && (f.connection === null || m.connection === f.connection) && (!f.proven || m.provenCapabilities > 0)
  && f.query.toLowerCase().split(/\s+/u).filter(Boolean).every((w) => text(m).includes(w));

describe("finding a device model", () => {
  it("Property 1: returns every model that satisfies the search and filters, and no other", () => {
    fc.assert(fc.property(models, finder, (list, f) => {
      const found = findModels(list, f);
      expect(found.every((m) => satisfies(m, f))).toBe(true);
      expect(found.length).toBe(list.filter((m) => satisfies(m, f)).length);
    }));
  });

  it("Property 2: an empty finder returns every model", () => {
    fc.assert(fc.property(models, fc.constantFrom("", "  ", " \t "), (list, spaces) => {
      expect(findModels(list, { ...NO_FINDER, query: spaces })).toHaveLength(list.length);
    }));
  });

  it("Property 3: proven models come first, each group by manufacturer then model, whatever order came in", () => {
    fc.assert(fc.property(models, (list) => {
      const found = findModels(list, NO_FINDER);
      const firstUnproven = found.findIndex((m) => m.provenCapabilities <= 0);
      if (firstUnproven >= 0) expect(found.slice(firstUnproven).every((m) => m.provenCapabilities <= 0)).toBe(true);
      for (const group of [found.filter((m) => m.provenCapabilities > 0), found.filter((m) => m.provenCapabilities <= 0)]) {
        for (let i = 1; i < group.length; i += 1) {
          const [a, b] = [group[i - 1]!, group[i]!];
          const by = a.manufacturer.localeCompare(b.manufacturer, undefined, { sensitivity: "base" })
            || a.model.localeCompare(b.model, undefined, { sensitivity: "base" });
          expect(by).toBeLessThanOrEqual(0);
        }
      }
      expect(findModels([...list].reverse(), NO_FINDER).map((m) => m.id)).toEqual(found.map((m) => m.id));
    }));
  });

  it("Property 4: search ignores case and the order of the words", () => {
    fc.assert(fc.property(models, finder, (list, f) => {
      const base = findModels(list, f).map((m) => m.id);
      const upper = findModels(list, { ...f, query: f.query.toUpperCase() }).map((m) => m.id);
      const reversed = findModels(list, { ...f, query: f.query.split(" ").reverse().join(" ") }).map((m) => m.id);
      expect(upper).toEqual(base);
      expect(reversed).toEqual(base);
    }));
  });

  it("Property 5: the type list has each type present once, in order, and every model has exactly one", () => {
    fc.assert(fc.property(models, (list) => {
      const types = modelTypes(list);
      expect(new Set(types).size).toBe(types.length);
      expect(types.map((t) => DEVICE_TYPES.findIndex((x) => x.slug === t))).toEqual([...types.map((t) => DEVICE_TYPES.findIndex((x) => x.slug === t))].sort((a, b) => a - b));
      for (const m of list) expect(DEVICE_TYPES.filter((t) => t.slug === modelType(m))).toHaveLength(1);
      expect(new Set(list.map(modelType))).toEqual(new Set(types));
    }));
  });
});
