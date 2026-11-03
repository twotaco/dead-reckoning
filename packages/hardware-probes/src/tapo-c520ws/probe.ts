import { createHash } from "node:crypto";

export type CapabilityStatus = "Available" | "Unavailable" | "Unverified";
export type TapoCapability = "rtsp.frame-observation" | "onvif.event-observation" | "onvif.ptz-control";

export type PrivateRtspConfiguration = Readonly<{
  url: string;
}>;

export type CapturedFrame = Readonly<{
  bytes: Uint8Array;
  receiveStartedAt: Date;
  receivedAt: Date;
}>;

export type FrameCaptureRequest = Readonly<{
  rtspUrl: string;
  timeoutMs: number;
  maximumFrameBytes: number;
  signal?: AbortSignal;
}>;

export interface FrameCaptureRunner {
  capture(request: FrameCaptureRequest): Promise<CapturedFrame>;
}

export type FrameEvidence = Readonly<{
  format: "jpeg";
  byteLength: number;
  sha256: string;
  sourceTimeStatus: "Unavailable";
  receiveStartedAt: string;
  receivedAt: string;
  receiveDurationMs: number;
}>;

export type CapabilityFinding = Readonly<{
  capability: TapoCapability;
  status: CapabilityStatus;
  attempted: boolean;
  behaviorChecked: string;
  observedResult: string;
  evidenceTime: string;
  knownLimitations: readonly string[];
  safeEvidence?: Readonly<Record<string, unknown>>;
}>;

export type TapoCapabilityManifest = Readonly<{
  schemaVersion: 1;
  probe: "tapo-c520ws-frame-observation";
  installedDevice: Readonly<{
    id: string;
    expectedManufacturer: "TP-Link";
    expectedModel: "Tapo C520WS";
  }>;
  generatedAt: string;
  findings: readonly CapabilityFinding[];
}>;

export type TapoProbeOptions = Readonly<{
  installedDeviceId: string;
  configuration?: PrivateRtspConfiguration;
  timeoutMs: number;
  reconnectDelayMs: number;
  maximumFrameBytes: number;
}>;

export type TapoProbeDependencies = Readonly<{
  frameCaptureRunner: FrameCaptureRunner;
  now(): Date;
  sleep(milliseconds: number): Promise<void>;
}>;

const FRAME_CAPABILITY: TapoCapability = "rtsp.frame-observation";
const EVENT_CAPABILITY: TapoCapability = "onvif.event-observation";
const PTZ_CAPABILITY: TapoCapability = "onvif.ptz-control";

function hasUsableRtspConfiguration(
  configuration: PrivateRtspConfiguration | undefined,
): configuration is PrivateRtspConfiguration {
  if (!configuration?.url) return false;
  try {
    return new URL(configuration.url).protocol === "rtsp:";
  } catch {
    return false;
  }
}

function isJpeg(bytes: Uint8Array): boolean {
  return bytes.length >= 4 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes.at(-2) === 0xff && bytes.at(-1) === 0xd9;
}

function toFrameEvidence(frame: CapturedFrame): FrameEvidence {
  if (!isJpeg(frame.bytes)) throw new Error("capture did not produce a complete JPEG frame");
  const receiveDurationMs = frame.receivedAt.getTime() - frame.receiveStartedAt.getTime();
  if (!Number.isFinite(receiveDurationMs) || receiveDurationMs < 0) {
    throw new Error("capture returned invalid receive timing");
  }
  return {
    format: "jpeg",
    byteLength: frame.bytes.byteLength,
    sha256: createHash("sha256").update(frame.bytes).digest("hex"),
    sourceTimeStatus: "Unavailable",
    receiveStartedAt: frame.receiveStartedAt.toISOString(),
    receivedAt: frame.receivedAt.toISOString(),
    receiveDurationMs,
  };
}

function classifyCaptureFailure(error: unknown): string {
  if (error instanceof Error && error.name === "AbortError") return "capture was interrupted";
  if (error instanceof Error && error.name === "CaptureTimeoutError") return "capture timed out";
  if (error instanceof Error && error.name === "FrameLimitError") return "capture exceeded the frame-size limit";
  if (error instanceof Error && error.message.includes("JPEG")) return "capture did not produce a complete JPEG frame";
  if (error instanceof Error && error.message.includes("receive timing")) return "capture returned invalid receive timing";
  return "RTSP frame capture failed";
}

function untestedFinding(
  capability: typeof EVENT_CAPABILITY | typeof PTZ_CAPABILITY,
  evidenceTime: Date,
): CapabilityFinding {
  const event = capability === EVENT_CAPABILITY;
  return {
    capability,
    status: "Unverified",
    attempted: false,
    behaviorChecked: event
      ? "No event-subscription path was exercised by this frame-only probe."
      : "No pan, tilt, or zoom command was exercised by this observation-only probe.",
    observedResult: event
      ? "Event capability was deliberately not tested and remains unverified."
      : "PTZ capability was deliberately not tested and remains unverified; no physical camera movement command was sent.",
    evidenceTime: evidenceTime.toISOString(),
    knownLimitations: [
      event
        ? "A working RTSP frame path does not demonstrate ONVIF event support."
        : "A working RTSP frame path does not demonstrate PTZ support or authorize physical movement.",
    ],
  };
}

export async function runTapoFrameProbe(
  options: TapoProbeOptions,
  dependencies: TapoProbeDependencies,
  signal?: AbortSignal,
): Promise<TapoCapabilityManifest> {
  const startedAt = dependencies.now();
  let frameFinding: CapabilityFinding;

  if (!hasUsableRtspConfiguration(options.configuration)) {
    frameFinding = {
      capability: FRAME_CAPABILITY,
      status: "Unverified",
      attempted: false,
      behaviorChecked: "Capture one JPEG frame over RTSP, close the connection, then capture one frame through a fresh RTSP connection.",
      observedResult: "Not attempted because a private RTSP URL for the owned camera is absent or invalid.",
      evidenceTime: startedAt.toISOString(),
      knownLimitations: [
        "No claim about exact-device stream availability, source timing, credentials, or reconnect behavior can be made without private camera configuration.",
      ],
    };
  } else {
    const captures: FrameEvidence[] = [];
    const failures: string[] = [];
    for (const phase of ["initial", "reconnect"] as const) {
      if (phase === "reconnect") await dependencies.sleep(options.reconnectDelayMs);
      try {
        const captured = await dependencies.frameCaptureRunner.capture({
          rtspUrl: options.configuration.url,
          timeoutMs: options.timeoutMs,
          maximumFrameBytes: options.maximumFrameBytes,
          ...(signal ? { signal } : {}),
        });
        captures.push(toFrameEvidence(captured));
      } catch (error: unknown) {
        failures.push(`${phase}: ${classifyCaptureFailure(error)}`);
      }
    }

    if (captures.length === 2 && failures.length === 0) {
      frameFinding = {
        capability: FRAME_CAPABILITY,
        status: "Available",
        attempted: true,
        behaviorChecked: "Capture one JPEG frame over RTSP, close the connection, then capture one frame through a fresh RTSP connection.",
        observedResult: "Both bounded frame captures produced complete JPEG data through separate RTSP connections; the second capture demonstrated immediate reconnect viability.",
        evidenceTime: startedAt.toISOString(),
        knownLimitations: [
          "The RTSP frames did not provide a trustworthy wall-clock source timestamp, so source time remains Unavailable rather than being inferred from receive time.",
          "Two captures establish only narrow immediate reconnect viability, not continuous stream reliability, event support, or PTZ support.",
          "Only frame metadata and a content digest are retained; image bytes and private RTSP configuration are discarded.",
        ],
        safeEvidence: {
          sourceTimeStatus: "Unavailable",
          captureCount: 2,
          separateConnections: true,
          initialFrame: captures[0],
          reconnectFrame: captures[1],
        },
      };
    } else {
      frameFinding = {
        capability: FRAME_CAPABILITY,
        status: "Unavailable",
        attempted: true,
        behaviorChecked: "Capture one JPEG frame over RTSP, close the connection, then capture one frame through a fresh RTSP connection.",
        observedResult: `The configured frame path did not complete both declared captures (${failures.join("; ") || "insufficient valid captures"}).`,
        evidenceTime: startedAt.toISOString(),
        knownLimitations: [
          "The failure may reflect credentials, local-network reachability, camera-account setup, exact-device stream settings, decoder support, or reconnect behavior.",
          "No automatic retry was made beyond the two declared initial/reconnect checks.",
          "Any successful partial capture does not promote the capability to Available.",
        ],
        ...(captures.length > 0
          ? {
              safeEvidence: {
                sourceTimeStatus: "Unavailable",
                successfulCaptureCount: captures.length,
                failedCaptureCount: failures.length,
              },
            }
          : {}),
      };
    }
  }

  return createTapoManifest(options.installedDeviceId, dependencies.now(), [
    frameFinding,
    untestedFinding(EVENT_CAPABILITY, startedAt),
    untestedFinding(PTZ_CAPABILITY, startedAt),
  ]);
}

export function createTapoManifest(
  installedDeviceId: string,
  generatedAt: Date,
  findings: readonly CapabilityFinding[],
): TapoCapabilityManifest {
  if (!/^[a-zA-Z0-9_-]{1,64}$/.test(installedDeviceId)) {
    throw new Error("Installed device ID must be a non-sensitive alias containing only letters, numbers, underscore, or hyphen");
  }
  const expected = new Set<TapoCapability>([FRAME_CAPABILITY, EVENT_CAPABILITY, PTZ_CAPABILITY]);
  if (findings.length !== expected.size || findings.some((finding) => !expected.delete(finding.capability))) {
    throw new Error("Manifest must contain exactly one frame, event, and PTZ finding");
  }
  return {
    schemaVersion: 1,
    probe: "tapo-c520ws-frame-observation",
    installedDevice: {
      id: installedDeviceId,
      expectedManufacturer: "TP-Link",
      expectedModel: "Tapo C520WS",
    },
    generatedAt: generatedAt.toISOString(),
    findings,
  };
}

export function assertTapoManifestIsSanitized(
  manifest: TapoCapabilityManifest,
  forbiddenValues: readonly string[] = [],
): void {
  const serialized = JSON.stringify(manifest);
  const forbiddenFieldNames = /(?:rtspUrl|url|username|password|hostname|address|location|path)/i;
  const inspect = (value: unknown): void => {
    if (Array.isArray(value)) {
      value.forEach(inspect);
      return;
    }
    if (value && typeof value === "object") {
      for (const [key, nested] of Object.entries(value)) {
        if (forbiddenFieldNames.test(key)) throw new Error(`Private field is not allowed in manifest: ${key}`);
        inspect(nested);
      }
    }
  };
  inspect(manifest);
  for (const forbidden of forbiddenValues.filter((value) => value.length > 0)) {
    if (serialized.includes(forbidden)) throw new Error("Manifest contains private configuration");
  }
}
