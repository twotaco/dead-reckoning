import type { Pool, PoolClient } from "pg";

import {
  bindRepositoryTransactionClient,
  createTenantRepositories,
  type TenantRepositories,
} from "./repositories.js";

export type OrganizationRole = "administrator" | "operator" | "observer";
export type PrincipalType =
  | "interactive_user"
  | "background_agent"
  | "environment_gateway"
  | "agent_client";

/** An Agent Client is scoped to exactly one World. */
export type AgentClientContext = Readonly<{
  principalId: string;
  principalType: "agent_client";
  organizationId: string;
  /** Exactly one element: the agent connection's persisted World (environment). */
  environmentIds: readonly [string];
  operation: string;
  organizationRole?: never;
}>;

export type VerifiedPrincipalContext = Readonly<{
  principalId: string;
  organizationId: string;
  environmentIds: readonly string[];
  operation: string;
}> & (
  | Readonly<{
      principalType: "interactive_user";
      organizationRole: OrganizationRole;
    }>
  | Readonly<{
      principalType: "background_agent";
      organizationRole?: never;
    }>
  | Readonly<{
      principalType: "environment_gateway";
      organizationRole?: never;
      /** The one device a Gateway's request speaks for; the database checks it is assigned to that Gateway. */
      deviceId?: string;
    }>
  | AgentClientContext
);

export interface TenantTransactionRunner {
  run<T>(
    verified: VerifiedPrincipalContext,
    operation: (repositories: TenantRepositories) => Promise<T>,
  ): Promise<T>;
}

type ConnectionPool = Pick<Pool, "connect">;

const principalTypes: ReadonlySet<string> = new Set([
  "interactive_user",
  "background_agent",
  "environment_gateway",
  "agent_client",
]);
const organizationRoles: ReadonlySet<string> = new Set([
  "administrator",
  "operator",
  "observer",
]);
const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu;

function assertUuid(value: unknown, field: string): asserts value is string {
  if (typeof value !== "string" || !uuidPattern.test(value)) {
    throw new TypeError(`${field} must be a UUID`);
  }
}

export function assertVerifiedPrincipalContext(
  context: VerifiedPrincipalContext,
): void {
  if (context === null || typeof context !== "object") {
    throw new TypeError("verified principal context must be an object");
  }

  assertUuid(context.principalId, "principalId");
  assertUuid(context.organizationId, "organizationId");

  if (!principalTypes.has(context.principalType)) {
    throw new TypeError("principalType is invalid");
  }

  if (!Array.isArray(context.environmentIds) || context.environmentIds.length === 0) {
    throw new TypeError("environmentIds must contain an authorized Environment");
  }

  const uniqueEnvironmentIds = new Set(context.environmentIds);
  if (uniqueEnvironmentIds.size !== context.environmentIds.length) {
    throw new TypeError("environmentIds must not contain duplicates");
  }
  for (const environmentId of context.environmentIds) {
    assertUuid(environmentId, "environmentIds entry");
  }

  if (context.principalType === "interactive_user") {
    if (!organizationRoles.has(context.organizationRole)) {
      throw new TypeError("an Interactive User must have a valid Organization role");
    }
  } else if (context.principalType === "agent_client") {
    if ((context as { organizationRole?: unknown }).organizationRole !== undefined) {
      throw new TypeError("an Agent Client must not claim an Organization role");
    }
    if (context.environmentIds.length !== 1) {
      throw new TypeError("an Agent Client must have exactly one authorized Environment");
    }
  } else if ((context as { organizationRole?: unknown }).organizationRole !== undefined) {
    throw new TypeError("service principals must not claim an Organization role");
  }

  if (context.principalType === "environment_gateway" && context.environmentIds.length !== 1) {
    throw new TypeError("an Environment Gateway must have exactly one authorized Environment");
  }

  const deviceId = (context as { deviceId?: unknown }).deviceId;
  if (deviceId !== undefined) {
    if (context.principalType !== "environment_gateway") {
      throw new TypeError("only an Environment Gateway may name a device");
    }
    assertUuid(deviceId, "deviceId");
  }

  if (
    typeof context.operation !== "string"
    || context.operation.trim().length === 0
    || context.operation.length > 100
  ) {
    throw new TypeError("operation must be a non-empty value of at most 100 characters");
  }
}

export function snapshotContext(context: VerifiedPrincipalContext): VerifiedPrincipalContext {
  const environmentIds = Object.freeze([...context.environmentIds]);

  if (context.principalType === "interactive_user") {
    return Object.freeze({
      principalId: context.principalId,
      principalType: "interactive_user",
      organizationId: context.organizationId,
      environmentIds,
      organizationRole: context.organizationRole,
      operation: context.operation,
    });
  }

  if (context.principalType === "agent_client") {
    return Object.freeze({
      principalId: context.principalId,
      principalType: "agent_client" as const,
      organizationId: context.organizationId,
      environmentIds: environmentIds as readonly [string],
      operation: context.operation,
    } satisfies AgentClientContext);
  }

  if (context.principalType === "environment_gateway") {
    return Object.freeze({
      principalId: context.principalId,
      principalType: "environment_gateway" as const,
      organizationId: context.organizationId,
      environmentIds,
      operation: context.operation,
      ...(context.deviceId === undefined ? {} : { deviceId: context.deviceId }),
    });
  }

  return Object.freeze({
    principalId: context.principalId,
    principalType: context.principalType,
    organizationId: context.organizationId,
    environmentIds,
    operation: context.operation,
  });
}

export async function establishContext(
  client: PoolClient,
  context: VerifiedPrincipalContext,
): Promise<void> {
  await client.query("SET LOCAL ROLE dead_reckoning_runtime");
  await client.query(
    `SELECT
       set_config('app.principal_id', $1, true),
       set_config('app.principal_type', $2, true),
       set_config('app.organization_id', $3, true),
       set_config('app.environment_ids', $4, true),
       set_config('app.organization_role', $5, true),
       set_config('app.operation', $6, true)`,
    [
      context.principalId,
      context.principalType,
      context.organizationId,
      JSON.stringify(context.environmentIds),
      context.principalType === "interactive_user" ? context.organizationRole : "",
      context.operation,
    ],
  );
  if (context.principalType === "environment_gateway" && context.deviceId !== undefined) {
    await client.query("SELECT set_config('app.device_id', $1, true)", [context.deviceId]);
  }
  await client.query("SELECT app.validate_runtime_context()");
}

export class PgTenantTransactionRunner implements TenantTransactionRunner {
  constructor(private readonly pool: ConnectionPool) {}

  async run<T>(
    verified: VerifiedPrincipalContext,
    operation: (repositories: TenantRepositories) => Promise<T>,
  ): Promise<T> {
    assertVerifiedPrincipalContext(verified);
    if (typeof operation !== "function") {
      throw new TypeError("operation callback must be a function");
    }
    const context = snapshotContext(verified);

    const client = await this.pool.connect();
    let transactionOpen = false;
    let releaseError: Error | undefined;
    let repositoryBinding: ReturnType<typeof bindRepositoryTransactionClient> | undefined;

    try {
      await client.query("BEGIN");
      transactionOpen = true;
      await establishContext(client, context);

      repositoryBinding = bindRepositoryTransactionClient(client);
      const repositories = createTenantRepositories(repositoryBinding.client, context);
      const result = await operation(repositories);
      repositoryBinding.deactivate();

      await client.query("COMMIT");
      transactionOpen = false;
      return result;
    } catch (error) {
      repositoryBinding?.deactivate();
      const originalError = error instanceof Error ? error : new Error(String(error));

      if (transactionOpen) {
        try {
          await client.query("ROLLBACK");
          transactionOpen = false;
        } catch (rollbackError) {
          const cleanupError = rollbackError instanceof Error
            ? rollbackError
            : new Error(String(rollbackError));
          releaseError = cleanupError;
          throw new AggregateError(
            [originalError, cleanupError],
            "Tenant transaction failed and rollback did not complete",
            { cause: originalError },
          );
        }
      }

      throw originalError;
    } finally {
      repositoryBinding?.deactivate();
      client.release(releaseError);
    }
  }
}
