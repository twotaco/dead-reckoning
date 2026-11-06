import { randomUUID } from "node:crypto";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BedrockRuntimeClient, ConverseCommand } from "@aws-sdk/client-bedrock-runtime";
import {
  DeleteObjectCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { Pool } from "pg";
import { isHttpsUrl, type CloudBaselineConfig } from "./config.js";
import { safeFailureEvidence } from "./safety.js";
import type { CloudCheckResult } from "./types.js";

type QueryResultLike = { rows: Array<Record<string, unknown>> };
type DatabaseClientLike = {
  query(text: string, values?: readonly unknown[]): Promise<QueryResultLike>;
  release(): void;
};
type DatabasePoolLike = {
  connect(): Promise<DatabaseClientLike>;
  end(): Promise<void>;
};

type BedrockClientLike = {
  send(command: ConverseCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
};
type S3ProbeCommand = PutObjectCommand | GetObjectCommand | ListObjectsV2Command | DeleteObjectCommand;
type S3ClientLike = {
  send(command: S3ProbeCommand, options?: { abortSignal?: AbortSignal }): Promise<unknown>;
};

export type CloudCheckDependencies = {
  fetch: typeof globalThis.fetch;
  createDatabasePool(connectionString: string): DatabasePoolLike;
  createBedrockClient(region: string): BedrockClientLike;
  createS3Client(region: string): S3ClientLike;
  now(): Date;
  randomId(): string;
};

export const defaultCloudCheckDependencies: CloudCheckDependencies = {
  fetch: globalThis.fetch,
  createDatabasePool: (connectionString) => new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10_000,
    idleTimeoutMillis: 5_000,
    application_name: "dead-reckoning-cloud-baseline",
  }) as DatabasePoolLike,
  createBedrockClient: (region) => new BedrockRuntimeClient({ region }),
  createS3Client: (region) => new S3Client({ region }),
  now: () => new Date(),
  randomId: () => randomUUID(),
};

function noGo(id: CloudCheckResult["id"], summary: string, evidence: CloudCheckResult["evidence"]): CloudCheckResult {
  return { id, status: "no-go", summary, evidence };
}

function go(id: CloudCheckResult["id"], summary: string, evidence: CloudCheckResult["evidence"]): CloudCheckResult {
  return { id, status: "go", summary, evidence };
}

export async function checkSupabasePostgresql(
  config: CloudBaselineConfig,
  dependencies: CloudCheckDependencies = defaultCloudCheckDependencies,
): Promise<CloudCheckResult> {
  if (!config.databaseUrl) {
    return noGo("supabase_postgresql", "Runtime database URL is not configured", {
      missing: ["SUPABASE_RUNTIME_DATABASE_URL"],
    });
  }

  const pool = dependencies.createDatabasePool(config.databaseUrl);
  let client: DatabaseClientLike | undefined;
  try {
    client = await pool.connect();
    const roleResult = await client.query(
      "select rolsuper, rolbypassrls from pg_roles where rolname = current_user",
    );
    const role = roleResult.rows[0];
    if (!role || role.rolsuper !== false || role.rolbypassrls !== false) {
      return noGo("supabase_postgresql", "Database role is not an acceptable tenant runtime role", {
        connected: true,
        nonSuperuser: role?.rolsuper === false,
        noBypassRls: role?.rolbypassrls === false,
      });
    }

    const sslResult = await client.query(
      "select ssl from pg_stat_ssl where pid = pg_backend_pid()",
    );
    // Behind a connection pooler such as Supabase Supavisor, pg_stat_ssl
    // describes the pooler's internal hop, so also accept a TLS socket on
    // this client's own connection.
    const clientSocketEncrypted = (client as {
      connection?: { stream?: { encrypted?: boolean } };
    }).connection?.stream?.encrypted === true;
    const tlsActive = sslResult.rows[0]?.ssl === true || clientSocketEncrypted;
    if (!tlsActive) {
      return noGo("supabase_postgresql", "Database connection is not protected by TLS", {
        connected: true,
        tlsActive: false,
        nonSuperuser: true,
        noBypassRls: true,
      });
    }

    await client.query("begin");
    try {
      await client.query("select set_config('app.cloud_baseline_probe', $1, true)", ["active"]);
      const inside = await client.query(
        "select current_setting('app.cloud_baseline_probe', true) as value",
      );
      if (inside.rows[0]?.value !== "active") {
        throw Object.assign(new Error("Transaction-local context unavailable"), { name: "ContextValidationError" });
      }
      await client.query("commit");
    } catch (error) {
      await client.query("rollback");
      throw error;
    }

    const after = await client.query(
      "select current_setting('app.cloud_baseline_probe', true) as value",
    );
    const contextCleared = after.rows[0]?.value === null || after.rows[0]?.value === "";
    if (!contextCleared) {
      return noGo("supabase_postgresql", "Transaction-local authorization context persisted unexpectedly", {
        connected: true,
        tlsActive: true,
        nonSuperuser: true,
        noBypassRls: true,
        contextCleared: false,
      });
    }

    return go("supabase_postgresql", "Supabase PostgreSQL runtime path is viable", {
      connected: true,
      tlsActive: true,
      nonSuperuser: true,
      noBypassRls: true,
      transactionLocalContext: true,
      contextCleared: true,
    });
  } catch (error) {
    return noGo("supabase_postgresql", "Supabase PostgreSQL smoke check failed", safeFailureEvidence(error));
  } finally {
    client?.release();
    await pool.end().catch(() => undefined);
  }
}

function isJsonWebKeySet(value: unknown): value is JSONWebKeySet {
  if (typeof value !== "object" || value === null) return false;
  const keys = (value as { keys?: unknown }).keys;
  return Array.isArray(keys) && keys.length > 0 && keys.every((key) => (
    typeof key === "object" && key !== null && typeof (key as { kty?: unknown }).kty === "string"
  ));
}

export async function checkSupabaseAuth(
  config: CloudBaselineConfig,
  dependencies: CloudCheckDependencies = defaultCloudCheckDependencies,
): Promise<CloudCheckResult> {
  if (!config.authJwksUrl || !config.authIssuer || !config.authAudience) {
    const missing = [
      !config.authJwksUrl && "SUPABASE_URL or SUPABASE_AUTH_JWKS_URL",
      !config.authIssuer && "SUPABASE_AUTH_ISSUER",
      !config.authAudience && "SUPABASE_AUTH_AUDIENCE",
    ].filter((value): value is string => Boolean(value));
    return noGo("supabase_auth", "Supabase Auth verification prerequisites are incomplete", { missing });
  }
  if (!isHttpsUrl(config.authJwksUrl) || !isHttpsUrl(config.authIssuer)) {
    return noGo("supabase_auth", "Supabase Auth endpoints must use HTTPS", { httpsEndpoints: false });
  }

  try {
    const response = await dependencies.fetch(config.authJwksUrl, {
      headers: { accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      return noGo("supabase_auth", "Supabase signing keys are unavailable", {
        httpStatus: response.status,
      });
    }
    const jwks: unknown = await response.json();
    if (!isJsonWebKeySet(jwks)) {
      return noGo("supabase_auth", "Supabase signing-key response is invalid", { usableKeys: false });
    }

    let testTokenVerified = false;
    if (config.authTestToken) {
      await jwtVerify(config.authTestToken, createLocalJWKSet(jwks), {
        issuer: config.authIssuer,
        audience: config.authAudience,
      });
      testTokenVerified = true;
    }

    return go("supabase_auth", "Supabase Auth verification prerequisites are viable", {
      httpsEndpoints: true,
      signingKeysAvailable: true,
      issuerConfigured: true,
      audienceConfigured: true,
      testTokenVerified,
    });
  } catch (error) {
    return noGo("supabase_auth", "Supabase Auth smoke check failed", safeFailureEvidence(error));
  }
}

export async function checkAppRunnerRuntime(config: CloudBaselineConfig): Promise<CloudCheckResult> {
  const nodeMajor = Number.parseInt(process.versions.node.split(".")[0] ?? "0", 10);
  const port = Number(config.port);
  const supportedArchitecture = ["arm64", "x64"].includes(process.arch);
  const supportedPlatform = ["darwin", "linux"].includes(process.platform);
  const runtimeShapeValid = nodeMajor >= 20
    && Number.isInteger(port)
    && port >= 1
    && port <= 65_535
    && supportedArchitecture
    && supportedPlatform;

  let tempWritable = false;
  let directory: string | undefined;
  try {
    directory = await mkdtemp(join(tmpdir(), "dead-reckoning-baseline-"));
    await writeFile(join(directory, "probe"), "ephemeral-only", { encoding: "utf8", mode: 0o600 });
    tempWritable = true;
  } catch {
    tempWritable = false;
  } finally {
    if (directory) await rm(directory, { recursive: true, force: true }).catch(() => undefined);
  }

  if (!runtimeShapeValid || !tempWritable) {
    return noGo("container_runtime", "Container runtime assumptions are not satisfied", {
      supportedNode: nodeMajor >= 20,
      validPort: Number.isInteger(port) && port >= 1 && port <= 65_535,
      supportedArchitecture,
      supportedPlatform,
      ephemeralTempWritable: tempWritable,
    });
  }

  return go("container_runtime", "Bounded web/API runtime assumptions are viable", {
    supportedNode: true,
    validPort: true,
    supportedArchitecture: true,
    supportedPlatform: true,
    ephemeralTempWritable: true,
    localDurabilityRequired: false,
  });
}

const STRUCTURED_OUTPUT_SCHEMA = JSON.stringify({
  type: "object",
  properties: { probe: { type: "string", enum: ["ok"] } },
  required: ["probe"],
  additionalProperties: false,
});

function extractBedrockText(response: unknown): string | undefined {
  if (typeof response !== "object" || response === null) return undefined;
  const output = (response as { output?: unknown }).output;
  if (typeof output !== "object" || output === null) return undefined;
  const message = (output as { message?: unknown }).message;
  if (typeof message !== "object" || message === null) return undefined;
  const content = (message as { content?: unknown }).content;
  if (!Array.isArray(content)) return undefined;
  const textBlock = content.find((block: unknown) => (
    typeof block === "object" && block !== null && typeof (block as { text?: unknown }).text === "string"
  )) as { text?: string } | undefined;
  return textBlock?.text;
}

export async function checkBedrockStructuredOutput(
  config: CloudBaselineConfig,
  dependencies: CloudCheckDependencies = defaultCloudCheckDependencies,
): Promise<CloudCheckResult> {
  if (!config.awsRegion || !config.bedrockModelId) {
    const missing = [
      !config.awsRegion && "AWS_REGION",
      !config.bedrockModelId && "BEDROCK_MODEL_ID",
    ].filter((value): value is string => Boolean(value));
    return noGo("bedrock_structured_output", "Bedrock probe configuration is incomplete", { missing });
  }

  try {
    const client = dependencies.createBedrockClient(config.awsRegion);
    const response = await client.send(new ConverseCommand({
      modelId: config.bedrockModelId,
      messages: [{ role: "user", content: [{ text: "Return the configured probe result." }] }],
      // No temperature: some Bedrock models (Kimi K3) reject the field.
      // Room for models that reason before answering.
      inferenceConfig: { maxTokens: 1_024 },
      outputConfig: {
        textFormat: {
          type: "json_schema",
          structure: {
            jsonSchema: {
              name: "cloud_baseline_probe",
              description: "Return a fixed cloud baseline probe result",
              schema: STRUCTURED_OUTPUT_SCHEMA,
            },
          },
        },
      },
    }), { abortSignal: AbortSignal.timeout(130_000) });
    const text = extractBedrockText(response);
    const parsed: unknown = text ? JSON.parse(text) : undefined;
    const schemaValid = typeof parsed === "object"
      && parsed !== null
      && Object.keys(parsed).length === 1
      && (parsed as { probe?: unknown }).probe === "ok";
    if (!schemaValid) {
      return noGo("bedrock_structured_output", "Bedrock returned an invalid structured response", {
        modelAccess: true,
        schemaValid: false,
      });
    }
    return go("bedrock_structured_output", "Bedrock model and structured output are viable", {
      modelAccess: true,
      schemaValid: true,
      applicationValidation: true,
    });
  } catch (error) {
    return noGo("bedrock_structured_output", "Bedrock structured-output smoke check failed", safeFailureEvidence(error));
  }
}

function publicObjectUrl(bucket: string, region: string, key: string): string {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");
  return `https://${bucket}.s3.${region}.amazonaws.com/${encodedKey}`;
}

export async function checkPrivateS3(
  config: CloudBaselineConfig,
  dependencies: CloudCheckDependencies = defaultCloudCheckDependencies,
): Promise<CloudCheckResult> {
  if (!config.awsRegion || !config.evidenceBucket) {
    const missing = [
      !config.awsRegion && "AWS_REGION",
      !config.evidenceBucket && "EVIDENCE_BUCKET",
    ].filter((value): value is string => Boolean(value));
    return noGo("private_s3", "Private S3 probe configuration is incomplete", { missing });
  }

  const client = dependencies.createS3Client(config.awsRegion);
  const key = `${config.evidencePrefix.replace(/^\/+|\/+$/g, "")}/${dependencies.randomId()}.json`;
  const body = JSON.stringify({ probe: "dead-reckoning-cloud-baseline" });
  let objectWritten = false;
  let result: CloudCheckResult;
  try {
    await client.send(new PutObjectCommand({
      Bucket: config.evidenceBucket,
      Key: key,
      Body: body,
      ContentType: "application/json",
      ServerSideEncryption: "AES256",
    }), { abortSignal: AbortSignal.timeout(15_000) });
    objectWritten = true;

    const fetched = await client.send(new GetObjectCommand({
      Bucket: config.evidenceBucket,
      Key: key,
    }), { abortSignal: AbortSignal.timeout(15_000) });
    const responseBody = typeof fetched === "object" && fetched !== null
      ? (fetched as { Body?: { transformToString?: () => Promise<string> } }).Body
      : undefined;
    const fetchedBody = await responseBody?.transformToString?.();
    if (fetchedBody !== body) {
      result = noGo("private_s3", "S3 evidence object round trip did not match", {
        objectWrite: true,
        objectRead: false,
      });
    } else {
      const unsignedResponse = await dependencies.fetch(
        publicObjectUrl(config.evidenceBucket, config.awsRegion, key),
        { method: "GET", redirect: "manual", signal: AbortSignal.timeout(10_000) },
      );
      if (unsignedResponse.ok) {
        result = noGo("private_s3", "S3 evidence object is publicly readable", {
          objectWrite: true,
          objectRead: true,
          anonymousReadDenied: false,
        });
      } else if (![401, 403].includes(unsignedResponse.status)) {
        result = noGo("private_s3", "Anonymous S3 access could not be verified as denied", {
          objectWrite: true,
          objectRead: true,
          anonymousReadDenied: false,
          httpStatus: unsignedResponse.status,
        });
      } else {
        let bucketListingDenied = false;
        try {
          await client.send(new ListObjectsV2Command({
            Bucket: config.evidenceBucket,
            Prefix: config.evidencePrefix,
            MaxKeys: 1,
          }), { abortSignal: AbortSignal.timeout(15_000) });
        } catch (error) {
          const failure = safeFailureEvidence(error);
          bucketListingDenied = failure.category === "authorization";
          if (!bucketListingDenied) throw error;
        }
        result = bucketListingDenied
          ? go("private_s3", "Private S3 object permissions are viable", {
            objectWrite: true,
            objectRead: true,
            encryptedWriteRequested: true,
            anonymousReadDenied: true,
            bucketListingDenied: true,
          })
          : noGo("private_s3", "Runtime IAM permits bucket listing", {
            objectWrite: true,
            objectRead: true,
            anonymousReadDenied: true,
            bucketListingDenied: false,
          });
      }
    }
  } catch (error) {
    result = noGo("private_s3", "Private S3 smoke check failed", safeFailureEvidence(error));
  }

  if (objectWritten) {
    try {
      await client.send(new DeleteObjectCommand({ Bucket: config.evidenceBucket, Key: key }), {
        abortSignal: AbortSignal.timeout(15_000),
      });
    } catch {
      result = noGo("private_s3", "Private S3 probe cleanup failed", {
        objectWrite: true,
        cleanupSucceeded: false,
      });
    }
  }
  return result;
}
