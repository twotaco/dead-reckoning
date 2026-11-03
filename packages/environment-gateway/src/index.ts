export type GatewayBoundary = Readonly<{
  direction: "outbound_only";
  ownsCharacterState: false;
  acceptsPublicControlConnections: false;
}>;

export const GATEWAY_BOUNDARY: GatewayBoundary = Object.freeze({
  direction: "outbound_only",
  ownsCharacterState: false,
  acceptsPublicControlConnections: false,
});

export { createSelectedObservationAdapter } from "./selected-observation.js";
export type {
  FakeObservationFallback,
  IncompleteObservationCaseHistory,
  ObservationUnavailable,
  SelectedObservationAdapter,
  SelectedObservationCapability,
} from "./selected-observation.js";

export {
  DurableOutboundSpool,
  GatewaySpoolError,
} from "./gateway-spool.js";
export type {
  DeliveryResult,
  DurableOutboundSpoolOptions,
  JsonPrimitive,
  JsonValue,
  OutboundEnvelope,
  OutboundEnvelopeKind,
  OutboundGatewayClient,
  SpoolRecord,
} from "./gateway-spool.js";

export {
  CheckpointDriverError,
  OutboundCheckpointDriver,
} from "./checkpoint-driver.js";
export type {
  CheckpointAdvanceResult,
  CheckpointDriverOptions,
  CheckpointGatewayClient,
  DurableCheckpointOutcome,
  InvestigationDriveResult,
  PendingInvestigation,
} from "./checkpoint-driver.js";
