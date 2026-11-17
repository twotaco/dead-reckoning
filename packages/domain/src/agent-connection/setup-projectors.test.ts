import { describe, expect, it } from "vitest";

import { OPERATION_REGISTRY } from "./index.js";
import {
  ProjectionRejectedError,
  assertCanRegisterImplemented,
  isSafeProjector,
} from "./safe-projection.js";
import { inspectRegistryProjector, inspectWorldSetupProjector } from "./setup-projectors.js";

const CANARY = "CANARY-do-not-leak";

describe("setup operation projectors", () => {
  // The guard in access-projection.test.ts uses a copy of one entry. This reads the real registry,
  // so an Implemented setup operation can never keep a stub that throws.
  it("gives every Implemented setup operation in the real registry its own safe projector", () => {
    const implemented = [...OPERATION_REGISTRY.values()].filter((definition) => definition.availability === "implemented");
    expect(implemented.map((definition) => definition.operation).sort())
      .toEqual(["draft_device_setup", "draft_mate_onboarding", "inspect_registry", "inspect_world_setup"]);
    for (const definition of implemented) {
      expect(isSafeProjector(definition.projectSafeResponse), definition.operation).toBe(true);
      expect(() => assertCanRegisterImplemented(definition), definition.operation).not.toThrow();
      // A real projector rejects a source of the wrong shape; a stub would throw its own message instead.
      expect(() => definition.projectSafeResponse({}), definition.operation).toThrow(ProjectionRejectedError);
    }
  });

  it("builds the World setup from its field list and drops every other field", () => {
    const source = {
      world: { id: "w", name: "World", description: null, timeZone: "Asia/Tokyo", secret: CANARY },
      devices: [{
        id: "d", alias: "Cam", model: "m", parts: ["p"], placement: null, paused: false, gatewayId: null, mateId: null,
        capabilities: [{ name: "n", kind: "read", status: "available", observedResult: CANARY }],
        privateConfigReference: CANARY,
      }],
      mates: [{ id: "a", name: "Mate", identitySummary: "Who.", traits: ["t"], deviceId: null, continuity: CANARY }],
      gateways: [{ id: "g", name: "Mac", online: true, tokenHash: CANARY, lastSeenAt: CANARY }],
      memories: CANARY,
    };
    const projected = inspectWorldSetupProjector(source);
    expect(JSON.stringify(projected)).not.toContain(CANARY);
    expect(Object.keys(projected).sort()).toEqual(["devices", "gateways", "mates", "world"]);
  });

  it("cuts a text longer than the web app allows to the limit, ends it with an ellipsis, and still rejects a wrong type", () => {
    const model = {
      slug: "s", manufacturer: "m", model: "x", category: null, connection: null, origin: "curated", proven: false, capabilities: [],
    };
    expect(() => inspectRegistryProjector({ models: [model], more: false })).not.toThrow();
    const long = inspectRegistryProjector({ models: [{ ...model, manufacturer: "m".repeat(61) }], more: false });
    expect(long.models[0]!.manufacturer).toBe(`${"m".repeat(57)}...`);
    expect(long.models[0]!.manufacturer).toHaveLength(60);
    const exact = inspectRegistryProjector({ models: [{ ...model, manufacturer: "m".repeat(60) }], more: false });
    expect(exact.models[0]!.manufacturer).toBe("m".repeat(60));
    expect(() => inspectRegistryProjector({ models: [{ ...model, manufacturer: 7 }], more: false })).toThrow(ProjectionRejectedError);
    expect(() => inspectRegistryProjector({ models: [{ ...model, slug: undefined }], more: false })).toThrow(ProjectionRejectedError);
  });
});
