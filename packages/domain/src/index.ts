export * from "./character-schemas.js";
export * from "./physical-action.js";

export type StableId = string;

export type CapabilityStatus = "available" | "unavailable" | "unverified";

export type UnattendedOutcomeState =
  | "completed"
  | "incomplete"
  | "waiting_for_approval";
export * from "./agent-connection/index.js";
