import { describe, expect, it } from "vitest";
import { parseCliOptions, readPrivateConfiguration } from "./cli.js";

describe("Tapo C520WS probe CLI", () => {
  it("uses bounded defaults without requiring private configuration", () => {
    expect(parseCliOptions([])).toEqual({
      installedDeviceId: "tapo-c520ws",
      timeoutMs: 10_000,
      reconnectDelayMs: 1_000,
      maximumFrameBytes: 10 * 1024 * 1024,
    });
    expect(readPrivateConfiguration({})).toBeUndefined();
  });

  it("reads the RTSP URL only from the environment and validates numeric arguments", () => {
    const configuration = readPrivateConfiguration({ TAPO_C520WS_RTSP_URL: "rtsp://private-camera/stream1" });
    expect(configuration).toEqual({ url: "rtsp://private-camera/stream1" });
    expect(() => parseCliOptions(["--timeout-ms=0"])).toThrow("timeout-ms must be a positive integer");
  });
});
