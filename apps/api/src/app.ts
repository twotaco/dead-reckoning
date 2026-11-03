import Fastify, {
  type FastifyInstance,
  type FastifyRequest,
} from "fastify";

import {
  ObservationIngestError,
  type ObservationIngestResult,
  type VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";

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
    operation: "observation_ingest";
  }>): Promise<Readonly<{ context: VerifiedPrincipalContext }>>;
}

export interface GatewayObservationIngestBoundary {
  ingest(
    authenticatedGateway: VerifiedPrincipalContext,
    input: unknown,
  ): Promise<ObservationIngestResult>;
}

export type CreateApiOptions = Readonly<{
  missionControl?: MissionControlService;
  authentication?: InteractiveAuthenticationBoundary;
  gatewayAuthentication?: GatewayAuthenticationBoundary;
  gatewayObservationIngest?: GatewayObservationIngestBoundary;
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
): Promise<Readonly<{ context: VerifiedPrincipalContext }> | undefined> {
  if (boundary === undefined) return undefined;

  const authorization = request.headers.authorization;
  if (authorization === undefined || !authorization.startsWith("Bearer ")) {
    return undefined;
  }
  const token = authorization.slice("Bearer ".length).trim();
  if (token.length === 0) return undefined;

  try {
    return await boundary.authenticateGateway({
      token,
      operation: "observation_ingest",
    });
  } catch {
    return undefined;
  }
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
