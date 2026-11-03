import { readFile } from "node:fs/promises";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import {
  parseCapabilityManifest,
  selectCapabilityPaths,
  type CapabilityManifestInput,
  type ManifestStatus,
} from "./selection-gate.js";

const currentManifestUrls = [
  new URL("../../../artifacts/capability-manifest/roomba-960.json", import.meta.url),
  new URL("../../../artifacts/capability-manifest/tapo-c520ws.json", import.meta.url),
  new URL("../../../artifacts/capability-manifest/owned-smart-device.json", import.meta.url),
];

async function readCurrentManifests(): Promise<unknown[]> {
  return Promise.all(
    currentManifestUrls.map(async (url) => JSON.parse(await readFile(url, "utf8")) as unknown),
  );
}

function manifest(
  probe: string,
  installedDeviceId: string,
  findings: CapabilityManifestInput["findings"],
): CapabilityManifestInput {
  return {
    schemaVersion: 1,
    probe,
    installedDevice: { id: installedDeviceId },
    findings,
  };
}

describe("observation/action selection gate", () => {
  it("records the current all-Unverified hardware state as Incomplete without promoting adapters", async () => {
    const selection = selectCapabilityPaths(
      await readCurrentManifests(),
      new Date("2026-11-02T16:00:00.000Z"),
    );

    expect(selection).toMatchObject({
      status: "Incomplete",
      observation: null,
      boundedAction: null,
      promotedAdapters: [],
      fakeObservation: {
        enabled: true,
        label: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
      realDeviceSlice: { status: "Incomplete" },
      observationFallbackDisclosure: null,
      incompleteObservationCaseHistory: {
        status: "incomplete",
        failedStep: "genuine_physical_observation",
        generatedEvidenceUsed: false,
        deterministicInput: {
          enabled: true,
          label: "DETERMINISTIC FAKE INPUT",
          countsAsGenuinePhysicalObservation: false,
        },
      },
      releaseGate: { eligible: false },
    });
    expect(selection.candidates).toHaveLength(4);
    expect(selection.candidates.every((candidate) => candidate.status === "Unverified")).toBe(true);
    expect(selection.candidates.every((candidate) => !candidate.eligible)).toBe(true);
    expect(selection.incompleteObservationCaseHistory?.availableEvidence).toEqual([
      expect.objectContaining({
        capability: "rtsp.frame-observation",
        status: "Unverified",
        attempted: false,
        hasIndependentEvidence: false,
      }),
      expect.objectContaining({
        capability: "local.telemetry.robot-state",
        status: "Unverified",
        attempted: false,
        hasIndependentEvidence: false,
      }),
    ]);
  });

  it("selects and discloses a validated fallback when the preferred observation is unavailable", () => {
    const selection = selectCapabilityPaths([
      manifest("tapo-c520ws-frame-observation", "tapo-c520ws", [
        {
          capability: "rtsp.frame-observation",
          status: "Unavailable",
          attempted: true,
          safeEvidence: { captureCount: 0, separateConnections: false },
        },
      ]),
      manifest("roomba-960-local-viability", "roomba-960", [
        {
          capability: "local.telemetry.robot-state",
          status: "Available",
          attempted: true,
          safeEvidence: { reportedFieldNames: ["battery"] },
        },
        {
          capability: "local.action.bounded-start-stop",
          status: "Available",
          attempted: true,
          safeEvidence: { independentlyObservedMotion: "yes" },
        },
      ]),
    ], new Date("2026-11-02T16:00:00.000Z"));

    expect(selection.status).toBe("Ready");
    expect(selection.observation).toMatchObject({
      installedDeviceId: "roomba-960",
      capability: "local.telemetry.robot-state",
    });
    expect(selection.observationFallbackDisclosure).toContain("Using validated fallback roomba-960/local.telemetry.robot-state");
    expect(selection.fakeObservation.enabled).toBe(false);
    expect(selection.incompleteObservationCaseHistory).toBeNull();
  });

  it("selects a validated Tapo observation and independently observed smart-device action as a disclosed borrowed pair", () => {
    const selection = selectCapabilityPaths([
      manifest("tapo-c520ws-frame-observation", "tapo-c520ws", [
        {
          capability: "rtsp.frame-observation",
          status: "Available",
          attempted: true,
          safeEvidence: { captureCount: 2, separateConnections: true },
        },
      ]),
      manifest("owned-smart-light-switch-fallback", "porch-light", [
        {
          capability: "local.action.bounded-on-then-off",
          status: "Available",
          attempted: true,
          safeEvidence: { independentlyObservedTransition: "yes" },
        },
      ]),
    ], new Date("2026-11-02T16:00:00.000Z"));

    expect(selection.status).toBe("Ready");
    expect(selection.observation).toMatchObject({ installedDeviceId: "tapo-c520ws" });
    expect(selection.boundedAction).toMatchObject({ installedDeviceId: "porch-light" });
    expect(selection.borrowedCapabilityDisclosure).toContain("disclosed borrowed capability");
    expect(selection.fakeObservation.enabled).toBe(false);
    expect(selection.releaseGate.eligible).toBe(false);
  });

  it("rejects an Available label when the probe did not record required independent evidence", () => {
    const selection = selectCapabilityPaths([
      manifest("tapo-c520ws-frame-observation", "tapo-c520ws", [
        { capability: "rtsp.frame-observation", status: "Available", attempted: true },
      ]),
      manifest("owned-smart-light-switch-fallback", "porch-light", [
        { capability: "local.action.bounded-on-then-off", status: "Available", attempted: true },
      ]),
    ], new Date("2026-11-02T16:00:00.000Z"));

    expect(selection.status).toBe("Incomplete");
    expect(selection.observation).toBeNull();
    expect(selection.observationFallbackDisclosure).toBeNull();
    expect(selection.fakeObservation).toEqual({
      enabled: true,
      label: "DETERMINISTIC FAKE INPUT",
      countsAsGenuinePhysicalObservation: false,
    });
    expect(selection.incompleteObservationCaseHistory).toMatchObject({
      status: "incomplete",
      failedStep: "genuine_physical_observation",
      generatedEvidenceUsed: false,
    });
    expect(selection.candidates.filter((candidate) => candidate.status === "Available")).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ eligible: false, reason: expect.stringContaining("independent evidence") }),
      ]),
    );
  });

  it("fails closed on malformed or duplicate manifests", () => {
    expect(() => parseCapabilityManifest({ schemaVersion: 1, probe: "probe", findings: [] })).toThrow(
      "installed device",
    );
    const valid = manifest("probe", "device", []);
    expect(() => selectCapabilityPaths([valid, valid])).toThrow("Duplicate capability manifest");
  });

  it("never selects hardware when every supported finding is Unavailable or Unverified", () => {
    // **Validates: Requirements 2.5-2.7, 5.5, 5.9, 11.2, 12.1, 12.5**
    fc.assert(
      fc.property(
        fc.array(fc.constantFrom<ManifestStatus>("Unavailable", "Unverified"), {
          minLength: 4,
          maxLength: 4,
        }),
        (statuses) => {
          const [tapoStatus, roombaObservationStatus, roombaActionStatus, smartActionStatus] = statuses;
          const selection = selectCapabilityPaths([
            manifest("tapo-c520ws-frame-observation", "tapo-c520ws", [
              {
                capability: "rtsp.frame-observation",
                status: tapoStatus!,
                attempted: true,
                safeEvidence: { captureCount: 2, separateConnections: true },
              },
            ]),
            manifest("roomba-960-local-viability", "roomba-960", [
              {
                capability: "local.telemetry.robot-state",
                status: roombaObservationStatus!,
                attempted: true,
                safeEvidence: { reportedFieldNames: ["batPct"] },
              },
              {
                capability: "local.action.bounded-start-stop",
                status: roombaActionStatus!,
                attempted: true,
                safeEvidence: { independentlyObservedMotion: "yes" },
              },
            ]),
            manifest("owned-smart-light-switch-fallback", "owned-smart-device", [
              {
                capability: "local.action.bounded-on-then-off",
                status: smartActionStatus!,
                attempted: true,
                safeEvidence: { independentlyObservedTransition: "yes" },
              },
            ]),
          ]);
          return selection.status === "Incomplete"
            && selection.observation === null
            && selection.boundedAction === null
            && selection.promotedAdapters.length === 0
            && selection.fakeObservation.enabled
            && !selection.releaseGate.eligible;
        },
      ),
      { numRuns: 100 },
    );
  });
});
