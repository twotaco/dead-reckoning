export type ManifestStatus = "Available" | "Unavailable" | "Unverified";
export type SelectionStatus = "Ready" | "Incomplete";
export type CandidateKind = "observation" | "bounded_action";

export type CapabilityFindingInput = Readonly<{
  capability: string;
  status: ManifestStatus;
  attempted: boolean;
  safeEvidence?: Readonly<Record<string, unknown>>;
}>;

export type CapabilityManifestInput = Readonly<{
  schemaVersion: 1;
  probe: string;
  installedDevice: Readonly<{ id: string }>;
  findings: readonly CapabilityFindingInput[];
}>;

export type CapabilityCandidate = Readonly<{
  kind: CandidateKind;
  probe: string;
  installedDeviceId: string;
  capability: string;
  status: ManifestStatus | "Missing";
  attempted: boolean;
  hasIndependentEvidence: boolean;
  eligible: boolean;
  reason: string;
}>;

export type IncompleteObservationCaseHistory = Readonly<{
  status: "incomplete";
  failedStep: "genuine_physical_observation";
  reason: string;
  availableEvidence: readonly Readonly<{
    probe: string;
    installedDeviceId: string;
    capability: string;
    status: ManifestStatus | "Missing";
    attempted: boolean;
    hasIndependentEvidence: boolean;
  }>[];
  deterministicInput: Readonly<{
    enabled: true;
    label: "DETERMINISTIC FAKE INPUT";
    countsAsGenuinePhysicalObservation: false;
  }>;
  generatedEvidenceUsed: false;
}>;

export type SelectedCapability = Readonly<{
  installedDeviceId: string;
  capability: string;
  probe: string;
}>;

export type CapabilitySelection = Readonly<{
  schemaVersion: 1;
  evaluatedAt: string;
  status: SelectionStatus;
  observation: SelectedCapability | null;
  boundedAction: SelectedCapability | null;
  candidates: readonly CapabilityCandidate[];
  promotedAdapters: readonly [];
  fakeObservation: Readonly<{
    enabled: boolean;
    label: "DETERMINISTIC FAKE INPUT";
    countsAsGenuinePhysicalObservation: false;
  }>;
  realDeviceSlice: Readonly<{
    status: SelectionStatus;
    reason: string;
  }>;
  observationFallbackDisclosure: string | null;
  incompleteObservationCaseHistory: IncompleteObservationCaseHistory | null;
  borrowedCapabilityDisclosure: string | null;
  releaseGate: Readonly<{
    eligible: boolean;
    reason: string;
  }>;
}>;

type CandidateDefinition = Readonly<{
  kind: CandidateKind;
  probe: string;
  capability: string;
  priority: number;
  hasIndependentEvidence(finding: CapabilityFindingInput): boolean;
}>;

const candidateDefinitions: readonly CandidateDefinition[] = [
  {
    kind: "observation",
    probe: "tapo-c520ws-frame-observation",
    capability: "rtsp.frame-observation",
    priority: 10,
    hasIndependentEvidence: (finding) =>
      finding.safeEvidence?.captureCount === 2 && finding.safeEvidence.separateConnections === true,
  },
  {
    kind: "observation",
    probe: "roomba-960-local-viability",
    capability: "local.telemetry.robot-state",
    priority: 20,
    hasIndependentEvidence: (finding) =>
      finding.safeEvidence !== undefined && Object.keys(finding.safeEvidence).length > 0,
  },
  {
    kind: "bounded_action",
    probe: "roomba-960-local-viability",
    capability: "local.action.bounded-start-stop",
    priority: 10,
    hasIndependentEvidence: (finding) => finding.safeEvidence?.independentlyObservedMotion === "yes",
  },
  {
    kind: "bounded_action",
    probe: "owned-smart-light-switch-fallback",
    capability: "local.action.bounded-on-then-off",
    priority: 20,
    hasIndependentEvidence: (finding) => finding.safeEvidence?.independentlyObservedTransition === "yes",
  },
];

function assertManifestStatus(value: unknown): asserts value is ManifestStatus {
  if (value !== "Available" && value !== "Unavailable" && value !== "Unverified") {
    throw new Error("Capability manifest contains an invalid status");
  }
}

export function parseCapabilityManifest(value: unknown): CapabilityManifestInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error("Capability manifest must be an object");
  }
  const manifest = value as Record<string, unknown>;
  if (manifest.schemaVersion !== 1 || typeof manifest.probe !== "string") {
    throw new Error("Capability manifest schema or probe is invalid");
  }
  const installedDevice = manifest.installedDevice;
  if (!installedDevice || typeof installedDevice !== "object" || Array.isArray(installedDevice)) {
    throw new Error("Capability manifest installed device is invalid");
  }
  const installedDeviceId = (installedDevice as Record<string, unknown>).id;
  if (typeof installedDeviceId !== "string" || !/^[a-zA-Z0-9_-]{1,64}$/.test(installedDeviceId)) {
    throw new Error("Capability manifest installed device ID is invalid");
  }
  if (!Array.isArray(manifest.findings)) {
    throw new Error("Capability manifest findings are invalid");
  }
  const findings = manifest.findings.map((value): CapabilityFindingInput => {
    if (!value || typeof value !== "object" || Array.isArray(value)) {
      throw new Error("Capability finding must be an object");
    }
    const finding = value as Record<string, unknown>;
    if (typeof finding.capability !== "string" || typeof finding.attempted !== "boolean") {
      throw new Error("Capability finding identity or attempted flag is invalid");
    }
    assertManifestStatus(finding.status);
    const safeEvidence = finding.safeEvidence;
    if (safeEvidence !== undefined && (!safeEvidence || typeof safeEvidence !== "object" || Array.isArray(safeEvidence))) {
      throw new Error("Capability finding safe evidence is invalid");
    }
    return {
      capability: finding.capability,
      status: finding.status,
      attempted: finding.attempted,
      ...(safeEvidence === undefined ? {} : { safeEvidence: safeEvidence as Readonly<Record<string, unknown>> }),
    };
  });
  return {
    schemaVersion: 1,
    probe: manifest.probe,
    installedDevice: { id: installedDeviceId },
    findings,
  };
}

function evaluateCandidate(
  definition: CandidateDefinition,
  manifests: readonly CapabilityManifestInput[],
): CapabilityCandidate {
  const manifest = manifests.find((candidate) => candidate.probe === definition.probe);
  const finding = manifest?.findings.find((candidate) => candidate.capability === definition.capability);
  if (!manifest || !finding) {
    return {
      kind: definition.kind,
      probe: definition.probe,
      installedDeviceId: manifest?.installedDevice.id ?? "not-configured",
      capability: definition.capability,
      status: "Missing",
      attempted: false,
      hasIndependentEvidence: false,
      eligible: false,
      reason: "The required probe finding is absent.",
    };
  }
  const hasIndependentEvidence = definition.hasIndependentEvidence(finding);
  if (finding.status !== "Available") {
    return {
      kind: definition.kind,
      probe: definition.probe,
      installedDeviceId: manifest.installedDevice.id,
      capability: definition.capability,
      status: finding.status,
      attempted: finding.attempted,
      hasIndependentEvidence,
      eligible: false,
      reason: `The exact-device capability is ${finding.status}; only Available findings may be selected.`,
    };
  }
  if (!finding.attempted || !hasIndependentEvidence) {
    return {
      kind: definition.kind,
      probe: definition.probe,
      installedDeviceId: manifest.installedDevice.id,
      capability: definition.capability,
      status: finding.status,
      attempted: finding.attempted,
      hasIndependentEvidence,
      eligible: false,
      reason: "The finding lacks the required independent evidence for promotion.",
    };
  }
  return {
    kind: definition.kind,
    probe: definition.probe,
    installedDeviceId: manifest.installedDevice.id,
    capability: definition.capability,
    status: finding.status,
    attempted: finding.attempted,
    hasIndependentEvidence,
    eligible: true,
    reason: "The exact-device probe reports Available with the required independent evidence.",
  };
}

function selectedCapability(candidate: CapabilityCandidate | undefined): SelectedCapability | null {
  if (!candidate) return null;
  return {
    installedDeviceId: candidate.installedDeviceId,
    capability: candidate.capability,
    probe: candidate.probe,
  };
}

export function selectCapabilityPaths(
  manifestValues: readonly unknown[],
  evaluatedAt: Date = new Date(),
): CapabilitySelection {
  if (!Number.isFinite(evaluatedAt.getTime())) throw new Error("Selection evaluation time is invalid");
  const manifests = manifestValues.map(parseCapabilityManifest);
  const duplicateProbe = manifests.find(
    (manifest, index) => manifests.findIndex((candidate) => candidate.probe === manifest.probe) !== index,
  );
  if (duplicateProbe) throw new Error(`Duplicate capability manifest for probe ${duplicateProbe.probe}`);

  const evaluated = candidateDefinitions
    .map((definition) => ({ definition, candidate: evaluateCandidate(definition, manifests) }))
    .sort((left, right) => left.definition.priority - right.definition.priority);
  const observationDefinitions = evaluated.filter(({ candidate }) => candidate.kind === "observation");
  const observationCandidate = observationDefinitions.find(({ candidate }) => candidate.eligible)?.candidate;
  const actionCandidate = evaluated.find(
    ({ candidate }) => candidate.kind === "bounded_action" && candidate.eligible,
  )?.candidate;
  const ready = observationCandidate !== undefined && actionCandidate !== undefined;
  const observation = selectedCapability(observationCandidate);
  const boundedAction = selectedCapability(actionCandidate);
  const preferredObservation = observationDefinitions[0]?.candidate;
  const observationFallbackDisclosure = observationCandidate !== undefined
    && preferredObservation !== undefined
    && observationCandidate.probe !== preferredObservation.probe
    ? `Preferred observation ${preferredObservation.installedDeviceId}/${preferredObservation.capability} is ${preferredObservation.status} or insufficiently evidenced. Using validated fallback ${observationCandidate.installedDeviceId}/${observationCandidate.capability}.`
    : null;
  const borrowedCapabilityDisclosure = ready && observation && boundedAction && observation.installedDeviceId !== boundedAction.installedDeviceId
    ? `The bounded action is a disclosed borrowed capability from ${boundedAction.installedDeviceId}; the selected observation provider is ${observation.installedDeviceId}.`
    : null;
  const noObservationReason = "No validated physical observation path is available. Unverified, Unavailable, Missing, or insufficiently evidenced capabilities remain unpromoted.";
  const reason = ready
    ? "A validated physical observation path and independently observed bounded action path are selected. Adapter implementation may proceed only for these exact paths."
    : observation === null
      ? noObservationReason
      : "A validated physical observation path is selected, but no independently observed bounded action path is available. The real-device vertical slice remains incomplete.";
  const fakeObservation = {
    enabled: observation === null,
    label: "DETERMINISTIC FAKE INPUT" as const,
    countsAsGenuinePhysicalObservation: false as const,
  };
  const incompleteObservationCaseHistory: IncompleteObservationCaseHistory | null = observation === null
    ? {
        status: "incomplete",
        failedStep: "genuine_physical_observation",
        reason: noObservationReason,
        availableEvidence: observationDefinitions.map(({ candidate }) => ({
          probe: candidate.probe,
          installedDeviceId: candidate.installedDeviceId,
          capability: candidate.capability,
          status: candidate.status,
          attempted: candidate.attempted,
          hasIndependentEvidence: candidate.hasIndependentEvidence,
        })),
        deterministicInput: {
          enabled: true,
          label: fakeObservation.label,
          countsAsGenuinePhysicalObservation: false,
        },
        generatedEvidenceUsed: false,
      }
    : null;

  return {
    schemaVersion: 1,
    evaluatedAt: evaluatedAt.toISOString(),
    status: ready ? "Ready" : "Incomplete",
    observation,
    boundedAction,
    candidates: evaluated.map(({ candidate }) => candidate),
    promotedAdapters: [],
    fakeObservation,
    realDeviceSlice: { status: ready ? "Ready" : "Incomplete", reason },
    observationFallbackDisclosure,
    incompleteObservationCaseHistory,
    borrowedCapabilityDisclosure,
    releaseGate: {
      eligible: false,
      reason: ready
        ? "Capability selection alone does not satisfy the Release Gate; the complete cited physical vertical slice must still be demonstrated."
        : "The Release Gate cannot pass without a genuine physical observation and an approved bounded physical action.",
    },
  };
}
