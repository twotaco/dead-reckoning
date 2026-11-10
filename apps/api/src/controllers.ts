import { createHash, randomBytes } from "node:crypto";

import type {
  DeviceInventory,
  InventoryPart,
  RecognitionRule,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

/** How long a pairing code works. */
export const PAIRING_MINUTES = 15;

export type ControllerErrorCode = "unauthenticated" | "invalid_input";

export class ControllerError extends Error {
  constructor(readonly code: ControllerErrorCode, message: string) {
    super(message);
    this.name = "ControllerError";
  }
}

type QueryExecutor = {
  query<Row extends object>(sql: string, values: readonly unknown[]): Promise<{ rows: Row[] }>;
};

export type PairingCode = Readonly<{ code: string; codeHash: Uint8Array; expiresAt: Date }>;

/** A fresh one-time code. Only its hash is stored; the owner sees the code once. */
export function newPairingCode(now: Date = new Date()): PairingCode {
  const code = randomBytes(18).toString("base64url");
  return { code, codeHash: sha256(code), expiresAt: new Date(now.getTime() + PAIRING_MINUTES * 60_000) };
}

/** The one line the owner pastes on the board. */
export function installCommand(origin: string, code: string): string {
  return `curl -fsSL ${origin}/pi | sh -s -- ${code}`;
}

export type PairedController = Readonly<{ token: string; worldName: string; deviceAlias: string }>;

/**
 * What a paired board talks to. Pairing has no session yet, so it goes
 * through a definer function that takes only hashes; after that the board
 * authenticates with its controller token and every read and write runs as
 * its own principal under RLS, limited to the one device it was paired to.
 */
export class ControllerService {
  constructor(
    private readonly database: QueryExecutor,
    private readonly runner: TenantTransactionRunner,
  ) {}

  async pair(input: Readonly<{ code?: unknown; board?: unknown }>): Promise<PairedController> {
    const code = typeof input.code === "string" ? input.code.trim() : "";
    if (code.length < 16 || code.length > 64) throw new ControllerError("invalid_input", "That code has expired or was already used.");
    const token = randomBytes(32).toString("base64url");
    let row: { world_name: string; device_alias: string } | undefined;
    try {
      const result = await this.database.query<{ world_name: string; device_alias: string }>(
        "SELECT world_name, device_alias FROM app.pair_controller($1, $2, $3)",
        [Buffer.from(sha256(code)), Buffer.from(sha256(token)), shortText(input.board, 120)],
      );
      row = result.rows[0];
    } catch (error) {
      if ((error as { code?: string }).code === "22023") {
        throw new ControllerError("invalid_input", "That code has expired or was already used. Press Connect on the device card for a new one.");
      }
      throw error;
    }
    if (row === undefined) throw new Error("Pairing returned no device");
    return { token, worldName: row.world_name, deviceAlias: row.device_alias };
  }

  async recognition(token: string | undefined): Promise<readonly RecognitionRule[]> {
    const { context } = await this.#authenticate(token);
    return this.runner.run(context, (repositories) => repositories.controller.recognition());
  }

  async report(token: string | undefined, body: unknown): Promise<void> {
    const { context, providerId } = await this.#authenticate(token);
    const inventory = parseInventory(body);
    await this.runner.run(context, (repositories) => repositories.controller.report(providerId, inventory));
  }

  async #authenticate(token: string | undefined): Promise<Readonly<{ context: VerifiedPrincipalContext; providerId: string }>> {
    if (token === undefined || token.length < 32 || token.length > 128) {
      throw new ControllerError("unauthenticated", "This board isn't paired. Run the line from the device card again.");
    }
    const result = await this.database.query<{ principal_id: string; organization_id: string; environment_id: string; provider_id: string }>(
      "SELECT principal_id, organization_id, environment_id, provider_id FROM app.resolve_controller($1)",
      [Buffer.from(sha256(token))],
    );
    const row = result.rows[0];
    if (row === undefined || result.rows.length !== 1) {
      throw new ControllerError("unauthenticated", "This board isn't paired any more. Press Reconnect on the device card.");
    }
    return {
      providerId: row.provider_id,
      context: {
        principalId: row.principal_id,
        principalType: "environment_gateway",
        organizationId: row.organization_id,
        environmentIds: [row.environment_id],
        operation: "controller_report",
      },
    };
  }
}

const SLUG = /^[a-z0-9-]{1,80}$/u;
const CAPABILITY = /^[a-z0-9-]+(\.[a-z0-9-]+)+$/u;
const VIA = new Set(["board", "camera", "usb", "i2c", "one-wire", "serial", "gpio", "other"]);

/** Validates what a board sent. It is untrusted input, so everything is bounded. */
export function parseInventory(body: unknown): DeviceInventory {
  const input = (body ?? {}) as Record<string, unknown>;
  if (!Array.isArray(input.parts) || input.parts.length > 16) {
    throw new ControllerError("invalid_input", "An inventory lists at most 16 parts.");
  }
  const parts = input.parts.map((item): InventoryPart => {
    const part = (item ?? {}) as Record<string, unknown>;
    const model = typeof part.model === "string" && SLUG.test(part.model) ? part.model : null;
    const candidates = Array.isArray(part.candidates)
      ? part.candidates.filter((slug): slug is string => typeof slug === "string" && SLUG.test(slug)).slice(0, 4)
      : [];
    const via = typeof part.via === "string" && VIA.has(part.via) ? part.via : "other";
    const checks = Array.isArray(part.checks)
      ? part.checks.slice(0, 8).flatMap((entry) => {
          const check = (entry ?? {}) as Record<string, unknown>;
          return typeof check.capability === "string" && CAPABILITY.test(check.capability) && check.capability.length <= 80
            ? [{ capability: check.capability, ok: check.ok === true, result: shortText(check.result, 200) ?? "" }]
            : [];
        })
      : [];
    return { model, candidates: model === null ? candidates : [], description: shortText(part.description, 200) ?? "", via, checks };
  });
  const signature = parts
    .map((part) => [part.via, part.model ?? `?${part.candidates.join("|")}`, part.model === null ? part.description : ""].join(":"))
    .sort()
    .join("\n");
  return {
    board: shortText(input.board, 120),
    agentVersion: shortText(input.agentVersion, 20),
    parts,
    signature: sha256(signature).toString("hex"),
  };
}

function shortText(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  // Control characters have no place in what an owner reads.
  // eslint-disable-next-line no-control-regex
  const text = value.replace(/[\u0000-\u001f\u007f]/gu, " ").trim();
  return text.length === 0 ? null : text.slice(0, max);
}

function sha256(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}
