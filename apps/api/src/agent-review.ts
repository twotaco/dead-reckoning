import {
  WorldSetupError,
  type ListedReviewRequest,
  type LockedReviewRequest,
  type TenantTransactionRunner,
  type VerifiedPrincipalContext,
  type WorldSetupRepository,
} from "@dead-reckoning/postgres";
import { evaluateApproval, type ApprovalBinding } from "@dead-reckoning/domain";

import { AgentAccessError, type MembershipResolver } from "./agent-access.js";
import { reviewRequestDigest } from "./mcp/setup-tools.js";
import type { MemberWorld } from "./user-worlds.js";

/**
 * Deciding what an agent proposed (Setup-focused Animates MCP tools, task group
 * 5). Only a signed-in Administrator of the World reaches this code, through
 * the web routes; an Agent Client credential is not a Supabase session and is
 * refused before anything here runs. Approving applies the stored proposal
 * through the same repository the web app's add-device and add-Mate actions
 * use, under the Administrator's own tenant_admin context, in one transaction
 * with the decision and its Security Event.
 */

export type ReviewRequestView = Readonly<{
  id: string;
  connectionId: string;
  environmentId: string;
  agentName: string;
  /** `active`, `revoked` or `expired`, read from the connection at the time of the request. */
  connectionState: "active" | "revoked" | "expired";
  operation: string;
  affectedTargets: readonly unknown[];
  currentValues: unknown;
  proposedValues: unknown;
  revision: number;
  digest: string;
  createdAt: string;
}>;

export type ReviewDecisionBody = Readonly<{ decision?: unknown; revision?: unknown; digest?: unknown }>;

function viewOf(request: ListedReviewRequest): ReviewRequestView {
  return {
    id: request.id,
    connectionId: request.connectionId,
    environmentId: request.environmentId,
    agentName: request.agentName,
    connectionState: request.connectionState,
    operation: request.originatingOperation,
    affectedTargets: request.affectedTargets,
    currentValues: request.currentValues,
    proposedValues: request.proposedValues,
    revision: request.revision,
    digest: request.digest,
    createdAt: request.createdAt.toISOString(),
  };
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

function contextFor(member: MemberWorld, operation: "tenant_read" | "tenant_admin"): VerifiedPrincipalContext {
  return {
    principalId: member.userId,
    principalType: "interactive_user",
    organizationRole: member.role,
    organizationId: member.organizationId,
    environmentIds: [member.environmentId],
    operation,
  };
}

function text(value: unknown): string {
  return typeof value === "string" ? value : "";
}

export class AgentReviewManagement {
  constructor(
    private readonly membership: MembershipResolver,
    private readonly runner: TenantTransactionRunner,
    private readonly now: () => Date = () => new Date(),
  ) {}

  /** The World's proposals awaiting a decision, for its Administrators only. */
  async list(accessToken: string | undefined, environmentId: string): Promise<Readonly<{ requests: readonly ReviewRequestView[] }>> {
    const member = await this.administrator(accessToken, environmentId);
    const requests = await this.runner.run(contextFor(member, "tenant_read"), (repositories) =>
      repositories.reviewRequests.listAwaiting(environmentId));
    return { requests: requests.map(viewOf) };
  }

  /**
   * Approves or declines one request. Approval applies the change; if that
   * fails, nothing is written and the request stays awaiting. Decline works on
   * any request still awaiting, including one from a connection since revoked.
   */
  async decide(
    accessToken: string | undefined,
    environmentId: string,
    reviewRequestId: string,
    body: ReviewDecisionBody,
  ): Promise<Readonly<{ status: "approved" | "declined" }>> {
    const member = await this.administrator(accessToken, environmentId);
    if (body.decision !== "approve" && body.decision !== "decline") {
      throw new AgentAccessError("invalid_input", "Choose approve or decline.");
    }
    const approve = body.decision === "approve";
    if (approve && (!Number.isInteger(body.revision) || typeof body.digest !== "string")) {
      throw new AgentAccessError("invalid_input", "This request changed. Look again.");
    }
    if (!UUID.test(reviewRequestId)) throw new AgentAccessError("not_found", "Proposal not found.");

    return this.runner.run(contextFor(member, "tenant_admin"), async (repositories) => {
      const locked = await repositories.reviewRequests.lockForDecision(environmentId, reviewRequestId);
      if (locked === null) throw new AgentAccessError("not_found", "Proposal not found.");
      if (locked.request.status !== "awaiting_decision") {
        throw new AgentAccessError("conflict", "That proposal was already decided or replaced. Look again.");
      }
      if (approve) {
        this.checkApprovable(locked, body.revision as number, body.digest as string);
        await this.apply(repositories.worldSetup, environmentId, locked);
      }
      const outcome = approve ? "approved" : "declined";
      if (!await repositories.reviewRequests.recordDecision(locked, outcome, this.now())) {
        throw new AgentAccessError("conflict", "That proposal was already decided or replaced. Look again.");
      }
      return { status: outcome };
    });
  }

  private checkApprovable(locked: LockedReviewRequest, revision: number, digest: string): void {
    if (locked.connectionState !== "active") {
      throw new AgentAccessError("conflict", `Can't approve this: connection ${locked.connectionState}.`);
    }
    const request = locked.request;
    const stale = new AgentAccessError("conflict", "This request changed. Look again.");
    // The stored digest must still describe the stored values, and be the one the page showed.
    let recomputed: string;
    try {
      recomputed = reviewRequestDigest(request.originatingOperation, request.affectedTargets, request.currentValues, request.proposedValues);
    } catch {
      throw stale;
    }
    if (recomputed !== request.digest || digest !== request.digest) throw stale;
    const presented: ApprovalBinding = {
      reviewRequestId: request.id,
      connectionId: request.connectionId,
      environmentId: request.environmentId,
      originatingOperation: request.originatingOperation,
      affectedTargets: request.affectedTargets,
      currentValues: request.currentValues,
      proposedValues: request.proposedValues,
      revision,
      digest,
    };
    if (evaluateApproval(presented, { ...request, status: request.status }).effect !== "apply") throw stale;
  }

  private async apply(
    setup: WorldSetupRepository,
    environmentId: string,
    locked: LockedReviewRequest,
  ): Promise<void> {
    const { originatingOperation: operation, proposedValues } = locked.request;
    const values = (typeof proposedValues === "object" && proposedValues !== null ? proposedValues : {}) as Record<string, unknown>;
    const strings = (value: unknown): string[] => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
    try {
      if (operation === "draft_device_setup") {
        await setup.addDevice(environmentId, {
          alias: text(values.alias),
          model: text(values.model),
          parts: strings(values.parts),
          placement: text(values.placement),
          ...(typeof values.gatewayId === "string" ? { gatewayId: values.gatewayId } : {}),
        });
      } else if (operation === "draft_mate_onboarding") {
        await setup.createMate(environmentId, {
          name: text(values.name),
          identitySummary: text(values.identitySummary),
          traits: strings(values.traits),
          providerId: typeof values.providerId === "string" ? values.providerId : null,
          character: { voice: values.voice, background: values.background, sampleLines: values.sampleLines },
        });
      } else {
        throw new AgentAccessError("conflict", "This kind of proposal can't be applied.");
      }
    } catch (error) {
      // The whole transaction rolls back, so the World and the request stay as they were.
      if (error instanceof WorldSetupError) throw new AgentAccessError("conflict", error.message);
      throw error;
    }
  }

  private async administrator(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    const member = await this.membership(accessToken, environmentId);
    if (member.role !== "administrator") {
      throw new AgentAccessError("forbidden", "Only a world's owner can review proposals.");
    }
    return member;
  }
}
