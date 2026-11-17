import {
  validateActiveSettings,
  type BoundedMovementPolicy,
  type ResolvedMovementSettings,
} from "@dead-reckoning/domain";
import { prepareBoundedMovementProposal, type BoundedMovementProposalResult } from "./physical-action-proposal.js";

/** What the database says about a Mate's own Body and its movement settings. */
export type MovementProposalInputsRecord = Readonly<{
  providerId: string;
  modelSlug: string;
  paused: boolean;
  enabledRequested: boolean;
  enabledApplied: boolean;
  ownerRequestRevision: number | null;
  appliedRevision: number | null;
  activeSettings: Readonly<Record<string, unknown>> | null;
  registryRevision: string | null;
  driverRevision: string | null;
  validationKey: string | null;
  compatibleReturnCapabilityId: string | null;
  readiness: string | null;
  passedValidationKey: string | null;
}>;

export type BoundedMovementProposalStoreRecord = Readonly<{
  environmentId: string;
  mateId: string;
  reason: string;
  channelMessageId: string;
  askedIn: string | null;
  proposalId: string;
  actionBoundsId: string;
  approvedCommandJson: string;
  approvedCommandSha256: string;
  grounds?: readonly Readonly<{ id: string; label: string }>[];
  intendedResult?: string;
}>;

/** The two operations a movement proposal needs, both run in the caller's one transaction. */
export type BoundedMovementProposalPort = Readonly<{
  proposalInputs(environmentId: string, mateId: string): Promise<MovementProposalInputsRecord | null>;
  store(record: BoundedMovementProposalStoreRecord): Promise<string>;
}>;

export type BoundedMovementProposalRequest = Readonly<{
  environmentId: string;
  mateId: string;
  reason: string;
  channelMessageId: string;
  askedIn?: string | null;
  /** What the Mate cited as its reason and hoped to see, kept with the proposal. */
  grounds?: readonly Readonly<{ id: string; label: string }>[];
  intendedResult?: string;
  /** Untrusted model output. */
  sequence: unknown;
  /** Fresh identifiers for this proposal; the approved command binds both. */
  newId: () => string;
}>;

export type BoundedMovementProposalOutcome =
  | Readonly<{ stored: true; actionId: string }>
  | Extract<BoundedMovementProposalResult, { eligibleForApproval: false }>;

/**
 * A Mate proposes movement for its own Body. The Body's real Provider and its
 * readiness are loaded, the proposal is validated, normalized and bound, and
 * only an eligible result is stored, with its exact bytes and digest, as an
 * Action Record. Run it inside one tenant transaction so a disable or a
 * settings change cannot fall between the read and the store.
 */
export async function proposeBoundedMovement(
  port: BoundedMovementProposalPort,
  policyFor: (modelSlug: string) => BoundedMovementPolicy | null,
  request: BoundedMovementProposalRequest,
): Promise<BoundedMovementProposalOutcome> {
  const blocked = (reasons: readonly string[]): BoundedMovementProposalOutcome => ({
    eligibleForApproval: false,
    blockedCode: "capability_not_ready",
    reasons,
  });
  const inputs = await port.proposalInputs(request.environmentId, request.mateId);
  if (inputs === null) {
    return { eligibleForApproval: false, blockedCode: "body_mismatch", reasons: ["A Mate may propose movement only for its own Body."] };
  }
  const policy = policyFor(inputs.modelSlug);
  const settings = inputs.activeSettings as ResolvedMovementSettings | null;
  const settingsValid = policy !== null && settings !== null && validateActiveSettings(policy, settings).length === 0;
  const registryCurrent = inputs.registryRevision !== null && policy !== null && inputs.registryRevision === policy.registryRevision;
  const ready = inputs.enabledRequested && inputs.enabledApplied && inputs.readiness === "available"
    && inputs.ownerRequestRevision !== null && inputs.ownerRequestRevision === inputs.appliedRevision;
  if (policy === null || !settingsValid) return blocked(["No valid registry entry or active settings for this device."]);
  if (!ready) return blocked(["The owner has not enabled bounded movement, or the device has not applied it."]);

  const proposalId = request.newId();
  const actionBoundsId = request.newId();
  const prepared = prepareBoundedMovementProposal({
    proposalId,
    actionBoundsId,
    mateId: request.mateId,
    // A Body is the installed device, so its Provider is the same record.
    targetBodyId: inputs.providerId,
    providerId: inputs.providerId,
    embodiedBodyId: inputs.providerId,
    // A Mate may use its own Body; there is no other request permission to hold (migration 11).
    hasRequestActionPermission: !inputs.paused,
    readiness: {
      policy,
      policyValid: registryCurrent,
      driverRevision: inputs.driverRevision,
      compatibleReturnCapabilityId: inputs.compatibleReturnCapabilityId,
      currentValidationKey: inputs.validationKey,
      passedValidationKey: inputs.passedValidationKey,
      movementValidationPassed: inputs.passedValidationKey !== null,
      activeSettings: settings,
      durableOwnerEnabled: inputs.enabledRequested,
    },
    sequence: request.sequence,
  });
  if (!prepared.eligibleForApproval) return prepared;
  const actionId = await port.store({
    environmentId: request.environmentId,
    mateId: request.mateId,
    reason: request.reason,
    channelMessageId: request.channelMessageId,
    askedIn: request.askedIn ?? null,
    proposalId,
    actionBoundsId,
    approvedCommandJson: prepared.command.approvedCommandJson,
    approvedCommandSha256: prepared.command.approvedCommandSha256,
    ...(request.grounds === undefined ? {} : { grounds: request.grounds }),
    ...(request.intendedResult === undefined ? {} : { intendedResult: request.intendedResult }),
  });
  return { stored: true, actionId };
}
