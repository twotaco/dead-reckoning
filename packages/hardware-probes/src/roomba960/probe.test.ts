import { describe, expect, it, vi } from "vitest";
import {
  createManifest,
  probeBoundedCommand,
  probeTelemetry,
  type ProbeDependencies,
  type RoombaPrivateConnection,
  type RoombaProbeClient,
} from "./probe.js";

const connection: RoombaPrivateConnection = {
  blid: "private-blid-canary",
  password: "private-password-canary",
  ip: "192.168.50.99",
};

function client(overrides: Partial<RoombaProbeClient> = {}): RoombaProbeClient {
  return {
    getRobotState: vi.fn().mockResolvedValue({ batPct: 81, sku: "R960020", robotName: "Private room canary" }),
    start: vi.fn().mockResolvedValue({ ok: true }),
    stop: vi.fn().mockResolvedValue({ ok: true }),
    end: vi.fn(),
    ...overrides,
  };
}

function dependencies(probeClient: RoombaProbeClient, observedMotion: "yes" | "no" | "unknown" = "unknown"): ProbeDependencies {
  return {
    createClient: vi.fn().mockResolvedValue(probeClient),
    now: () => new Date("2026-03-17T12:00:00.000Z"),
    sleep: vi.fn().mockResolvedValue(undefined),
    observeMotion: vi.fn().mockResolvedValue(observedMotion),
  };
}

const baseOptions = {
  installedDeviceId: "roomba-960",
  connection,
  operationTimeoutMs: 50,
  durationSeconds: 5,
  commandApproval: {
    supervisorPresent: true,
    areaClear: true,
    confirmedDeviceModel: "roomba-960" as const,
    approvedDurationSeconds: 5,
  },
};

describe("Roomba 960 telemetry probe", () => {
  it("records Unverified and performs no I/O when private configuration is absent", async () => {
    const probeClient = client();
    const deps = dependencies(probeClient);

    const finding = await probeTelemetry({ ...baseOptions, connection: undefined }, deps);

    expect(finding.status).toBe("Unverified");
    expect(finding.attempted).toBe(false);
    expect(deps.createClient).not.toHaveBeenCalled();
  });

  it("records one sanitized telemetry snapshot and disconnects", async () => {
    const probeClient = client();
    const finding = await probeTelemetry(baseOptions, dependencies(probeClient));
    const serialized = JSON.stringify(createManifest("roomba-960", new Date("2026-03-17T12:00:01.000Z"), [finding]));

    expect(finding.status).toBe("Available");
    expect(probeClient.getRobotState).toHaveBeenCalledTimes(1);
    expect(probeClient.end).toHaveBeenCalledTimes(1);
    expect(finding.safeEvidence).toMatchObject({ batPct: 81, sku: "R960020" });
    expect(serialized).not.toContain(connection.blid);
    expect(serialized).not.toContain(connection.password);
    expect(serialized).not.toContain(connection.ip);
    expect(serialized).not.toContain("Private room canary");
  });

  it("fails closed after one timed-out read and disconnects without retry", async () => {
    const probeClient = client({ getRobotState: vi.fn(() => new Promise(() => undefined)) });
    const finding = await probeTelemetry({ ...baseOptions, operationTimeoutMs: 5 }, dependencies(probeClient));

    expect(finding.status).toBe("Unavailable");
    expect(finding.observedResult).toContain("timed out");
    expect(probeClient.getRobotState).toHaveBeenCalledTimes(1);
    expect(probeClient.end).toHaveBeenCalledTimes(1);
  });
});

describe("Roomba 960 bounded command probe", () => {
  it("blocks before connection unless all exact approval and safety conditions match", async () => {
    const probeClient = client();
    const deps = dependencies(probeClient);
    const finding = await probeBoundedCommand({
      ...baseOptions,
      commandApproval: { ...baseOptions.commandApproval, approvedDurationSeconds: 4 },
    }, deps);

    expect(finding.status).toBe("Unverified");
    expect(finding.attempted).toBe(false);
    expect(deps.createClient).not.toHaveBeenCalled();
    expect(probeClient.start).not.toHaveBeenCalled();
  });

  it("marks the candidate Available only after bounded stop and independent observation", async () => {
    const probeClient = client();
    const deps = dependencies(probeClient, "yes");
    const finding = await probeBoundedCommand(baseOptions, deps);

    expect(finding.status).toBe("Available");
    expect(probeClient.start).toHaveBeenCalledTimes(1);
    expect(deps.sleep).toHaveBeenCalledWith(5_000);
    expect(probeClient.stop).toHaveBeenCalledTimes(1);
    expect(deps.observeMotion).toHaveBeenCalledTimes(1);
    expect(probeClient.end).toHaveBeenCalledTimes(1);
  });

  it("does not treat command acknowledgment as physical success", async () => {
    const probeClient = client();
    const finding = await probeBoundedCommand(baseOptions, dependencies(probeClient, "unknown"));

    expect(finding.status).toBe("Unverified");
    expect(finding.observedResult).toContain("acknowledgment alone is not success evidence");
  });

  it("attempts one stop and no retry when start fails", async () => {
    const probeClient = client({ start: vi.fn().mockRejectedValue(new Error("contains private details")) });
    const finding = await probeBoundedCommand(baseOptions, dependencies(probeClient));

    expect(finding.status).toBe("Unavailable");
    expect(probeClient.start).toHaveBeenCalledTimes(1);
    expect(probeClient.stop).toHaveBeenCalledTimes(1);
    expect(probeClient.end).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(finding)).not.toContain("private details");
  });

  it("blocks durations outside the hard one-to-ten second bound", async () => {
    const probeClient = client();
    const deps = dependencies(probeClient);
    const finding = await probeBoundedCommand({
      ...baseOptions,
      durationSeconds: 11,
      commandApproval: { ...baseOptions.commandApproval, approvedDurationSeconds: 11 },
    }, deps);

    expect(finding.status).toBe("Unverified");
    expect(finding.attempted).toBe(false);
    expect(deps.createClient).not.toHaveBeenCalled();
  });
});
