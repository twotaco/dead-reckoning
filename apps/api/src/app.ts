import Fastify, {
  type FastifyInstance,
  type FastifyReply,
  type FastifyRequest,
} from "fastify";

import {
  ObservationIngestError,
  InvestigationCheckpointError,
  type ObservationIngestResult,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

import type {
  BoundedAdvanceResult,
} from "./bounded-investigation.js";

import {
  LOCAL_MISSION_CONTROL_SCOPE,
  LocalMissionControlService,
  MissionControlInputError,
  type MissionControlService,
  type MissionControlView,
  type SubmitObservationInput,
} from "./mission-control.js";

export interface InteractiveAuthenticationBoundary {
  authenticateInteractive(input: Readonly<{
    accessToken: string;
    organizationId: string;
    environmentIds: readonly string[];
    operation: "tenant_read" | "observation_ingest";
  }>): Promise<unknown>;
}

export interface GatewayAuthenticationBoundary {
  authenticateGateway(input: Readonly<{
    token: string;
    operation: "observation_ingest" | "pending_work";
  }>): Promise<Readonly<{ context: VerifiedPrincipalContext }>>;
  resolveInvestigationPrincipals?(token: string): Promise<Readonly<{
    initiatingGateway: Readonly<{ context: VerifiedPrincipalContext }>;
    effectiveBackgroundAgent: VerifiedPrincipalContext;
  }>>;
}

export interface GatewayObservationIngestBoundary {
  ingest(
    authenticatedGateway: VerifiedPrincipalContext,
    input: unknown,
  ): Promise<ObservationIngestResult>;
}

export interface GatewayInvestigationBoundary {
  listPending(
    authenticatedGateway: VerifiedPrincipalContext,
  ): Promise<readonly Readonly<{
    investigationId: string;
    checkpointVersion: number;
  }>[] >;
  advanceOne(
    backgroundAgent: VerifiedPrincipalContext,
    request: Readonly<{
      investigationId: string;
      expectedCheckpointVersion: number;
    }>,
  ): Promise<BoundedAdvanceResult>;
}

export type CreateApiOptions = Readonly<{
  missionControl?: MissionControlService;
  authentication?: InteractiveAuthenticationBoundary;
  gatewayAuthentication?: GatewayAuthenticationBoundary;
  gatewayObservationIngest?: GatewayObservationIngestBoundary;
  gatewayInvestigations?: GatewayInvestigationBoundary;
}>;

export function createApi(options: CreateApiOptions = {}): FastifyInstance {
  const api = Fastify({
    logger: false,
    bodyLimit: 32 * 1024,
  });
  const missionControl = options.missionControl ?? new LocalMissionControlService();

  api.get("/health", async () => ({
    status: "ok",
    service: "dead-reckoning-api",
    execution: "bounded-request",
  }));

  api.get("/api/mission-control", async (request, reply) => {
    const authentication = await authenticateRequest(
      request,
      options.authentication,
      "tenant_read",
    );
    if (authentication === undefined) {
      return reply.code(401).send(authenticationError());
    }

    try {
      return await missionControl.getView(authentication);
    } catch {
      return reply.code(503).send(serviceError());
    }
  });

  api.post<{ Body: SubmitObservationInput }>(
    "/api/observations",
    async (request, reply) => {
      const authentication = await authenticateRequest(
        request,
        options.authentication,
        "observation_ingest",
      );
      if (authentication === undefined) {
        return reply.code(401).send(authenticationError());
      }

      try {
        return await missionControl.submitObservation(request.body, authentication);
      } catch (error) {
        if (error instanceof MissionControlInputError) {
          return reply.code(400).send({ status: "error", message: error.message });
        }
        return reply.code(503).send(serviceError());
      }
    },
  );

  api.put<{ Body: unknown }>(
    "/api/gateway/observations",
    async (request, reply) => {
      const gateway = await authenticateGatewayRequest(
        request,
        options.gatewayAuthentication,
        "observation_ingest",
      );
      if (gateway === undefined) {
        return reply.code(401).send(authenticationError());
      }
      if (options.gatewayObservationIngest === undefined) {
        return reply.code(503).send(serviceError());
      }

      try {
        const result = await options.gatewayObservationIngest.ingest(
          gateway.context,
          request.body,
        );
        if (
          result.disposition === "created"
          && result.observation.providerKind === "installed_device"
          && missionControl.acceptGenuineObservation !== undefined
        ) {
          await missionControl.acceptGenuineObservation(
            result.observation,
            "authenticated",
          );
        }
        return reply
          .code(result.disposition === "created" ? 201 : 200)
          .send(result);
      } catch (error) {
        if (error instanceof ObservationIngestError) {
          const statusCode = error.code === "invalid_envelope"
            ? 400
            : error.code === "provider_not_found"
              ? 404
              : error.code === "principal_not_authorized"
                ? 403
                : 409;
          return reply.code(statusCode).send({
            status: "error",
            code: error.code,
            message: error.message,
          });
        }
        return reply.code(503).send(serviceError());
      }
    },
  );

  api.get<{ Params: { environmentId: string } }>(
    "/api/gateway/environments/:environmentId/pending-work",
    async (request, reply) => {
      const gateway = await authenticateGatewayRequest(
        request,
        options.gatewayAuthentication,
        "pending_work",
      );
      if (gateway === undefined) {
        return reply.code(401).send(authenticationError());
      }
      if (
        gateway.context.environmentIds.length !== 1
        || gateway.context.environmentIds[0] !== request.params.environmentId
      ) {
        return reply.code(403).send(authenticationError());
      }
      if (options.gatewayInvestigations === undefined) {
        return reply.code(503).send(serviceError());
      }

      try {
        return await options.gatewayInvestigations.listPending(gateway.context);
      } catch (error) {
        return sendInvestigationError(reply, error);
      }
    },
  );

  api.post<{
    Params: { investigationId: string };
    Body: { expectedCheckpointVersion?: unknown };
  }>(
    "/api/gateway/investigations/:investigationId/advance",
    async (request, reply) => {
      const token = bearerToken(request);
      if (
        token === undefined
        || options.gatewayAuthentication?.resolveInvestigationPrincipals === undefined
      ) {
        return reply.code(401).send(authenticationError());
      }
      if (options.gatewayInvestigations === undefined) {
        return reply.code(503).send(serviceError());
      }

      let principals: Awaited<ReturnType<NonNullable<
        GatewayAuthenticationBoundary["resolveInvestigationPrincipals"]
      >>>;
      try {
        principals = await options.gatewayAuthentication.resolveInvestigationPrincipals(token);
      } catch {
        return reply.code(401).send(authenticationError());
      }

      const expectedCheckpointVersion = request.body?.expectedCheckpointVersion;
      if (!Number.isSafeInteger(expectedCheckpointVersion) || (expectedCheckpointVersion as number) < 1) {
        return reply.code(400).send({
          status: "error",
          message: "expectedCheckpointVersion must be a positive safe integer",
        });
      }

      try {
        const result = await options.gatewayInvestigations.advanceOne(
          principals.effectiveBackgroundAgent,
          {
            investigationId: request.params.investigationId,
            expectedCheckpointVersion: expectedCheckpointVersion as number,
          },
        );
        return reply.code(200).send(result);
      } catch (error) {
        return sendInvestigationError(reply, error);
      }
    },
  );

  return api;
}

async function authenticateRequest(
  request: FastifyRequest,
  boundary: InteractiveAuthenticationBoundary | undefined,
  operation: "tenant_read" | "observation_ingest",
): Promise<MissionControlView["authentication"] | undefined> {
  if (boundary === undefined) return "local_fixture";

  const authorization = request.headers.authorization;
  if (authorization === undefined || !authorization.startsWith("Bearer ")) {
    return undefined;
  }
  const accessToken = authorization.slice("Bearer ".length).trim();
  if (accessToken.length === 0) return undefined;

  try {
    await boundary.authenticateInteractive({
      accessToken,
      organizationId: LOCAL_MISSION_CONTROL_SCOPE.organizationId,
      environmentIds: [LOCAL_MISSION_CONTROL_SCOPE.environmentId],
      operation,
    });
    return "authenticated";
  } catch {
    return undefined;
  }
}

async function authenticateGatewayRequest(
  request: FastifyRequest,
  boundary: GatewayAuthenticationBoundary | undefined,
  operation: "observation_ingest" | "pending_work",
): Promise<Readonly<{ context: VerifiedPrincipalContext }> | undefined> {
  if (boundary === undefined) return undefined;

  const token = bearerToken(request);
  if (token === undefined) return undefined;

  try {
    return await boundary.authenticateGateway({ token, operation });
  } catch {
    return undefined;
  }
}

function bearerToken(request: FastifyRequest): string | undefined {
  const authorization = request.headers.authorization;
  if (authorization === undefined || !authorization.startsWith("Bearer ")) {
    return undefined;
  }
  const token = authorization.slice("Bearer ".length).trim();
  return token.length === 0 ? undefined : token;
}

function sendInvestigationError(
  reply: FastifyReply,
  error: unknown,
) {
  if (error instanceof InvestigationCheckpointError) {
    const statusCode = error.code === "invalid_input"
      ? 400
      : error.code === "investigation_not_found"
        ? 404
        : error.code === "principal_not_authorized"
          ? 403
          : error.code === "version_conflict"
            ? 409
            : error.code === "invalid_transition"
              ? 409
              : 503;
    return reply.code(statusCode).send({
      status: "error",
      code: error.code,
      message: error.message,
    });
  }
  return reply.code(503).send(serviceError());
}

function authenticationError() {
  return {
    status: "error",
    message: "Authentication or principal authorization failed",
  } as const;
}

function serviceError() {
  return {
    status: "error",
    message: "Mission Control is temporarily unavailable",
  } as const;
}
