export type SelectedObservationCapability = Readonly<{
  installedDeviceId: string;
  capability: string;
  probe: string;
}>;

export type FakeObservationFallback = Readonly<{
  enabled: boolean;
  label: "DETERMINISTIC FAKE INPUT";
  countsAsGenuinePhysicalObservation: false;
}>;

export type IncompleteObservationCaseHistory = Readonly<{
  status: "incomplete";
  failedStep: "genuine_physical_observation";
  reason: string;
  availableEvidence: readonly Readonly<{
    probe: string;
    installedDeviceId: string;
    capability: string;
    status: "Available" | "Unavailable" | "Unverified" | "Missing";
    attempted: boolean;
    hasIndependentEvidence: boolean;
  }>[];
  deterministicInput: FakeObservationFallback & Readonly<{ enabled: true }>;
  generatedEvidenceUsed: false;
}>;

export type ObservationUnavailable = Readonly<{
  status: "unavailable";
  reason: string;
  selectedCapability: SelectedObservationCapability | null;
  fallbackDisclosure: string | null;
  incompleteCaseHistory: IncompleteObservationCaseHistory | null;
  fakeFallback: FakeObservationFallback;
}>;

export interface SelectedObservationAdapter {
  readonly adapterKind: "selected-observation-unavailable";
  readonly availability: ObservationUnavailable;
  observe(signal?: AbortSignal): Promise<ObservationUnavailable>;
}

type CapabilityCandidate = Readonly<{
  kind: "observation" | "bounded_action";
  probe: string;
  installedDeviceId: string;
  capability: string;
  status: "Available" | "Unavailable" | "Unverified" | "Missing";
  eligible: boolean;
}>;

type SelectionManifest = Readonly<{
  schemaVersion: 1;
  status: "Ready" | "Incomplete";
  observation: SelectedObservationCapability | null;
  candidates: readonly CapabilityCandidate[];
  fakeObservation: FakeObservationFallback;
  observationFallbackDisclosure: string | null;
  incompleteObservationCaseHistory: IncompleteObservationCaseHistory | null;
}>;

const NO_VALIDATED_OBSERVATION_REASON =
  "No Available observation capability is selected. Real observation capture is unavailable; Unverified and Unavailable hardware remains unpromoted.";

const NO_PROMOTED_IMPLEMENTATION_REASON =
  "The selected Available observation capability has no promoted gateway implementation. Real observation capture is unavailable.";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readNonBlankString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim().length === 0) {
    throw new Error(`Capability selection ${key} is invalid`);
  }
  return value;
}

function parseSelectedCapability(value: unknown): SelectedObservationCapability | null {
  if (value === null) return null;
  if (!isRecord(value)) throw new Error("Capability selection observation is invalid");
  return Object.freeze({
    installedDeviceId: readNonBlankString(value, "installedDeviceId"),
    capability: readNonBlankString(value, "capability"),
    probe: readNonBlankString(value, "probe"),
  });
}

function parseCandidate(value: unknown): CapabilityCandidate {
  if (!isRecord(value)) throw new Error("Capability selection candidate is invalid");
  const kind = value.kind;
  const status = value.status;
  if (kind !== "observation" && kind !== "bounded_action") {
    throw new Error("Capability selection candidate kind is invalid");
  }
  if (status !== "Available" && status !== "Unavailable" && status !== "Unverified" && status !== "Missing") {
    throw new Error("Capability selection candidate status is invalid");
  }
  if (typeof value.eligible !== "boolean") {
    throw new Error("Capability selection candidate eligibility is invalid");
  }
  return Object.freeze({
    kind,
    probe: readNonBlankString(value, "probe"),
    installedDeviceId: readNonBlankString(value, "installedDeviceId"),
    capability: readNonBlankString(value, "capability"),
    status,
    eligible: value.eligible,
  });
}

function parseFakeFallback(value: unknown): FakeObservationFallback {
  if (!isRecord(value)
    || typeof value.enabled !== "boolean"
    || value.label !== "DETERMINISTIC FAKE INPUT"
    || value.countsAsGenuinePhysicalObservation !== false) {
    throw new Error("Capability selection fake observation fallback is invalid");
  }
  return Object.freeze({
    enabled: value.enabled,
    label: "DETERMINISTIC FAKE INPUT",
    countsAsGenuinePhysicalObservation: false,
  });
}

function parseIncompleteCaseHistory(value: unknown): IncompleteObservationCaseHistory | null {
  if (value === null) return null;
  if (!isRecord(value)
    || value.status !== "incomplete"
    || value.failedStep !== "genuine_physical_observation"
    || value.generatedEvidenceUsed !== false
    || typeof value.reason !== "string"
    || value.reason.trim().length === 0
    || !Array.isArray(value.availableEvidence)) {
    throw new Error("Capability selection incomplete Observation Case History is invalid");
  }
  const deterministicInput = parseFakeFallback(value.deterministicInput);
  if (!deterministicInput.enabled) {
    throw new Error("An incomplete Observation Case History must retain deterministic input labeling");
  }
  const availableEvidence = value.availableEvidence.map((item) => {
    if (!isRecord(item)
      || !["Available", "Unavailable", "Unverified", "Missing"].includes(String(item.status))
      || typeof item.attempted !== "boolean"
      || typeof item.hasIndependentEvidence !== "boolean") {
      throw new Error("Capability selection incomplete Observation evidence is invalid");
    }
    return Object.freeze({
      probe: readNonBlankString(item, "probe"),
      installedDeviceId: readNonBlankString(item, "installedDeviceId"),
      capability: readNonBlankString(item, "capability"),
      status: item.status as "Available" | "Unavailable" | "Unverified" | "Missing",
      attempted: item.attempted,
      hasIndependentEvidence: item.hasIndependentEvidence,
    });
  });
  return Object.freeze({
    status: "incomplete",
    failedStep: "genuine_physical_observation",
    reason: value.reason,
    availableEvidence: Object.freeze(availableEvidence),
    deterministicInput: Object.freeze({ ...deterministicInput, enabled: true }),
    generatedEvidenceUsed: false,
  });
}

function parseSelectionManifest(value: unknown): SelectionManifest {
  if (!isRecord(value) || value.schemaVersion !== 1) {
    throw new Error("Capability selection manifest schema is invalid");
  }
  if (value.status !== "Ready" && value.status !== "Incomplete") {
    throw new Error("Capability selection manifest status is invalid");
  }
  if (!Array.isArray(value.candidates)) {
    throw new Error("Capability selection candidates are invalid");
  }

  const observation = parseSelectedCapability(value.observation);
  const candidates = value.candidates.map(parseCandidate);
  const fakeObservation = parseFakeFallback(value.fakeObservation);
  const fallbackDisclosure = value.observationFallbackDisclosure;
  if (fallbackDisclosure !== null
    && (typeof fallbackDisclosure !== "string" || fallbackDisclosure.trim().length === 0)) {
    throw new Error("Capability selection Observation fallback disclosure is invalid");
  }
  const incompleteObservationCaseHistory = parseIncompleteCaseHistory(
    value.incompleteObservationCaseHistory,
  );

  if (value.status === "Ready" && observation === null) {
    throw new Error("A Ready capability selection must identify a real observation");
  }
  if (observation === null && !fakeObservation.enabled) {
    throw new Error("A capability selection without a real observation must keep the fake fallback enabled");
  }
  if (observation === null && incompleteObservationCaseHistory === null) {
    throw new Error("A capability selection without a real observation must persist an incomplete Case History");
  }
  if (observation !== null && fakeObservation.enabled) {
    throw new Error("A validated real observation selection must disable deterministic fallback input");
  }
  if (observation !== null && incompleteObservationCaseHistory !== null) {
    throw new Error("A selected real observation cannot retain a failed Observation Case History");
  }
  if (observation !== null) {
    const selectedCandidate = candidates.find((candidate) =>
      candidate.kind === "observation"
      && candidate.probe === observation.probe
      && candidate.installedDeviceId === observation.installedDeviceId
      && candidate.capability === observation.capability,
    );
    if (!selectedCandidate || selectedCandidate.status !== "Available" || !selectedCandidate.eligible) {
      throw new Error("A selected observation must match an eligible Available capability candidate");
    }
  }

  return Object.freeze({
    schemaVersion: 1,
    status: value.status,
    observation,
    candidates: Object.freeze(candidates),
    fakeObservation,
    observationFallbackDisclosure: fallbackDisclosure,
    incompleteObservationCaseHistory,
  });
}

function freezeUnavailable(result: ObservationUnavailable): ObservationUnavailable {
  return Object.freeze({
    ...result,
    fakeFallback: Object.freeze({ ...result.fakeFallback }),
    incompleteCaseHistory: result.incompleteCaseHistory === null
      ? null
      : Object.freeze({
          ...result.incompleteCaseHistory,
          availableEvidence: Object.freeze(result.incompleteCaseHistory.availableEvidence.map((item) => Object.freeze({ ...item }))),
          deterministicInput: Object.freeze({ ...result.incompleteCaseHistory.deterministicInput }),
        }),
    selectedCapability: result.selectedCapability === null
      ? null
      : Object.freeze({ ...result.selectedCapability }),
  });
}

/**
 * Resolves only the gate-selected real observation path.
 *
 * The current gate selects no real path, so this adapter intentionally performs no
 * device I/O and reports a deterministic, sanitized unavailable result. The fake
 * fallback is metadata for the separate local fixture flow and never counts as a
 * genuine physical observation.
 */
export function createSelectedObservationAdapter(selectionValue: unknown): SelectedObservationAdapter {
  const selection = parseSelectionManifest(selectionValue);
  const availability = freezeUnavailable({
    status: "unavailable",
    reason: selection.observation === null
      ? NO_VALIDATED_OBSERVATION_REASON
      : NO_PROMOTED_IMPLEMENTATION_REASON,
    selectedCapability: selection.observation,
    fallbackDisclosure: selection.observationFallbackDisclosure,
    incompleteCaseHistory: selection.incompleteObservationCaseHistory,
    fakeFallback: selection.fakeObservation,
  });

  return Object.freeze({
    adapterKind: "selected-observation-unavailable" as const,
    availability,
    async observe(): Promise<ObservationUnavailable> {
      return availability;
    },
  });
}
