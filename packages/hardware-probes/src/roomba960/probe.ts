export type CapabilityStatus = "Available" | "Unavailable" | "Unverified";
export type ObservedMotion = "yes" | "no" | "unknown";

export type RoombaPrivateConnection = {
  blid: string;
  password: string;
  ip: string;
  firmwareVersion?: string;
};

export type RoombaProbeClient = {
  getRobotState(): Promise<Record<string, unknown>>;
  start(): Promise<unknown>;
  stop(): Promise<unknown>;
  end(): void | Promise<void>;
};

export type CapabilityFinding = {
  capability: "local.telemetry.robot-state" | "local.action.bounded-start-stop";
  status: CapabilityStatus;
  attempted: boolean;
  behaviorChecked: string;
  observedResult: string;
  evidenceTime: string;
  limitations: string[];
  safeguards: string[];
  safeEvidence?: Record<string, unknown>;
};

export type CapabilityManifest = {
  schemaVersion: 1;
  probe: "roomba-960-local-viability";
  installedDevice: {
    id: string;
    expectedManufacturer: "iRobot";
    expectedModel: "Roomba 960";
  };
  generatedAt: string;
  findings: CapabilityFinding[];
};

export type CommandApproval = {
  supervisorPresent: boolean;
  areaClear: boolean;
  confirmedDeviceModel: "roomba-960" | undefined;
  approvedDurationSeconds: number | undefined;
};

export type ProbeDependencies = {
  createClient(connection: RoombaPrivateConnection): Promise<RoombaProbeClient>;
  now(): Date;
  sleep(milliseconds: number): Promise<void>;
  observeMotion(): Promise<ObservedMotion>;
};

export type ProbeOptions = {
  installedDeviceId: string;
  connection?: RoombaPrivateConnection;
  operationTimeoutMs: number;
  durationSeconds: number;
  commandApproval?: CommandApproval;
};

const MAX_COMMAND_DURATION_SECONDS = 10;
const MIN_COMMAND_DURATION_SECONDS = 1;

class ProbeTimeoutError extends Error {
  constructor() {
    super("Probe operation timed out");
    this.name = "ProbeTimeoutError";
  }
}

function withTimeout<T>(operation: Promise<T>, timeoutMs: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new ProbeTimeoutError()), timeoutMs);
    operation.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (error: unknown) => {
        clearTimeout(timer);
        reject(error);
      },
    );
  });
}

function classifyFailure(error: unknown): string {
  if (error instanceof ProbeTimeoutError) return "operation timed out";
  if (error instanceof Error && error.name === "AbortError") return "operation was interrupted";
  return "local protocol operation failed";
}

function hasCompleteConnection(connection: RoombaPrivateConnection | undefined): connection is RoombaPrivateConnection {
  return Boolean(connection?.blid && connection.password && connection.ip);
}

function unavailableConfigurationFinding(
  capability: CapabilityFinding["capability"],
  now: Date,
  behaviorChecked: string,
): CapabilityFinding {
  return {
    capability,
    status: "Unverified",
    attempted: false,
    behaviorChecked,
    observedResult: "Not attempted because private Roomba connection configuration is absent or incomplete.",
    evidenceTime: now.toISOString(),
    limitations: [
      "No claim about exact-device protocol, telemetry, or action viability can be made without the owned Roomba and its private local credentials.",
    ],
    safeguards: ["No network connection attempted", "No physical command sent"],
  };
}

function safeRobotStateEvidence(state: Record<string, unknown>): Record<string, unknown> {
  const evidence: Record<string, unknown> = {
    reportedFieldNames: Object.keys(state).sort().slice(0, 40),
  };
  const allowlistedScalars = ["batPct", "sku", "softwareVer"] as const;
  for (const key of allowlistedScalars) {
    const value = state[key];
    if (typeof value === "string" || typeof value === "number" || typeof value === "boolean") {
      evidence[key] = value;
    }
  }
  const mission = state.cleanMissionStatus;
  if (mission && typeof mission === "object") {
    const phase = (mission as Record<string, unknown>).phase;
    if (typeof phase === "string") evidence.missionPhase = phase;
  }
  return evidence;
}

async function safelyDisconnect(client: RoombaProbeClient | undefined, timeoutMs: number): Promise<boolean> {
  if (!client) return true;
  try {
    await withTimeout(Promise.resolve(client.end()), timeoutMs);
    return true;
  } catch {
    return false;
  }
}

export async function probeTelemetry(
  options: ProbeOptions,
  dependencies: ProbeDependencies,
): Promise<CapabilityFinding> {
  const evidenceTime = dependencies.now();
  const behaviorChecked = "Read one local robot-state snapshot from the configured exact device.";
  if (!hasCompleteConnection(options.connection)) {
    return unavailableConfigurationFinding("local.telemetry.robot-state", evidenceTime, behaviorChecked);
  }

  let client: RoombaProbeClient | undefined;
  let disconnectSucceeded = true;
  try {
    client = await withTimeout(dependencies.createClient(options.connection), options.operationTimeoutMs);
    const state = await withTimeout(client.getRobotState(), options.operationTimeoutMs);
    if (!state || typeof state !== "object" || Object.keys(state).length === 0) {
      throw new Error("Empty robot state");
    }
    const safeEvidence = safeRobotStateEvidence(state);
    return {
      capability: "local.telemetry.robot-state",
      status: "Available",
      attempted: true,
      behaviorChecked,
      observedResult: "The configured device returned one non-empty local robot-state snapshot.",
      evidenceTime: evidenceTime.toISOString(),
      limitations: [
        "This single supervised read does not establish reconnect reliability or continuous telemetry availability.",
        "Only allowlisted state fields and field names are retained; raw state is not persisted.",
      ],
      safeguards: ["One attempt only", "Bounded operation timeout", "Connection close attempted after the read"],
      safeEvidence,
    };
  } catch (error: unknown) {
    return {
      capability: "local.telemetry.robot-state",
      status: "Unavailable",
      attempted: true,
      behaviorChecked,
      observedResult: `The configured device did not provide a usable snapshot: ${classifyFailure(error)}.`,
      evidenceTime: evidenceTime.toISOString(),
      limitations: [
        "The failure may reflect credentials, firmware compatibility, local-network reachability, or exact-device protocol support.",
      ],
      safeguards: ["One attempt only", "Bounded operation timeout", "No physical command sent"],
    };
  } finally {
    disconnectSucceeded = await safelyDisconnect(client, options.operationTimeoutMs);
    if (!disconnectSucceeded) {
      // Disconnection failure is deliberately not retried. The connection object is discarded.
    }
  }
}

function validateCommandApproval(options: ProbeOptions): string[] {
  const failures: string[] = [];
  const approval = options.commandApproval;
  if (!approval?.supervisorPresent) failures.push("a supervisor must be physically present");
  if (!approval?.areaClear) failures.push("the operating area must be confirmed clear");
  if (approval?.confirmedDeviceModel !== "roomba-960") failures.push("the exact device must be confirmed as a Roomba 960");
  if (approval?.approvedDurationSeconds !== options.durationSeconds) failures.push("approval must match the exact duration");
  if (!Number.isInteger(options.durationSeconds) || options.durationSeconds < MIN_COMMAND_DURATION_SECONDS || options.durationSeconds > MAX_COMMAND_DURATION_SECONDS) {
    failures.push(`duration must be an integer from ${MIN_COMMAND_DURATION_SECONDS} to ${MAX_COMMAND_DURATION_SECONDS} seconds`);
  }
  return failures;
}

export async function probeBoundedCommand(
  options: ProbeOptions,
  dependencies: ProbeDependencies,
  onClientReady?: (client: RoombaProbeClient | undefined) => void,
): Promise<CapabilityFinding> {
  const evidenceTime = dependencies.now();
  const behaviorChecked = `Start the confirmed Roomba 960 once, wait ${options.durationSeconds} seconds, then issue one stop; require human observation of physical motion.`;
  if (!hasCompleteConnection(options.connection)) {
    return unavailableConfigurationFinding("local.action.bounded-start-stop", evidenceTime, behaviorChecked);
  }

  const approvalFailures = validateCommandApproval(options);
  if (approvalFailures.length > 0) {
    return {
      capability: "local.action.bounded-start-stop",
      status: "Unverified",
      attempted: false,
      behaviorChecked,
      observedResult: `Blocked before connection: ${approvalFailures.join("; ")}.`,
      evidenceTime: evidenceTime.toISOString(),
      limitations: ["The candidate action remains unverified because its exact safety and approval conditions were not met."],
      safeguards: ["No physical command sent", "Exact approval required", "Hard duration limit enforced"],
    };
  }

  let client: RoombaProbeClient | undefined;
  let startReturned = false;
  let stopReturned = false;
  let stopAttempted = false;
  try {
    client = await withTimeout(dependencies.createClient(options.connection), options.operationTimeoutMs);
    onClientReady?.(client);
    try {
      await withTimeout(client.start(), options.operationTimeoutMs);
      startReturned = true;
      await dependencies.sleep(options.durationSeconds * 1_000);
    } finally {
      stopAttempted = true;
      try {
        await withTimeout(client.stop(), options.operationTimeoutMs);
        stopReturned = true;
      } catch {
        stopReturned = false;
      }
    }

    if (!stopReturned) {
      return {
        capability: "local.action.bounded-start-stop",
        status: "Unverified",
        attempted: true,
        behaviorChecked,
        observedResult: "The start attempt may have crossed the device boundary, but the bounded stop response was not confirmed.",
        evidenceTime: evidenceTime.toISOString(),
        limitations: [
          "Physical state is uncertain. Inspect the device directly and use its physical controls; do not repeat this command automatically.",
        ],
        safeguards: ["One start attempt only", "One stop attempt only", "No retry", "Connection close attempted after the command"],
        safeEvidence: { startReturned, stopAttempted, stopReturned },
      };
    }

    const observedMotion = await dependencies.observeMotion();
    const status: CapabilityStatus = observedMotion === "yes" ? "Available" : observedMotion === "no" ? "Unavailable" : "Unverified";
    const observedResult = observedMotion === "yes"
      ? "The command returned, the bounded stop returned, and the supervising human independently observed matching physical motion."
      : observedMotion === "no"
        ? "The command and bounded stop returned, but the supervising human did not observe matching physical motion."
        : "The command and bounded stop returned, but no independent physical observation was recorded; acknowledgment alone is not success evidence.";

    return {
      capability: "local.action.bounded-start-stop",
      status,
      attempted: true,
      behaviorChecked,
      observedResult,
      evidenceTime: evidenceTime.toISOString(),
      limitations: [
        "One supervised run does not establish repeatability.",
        "The local protocol is unofficial and may change with firmware.",
        ...(observedMotion === "unknown" ? ["Physical outcome was not independently observed."] : []),
      ],
      safeguards: [
        "Exact human approval",
        `Hard duration limit of ${MAX_COMMAND_DURATION_SECONDS} seconds`,
        "One start attempt only",
        "Stop attempted in finally",
        "No retry",
        "Manual device stop required if software stop is uncertain",
      ],
      safeEvidence: { startReturned, stopAttempted, stopReturned, independentlyObservedMotion: observedMotion },
    };
  } catch (error: unknown) {
    return {
      capability: "local.action.bounded-start-stop",
      status: "Unavailable",
      attempted: true,
      behaviorChecked,
      observedResult: `The bounded command check did not complete: ${classifyFailure(error)}.`,
      evidenceTime: evidenceTime.toISOString(),
      limitations: [
        stopAttempted && !stopReturned
          ? "The command may have crossed the device boundary and software stop was not confirmed. Inspect and stop the device physically; do not retry."
          : "The failure may reflect credentials, firmware compatibility, local-network reachability, or exact-device protocol support.",
      ],
      safeguards: ["One start attempt only", "Stop attempted after any start attempt", "No retry"],
      safeEvidence: { startReturned, stopAttempted, stopReturned },
    };
  } finally {
    onClientReady?.(undefined);
    await safelyDisconnect(client, options.operationTimeoutMs);
  }
}

export function createManifest(
  installedDeviceId: string,
  generatedAt: Date,
  findings: CapabilityFinding[],
): CapabilityManifest {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(installedDeviceId)) {
    throw new Error("Installed device ID must be a non-sensitive alias containing only letters, numbers, underscore, or hyphen");
  }
  return {
    schemaVersion: 1,
    probe: "roomba-960-local-viability",
    installedDevice: {
      id: installedDeviceId,
      expectedManufacturer: "iRobot",
      expectedModel: "Roomba 960",
    },
    generatedAt: generatedAt.toISOString(),
    findings,
  };
}

export const commandDurationLimits = {
  minimumSeconds: MIN_COMMAND_DURATION_SECONDS,
  maximumSeconds: MAX_COMMAND_DURATION_SECONDS,
} as const;
