import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname } from "node:path";

export type JsonPrimitive = string | number | boolean | null;
export type JsonValue = JsonPrimitive | readonly JsonValue[] | { readonly [key: string]: JsonValue };

export type OutboundEnvelopeKind =
  | "observation"
  | "command_result"
  | "media_finalization";

export type OutboundEnvelope = Readonly<{
  schemaVersion: 1;
  idempotencyKey: string;
  kind: OutboundEnvelopeKind;
  body: JsonValue;
  createdAt: string;
}>;

export type SpoolRecord = Readonly<{
  envelope: OutboundEnvelope;
  state: "pending" | "delivered";
  attemptCount: number;
  nextAttemptAt: string;
  deliveredAt: string | null;
  lastFailureCode: string | null;
}>;

export type DeliveryResult = Readonly<{
  disposition: "delivered" | "deferred";
  idempotencyKey: string;
  attemptCount: number;
  nextAttemptAt?: string;
}>;

export interface OutboundGatewayClient {
  deliver(envelope: OutboundEnvelope): Promise<void>;
}

export type DurableOutboundSpoolOptions = Readonly<{
  filePath: string;
  clock?: () => Date;
  baseBackoffMs?: number;
  maximumBackoffMs?: number;
}>;

export class GatewaySpoolError extends Error {
  constructor(
    readonly code:
      | "invalid_envelope"
      | "unsafe_envelope"
      | "idempotency_conflict"
      | "corrupt_spool",
    message: string,
  ) {
    super(message);
    this.name = "GatewaySpoolError";
  }
}

type StoredSpool = Readonly<{
  schemaVersion: 1;
  records: readonly SpoolRecord[];
}>;

const idempotencyKeyPattern = /^[a-z0-9][a-z0-9:._/-]{0,199}$/iu;
const failureCodePattern = /^[a-z0-9][a-z0-9:._/-]{0,99}$/iu;
const isoInstantPattern = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/u;

const forbiddenKeys = new Set([
  "accesstoken",
  "address",
  "apikey",
  "authheader",
  "beliefs",
  "casehistory",
  "characterprofile",
  "continuity",
  "credential",
  "credentials",
  "databaseurl",
  "environmentid",
  "gatewaytoken",
  "goals",
  "hostname",
  "ipaddress",
  "jwt",
  "mate",
  "mateid",
  "memories",
  "memorydecisions",
  "organizationid",
  "password",
  "physicaladdress",
  "privateaddress",
  "privatekey",
  "profile",
  "relationships",
  "secret",
  "secretkey",
  "token",
]);

function normalizedKey(key: string): string {
  return key.replaceAll(/[^a-z0-9]/giu, "").toLowerCase();
}

function containsPrivateAddress(value: string): boolean {
  const privateIpv4 = /(?:^|[^\d])(?:10(?:\.\d{1,3}){3}|127(?:\.\d{1,3}){3}|169\.254(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})(?:[^\d]|$)/u;
  const privateIpv6 = /(?:^|[^0-9a-f])(?:::1|f[cd][0-9a-f]{2}:|fe[89ab][0-9a-f]:)/iu;
  const urlWithCredentials = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@:]+:[^\s/@]+@/iu;
  return privateIpv4.test(value) || privateIpv6.test(value) || urlWithCredentials.test(value);
}

function validateJson(value: unknown, path = "body", ancestors = new Set<object>()): asserts value is JsonValue {
  if (value === null || typeof value === "string" || typeof value === "boolean") {
    if (typeof value === "string" && containsPrivateAddress(value)) {
      throw new GatewaySpoolError("unsafe_envelope", `${path} contains private connection data`);
    }
    return;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new GatewaySpoolError("invalid_envelope", `${path} must contain finite numbers`);
    }
    return;
  }
  if (typeof value !== "object") {
    throw new GatewaySpoolError("invalid_envelope", `${path} must be JSON-compatible`);
  }
  if (ancestors.has(value)) {
    throw new GatewaySpoolError("invalid_envelope", `${path} must not contain cycles`);
  }
  ancestors.add(value);
  if (Array.isArray(value)) {
    value.forEach((entry, index) => validateJson(entry, `${path}[${index}]`, ancestors));
  } else {
    for (const [key, entry] of Object.entries(value)) {
      if (forbiddenKeys.has(normalizedKey(key))) {
        throw new GatewaySpoolError("unsafe_envelope", `${path}.${key} is not permitted in the gateway spool`);
      }
      validateJson(entry, `${path}.${key}`, ancestors);
    }
  }
  ancestors.delete(value);
}

function cloneJson<T extends JsonValue>(value: T): T {
  return structuredClone(value);
}

function canonicalize(value: JsonValue): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalize).join(",")}]`;
  const record = value as { readonly [key: string]: JsonValue };
  return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonicalize(record[key]!)}`).join(",")}}`;
}

function envelopeIdentity(envelope: OutboundEnvelope): string {
  return canonicalize({
    schemaVersion: envelope.schemaVersion,
    idempotencyKey: envelope.idempotencyKey,
    kind: envelope.kind,
    body: envelope.body,
  });
}

function assertIsoInstant(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !isoInstantPattern.test(value) || Number.isNaN(Date.parse(value))) {
    throw new GatewaySpoolError("invalid_envelope", `${field} must be a UTC ISO instant`);
  }
}

function validateEnvelope(value: unknown): asserts value is OutboundEnvelope {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GatewaySpoolError("invalid_envelope", "Outbound envelope must be an object");
  }
  const envelope = value as Record<string, unknown>;
  if (envelope.schemaVersion !== 1) {
    throw new GatewaySpoolError("invalid_envelope", "Unsupported outbound envelope schema version");
  }
  if (typeof envelope.idempotencyKey !== "string" || !idempotencyKeyPattern.test(envelope.idempotencyKey)) {
    throw new GatewaySpoolError("invalid_envelope", "idempotencyKey is invalid");
  }
  if (!["observation", "command_result", "media_finalization"].includes(String(envelope.kind))) {
    throw new GatewaySpoolError("invalid_envelope", "Outbound envelope kind is invalid");
  }
  assertIsoInstant(envelope.createdAt, "createdAt");
  validateJson(envelope.body);
}

function validateRecord(value: unknown): asserts value is SpoolRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GatewaySpoolError("corrupt_spool", "Spool record is invalid");
  }
  const record = value as Record<string, unknown>;
  try {
    validateEnvelope(record.envelope);
    assertIsoInstant(record.nextAttemptAt, "nextAttemptAt");
    if (record.deliveredAt !== null) assertIsoInstant(record.deliveredAt, "deliveredAt");
  } catch (error) {
    throw new GatewaySpoolError(
      "corrupt_spool",
      error instanceof Error ? `Stored spool data is invalid: ${error.message}` : "Stored spool data is invalid",
    );
  }
  if (
    !["pending", "delivered"].includes(String(record.state))
    || !Number.isSafeInteger(record.attemptCount)
    || (record.attemptCount as number) < 0
    || (record.lastFailureCode !== null && (
      typeof record.lastFailureCode !== "string"
      || !failureCodePattern.test(record.lastFailureCode)
    ))
    || (record.state === "pending" && record.deliveredAt !== null)
    || (record.state === "delivered" && record.deliveredAt === null)
  ) {
    throw new GatewaySpoolError("corrupt_spool", "Stored spool record state is invalid");
  }
}

async function loadStoredSpool(filePath: string): Promise<StoredSpool> {
  let text: string;
  try {
    text = await readFile(filePath, "utf8");
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") {
      return Object.freeze({ schemaVersion: 1, records: Object.freeze([]) });
    }
    throw error;
  }

  let value: unknown;
  try {
    value = JSON.parse(text) as unknown;
  } catch {
    throw new GatewaySpoolError("corrupt_spool", "Gateway spool is not valid JSON");
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new GatewaySpoolError("corrupt_spool", "Gateway spool root is invalid");
  }
  const stored = value as Record<string, unknown>;
  if (stored.schemaVersion !== 1 || !Array.isArray(stored.records)) {
    throw new GatewaySpoolError("corrupt_spool", "Gateway spool schema is invalid");
  }
  stored.records.forEach(validateRecord);
  return stored as StoredSpool;
}

function cloneRecord(record: SpoolRecord): SpoolRecord {
  return Object.freeze({
    ...record,
    envelope: Object.freeze({ ...record.envelope, body: cloneJson(record.envelope.body) }),
  });
}

export class DurableOutboundSpool {
  readonly #filePath: string;
  readonly #clock: () => Date;
  readonly #baseBackoffMs: number;
  readonly #maximumBackoffMs: number;
  #records: SpoolRecord[];
  #mutation: Promise<void> = Promise.resolve();

  private constructor(options: DurableOutboundSpoolOptions, stored: StoredSpool) {
    this.#filePath = options.filePath;
    this.#clock = options.clock ?? (() => new Date());
    this.#baseBackoffMs = options.baseBackoffMs ?? 1_000;
    this.#maximumBackoffMs = options.maximumBackoffMs ?? 60_000;
    if (
      this.#filePath.trim().length === 0
      || !Number.isSafeInteger(this.#baseBackoffMs)
      || this.#baseBackoffMs < 1
      || !Number.isSafeInteger(this.#maximumBackoffMs)
      || this.#maximumBackoffMs < this.#baseBackoffMs
    ) {
      throw new GatewaySpoolError("invalid_envelope", "Gateway spool options are invalid");
    }
    this.#records = stored.records.map(cloneRecord);
  }

  static async open(options: DurableOutboundSpoolOptions): Promise<DurableOutboundSpool> {
    const stored = await loadStoredSpool(options.filePath);
    return new DurableOutboundSpool(options, stored);
  }

  async enqueue(input: Readonly<{
    idempotencyKey: string;
    kind: OutboundEnvelopeKind;
    body: JsonValue;
    createdAt?: string;
  }>): Promise<SpoolRecord> {
    return this.#mutate(async () => {
      const envelope = Object.freeze({
        schemaVersion: 1 as const,
        idempotencyKey: input.idempotencyKey,
        kind: input.kind,
        body: cloneJson(input.body),
        createdAt: input.createdAt ?? this.#clock().toISOString(),
      });
      validateEnvelope(envelope);
      const existing = this.#records.find(
        (record) => record.envelope.idempotencyKey === envelope.idempotencyKey,
      );
      if (existing !== undefined) {
        if (envelopeIdentity(existing.envelope) !== envelopeIdentity(envelope)) {
          throw new GatewaySpoolError(
            "idempotency_conflict",
            "The idempotency key already identifies a different outbound event",
          );
        }
        return cloneRecord(existing);
      }
      const record: SpoolRecord = Object.freeze({
        envelope,
        state: "pending",
        attemptCount: 0,
        nextAttemptAt: envelope.createdAt,
        deliveredAt: null,
        lastFailureCode: null,
      });
      this.#records.push(record);
      await this.#persist();
      return cloneRecord(record);
    });
  }

  listPending(): readonly SpoolRecord[] {
    return Object.freeze(this.#records
      .filter((record) => record.state === "pending")
      .sort((left, right) => left.envelope.createdAt.localeCompare(right.envelope.createdAt))
      .map(cloneRecord));
  }

  async deliverDue(client: OutboundGatewayClient, limit = 1): Promise<readonly DeliveryResult[]> {
    if (!Number.isSafeInteger(limit) || limit < 1) {
      throw new GatewaySpoolError("invalid_envelope", "Delivery limit must be a positive safe integer");
    }
    const results: DeliveryResult[] = [];
    for (let index = 0; index < limit; index += 1) {
      const now = this.#clock();
      const due = this.listPending().find((record) => Date.parse(record.nextAttemptAt) <= now.getTime());
      if (due === undefined) break;
      try {
        await client.deliver(due.envelope);
        results.push(await this.#markDelivered(due.envelope.idempotencyKey));
      } catch (error) {
        results.push(await this.#defer(due.envelope.idempotencyKey, safeFailureCode(error)));
      }
    }
    return Object.freeze(results);
  }

  async #markDelivered(idempotencyKey: string): Promise<DeliveryResult> {
    return this.#mutate(async () => {
      const index = this.#records.findIndex((record) => record.envelope.idempotencyKey === idempotencyKey);
      const current = this.#records[index];
      if (current === undefined || current.state === "delivered") {
        return Object.freeze({ disposition: "delivered", idempotencyKey, attemptCount: current?.attemptCount ?? 0 });
      }
      const deliveredAt = this.#clock().toISOString();
      const updated: SpoolRecord = Object.freeze({
        ...current,
        state: "delivered",
        attemptCount: current.attemptCount + 1,
        nextAttemptAt: deliveredAt,
        deliveredAt,
        lastFailureCode: null,
      });
      this.#records[index] = updated;
      await this.#persist();
      return Object.freeze({ disposition: "delivered", idempotencyKey, attemptCount: updated.attemptCount });
    });
  }

  async #defer(idempotencyKey: string, failureCode: string): Promise<DeliveryResult> {
    return this.#mutate(async () => {
      const index = this.#records.findIndex((record) => record.envelope.idempotencyKey === idempotencyKey);
      const current = this.#records[index];
      if (current === undefined || current.state !== "pending") {
        throw new GatewaySpoolError("corrupt_spool", "Pending spool record disappeared during delivery");
      }
      const attemptCount = current.attemptCount + 1;
      const exponent = Math.min(attemptCount - 1, 30);
      const delay = Math.min(this.#maximumBackoffMs, this.#baseBackoffMs * (2 ** exponent));
      const nextAttemptAt = new Date(this.#clock().getTime() + delay).toISOString();
      const updated: SpoolRecord = Object.freeze({
        ...current,
        attemptCount,
        nextAttemptAt,
        lastFailureCode: failureCode,
      });
      this.#records[index] = updated;
      await this.#persist();
      return Object.freeze({
        disposition: "deferred",
        idempotencyKey,
        attemptCount,
        nextAttemptAt,
      });
    });
  }

  async #persist(): Promise<void> {
    const directory = dirname(this.#filePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = `${this.#filePath}.${process.pid}.tmp`;
    await writeFile(
      temporaryPath,
      `${JSON.stringify({ schemaVersion: 1, records: this.#records })}\n`,
      { encoding: "utf8", mode: 0o600 },
    );
    await rename(temporaryPath, this.#filePath);
  }

  async #mutate<T>(operation: () => Promise<T>): Promise<T> {
    const previous = this.#mutation;
    let release!: () => void;
    this.#mutation = new Promise<void>((resolve) => { release = resolve; });
    await previous;
    try {
      return await operation();
    } finally {
      release();
    }
  }
}

function safeFailureCode(error: unknown): string {
  if (typeof error === "object" && error !== null && "code" in error) {
    const code = String((error as { code: unknown }).code).toLowerCase();
    if (failureCodePattern.test(code)) return code;
  }
  return "delivery_failed";
}
