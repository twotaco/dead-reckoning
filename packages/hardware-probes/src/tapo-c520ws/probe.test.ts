import fc from "fast-check";
import { describe, expect, it, vi } from "vitest";
import {
  assertTapoManifestIsSanitized,
  runTapoFrameProbe,
  type CapturedFrame,
  type FrameCaptureRunner,
  type TapoProbeDependencies,
  type TapoProbeOptions,
} from "./probe.js";

const jpeg = Uint8Array.from([0xff, 0xd8, 0x01, 0x02, 0xff, 0xd9]);
const privateUrl = "rtsp://camera-user:camera-password@192.168.50.42:554/stream1";

function capturedFrame(offsetMs: number): CapturedFrame {
  return {
    bytes: jpeg,
    receiveStartedAt: new Date(1_773_746_400_000 + offsetMs),
    receivedAt: new Date(1_773_746_400_125 + offsetMs),
  };
}

function dependencies(runner: FrameCaptureRunner): TapoProbeDependencies {
  return {
    frameCaptureRunner: runner,
    now: vi.fn()
      .mockReturnValueOnce(new Date("2026-03-17T12:00:00.000Z"))
      .mockReturnValue(new Date("2026-03-17T12:00:03.000Z")),
    sleep: vi.fn().mockResolvedValue(undefined),
  };
}

function configuredOptions(url = privateUrl): TapoProbeOptions {
  return {
    installedDeviceId: "tapo-c520ws",
    configuration: { url },
    timeoutMs: 1_000,
    reconnectDelayMs: 50,
    maximumFrameBytes: 1024,
  };
}

describe("Tapo C520WS frame probe", () => {
  it("records every capability as Unverified and performs no I/O without private configuration", async () => {
    const runner = { capture: vi.fn() };
    const manifest = await runTapoFrameProbe(
      { ...configuredOptions(), configuration: undefined },
      dependencies(runner),
    );

    expect(runner.capture).not.toHaveBeenCalled();
    expect(manifest.findings).toHaveLength(3);
    expect(manifest.findings).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ capability: "rtsp.frame-observation", status: "Unverified", attempted: false }),
        expect.objectContaining({ capability: "onvif.event-observation", status: "Unverified", attempted: false }),
        expect.objectContaining({ capability: "onvif.ptz-control", status: "Unverified", attempted: false }),
      ]),
    );
  });

  it("promotes only the frame capability after initial and fresh-connection captures", async () => {
    const runner = {
      capture: vi.fn()
        .mockResolvedValueOnce(capturedFrame(0))
        .mockResolvedValueOnce(capturedFrame(1_000)),
    };
    const deps = dependencies(runner);
    const manifest = await runTapoFrameProbe(configuredOptions(), deps);
    const frame = manifest.findings.find((finding) => finding.capability === "rtsp.frame-observation");

    expect(runner.capture).toHaveBeenCalledTimes(2);
    expect(deps.sleep).toHaveBeenCalledWith(50);
    expect(frame).toMatchObject({ status: "Available", attempted: true });
    expect(frame?.safeEvidence).toMatchObject({
      captureCount: 2,
      separateConnections: true,
      sourceTimeStatus: "Unavailable",
      initialFrame: {
        format: "jpeg",
        sourceTimeStatus: "Unavailable",
        receiveDurationMs: 125,
      },
    });
    expect(manifest.findings.find((finding) => finding.capability === "onvif.event-observation")?.status).toBe("Unverified");
    expect(manifest.findings.find((finding) => finding.capability === "onvif.ptz-control")?.status).toBe("Unverified");
    expect(JSON.stringify(manifest)).not.toContain(privateUrl);
    expect(JSON.stringify(manifest)).not.toContain("camera-password");
    expect(() => assertTapoManifestIsSanitized(manifest, [privateUrl, "camera-user", "camera-password", "192.168.50.42"])).not.toThrow();
  });

  it("does not promote a partial capture when the declared reconnect check fails", async () => {
    const runner = {
      capture: vi.fn()
        .mockResolvedValueOnce(capturedFrame(0))
        .mockRejectedValueOnce(new Error(`connection refused at ${privateUrl}`)),
    };
    const manifest = await runTapoFrameProbe(configuredOptions(), dependencies(runner));
    const frame = manifest.findings.find((finding) => finding.capability === "rtsp.frame-observation");

    expect(frame).toMatchObject({
      status: "Unavailable",
      attempted: true,
      safeEvidence: { successfulCaptureCount: 1, failedCaptureCount: 1 },
    });
    expect(frame?.observedResult).toContain("reconnect: RTSP frame capture failed");
    expect(JSON.stringify(manifest)).not.toContain(privateUrl);
  });

  it("rejects non-JPEG output and still runs only the two declared checks", async () => {
    const runner = {
      capture: vi.fn().mockResolvedValue({
        ...capturedFrame(0),
        bytes: Uint8Array.from([1, 2, 3, 4]),
      }),
    };
    const manifest = await runTapoFrameProbe(configuredOptions(), dependencies(runner));
    const frame = manifest.findings.find((finding) => finding.capability === "rtsp.frame-observation");

    expect(runner.capture).toHaveBeenCalledTimes(2);
    expect(frame?.status).toBe("Unavailable");
    expect(frame?.observedResult).toContain("complete JPEG");
  });

  it("never copies generated RTSP credentials, addresses, or raw failures into a manifest", async () => {
    // Validates: Requirements 2.1-2.4, 2.7, 19.7, 19.8
    await fc.assert(
      fc.asyncProperty(
        fc.stringMatching(/^[A-Za-z0-9_-]{8,24}$/).map((value) => `USR_${value}_ZZ`),
        fc.stringMatching(/^[A-Za-z0-9_-]{8,32}$/).map((value) => `PWD_${value}_ZZ`),
        fc.tuple(
          fc.integer({ min: 1, max: 223 }),
          fc.integer({ min: 0, max: 255 }),
          fc.integer({ min: 0, max: 255 }),
          fc.integer({ min: 1, max: 254 }),
        ),
        async (username, password, octets) => {
          const host = octets.join(".");
          const url = `rtsp://${username}:${password}@${host}:554/stream1`;
          const runner = {
            capture: vi.fn().mockRejectedValue(new Error(`private failure ${url} ${password}`)),
          };
          const manifest = await runTapoFrameProbe(configuredOptions(url), dependencies(runner));
          const serialized = JSON.stringify(manifest);
          return (
            !serialized.includes(url) &&
            !serialized.includes(username) &&
            !serialized.includes(password) &&
            !serialized.includes(host) &&
            manifest.findings.every((finding) => finding.status !== "Available")
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});
