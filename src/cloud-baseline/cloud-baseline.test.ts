import { mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { CloudCheckDependencies } from "./checks.js";
import {
  checkAppRunnerRuntime,
  checkBedrockStructuredOutput,
  checkPrivateS3,
  checkSupabaseAuth,
  checkSupabasePostgresql,
} from "./checks.js";
import { loadCloudBaselineConfig } from "./config.js";
import { writePrivateReport } from "./report-file.js";
import { assertReportContainsNoConfiguredSecrets, runCloudBaseline } from "./runner.js";
import { sanitizeFailure } from "./safety.js";

function createDependencies(overrides: Partial<CloudCheckDependencies> = {}): CloudCheckDependencies {
  return {
    fetch: async () => new Response(JSON.stringify({ keys: [{ kty: "RSA", kid: "probe" }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    }),
    createDatabasePool: () => ({
      connect: async () => ({ query: async () => ({ rows: [] }), release: () => undefined }),
      end: async () => undefined,
    }),
    createBedrockClient: () => ({ send: async () => ({}) }),
    createS3Client: () => ({ send: async () => ({}) }),
    now: () => new Date("2026-01-02T03:04:05.000Z"),
    randomId: () => "00000000-0000-4000-8000-000000000000",
    ...overrides,
  };
}

const configured = loadCloudBaselineConfig({
  SUPABASE_RUNTIME_DATABASE_URL: "postgresql://runtime:secret@db.internal.invalid/app",
  SUPABASE_URL: "https://example.supabase.co",
  SUPABASE_AUTH_ISSUER: "https://example.supabase.co/auth/v1",
  SUPABASE_AUTH_AUDIENCE: "authenticated",
  PORT: "3000",
  AWS_REGION: "ap-northeast-1",
  BEDROCK_MODEL_ID: "example.model-v1",
  EVIDENCE_BUCKET: "private-evidence-bucket",
  EVIDENCE_PREFIX: "smoke/cloud-baseline",
});

describe("cloud baseline configuration and reporting", () => {
  it("fails closed for every check when required configuration is absent", async () => {
    const report = await runCloudBaseline(loadCloudBaselineConfig({ PORT: "invalid" }), createDependencies());

    expect(report.overall).toBe("no-go");
    expect(report.checks).toHaveLength(5);
    expect(report.checks.every((finding) => finding.status === "no-go")).toBe(true);
  });

  it("never serializes configured secrets or private service identities", () => {
    const report = {
      schemaVersion: 1 as const,
      generatedAt: "2026-01-02T03:04:05.000Z",
      overall: "go" as const,
      checks: [],
    };

    expect(() => assertReportContainsNoConfiguredSecrets(report, configured)).not.toThrow();
    expect(() => assertReportContainsNoConfiguredSecrets({
      ...report,
      checks: [{
        id: "supabase_postgresql",
        status: "no-go",
        summary: configured.databaseUrl ?? "",
        evidence: {},
      }],
    }, configured)).toThrowError(/Unsafe cloud baseline report/);
  });

  it("overwrites report files with owner-only permissions", async () => {
    const directory = await mkdtemp(join(tmpdir(), "dead-reckoning-report-test-"));
    const reportPath = join(directory, "cloud-report.json");
    try {
      await writeFile(reportPath, "old", { mode: 0o666 });
      await writePrivateReport(reportPath, "new");

      expect(await stat(reportPath).then((details) => details.mode & 0o777)).toBe(0o600);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it.each([
    [{ name: "AccessDenied", message: "token=private" }, { category: "authorization", code: "AccessDenied" }],
    [{ code: "ETIMEDOUT", hostname: "192.168.1.2" }, { category: "connectivity", code: "ETIMEDOUT" }],
    [new Error("postgresql://user:pass@host/db"), { category: "unknown", code: "Error" }],
  ])("redacts provider and runtime errors", (error, expected) => {
    const safe = sanitizeFailure(error);
    expect(safe).toEqual(expected);
    expect(JSON.stringify(safe)).not.toContain("private");
    expect(JSON.stringify(safe)).not.toContain("192.168");
    expect(JSON.stringify(safe)).not.toContain("user:pass");
  });
});

describe("managed-service probes", () => {
  it("accepts reachable Supabase signing keys and explicit verification prerequisites", async () => {
    const result = await checkSupabaseAuth(configured, createDependencies());

    expect(result.status).toBe("go");
    expect(result.evidence).toMatchObject({
      httpsEndpoints: true,
      signingKeysAvailable: true,
      issuerConfigured: true,
      audienceConfigured: true,
      testTokenVerified: false,
    });
  });

  it("accepts the bounded web runtime assumptions without claiming durable local storage", async () => {
    const result = await checkAppRunnerRuntime(configured);

    expect(result.status).toBe("go");
    expect(result.evidence).toMatchObject({
      validPort: true,
      ephemeralTempWritable: true,
      localDurabilityRequired: false,
    });
  });

  it("accepts only a TLS non-bypass database role and cleared transaction-local context", async () => {
    let committed = false;
    const queries: string[] = [];
    const dependencies = createDependencies({
      createDatabasePool: () => ({
        connect: async () => ({
          query: async (text: string) => {
            queries.push(text);
            if (text.includes("from pg_roles")) return { rows: [{ rolsuper: false, rolbypassrls: false }] };
            if (text.includes("from pg_stat_ssl")) return { rows: [{ ssl: true }] };
            if (text === "commit") {
              committed = true;
              return { rows: [] };
            }
            if (text.includes("current_setting")) return { rows: [{ value: committed ? "" : "active" }] };
            return { rows: [] };
          },
          release: () => undefined,
        }),
        end: async () => undefined,
      }),
    });

    const result = await checkSupabasePostgresql(configured, dependencies);

    expect(result.status).toBe("go");
    expect(result.evidence).toMatchObject({ noBypassRls: true, contextCleared: true });
    expect(queries).toContain("commit");
  });

  it("validates the Bedrock response independently of structured-output transport", async () => {
    const good = await checkBedrockStructuredOutput(configured, createDependencies({
      createBedrockClient: () => ({
        send: async () => ({ output: { message: { content: [{ text: '{"probe":"ok"}' }] } } }),
      }),
    }));
    const malformed = await checkBedrockStructuredOutput(configured, createDependencies({
      createBedrockClient: () => ({
        send: async () => ({ output: { message: { content: [{ text: '{"probe":"wrong"}' }] } } }),
      }),
    }));

    expect(good.status).toBe("go");
    expect(malformed.status).toBe("no-go");
  });

  it("fails closed when anonymous S3 access returns an ambiguous server response", async () => {
    const commands: string[] = [];
    const result = await checkPrivateS3(configured, createDependencies({
      fetch: async () => new Response("unavailable", { status: 503 }),
      createS3Client: () => ({
        send: async (command: unknown) => {
          const name = (command as { constructor: { name: string } }).constructor.name;
          commands.push(name);
          if (name === "GetObjectCommand") {
            return { Body: { transformToString: async () => JSON.stringify({ probe: "dead-reckoning-cloud-baseline" }) } };
          }
          return {};
        },
      }),
    }));

    expect(result.status).toBe("no-go");
    expect(result.evidence).toMatchObject({ anonymousReadDenied: false, httpStatus: 503 });
    expect(commands).toEqual(["PutObjectCommand", "GetObjectCommand", "DeleteObjectCommand"]);
  });

  it("requires private object access, denied anonymous reads, denied listing, and cleanup", async () => {
    const commands: string[] = [];
    const result = await checkPrivateS3(configured, createDependencies({
      fetch: async () => new Response("denied", { status: 403 }),
      createS3Client: () => ({
        send: async (command: unknown) => {
          const name = (command as { constructor: { name: string } }).constructor.name;
          commands.push(name);
          if (name === "GetObjectCommand") {
            return { Body: { transformToString: async () => JSON.stringify({ probe: "dead-reckoning-cloud-baseline" }) } };
          }
          if (name === "ListObjectsV2Command") throw { name: "AccessDenied", $metadata: { httpStatusCode: 403 } };
          return {};
        },
      }),
    }));

    expect(result.status).toBe("go");
    expect(commands).toEqual([
      "PutObjectCommand",
      "GetObjectCommand",
      "ListObjectsV2Command",
      "DeleteObjectCommand",
    ]);
  });
});
