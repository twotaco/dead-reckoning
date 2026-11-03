import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import fc from "fast-check";
import {
  assertManifestIsSanitized,
  parseLocalTcpTarget,
  runHostBaselineProbe,
  sanitizePublicText,
  summarizeStatus,
  type CapabilityFinding,
} from "./host-baseline.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

describe("local target configuration", () => {
  it("accepts only credential-free TCP targets with explicit valid ports", () => {
    expect(parseLocalTcpTarget("tcp://gateway-device.local:443")).toEqual({
      hostname: "gateway-device.local",
      port: 443,
    });
    expect(parseLocalTcpTarget(undefined)).toBeUndefined();
    expect(parseLocalTcpTarget("https://gateway-device.local:443")).toBeUndefined();
    expect(parseLocalTcpTarget("tcp://user:password@gateway-device.local:443")).toBeUndefined();
    expect(parseLocalTcpTarget("tcp://gateway-device.local")).toBeUndefined();
  });
});

describe("Capability Manifest status", () => {
  const finding = (status: CapabilityFinding["status"]): CapabilityFinding => ({
    capability: "test",
    behaviorChecked: "test",
    status,
    observedResult: "test",
    evidenceTime: "2026-01-01T00:00:00.000Z",
    knownLimitations: [],
  });

  it("uses Unavailable before Unverified and Available", () => {
    expect(summarizeStatus([finding("Available"), finding("Unverified")])).toBe("Unverified");
    expect(summarizeStatus([finding("Available"), finding("Unavailable")])).toBe("Unavailable");
    expect(summarizeStatus([finding("Available")])).toBe("Available");
  });
});

describe("host baseline probe", () => {
  it("checks a real local TCP listener without exposing its target and verifies recovery on a later process", async () => {
    const directory = await makeTemporaryDirectory();
    const stateFile = join(directory, "state.json");
    const server = createServer();
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));

    try {
      const address = server.address();
      if (address === null || typeof address === "string") throw new Error("Expected TCP server address");
      const options = {
        outboundHttpsUrl: "http://ineligible.example/",
        localTcpUrl: `tcp://127.0.0.1:${address.port}`,
        timeoutMs: 1_000,
        restartStateFile: stateFile,
      };

      const first = await runHostBaselineProbe(options, {
        now: () => new Date("2026-01-01T00:00:00.000Z"),
        runId: () => "first-run",
        processId: 101,
      });
      const second = await runHostBaselineProbe(options, {
        now: () => new Date("2026-01-01T00:01:00.000Z"),
        runId: () => "second-run",
        processId: 202,
      });

      expect(first.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ capability: "gateway.local_network_reachability", status: "Available" }),
          expect.objectContaining({ capability: "gateway.restart_state_recovery", status: "Unverified" }),
        ]),
      );
      expect(second.findings).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ capability: "gateway.restart_state_recovery", status: "Available" }),
        ]),
      );
      expect(JSON.stringify(second)).not.toContain("127.0.0.1");
      expect(JSON.stringify(second)).not.toContain(stateFile);
      expect(() => assertManifestIsSanitized(second)).not.toThrow();

      const persisted = JSON.parse(await readFile(stateFile, "utf8")) as Record<string, unknown>;
      expect(persisted).toMatchObject({ schemaVersion: 1, lastRunId: "second-run", lastProcessId: 202 });
      expect(persisted).not.toHaveProperty("localTcpUrl");
      expect(persisted).not.toHaveProperty("outboundHttpsUrl");
    } finally {
      await new Promise<void>((resolve, reject) =>
        server.close((error) => (error === undefined ? resolve() : reject(error))),
      );
    }
  });

  it("reports absent local configuration as Unverified rather than claiming reachability", async () => {
    const directory = await makeTemporaryDirectory();
    const manifest = await runHostBaselineProbe(
      {
        outboundHttpsUrl: "not-a-url",
        timeoutMs: 100,
        restartStateFile: join(directory, "state.json"),
      },
      { runId: () => "configuration-test" },
    );

    expect(manifest.findings).toContainEqual(
      expect.objectContaining({
        capability: "gateway.local_network_reachability",
        status: "Unverified",
      }),
    );
    expect(manifest.overallStatus).toBe("Unverified");
  });
});

describe("sanitized probe output", () => {
  it("redacts a representative address, secret, credential-bearing URL, and installation path", () => {
    const sanitized = sanitizePublicText(
      "target 192.168.1.44 token=abc123 https://user:pass@example.test /Users/operator/device/config.json",
    );

    expect(sanitized).toContain("[redacted-address]");
    expect(sanitized).toContain("[redacted-secret]");
    expect(sanitized).toContain("[redacted]@");
    expect(sanitized).toContain("[redacted-path]");
    expect(sanitized).not.toContain("192.168.1.44");
    expect(sanitized).not.toContain("abc123");
  });

  it("removes generated private-address and secret canaries", () => {
    // Validates: Requirements 1.3, 2.1-2.4, 16.8
    fc.assert(
      fc.property(
        fc.oneof(
          fc.tuple(fc.constant(10), octet(), octet(), octet()),
          fc.tuple(fc.constant(192), fc.constant(168), octet(), octet()),
          fc.tuple(fc.constant(172), fc.integer({ min: 16, max: 31 }), octet(), octet()),
        ),
        fc
          .array(fc.constantFrom(..."0123456789abcdef"), { minLength: 8, maxLength: 40 })
          .map((characters) => characters.join("")),
        fc.stringMatching(/^[A-Za-z][A-Za-z0-9_-]{0,20}$/),
        (parts, secret, user) => {
          const address = parts.join(".");
          const input = `address=${address} token=${secret} /Users/${user}/gateway/config.json`;
          const sanitized = sanitizePublicText(input);
          return (
            !sanitized.includes(address) &&
            !sanitized.includes(secret) &&
            !sanitized.includes(`/Users/${user}`) &&
            sanitized.includes("[redacted-address]") &&
            sanitized.includes("[redacted-secret]") &&
            sanitized.includes("[redacted-path]")
          );
        },
      ),
      { numRuns: 100 },
    );
  });
});

function octet(): fc.Arbitrary<number> {
  return fc.integer({ min: 0, max: 255 });
}

async function makeTemporaryDirectory(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "dead-reckoning-host-probe-test-"));
  temporaryDirectories.push(directory);
  return directory;
}
