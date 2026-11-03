import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  DurableOutboundSpool,
  GATEWAY_BOUNDARY,
  GatewaySpoolError,
  type OutboundEnvelope,
} from "./index.js";

const temporaryDirectories: string[] = [];

async function spoolPath(): Promise<string> {
  const directory = await mkdtemp(join(tmpdir(), "dead-reckoning-gateway-"));
  temporaryDirectories.push(directory);
  return join(directory, "outbox.json");
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(
    (directory) => rm(directory, { recursive: true, force: true }),
  ));
});

describe("durable outbound gateway spool", () => {
  it("persists a sanitized envelope before attempting transmission", async () => {
    const filePath = await spoolPath();
    const now = new Date("2026-10-01T00:00:00.000Z");
    const spool = await DurableOutboundSpool.open({ filePath, clock: () => now });
    await spool.enqueue({
      idempotencyKey: "observation:camera:event-1",
      kind: "observation",
      body: {
        schemaVersion: 1,
        providerId: "camera-safe-alias",
        sourceTimeStatus: "available",
        sourceTime: "2026-10-01T00:00:00.000Z",
        observationType: "frame_change",
        fact: { changed: true },
        mediaIds: [],
      },
    });

    let transmitted: OutboundEnvelope | undefined;
    await spool.deliverDue({
      async deliver(envelope) {
        const persistedBeforeCall = await readFile(filePath, "utf8");
        expect(persistedBeforeCall).toContain('"state":"pending"');
        expect(persistedBeforeCall).toContain("observation:camera:event-1");
        transmitted = envelope;
      },
    });

    expect(transmitted?.idempotencyKey).toBe("observation:camera:event-1");
    expect(await readFile(filePath, "utf8")).toContain('"state":"delivered"');
    expect(spool.listPending()).toEqual([]);
  });

  it("restores pending delivery after response loss and replays the same idempotency key", async () => {
    const filePath = await spoolPath();
    const now = new Date("2026-10-01T00:00:00.000Z");
    const firstProcess = await DurableOutboundSpool.open({
      filePath,
      clock: () => now,
      baseBackoffMs: 1_000,
      maximumBackoffMs: 4_000,
    });
    await firstProcess.enqueue({
      idempotencyKey: "observation:door:event-7",
      kind: "observation",
      body: { providerId: "door-contact", fact: { open: true } },
    });

    const acceptedServerKeys = new Set<string>();
    const receivedKeys: string[] = [];
    const firstAttempt = await firstProcess.deliverDue({
      async deliver(envelope) {
        receivedKeys.push(envelope.idempotencyKey);
        acceptedServerKeys.add(envelope.idempotencyKey);
        const lostResponse = Object.assign(new Error("response contained bearer-secret"), {
          code: "network_timeout",
        });
        throw lostResponse;
      },
    });
    expect(firstAttempt).toEqual([{
      disposition: "deferred",
      idempotencyKey: "observation:door:event-7",
      attemptCount: 1,
      nextAttemptAt: "2026-10-01T00:00:01.000Z",
    }]);

    now.setTime(Date.parse("2026-10-01T00:00:01.000Z"));
    const restartedProcess = await DurableOutboundSpool.open({
      filePath,
      clock: () => now,
      baseBackoffMs: 1_000,
      maximumBackoffMs: 4_000,
    });
    await restartedProcess.deliverDue({
      async deliver(envelope) {
        receivedKeys.push(envelope.idempotencyKey);
        acceptedServerKeys.add(envelope.idempotencyKey);
      },
    });

    expect(receivedKeys).toEqual([
      "observation:door:event-7",
      "observation:door:event-7",
    ]);
    expect(acceptedServerKeys).toEqual(new Set(["observation:door:event-7"]));
    expect(restartedProcess.listPending()).toEqual([]);
    const stored = await readFile(filePath, "utf8");
    expect(stored).toContain('"attemptCount":2');
    expect(stored).toContain('"lastFailureCode":null');
    expect(stored).not.toContain("bearer-secret");
  });

  it("deduplicates equivalent enqueue calls and rejects conflicting key reuse", async () => {
    const filePath = await spoolPath();
    const now = new Date("2026-10-01T00:00:00.000Z");
    const spool = await DurableOutboundSpool.open({ filePath, clock: () => now });
    const first = await spool.enqueue({
      idempotencyKey: "result:command-1",
      kind: "command_result",
      body: { commandId: "command-1", status: "uncertain" },
    });
    now.setTime(Date.parse("2026-10-01T01:00:00.000Z"));
    const duplicate = await spool.enqueue({
      idempotencyKey: "result:command-1",
      kind: "command_result",
      body: { status: "uncertain", commandId: "command-1" },
    });

    expect(duplicate).toEqual(first);
    expect(spool.listPending()).toHaveLength(1);
    await expect(spool.enqueue({
      idempotencyKey: "result:command-1",
      kind: "command_result",
      body: { commandId: "command-1", status: "executed" },
    })).rejects.toMatchObject({ code: "idempotency_conflict" });
  });

  it("applies deterministic exponential backoff capped by configuration", async () => {
    const filePath = await spoolPath();
    const now = new Date("2026-10-01T00:00:00.000Z");
    const spool = await DurableOutboundSpool.open({
      filePath,
      clock: () => now,
      baseBackoffMs: 1_000,
      maximumBackoffMs: 2_000,
    });
    await spool.enqueue({
      idempotencyKey: "observation:retry",
      kind: "observation",
      body: { providerId: "safe-provider", fact: { active: true } },
    });
    const unavailable = { async deliver() { throw Object.assign(new Error("offline"), { code: "offline" }); } };

    expect((await spool.deliverDue(unavailable))[0]?.nextAttemptAt)
      .toBe("2026-10-01T00:00:01.000Z");
    expect(await spool.deliverDue(unavailable)).toEqual([]);
    now.setTime(Date.parse("2026-10-01T00:00:01.000Z"));
    expect((await spool.deliverDue(unavailable))[0]?.nextAttemptAt)
      .toBe("2026-10-01T00:00:03.000Z");
    now.setTime(Date.parse("2026-10-01T00:00:03.000Z"));
    expect((await spool.deliverDue(unavailable))[0]?.nextAttemptAt)
      .toBe("2026-10-01T00:00:05.000Z");
  });

  it.each([
    { body: { credentials: "credential-canary" }, canary: "credential-canary" },
    { body: { continuity: { memories: ["tenant-authoritative-canary"] } }, canary: "tenant-authoritative-canary" },
    { body: { fact: "camera at 192.168.1.20" }, canary: "192.168.1.20" },
    { body: { source: "rtsp://user:secret@camera.example/stream" }, canary: "user:secret" },
  ])("rejects private or tenant-authoritative data without writing it", async ({ body, canary }) => {
    const filePath = await spoolPath();
    const spool = await DurableOutboundSpool.open({ filePath });

    await expect(spool.enqueue({
      idempotencyKey: "unsafe:event",
      kind: "observation",
      body,
    })).rejects.toBeInstanceOf(GatewaySpoolError);
    await expect(readFile(filePath, "utf8")).rejects.toMatchObject({ code: "ENOENT" });
    expect(JSON.stringify(spool.listPending())).not.toContain(canary);
  });

  it("declares an outbound-only boundary with no public control listener or character ownership", () => {
    expect(GATEWAY_BOUNDARY).toEqual({
      direction: "outbound_only",
      ownsCharacterState: false,
      acceptsPublicControlConnections: false,
    });
  });
});
