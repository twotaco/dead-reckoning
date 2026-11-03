export type ProbeStatus = "available" | "unavailable" | "unverified";

export type CapabilityProbeResult = Readonly<{
  probeKind: string;
  behaviorChecked: string;
  status: ProbeStatus;
  observedResult: string;
  evidenceTime: string;
  limitations: readonly string[];
}>;

export interface NarrowHardwareProbe {
  readonly probeKind: string;
  run(signal: AbortSignal): Promise<CapabilityProbeResult>;
}

export {
  assertTapoManifestIsSanitized,
  createTapoManifest,
  runTapoFrameProbe,
} from "./tapo-c520ws/probe.js";
export type {
  CapturedFrame as TapoCapturedFrame,
  CapabilityFinding as TapoCapabilityFinding,
  FrameCaptureRunner,
  PrivateRtspConfiguration,
  TapoCapabilityManifest,
  TapoProbeOptions,
} from "./tapo-c520ws/probe.js";

export {
  assertSmartDeviceManifestIsSanitized,
  runSmartDeviceFallbackProbe,
  smartDeviceDurationLimits,
} from "./smart-device/probe.js";
export type {
  ObservedTransition as SmartDeviceObservedTransition,
  SmartDeviceCapabilityFinding,
  SmartDeviceCapabilityManifest,
  SmartDeviceCommandApproval,
  SmartDeviceCommandClient,
  SmartDevicePrivateConfiguration,
  SmartDeviceProbeDependencies,
  SmartDeviceProbeOptions,
} from "./smart-device/probe.js";
export { HomeAssistantSmartDeviceClient } from "./smart-device/home-assistant-client.js";

export {
  assertManifestIsSanitized,
  parseLocalTcpTarget,
  runHostBaselineProbe,
  sanitizePublicText,
  summarizeStatus,
} from "./host-baseline.js";
export type {
  CapabilityFinding as HostCapabilityFinding,
  CapabilityStatus as HostCapabilityStatus,
  HostBaselineManifest,
  HostBaselineOptions,
  LocalTcpTarget,
} from "./host-baseline.js";

export {
  parseCapabilityManifest,
  selectCapabilityPaths,
} from "./selection-gate.js";
export type {
  CandidateKind,
  CapabilityCandidate,
  CapabilityFindingInput,
  CapabilityManifestInput,
  CapabilitySelection,
  IncompleteObservationCaseHistory,
  ManifestStatus,
  SelectedCapability,
  SelectionStatus,
} from "./selection-gate.js";
