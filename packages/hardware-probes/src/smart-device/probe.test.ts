import { describe, expect, it, vi } from "vitest";
import {
  assertSmartDeviceManifestIsSanitized,
  runSmartDeviceFallbackProbe,
  type SmartDeviceCommandClient,
  type SmartDeviceProbeDependencies,
  type SmartDeviceProbeOptions,
} from "./probe.js";

const privateConfiguration = {
  baseUrl: "http://192.168.50.9:8123",
  token: "PRIVATE_HOME_ASSISTANT_TOKEN",
  entityId: "light.private_room",
} as const;

function options(): SmartDeviceProbeOptions {
  return {
    installedDeviceId: "owned-light-fallback",
    configuration: privateConfiguration,
    operationTimeoutMs: 1_000,
    durationSeconds: 3,
    commandApproval: {
      confirmedOwnedDevice: true,
      supervisorPresent: true,
      manualStopReady: true,
      approvedTransition: "bounded-on-then-off",
      approvedDurationSeconds: 3,
    },
  };
}

function dependencies(
  client: SmartDeviceCommandClient,
  observation: "yes" | "no" | "unknown" = "yes",
): SmartDeviceProbeDependencies {
  return {
    createClient: vi.fn().mockReturnValue(client),
    now: vi.fn()
      .mockReturnValueOnce(new Date("2026-11-03T10:00:00.000Z"))
      .mockReturnValue(new Date("2026-11-03T10:00:04.000Z")),
    sleep: vi.fn().mockResolvedValue(undefined),
    observeTransition: vi.fn().mockResolvedValue(observation),
  };
}

describe("owned smart-light or switch fallback probe", () => {
  it("emits Unverified and performs no I/O when no suitable owned device is configured", async () => {
    const client = { turnOn: vi.fn(), turnOff: vi.fn() };
    const deps = dependencies(client);
    const manifest = await runSmartDeviceFallbackProbe({ ...options(), configuration: undefined }, deps);

    expect(deps.createClient).not.toHaveBeenCalled();
    expect(client.turnOn).not.toHaveBeenCalled();
    expect(client.turnOff).not.toHaveBeenCalled();
    expect(manifest.findings[0]).toMatchObject({ status: "Unverified", attempted: false });
  });

  it("blocks before connection unless ownership, supervision, manual stop, transition, and exact duration are approved", async () => {
    const client = { turnOn: vi.fn(), turnOff: vi.fn() };
    const deps = dependencies(client);
    const manifest = await runSmartDeviceFallbackProbe({
      ...options(),
      commandApproval: {
        confirmedOwnedDevice: false,
        supervisorPresent: false,
        manualStopReady: false,
        approvedTransition: undefined,
        approvedDurationSeconds: 2,
      },
    }, deps);

    expect(deps.createClient).not.toHaveBeenCalled();
    expect(manifest.findings[0]).toMatchObject({ status: "Unverified", attempted: false });
    expect(manifest.findings[0]?.observedResult).toContain("Blocked before connection");
  });

  it("marks the action Available only after one bounded command and direct physical observation", async () => {
    const client = {
      turnOn: vi.fn().mockResolvedValue(undefined),
      turnOff: vi.fn().mockResolvedValue(undefined),
    };
    const deps = dependencies(client, "yes");
    const manifest = await runSmartDeviceFallbackProbe(options(), deps);

    expect(client.turnOn).toHaveBeenCalledTimes(1);
    expect(client.turnOff).toHaveBeenCalledTimes(1);
    expect(deps.sleep).toHaveBeenCalledWith(3_000, undefined);
    expect(deps.observeTransition).toHaveBeenCalledTimes(1);
    expect(manifest.findings[0]).toMatchObject({
      status: "Available",
      attempted: true,
      safeEvidence: {
        turnOnAttempted: true,
        turnOnReturned: true,
        turnOffAttempted: true,
        turnOffReturned: true,
        independentlyObservedTransition: "yes",
      },
    });
  });

  it("does not infer success from command responses without independent observation", async () => {
    const client = {
      turnOn: vi.fn().mockResolvedValue(undefined),
      turnOff: vi.fn().mockResolvedValue(undefined),
    };
    const manifest = await runSmartDeviceFallbackProbe(options(), dependencies(client, "unknown"));

    expect(manifest.findings[0]).toMatchObject({ status: "Unverified", attempted: true });
    expect(manifest.findings[0]?.observedResult).toContain("command responses alone are not evidence");
  });

  it("attempts stop once and never retries when turn-on transmission fails", async () => {
    const client = {
      turnOn: vi.fn().mockRejectedValue(new Error(`failure ${privateConfiguration.token}`)),
      turnOff: vi.fn().mockResolvedValue(undefined),
    };
    const manifest = await runSmartDeviceFallbackProbe(options(), dependencies(client));

    expect(client.turnOn).toHaveBeenCalledTimes(1);
    expect(client.turnOff).toHaveBeenCalledTimes(1);
    expect(manifest.findings[0]).toMatchObject({ status: "Unavailable", attempted: true });
    expect(JSON.stringify(manifest)).not.toContain(privateConfiguration.token);
  });

  it("keeps the result Unverified and requires manual stop when software stop fails", async () => {
    const client = {
      turnOn: vi.fn().mockResolvedValue(undefined),
      turnOff: vi.fn().mockRejectedValue(new Error("off failed")),
    };
    const deps = dependencies(client);
    const manifest = await runSmartDeviceFallbackProbe(options(), deps);

    expect(client.turnOn).toHaveBeenCalledTimes(1);
    expect(client.turnOff).toHaveBeenCalledTimes(1);
    expect(deps.observeTransition).not.toHaveBeenCalled();
    expect(manifest.findings[0]).toMatchObject({ status: "Unverified", attempted: true });
    expect(manifest.findings[0]?.knownLimitations[0]).toContain("manual stop");
  });

  it("rejects private configuration canaries in manifests", async () => {
    const manifest = await runSmartDeviceFallbackProbe(
      { ...options(), configuration: undefined },
      dependencies({ turnOn: vi.fn(), turnOff: vi.fn() }),
    );

    expect(() => assertSmartDeviceManifestIsSanitized(manifest, [
      privateConfiguration.baseUrl,
      privateConfiguration.token,
      privateConfiguration.entityId,
      "192.168.50.9",
    ])).not.toThrow();
  });
});
