import { describe, expect, it } from "vitest";
import { parseCliOptions, readPrivateConfiguration } from "./cli.js";

describe("owned smart-device fallback probe CLI", () => {
  it("uses bounded dry-run defaults without private configuration or approval", () => {
    expect(parseCliOptions([])).toEqual({
      installedDeviceId: "owned-smart-device",
      operationTimeoutMs: 5_000,
      durationSeconds: 5,
      confirmedOwnedDevice: false,
      supervisorPresent: false,
      manualStopReady: false,
    });
    expect(readPrivateConfiguration({})).toBeUndefined();
  });

  it("requires all private values and parses exact action approval", () => {
    expect(readPrivateConfiguration({
      SMART_DEVICE_HOME_ASSISTANT_URL: "http://private-home-assistant:8123",
      SMART_DEVICE_HOME_ASSISTANT_TOKEN: "private-token",
    })).toBeUndefined();
    expect(readPrivateConfiguration({
      SMART_DEVICE_HOME_ASSISTANT_URL: "http://private-home-assistant:8123",
      SMART_DEVICE_HOME_ASSISTANT_TOKEN: "private-token",
      SMART_DEVICE_HOME_ASSISTANT_ENTITY_ID: "light.owned_light",
    })).toEqual({
      baseUrl: "http://private-home-assistant:8123",
      token: "private-token",
      entityId: "light.owned_light",
    });

    expect(parseCliOptions([
      "--duration-seconds=4",
      "--approve-bounded-on=4",
      "--confirm-owned-smart-device",
      "--supervisor-present",
      "--manual-stop-ready",
    ])).toMatchObject({
      durationSeconds: 4,
      approvedDurationSeconds: 4,
      confirmedOwnedDevice: true,
      supervisorPresent: true,
      manualStopReady: true,
    });
  });

  it("rejects non-positive timeout and duration values", () => {
    expect(() => parseCliOptions(["--timeout-ms=0"])).toThrow("timeout-ms must be a positive integer");
    expect(() => parseCliOptions(["--duration-seconds=-1"])).toThrow("duration-seconds must be a positive integer");
  });
});
