export * from "./character-schemas.js";
export * from "./physical-action.js";
export * from "./action-entry.js";
export * from "./outcome-classifier.js";
export * from "./reading-age.js";

export type StableId = string;

export type CapabilityStatus = "available" | "unavailable" | "unverified";

export type UnattendedOutcomeState =
  | "completed"
  | "incomplete"
  | "waiting_for_approval";
export * from "./agent-connection/index.js";
export * from "./agent-connection/security-history.js";
export * from "./agent-connection/safe-projection.js";
export * from "./agent-connection/setup-projectors.js";
export * from "./agent-connection/manifest.js";
export * from "./agent-connection/review-request.js";
export * from "./bounded-movement.js";
export * from "./movement-return-policy.js";
