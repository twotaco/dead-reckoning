import { createHash } from "node:crypto";
import { canonicalJson } from "@dead-reckoning/domain";

/**
 * Digest of everything an approval is bound to (task 5.4). Any change to the
 * requesting connection, World, operation, targets, current or proposed
 * values, or revision gives a different digest. No Review Request table
 * exists yet; a later story stores this value beside the proposal.
 */
export function computeProposalDigest(proposal: Readonly<{
  connectionId: string;
  environmentId: string;
  originatingOperation: string;
  affectedTargets: readonly unknown[];
  currentValues: unknown;
  proposedValues: unknown;
  revision: number;
}>): string {
  return createHash("sha256")
    .update(canonicalJson({
      connectionId: proposal.connectionId,
      environmentId: proposal.environmentId,
      originatingOperation: proposal.originatingOperation,
      affectedTargets: proposal.affectedTargets,
      currentValues: proposal.currentValues,
      proposedValues: proposal.proposedValues,
      revision: proposal.revision,
    }))
    .digest("hex");
}
