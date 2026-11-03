import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { networkInterfaces } from "node:os";
import { dirname } from "node:path";
import { createConnection } from "node:net";

export type CapabilityStatus = "Available" | "Unavailable" | "Unverified";

export type CapabilityFinding = {
  capability: string;
  behaviorChecked: string;
  status: CapabilityStatus;
  observedResult: string;
  evidenceTime: string;
  knownLimitations: string[];
};

export type HostBaselineManifest = {
  schemaVersion: 1;
  manifestType: "capability_manifest";
  probe: "host_local_network_baseline";
  runId: string;
  observedAt: string;
  subject: {
    kind: "environment_gateway_host";
    id: "environment-gateway-host";
  };
  overallStatus: CapabilityStatus;
  findings: CapabilityFinding[];
};

export type LocalTcpTarget = {
  hostname: string;
  port: number;
};

export type HostBaselineOptions = {
  outboundHttpsUrl: string;
  localTcpUrl?: string;
  timeoutMs: number;
  restartStateFile: string;
};

type RestartMarker = {
  schemaVersion: 1;
  lastRunId: string;
  lastProcessId: number;
  lastObservedAt: string;
};

type ProbeDependencies = {
  now: () => Date;
  runId: () => string;
  processId: number;
  nodeVersion: string;
  platform: NodeJS.Platform;
  architecture: string;
  activeNetworkInterfaceCount: () => number;
  fetch: typeof globalThis.fetch;
};

const DEFAULT_DEPENDENCIES: ProbeDependencies = {
  now: () => new Date(),
  runId: randomUUID,
  processId: process.pid,
  nodeVersion: process.versions.node,
  platform: process.platform,
  architecture: process.arch,
  activeNetworkInterfaceCount: countActiveNetworkInterfaces,
  fetch: globalThis.fetch,
};

const PRIVATE_ADDRESS_PATTERN = /\b(?:10(?:\.\d{1,3}){3}|127(?:\.\d{1,3}){3}|169\.254(?:\.\d{1,3}){2}|192\.168(?:\.\d{1,3}){2}|172\.(?:1[6-9]|2\d|3[01])(?:\.\d{1,3}){2})\b|(?<![\da-f])(?:::1|f[cd][\da-f]{2}:|fe[89ab][\da-f]:)[\da-f:]*/gi;
const SECRET_ASSIGNMENT_PATTERN = /\b(?:password|passwd|token|secret|api[_-]?key|authorization)\s*[:=]\s*[^\s,;]+/gi;
const URL_CREDENTIAL_PATTERN = /([a-z][a-z\d+.-]*:\/\/)[^\s/@:]+:[^\s/@]+@/gi;
const ABSOLUTE_PATH_PATTERN = /(?:\/(?:Users|home|var|etc|opt|private|Volumes)\/[^\s,;]+|[A-Za-z]:\\(?:Users|ProgramData|Windows)\\[^\s,;]+)/g;

export function sanitizePublicText(value: string): string {
  return value
    .replace(URL_CREDENTIAL_PATTERN, "$1[redacted]@")
    .replace(SECRET_ASSIGNMENT_PATTERN, "[redacted-secret]")
    .replace(PRIVATE_ADDRESS_PATTERN, "[redacted-address]")
    .replace(ABSOLUTE_PATH_PATTERN, "[redacted-path]");
}

export function parseLocalTcpTarget(value: string | undefined): LocalTcpTarget | undefined {
  if (value === undefined || value.trim() === "") {
    return undefined;
  }

  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }

  if (
    url.protocol !== "tcp:" ||
    url.username !== "" ||
    url.password !== "" ||
    url.hostname === "" ||
    url.pathname !== "" ||
    url.search !== "" ||
    url.hash !== ""
  ) {
    return undefined;
  }

  const port = Number(url.port);
  if (!Number.isInteger(port) || port < 1 || port > 65_535) {
    return undefined;
  }

  return { hostname: url.hostname, port };
}

export function summarizeStatus(findings: readonly CapabilityFinding[]): CapabilityStatus {
  if (findings.some((finding) => finding.status === "Unavailable")) {
    return "Unavailable";
  }
  if (findings.some((finding) => finding.status === "Unverified")) {
    return "Unverified";
  }
  return "Available";
}

export function assertManifestIsSanitized(manifest: HostBaselineManifest): void {
  const serialized = JSON.stringify(manifest);
  const sensitivePatterns = [
    PRIVATE_ADDRESS_PATTERN,
    SECRET_ASSIGNMENT_PATTERN,
    URL_CREDENTIAL_PATTERN,
    ABSOLUTE_PATH_PATTERN,
  ];

  for (const pattern of sensitivePatterns) {
    pattern.lastIndex = 0;
    if (pattern.test(serialized)) {
      throw new Error("Capability Manifest failed its sensitive-data safety check");
    }
  }
}

export async function runHostBaselineProbe(
  options: HostBaselineOptions,
  dependencyOverrides: Partial<ProbeDependencies> = {},
): Promise<HostBaselineManifest> {
  const dependencies = { ...DEFAULT_DEPENDENCIES, ...dependencyOverrides };
  const observedAt = dependencies.now().toISOString();
  const runId = dependencies.runId();

  const findings = await Promise.all([
    probeHostRuntime(observedAt, dependencies),
    probeOutboundHttps(options.outboundHttpsUrl, options.timeoutMs, observedAt, dependencies.fetch),
    probeLocalNetwork(options.localTcpUrl, options.timeoutMs, observedAt),
    probeRestartPersistence(
      options.restartStateFile,
      { schemaVersion: 1, lastRunId: runId, lastProcessId: dependencies.processId, lastObservedAt: observedAt },
      observedAt,
    ),
  ]);

  const manifest: HostBaselineManifest = {
    schemaVersion: 1,
    manifestType: "capability_manifest",
    probe: "host_local_network_baseline",
    runId,
    observedAt,
    subject: { kind: "environment_gateway_host", id: "environment-gateway-host" },
    overallStatus: summarizeStatus(findings),
    findings,
  };

  assertManifestIsSanitized(manifest);
  return manifest;
}

function probeHostRuntime(observedAt: string, dependencies: ProbeDependencies): CapabilityFinding {
  const interfaceCount = dependencies.activeNetworkInterfaceCount();
  return {
    capability: "gateway.host_runtime",
    behaviorChecked: "Supported Node.js runtime and an active non-loopback network interface are present.",
    status: interfaceCount > 0 ? "Available" : "Unavailable",
    observedResult:
      interfaceCount > 0
        ? `Node.js ${dependencies.nodeVersion} on ${dependencies.platform}/${dependencies.architecture}; ${interfaceCount} active non-loopback interface(s) detected.`
        : `Node.js ${dependencies.nodeVersion} on ${dependencies.platform}/${dependencies.architecture}; no active non-loopback interface detected.`,
    evidenceTime: observedAt,
    knownLimitations: [
      "This records runtime viability only; it does not measure sustained host capacity or reveal interface names and addresses.",
    ],
  };
}

async function probeOutboundHttps(
  rawUrl: string,
  timeoutMs: number,
  observedAt: string,
  fetchImplementation: typeof globalThis.fetch,
): Promise<CapabilityFinding> {
  const base = {
    capability: "gateway.outbound_https",
    behaviorChecked: "The host can complete an outbound HTTPS request within the configured timeout.",
    evidenceTime: observedAt,
  };

  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return {
      ...base,
      status: "Unverified",
      observedResult: "The outbound endpoint configuration is invalid.",
      knownLimitations: ["Only a credential-free HTTPS endpoint can be checked."],
    };
  }

  if (url.protocol !== "https:" || url.username !== "" || url.password !== "") {
    return {
      ...base,
      status: "Unverified",
      observedResult: "The outbound endpoint configuration is not an eligible credential-free HTTPS endpoint.",
      knownLimitations: ["The probe does not send credentials and does not test non-HTTPS endpoints."],
    };
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), normalizeTimeout(timeoutMs));
  try {
    const response = await fetchImplementation(url, {
      method: "HEAD",
      redirect: "manual",
      signal: controller.signal,
    });
    return {
      ...base,
      status: "Available",
      observedResult: `The configured HTTPS endpoint responded with an HTTP ${statusClass(response.status)} status class.`,
      knownLimitations: [
        "This confirms one outbound HTTPS exchange only; it does not prove long-duration reliability or access to every cloud service.",
      ],
    };
  } catch (error) {
    return {
      ...base,
      status: "Unavailable",
      observedResult: `The outbound HTTPS check failed (${classifyNetworkError(error)}).`,
      knownLimitations: ["The result contains no endpoint, credential, address, or raw transport error details."],
    };
  } finally {
    clearTimeout(timer);
  }
}

async function probeLocalNetwork(
  rawTarget: string | undefined,
  timeoutMs: number,
  observedAt: string,
): Promise<CapabilityFinding> {
  const base = {
    capability: "gateway.local_network_reachability",
    behaviorChecked: "The host can establish one TCP connection to a configured local target.",
    evidenceTime: observedAt,
  };
  const target = parseLocalTcpTarget(rawTarget);

  if (target === undefined) {
    return {
      ...base,
      status: "Unverified",
      observedResult:
        rawTarget === undefined || rawTarget.trim() === ""
          ? "No local target was configured, so reachability was not tested."
          : "The local target configuration was invalid, so reachability was not tested.",
      knownLimitations: [
        "Configure one credential-free tcp:// target privately; the manifest never records its host or address.",
      ],
    };
  }

  try {
    await connectTcp(target, normalizeTimeout(timeoutMs));
    return {
      ...base,
      status: "Available",
      observedResult: "The configured local target accepted a TCP connection.",
      knownLimitations: [
        "The target identity and address are intentionally omitted; one TCP connection does not validate a device protocol or capability.",
      ],
    };
  } catch (error) {
    return {
      ...base,
      status: "Unavailable",
      observedResult: `The configured local target could not be reached (${classifyNetworkError(error)}).`,
      knownLimitations: [
        "The target identity, address, and raw transport error are intentionally omitted from this manifest.",
      ],
    };
  }
}

async function probeRestartPersistence(
  stateFile: string,
  marker: RestartMarker,
  observedAt: string,
): Promise<CapabilityFinding> {
  const base = {
    capability: "gateway.restart_state_recovery",
    behaviorChecked: "A later probe process can recover a sanitized marker persisted by an earlier process.",
    evidenceTime: observedAt,
  };

  let prior: RestartMarker | undefined;
  let priorWasInvalid = false;
  try {
    const result = await readRestartMarker(stateFile);
    prior = result.marker;
    priorWasInvalid = result.invalid;
    await writeRestartMarker(stateFile, marker);
  } catch {
    return {
      ...base,
      status: "Unavailable",
      observedResult: "The probe could not persist its restart marker.",
      knownLimitations: ["No state path or raw filesystem error is included in the manifest."],
    };
  }

  if (prior !== undefined && prior.lastProcessId !== marker.lastProcessId) {
    return {
      ...base,
      status: "Available",
      observedResult: "This process recovered a valid marker written by an earlier process.",
      knownLimitations: [
        "This validates small-file recovery across probe processes; it does not restart the host or validate the future gateway spool.",
      ],
    };
  }

  return {
    ...base,
    status: "Unverified",
    observedResult: priorWasInvalid
      ? "An invalid prior marker was replaced; run the probe again in a new process to verify recovery."
      : "A sanitized marker was persisted; run the probe again in a new process to verify recovery.",
    knownLimitations: [
      "The first run cannot prove restart recovery, and the probe does not restart the host automatically.",
    ],
  };
}

function countActiveNetworkInterfaces(): number {
  return Object.values(networkInterfaces())
    .flatMap((entries) => entries ?? [])
    .filter((entry) => !entry.internal).length;
}

function connectTcp(target: LocalTcpTarget, timeoutMs: number): Promise<void> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ host: target.hostname, port: target.port });
    let settled = false;

    const finish = (error?: Error): void => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (error === undefined) resolve();
      else reject(error);
    };

    socket.setTimeout(timeoutMs, () => finish(Object.assign(new Error("timeout"), { code: "ETIMEDOUT" })));
    socket.once("connect", () => finish());
    socket.once("error", (error) => finish(error));
  });
}

async function readRestartMarker(stateFile: string): Promise<{ marker?: RestartMarker; invalid: boolean }> {
  try {
    const value: unknown = JSON.parse(await readFile(stateFile, "utf8"));
    return isRestartMarker(value) ? { marker: value, invalid: false } : { invalid: true };
  } catch (error) {
    if (isNodeError(error) && error.code === "ENOENT") {
      return { invalid: false };
    }
    if (error instanceof SyntaxError) {
      return { invalid: true };
    }
    throw error;
  }
}

async function writeRestartMarker(stateFile: string, marker: RestartMarker): Promise<void> {
  await mkdir(dirname(stateFile), { recursive: true, mode: 0o700 });
  const temporaryFile = `${stateFile}.${randomUUID()}.tmp`;
  await writeFile(temporaryFile, `${JSON.stringify(marker)}\n`, { encoding: "utf8", mode: 0o600 });
  await rename(temporaryFile, stateFile);
}

function isRestartMarker(value: unknown): value is RestartMarker {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<RestartMarker>;
  return (
    candidate.schemaVersion === 1 &&
    typeof candidate.lastRunId === "string" &&
    typeof candidate.lastProcessId === "number" &&
    Number.isInteger(candidate.lastProcessId) &&
    typeof candidate.lastObservedAt === "string" &&
    !Number.isNaN(Date.parse(candidate.lastObservedAt))
  );
}

function normalizeTimeout(timeoutMs: number): number {
  return Number.isFinite(timeoutMs) && timeoutMs >= 100 && timeoutMs <= 60_000
    ? Math.floor(timeoutMs)
    : 5_000;
}

function statusClass(status: number): string {
  return status >= 100 && status <= 599 ? `${Math.floor(status / 100)}xx` : "non-standard";
}

function classifyNetworkError(error: unknown): string {
  if (error instanceof DOMException && error.name === "AbortError") return "timeout";
  const code = isNodeError(error) ? error.code : undefined;
  switch (code) {
    case "ETIMEDOUT":
      return "timeout";
    case "ECONNREFUSED":
      return "connection refused";
    case "ENOTFOUND":
    case "EAI_AGAIN":
      return "name resolution unavailable";
    case "ENETUNREACH":
    case "EHOSTUNREACH":
      return "network unreachable";
    case "ECONNRESET":
      return "connection reset";
    default:
      return "transport unavailable";
  }
}

function isNodeError(error: unknown): error is NodeJS.ErrnoException {
  return error instanceof Error;
}
