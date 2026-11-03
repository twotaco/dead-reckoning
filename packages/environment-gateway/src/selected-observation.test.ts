import { readFile } from "node:fs/promises";
import { describe, expect, it } from "vitest";
import { createSelectedObservationAdapter } from "./selected-observation.js";

const currentSelectionUrl = new URL(
  "../../../artifacts/capability-manifest/selection.json",
  import.meta.url,
);

async function readCurrentSelection(): Promise<unknown> {
  return JSON.parse(await readFile(currentSelectionUrl, "utf8")) as unknown;
}

function incompleteSelection(candidateStatus: "Unavailable" | "Unverified" | "Missing"): unknown {
  return {
    schemaVersion: 1,
    status: "Incomplete",
    observation: null,
    candidates: [{
      kind: "observation",
      probe: "tapo-c520ws-frame-observation",
      installedDeviceId: "tapo-c520ws",
      capability: "rtsp.frame-observation",
      status: candidateStatus,
      eligible: false,
      reason: "private camera at rtsp://user:secret@192.168.1.8/stream1",
    }],
    fakeObservation: {
      enabled: true,
      label: "DETERMINISTIC FAKE INPUT",
      countsAsGenuinePhysicalObservation: false,
    },
    observationFallbackDisclosure: null,
    incompleteObservationCaseHistory: {
      status: "incomplete",
      failedStep: "genuine_physical_observation",
      reason: "No validated physical observation path is available.",
      availableEvidence: [{
        probe: "tapo-c520ws-frame-observation",
        installedDeviceId: "tapo-c520ws",
        capability: "rtsp.frame-observation",
        status: candidateStatus,
        attempted: false,
        hasIndependentEvidence: false,
      }],
      deterministicInput: {
        enabled: true,
        label: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
      generatedEvidenceUsed: false,
    },
  };
}

describe("selected narrow observation adapter", () => {
  it("reports the current incomplete selection as unavailable without promoting hardware", async () => {
    const adapter = createSelectedObservationAdapter(await readCurrentSelection());
    const result = await adapter.observe();

    expect(adapter.adapterKind).toBe("selected-observation-unavailable");
    expect(result).toEqual({
      status: "unavailable",
      reason: "No Available observation capability is selected. Real observation capture is unavailable; Unverified and Unavailable hardware remains unpromoted.",
      selectedCapability: null,
      fallbackDisclosure: null,
      incompleteCaseHistory: {
        status: "incomplete",
        failedStep: "genuine_physical_observation",
        reason: "No validated physical observation path is available. Unverified, Unavailable, Missing, or insufficiently evidenced capabilities remain unpromoted.",
        availableEvidence: [
          {
            probe: "tapo-c520ws-frame-observation",
            installedDeviceId: "tapo-c520ws",
            capability: "rtsp.frame-observation",
            status: "Unverified",
            attempted: false,
            hasIndependentEvidence: false,
          },
          {
            probe: "roomba-960-local-viability",
            installedDeviceId: "roomba-960",
            capability: "local.telemetry.robot-state",
            status: "Unverified",
            attempted: false,
            hasIndependentEvidence: false,
          },
        ],
        deterministicInput: {
          enabled: true,
          label: "DETERMINISTIC FAKE INPUT",
          countsAsGenuinePhysicalObservation: false,
        },
        generatedEvidenceUsed: false,
      },
      fakeFallback: {
        enabled: true,
        label: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
    });
    expect(Object.isFrozen(result)).toBe(true);
    expect(Object.isFrozen(result.fakeFallback)).toBe(true);
  });

  it.each(["Unavailable", "Unverified", "Missing"] as const)(
    "never promotes a %s candidate and does not expose manifest detail",
    async (status) => {
      const serialized = JSON.stringify(
        await createSelectedObservationAdapter(incompleteSelection(status)).observe(),
      );

      expect(serialized).toContain('"status":"unavailable"');
      expect(serialized).toContain('"selectedCapability":null');
      expect(serialized).not.toContain("rtsp://");
      expect(serialized).not.toContain("secret");
      expect(serialized).not.toContain("192.168.1.8");
    },
  );

  it("keeps the deterministic fallback explicitly non-physical", async () => {
    const result = await createSelectedObservationAdapter(
      incompleteSelection("Unverified"),
    ).observe(AbortSignal.abort());

    expect(result.fakeFallback).toMatchObject({
      enabled: true,
      label: "DETERMINISTIC FAKE INPUT",
      countsAsGenuinePhysicalObservation: false,
    });
  });

  it("fails closed when an Incomplete vertical slice attempts to select unvalidated hardware", () => {
    const invalid = incompleteSelection("Unverified") as Record<string, unknown>;
    invalid.observation = {
      installedDeviceId: "tapo-c520ws",
      capability: "rtsp.frame-observation",
      probe: "tapo-c520ws-frame-observation",
    };
    invalid.fakeObservation = {
      enabled: false,
      label: "DETERMINISTIC FAKE INPUT",
      countsAsGenuinePhysicalObservation: false,
    };
    invalid.incompleteObservationCaseHistory = null;

    expect(() => createSelectedObservationAdapter(invalid)).toThrow(
      "A selected observation must match an eligible Available capability candidate",
    );
  });

  it("fails closed when a selected path does not match an eligible Available candidate", () => {
    const invalid = {
      ...incompleteSelection("Unverified") as object,
      status: "Ready",
      observation: {
        installedDeviceId: "tapo-c520ws",
        capability: "rtsp.frame-observation",
        probe: "tapo-c520ws-frame-observation",
      },
      fakeObservation: {
        enabled: false,
        label: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
      observationFallbackDisclosure: null,
      incompleteObservationCaseHistory: null,
    };

    expect(() => createSelectedObservationAdapter(invalid)).toThrow(
      "A selected observation must match an eligible Available capability candidate",
    );
  });

  it("reports an eligible selection unavailable until its focused gateway implementation exists", async () => {
    const selection = {
      schemaVersion: 1,
      status: "Ready",
      observation: {
        installedDeviceId: "tapo-c520ws",
        capability: "rtsp.frame-observation",
        probe: "tapo-c520ws-frame-observation",
      },
      candidates: [{
        kind: "observation",
        probe: "tapo-c520ws-frame-observation",
        installedDeviceId: "tapo-c520ws",
        capability: "rtsp.frame-observation",
        status: "Available",
        eligible: true,
      }],
      fakeObservation: {
        enabled: false,
        label: "DETERMINISTIC FAKE INPUT",
        countsAsGenuinePhysicalObservation: false,
      },
      observationFallbackDisclosure: null,
      incompleteObservationCaseHistory: null,
    };

    await expect(createSelectedObservationAdapter(selection).observe()).resolves.toMatchObject({
      status: "unavailable",
      reason: "The selected Available observation capability has no promoted gateway implementation. Real observation capture is unavailable.",
      selectedCapability: selection.observation,
      fakeFallback: { enabled: false, countsAsGenuinePhysicalObservation: false },
    });
  });
});
