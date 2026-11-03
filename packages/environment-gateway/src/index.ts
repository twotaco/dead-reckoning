export type OutboundEnvelope = Readonly<{
  idempotencyKey: string;
  payload: unknown;
}>;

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
