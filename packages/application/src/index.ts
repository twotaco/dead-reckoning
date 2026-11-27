export * from "./bedrock-character-model.js";
export * from "./character-model.js";
export * from "./observation-character-flow.js";
export * from "./physical-action-proposal.js";
export * from "./bounded-movement-service.js";
export * from "./snapshot-inference.js";

export type BoundedInvocationPolicy = Readonly<{
  modelCallsPerRequest: 0 | 1;
  transitionsPerRequest: 1;
  durableProgressStore: "postgresql";
  requiresBrowserSession: false;
  usesResidentWorker: false;
}>;

export const BOUNDED_INVOCATION_POLICY: BoundedInvocationPolicy = Object.freeze({
  modelCallsPerRequest: 1,
  transitionsPerRequest: 1,
  durableProgressStore: "postgresql",
  requiresBrowserSession: false,
  usesResidentWorker: false,
});
export * from "./world-theme.js";
export * from "./channel.js";
export * from "./freshness.js";
export * from "./memory.js";
export * from "./mate-portrait.js";
export * from "./mate-draft.js";
export * from "./scenario-draft.js";
export * from "./social-credentials.js";
export * from "./speech.js";
export { ShortIds, type ShortIdPrefix } from "./short-ids.js";
export * from "./capability-brief.js";
export * from "./body-change.js";
