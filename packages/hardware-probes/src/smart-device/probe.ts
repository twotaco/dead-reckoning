export type CapabilityStatus = "Available" | "Unavailable" | "Unverified";
export type ObservedTransition = "yes" | "no" | "unknown";

export type SmartDevicePrivateConfiguration = Readonly<{
  baseUrl: string;
  token: string;
  entityId: string;
}>;

export interface SmartDeviceCommandClient {
  turnOn(signal?: AbortSignal): Promise<void>;
  turnOff(signal?: AbortSignal): Promise<void>;
}

export type SmartDeviceProbeDependencies = Readonly<{
  createClient(configuration: SmartDevicePrivateConfiguration, timeoutMs: number): SmartDeviceCommandClient;
  now(): Date;
  sleep(milliseconds: number, signal?: AbortSignal): Promise<void>;
  observeTransition(): Promise<ObservedTransition>;
}>;

export type SmartDeviceCommandApproval = Readonly<{
  confirmedOwnedDevice: boolean;
  supervisorPresent: boolean;
  manualStopReady: boolean;
  approvedTransition: "bounded-on-then-off" | undefined;
  approvedDurationSeconds: number | undefined;
}>;

export type SmartDeviceProbeOptions = Readonly<{
  installedDeviceId: string;
  configuration?: SmartDevicePrivateConfiguration;
  operationTimeoutMs: number;
  durationSeconds: number;
  commandApproval?: SmartDeviceCommandApproval;
}>;

export type SmartDeviceCapabilityFinding = Readonly<{
  capability: "local.action.bounded-on-then-off";
  status: CapabilityStatus;
  attempted: boolean;
  behaviorChecked: string;
  observedResult: string;
  evidenceTime: string;
  knownLimitations: readonly string[];
  safeguards: readonly string[];
  safeEvidence?: Readonly<Record<string, unknown>>;
}>;

export type SmartDeviceCapabilityManifest = Readonly<{
  schemaVersion: 1;
  probe: "owned-smart-light-switch-fallback";
  installedDevice: Readonly<{
    id: string;
    expectedClass: "smart-light-or-switch";
    controlPath: "home-assistant-rest";
  }>;
  generatedAt: string;
  findings: readonly SmartDeviceCapabilityFinding[];
}>;

const MIN_DURATION_SECONDS = 1;
const MAX_DURATION_SECONDS = 10;
const BEHAVIOR = "Turn one confirmed owned light or switch on once, wait for the approved bounded duration, issue one off command, and require direct human observation of both physical states.";

function validConfiguration(
  configuration: SmartDevicePrivateConfiguration | undefined,
): configuration is SmartDevicePrivateConfiguration {
  if (!configuration?.baseUrl || !configuration.token || !/^(light|switch)\.[a-z0-9_]+$/i.test(configuration.entityId)) {
    return false;
  }
  try {
    const protocol = new URL(configuration.baseUrl).protocol;
    return protocol === "http:" || protocol === "https:";
  } catch {
    return false;
  }
}

function approvalFailures(options: SmartDeviceProbeOptions): string[] {
  const approval = options.commandApproval;
  const failures: string[] = [];
  if (!approval?.confirmedOwnedDevice) failures.push("the exact light or switch must be confirmed as owned");
  if (!approval?.supervisorPresent) failures.push("a supervisor must be physically present");
  if (!approval?.manualStopReady) failures.push("the physical or app-based manual stop must be immediately available");
  if (approval?.approvedTransition !== "bounded-on-then-off") failures.push("approval must name the bounded-on-then-off transition");
  if (approval?.approvedDurationSeconds !== options.durationSeconds) failures.push("approval must match the exact duration");
  if (!Number.isInteger(options.durationSeconds) || options.durationSeconds < MIN_DURATION_SECONDS || options.durationSeconds > MAX_DURATION_SECONDS) {
    failures.push(`duration must be an integer from ${MIN_DURATION_SECONDS} to ${MAX_DURATION_SECONDS} seconds`);
  }
  return failures;
}

function classifyFailure(error: unknown): string {
  if (error instanceof Error && error.name === "AbortError") return "operation was interrupted";
  if (error instanceof Error && error.name === "TimeoutError") return "operation timed out";
  return "configured local control operation failed";
}

function createManifest(
  installedDeviceId: string,
  generatedAt: Date,
  finding: SmartDeviceCapabilityFinding,
): SmartDeviceCapabilityManifest {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(installedDeviceId)) {
    throw new Error("Installed device ID must be a non-sensitive alias containing only letters, numbers, underscore, or hyphen");
  }
  return {
    schemaVersion: 1,
    probe: "owned-smart-light-switch-fallback",
    installedDevice: {
      id: installedDeviceId,
      expectedClass: "smart-light-or-switch",
      controlPath: "home-assistant-rest",
    },
    generatedAt: generatedAt.toISOString(),
    findings: [finding],
  };
}

export async function runSmartDeviceFallbackProbe(
  options: SmartDeviceProbeOptions,
  dependencies: SmartDeviceProbeDependencies,
  signal?: AbortSignal,
): Promise<SmartDeviceCapabilityManifest> {
  const evidenceTime = dependencies.now();
  const base = {
    capability: "local.action.bounded-on-then-off" as const,
    behaviorChecked: BEHAVIOR,
    evidenceTime: evidenceTime.toISOString(),
  };

  if (!validConfiguration(options.configuration)) {
    return createManifest(options.installedDeviceId, dependencies.now(), {
      ...base,
      status: "Unverified",
      attempted: false,
      observedResult: "Not attempted because a complete private Home Assistant configuration for an owned light or switch is absent or invalid.",
      knownLimitations: [
        "No suitable owned device or exact-device control path has been demonstrated.",
        "Configuration absence does not establish that the capability is unavailable.",
      ],
      safeguards: ["No network request attempted", "No physical command sent", "Exact approval required before any action"],
    });
  }

  const failures = approvalFailures(options);
  if (failures.length > 0) {
    return createManifest(options.installedDeviceId, dependencies.now(), {
      ...base,
      status: "Unverified",
      attempted: false,
      observedResult: `Blocked before connection: ${failures.join("; ")}.`,
      knownLimitations: ["The candidate action remains unverified because its exact ownership, supervision, stop, transition, and duration conditions were not met."],
      safeguards: ["No network request attempted", "No physical command sent", "Hard duration limit enforced"],
    });
  }

  const client = dependencies.createClient(options.configuration, options.operationTimeoutMs);
  let turnOnAttempted = false;
  let turnOnReturned = false;
  let turnOffAttempted = false;
  let turnOffReturned = false;
  let operationFailure: unknown;

  try {
    turnOnAttempted = true;
    await client.turnOn(signal);
    turnOnReturned = true;
    await dependencies.sleep(options.durationSeconds * 1_000, signal);
  } catch (error: unknown) {
    operationFailure = error;
  } finally {
    if (turnOnAttempted) {
      turnOffAttempted = true;
      try {
        await client.turnOff(signal?.aborted ? undefined : signal);
        turnOffReturned = true;
      } catch (error: unknown) {
        operationFailure ??= error;
      }
    }
  }

  const safeEvidence = { turnOnAttempted, turnOnReturned, turnOffAttempted, turnOffReturned };
  if (!turnOnReturned) {
    return createManifest(options.installedDeviceId, dependencies.now(), {
      ...base,
      status: "Unavailable",
      attempted: true,
      observedResult: `The single bounded transition did not receive a usable turn-on response: ${classifyFailure(operationFailure)}. One off command was still attempted because transmission was uncertain.`,
      knownLimitations: ["The failure may reflect local reachability, private configuration, entity support, or the exact-device control path."],
      safeguards: ["One turn-on attempt only", "One turn-off attempt only", "No retry", "Manual stop required if device state is uncertain"],
      safeEvidence,
    });
  }

  if (operationFailure || !turnOffReturned) {
    return createManifest(options.installedDeviceId, dependencies.now(), {
      ...base,
      status: "Unverified",
      attempted: true,
      observedResult: `The turn-on request may have crossed the device boundary, but the bounded sequence did not complete safely: ${classifyFailure(operationFailure)}.`,
      knownLimitations: ["Physical state is uncertain. Inspect the device and use the prepared manual stop; do not repeat the command automatically."],
      safeguards: ["One turn-on attempt only", "Off attempted in finally", "No retry", "Manual stop required when software stop is uncertain"],
      safeEvidence,
    });
  }

  const independentlyObservedTransition = await dependencies.observeTransition();
  const status: CapabilityStatus = independentlyObservedTransition === "yes"
    ? "Available"
    : independentlyObservedTransition === "no"
      ? "Unavailable"
      : "Unverified";
  const observedResult = independentlyObservedTransition === "yes"
    ? "Both bounded requests returned, and the supervising human independently observed the owned device turn on and then off."
    : independentlyObservedTransition === "no"
      ? "Both bounded requests returned, but the supervising human did not observe the requested physical state transition."
      : "Both bounded requests returned, but no independent physical observation was recorded; command responses alone are not evidence of the intended result.";

  return createManifest(options.installedDeviceId, dependencies.now(), {
    ...base,
    status,
    attempted: true,
    observedResult,
    knownLimitations: [
      "One supervised run does not establish repeatability or long-term availability.",
      "Direct human observation establishes only the visible transition checked, not electrical safety or broader device capabilities.",
      ...(independentlyObservedTransition === "unknown" ? ["The physical result remains unverified."] : []),
    ],
    safeguards: [
      "Exact human approval",
      `Hard duration limit of ${MAX_DURATION_SECONDS} seconds`,
      "One turn-on attempt only",
      "One turn-off attempt in cleanup",
      "No retry",
      "Immediate manual stop required if software stop is uncertain",
    ],
    safeEvidence: { ...safeEvidence, independentlyObservedTransition },
  });
}

export function assertSmartDeviceManifestIsSanitized(
  manifest: SmartDeviceCapabilityManifest,
  privateCanaries: readonly string[],
): void {
  const serialized = JSON.stringify(manifest);
  for (const canary of privateCanaries) {
    if (canary.length > 0 && serialized.includes(canary)) {
      throw new Error("Capability Manifest contains private smart-device configuration");
    }
  }
}

export const smartDeviceDurationLimits = {
  minimumSeconds: MIN_DURATION_SECONDS,
  maximumSeconds: MAX_DURATION_SECONDS,
} as const;
