import { randomUUID } from "node:crypto";

import {
  assertBoundedReason,
  assertUuid,
  InvestigationCheckpointError,
  type InvestigationCheckpointRecord,
  type InvestigationTransition,
} from "./investigation-state.js";
import type {
  PendingInvestigationRecord,
  StartInvestigationInput,
  StartInvestigationResult,
} from "./repositories.js";
import type {
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "./transaction-runner.js";

export type CreateInvestigationRequest = Readonly<{
  observationId: string;
  question: string;
  participantMateIds: readonly string[];
}>;

export type AdvanceInvestigationRequest = Readonly<{
  investigationId: string;
  expectedVersion: number;
  transition: InvestigationTransition;
}>;

export type InvestigationCheckpointServiceOptions = Readonly<{
  clock?: () => Date;
  createId?: () => string;
}>;

function assertAgentContext(context: VerifiedPrincipalContext): void {
  if (
    context.principalType !== "background_agent"
    || context.operation !== "investigation_advance"
    || context.environmentIds.length === 0
  ) {
    throw new InvestigationCheckpointError(
      "principal_not_authorized",
      "Investigation checkpoints require an authorized Background Agent",
    );
  }
}

function assertPendingWorkGatewayContext(context: VerifiedPrincipalContext): void {
  if (
    context.principalType !== "environment_gateway"
    || context.operation !== "pending_work"
    || context.environmentIds.length !== 1
  ) {
    throw new InvestigationCheckpointError(
      "principal_not_authorized",
      "Pending Investigation work requires an authorized Environment Gateway",
    );
  }
}

function validateCreateRequest(request: CreateInvestigationRequest): void {
  assertUuid(request.observationId, "observationId");
  assertBoundedReason(request.question, "question");
  if (request.question.length > 500) {
    throw new InvestigationCheckpointError(
      "invalid_input",
      "question must contain at most 500 characters",
    );
  }
  if (!Array.isArray(request.participantMateIds) || request.participantMateIds.length === 0) {
    throw new InvestigationCheckpointError(
      "invalid_input",
      "participantMateIds must contain at least one Mate",
    );
  }
  const unique = new Set(request.participantMateIds);
  if (unique.size !== request.participantMateIds.length) {
    throw new InvestigationCheckpointError(
      "invalid_input",
      "participantMateIds must not contain duplicates",
    );
  }
  for (const mateId of request.participantMateIds) assertUuid(mateId, "participantMateIds entry");
}

function validateAdvanceRequest(request: AdvanceInvestigationRequest): void {
  assertUuid(request.investigationId, "investigationId");
  if (!Number.isSafeInteger(request.expectedVersion) || request.expectedVersion < 1) {
    throw new InvestigationCheckpointError(
      "invalid_input",
      "expectedVersion must be a positive safe integer",
    );
  }
}

/**
 * Coordinates only short contextual PostgreSQL transactions. It owns no timer,
 * loop, resident worker, or in-memory progress; every returned state came from a
 * committed Investigation and Processing Checkpoint transaction.
 */
export class InvestigationCheckpointService {
  private readonly clock: () => Date;
  private readonly createId: () => string;

  constructor(
    private readonly transactions: TenantTransactionRunner,
    options: InvestigationCheckpointServiceOptions = {},
  ) {
    this.clock = options.clock ?? (() => new Date());
    this.createId = options.createId ?? randomUUID;
  }

  async createFromObservation(
    backgroundAgent: VerifiedPrincipalContext,
    request: CreateInvestigationRequest,
  ): Promise<StartInvestigationResult> {
    assertAgentContext(backgroundAgent);
    validateCreateRequest(request);

    const investigationId = this.createId();
    const caseHistoryId = this.createId();
    assertUuid(investigationId, "generated investigationId");
    assertUuid(caseHistoryId, "generated caseHistoryId");
    const now = this.clock().toISOString();
    const input: StartInvestigationInput = Object.freeze({
      investigationId,
      caseHistoryId,
      observationId: request.observationId,
      question: request.question.trim(),
      participantMateIds: Object.freeze([...request.participantMateIds]),
      now,
    });

    return this.transactions.run(
      backgroundAgent,
      (repositories) => repositories.investigations.startFromObservation(input),
    );
  }

  async load(
    backgroundAgent: VerifiedPrincipalContext,
    investigationId: string,
  ): Promise<InvestigationCheckpointRecord> {
    assertAgentContext(backgroundAgent);
    assertUuid(investigationId, "investigationId");

    const record = await this.transactions.run(
      backgroundAgent,
      (repositories) => repositories.investigations.findById(investigationId),
    );
    if (record === null) {
      throw new InvestigationCheckpointError(
        "investigation_not_found",
        "Investigation is unavailable in the authorized scope",
      );
    }
    return record;
  }

  async listPendingForGateway(
    gateway: VerifiedPrincipalContext,
  ): Promise<readonly PendingInvestigationRecord[]> {
    assertPendingWorkGatewayContext(gateway);
    return this.transactions.run(
      gateway,
      (repositories) => repositories.investigations.listPending(),
    );
  }

  async advance(
    backgroundAgent: VerifiedPrincipalContext,
    request: AdvanceInvestigationRequest,
  ): Promise<InvestigationCheckpointRecord> {
    assertAgentContext(backgroundAgent);
    validateAdvanceRequest(request);
    const now = this.clock().toISOString();

    return this.transactions.run(
      backgroundAgent,
      (repositories) => repositories.investigations.advance({
        investigationId: request.investigationId,
        expectedVersion: request.expectedVersion,
        transition: request.transition,
        now,
      }),
    );
  }
}
