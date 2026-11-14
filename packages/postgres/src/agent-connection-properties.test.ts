import { randomBytes, randomUUID } from "node:crypto";
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { SETUP_PERMISSION_CATALOG } from "@dead-reckoning/domain";

import {
  AgentConnectionError,
  AgentConnectionService,
  MAX_CREDENTIAL_LIFETIME_MS,
  MIN_CREDENTIAL_LIFETIME_MS,
} from "./agent-connection-service.js";
import { createCredentialPepper } from "./agent-credential.js";
import type { TenantTransactionRunner } from "./transaction-runner.js";

const NOW = new Date("2026-11-13T12:00:00.000Z");
const pepper = createCredentialPepper(randomBytes(32).toString("base64"));

class StubReached extends Error {}

function stubService(calls: { count: number }): AgentConnectionService {
  const runner: TenantTransactionRunner = {
    run: async () => {
      calls.count += 1;
      throw new StubReached("runner reached");
    },
  };
  return new AgentConnectionService({ runner, pepper, now: () => NOW });
}

const session = { userId: randomUUID(), organizationId: randomUUID() };

const nameArb = fc.oneof(
  fc.string({ maxLength: 130 }),
  fc.constantFrom("", "   ", " ok ", "a\u0000b", "x".repeat(100), `  ${"y".repeat(100)}  `, "y".repeat(101)),
);
const permissionValueArb = fc.oneof(
  fc.constantFrom(...SETUP_PERMISSION_CATALOG),
  fc.constantFrom("*", "all", "admin", "", "INSPECT_REGISTRY"),
  fc.integer(),
);
const permissionsArb = fc.oneof(fc.array(permissionValueArb, { maxLength: 8 }), fc.constant("inspect_registry"));
const environmentArb = fc.oneof(fc.uuid({ version: 4 }), fc.constantFrom("", "*", "not-a-uuid"));
const expiryArb = fc.oneof(
  fc.integer({ min: -1000, max: MAX_CREDENTIAL_LIFETIME_MS + 1000 }).map((ms) => new Date(NOW.getTime() + ms)),
  fc.constantFrom(
    new Date(NOW.getTime() + MIN_CREDENTIAL_LIFETIME_MS),
    new Date(NOW.getTime() + MIN_CREDENTIAL_LIFETIME_MS - 1),
    new Date(NOW.getTime() + MAX_CREDENTIAL_LIFETIME_MS),
    new Date(NOW.getTime() + MAX_CREDENTIAL_LIFETIME_MS + 1),
    new Date(Number.NaN),
  ),
);

/** The validity oracle from design Property 1, written independently of the service. */
function oracleIsValid(input: {
  name: string;
  environmentId: string;
  permissions: unknown;
  expiresAt: Date;
}): boolean {
  const trimmed = input.name.trim();
  const length = [...trimmed].length;
  // eslint-disable-next-line no-control-regex
  const nameOk = length >= 1 && length <= 100 && !/[\u0000-\u001f\u007f-\u009f]/u.test(trimmed);
  const envOk = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(input.environmentId);
  const permsOk = Array.isArray(input.permissions)
    && input.permissions.length > 0
    && input.permissions.every((p) => (SETUP_PERMISSION_CATALOG as readonly unknown[]).includes(p));
  const lifetime = input.expiresAt.getTime() - NOW.getTime();
  const expiryOk = lifetime >= MIN_CREDENTIAL_LIFETIME_MS && lifetime <= MAX_CREDENTIAL_LIFETIME_MS;
  return nameOk && envOk && permsOk && expiryOk;
}

describe("agent connection creation properties", () => {
  // Feature: agent-world-permissions, Property 1: Connection setup normalizes to one explicit authority boundary
  // Validates: Requirements 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.19, 1.23, 1.26, 1.27
  it("accepts a command exactly when the oracle says it is valid, and invalid input reaches no database", async () => {
    await fc.assert(
      fc.asyncProperty(nameArb, environmentArb, permissionsArb, expiryArb, async (name, environmentId, permissions, expiresAt) => {
        const calls = { count: 0 };
        const service = stubService(calls);
        const valid = oracleIsValid({ name, environmentId, permissions, expiresAt });
        const attempt = service.create(session, {
          setupSubmissionId: randomUUID(),
          agentName: name,
          environmentId,
          permissions: permissions as readonly string[],
          credentialExpiresAt: expiresAt,
        });
        if (valid) {
          await expect(attempt).rejects.toBeInstanceOf(StubReached);
          expect(calls.count).toBe(1);
        } else {
          const error = await attempt.then(() => null, (e: unknown) => e);
          expect(error).toBeInstanceOf(AgentConnectionError);
          expect((error as AgentConnectionError).code).toBe("validation_failed");
          expect(Object.keys((error as AgentConnectionError).fields).length).toBeGreaterThan(0);
          expect(calls.count).toBe(0);
        }
      }),
      { numRuns: 300 },
    );
  });
});
