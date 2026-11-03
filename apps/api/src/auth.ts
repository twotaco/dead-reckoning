import {
  createRemoteJWKSet,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
  type JWTVerifyOptions,
  type ProtectedHeaderParameters,
} from "jose";

import type { VerifiedPrincipalContext } from "@dead-reckoning/postgres";

export type OrganizationRole = "administrator" | "operator" | "observer";
export type InteractiveOperation =
  | "tenant_read"
  | "tenant_admin"
  | "observation_ingest"
  | "investigation_advance"
  | "action_approval";
export type GatewayOperation =
  | "observation_ingest"
  | "investigation_trigger"
  | "pending_work"
  | "action_claim"
  | "action_result";

export type VerifiedTokenIdentity = Readonly<{
  subject: string;
  keyId: string;
}>;

export type TokenVerifierConfig = Readonly<{
  issuer: string;
  audience: string;
  algorithms: readonly string[];
  clockToleranceSeconds?: number;
  maximumLifetimeSeconds?: number;
  requireIssuedAt?: boolean;
}>;

type VerificationKey = JWTVerifyGetKey | CryptoKey | Uint8Array;

type PrincipalQueryResult<Row> = Readonly<{ rows: Row[] }>;

export interface PrincipalQueryExecutor {
  query<Row extends object>(
    sql: string,
    values: readonly unknown[],
  ): Promise<PrincipalQueryResult<Row>>;
}

export type InteractivePrincipalRecord = Readonly<{
  principalId: string;
  organizationId: string;
  environmentIds: readonly string[];
  role: OrganizationRole;
}>;

export type ServicePrincipalRecord = Readonly<{
  principalId: string;
  organizationId: string;
  environmentIds: readonly string[];
  keyId?: string;
}>;

export interface PrincipalDirectory {
  resolveInteractivePrincipal(input: Readonly<{
    verifiedSubject: string;
    organizationId: string;
    environmentIds: readonly string[];
  }>): Promise<InteractivePrincipalRecord | undefined>;

  resolveEnvironmentGateway(
    verifiedSubject: string,
  ): Promise<ServicePrincipalRecord | undefined>;

  resolveBackgroundAgent(input: Readonly<{
    organizationId: string;
    environmentId: string;
  }>): Promise<ServicePrincipalRecord | undefined>;
}

export type AuthenticatedInteractivePrincipal = Readonly<{
  context: VerifiedPrincipalContext;
  role: OrganizationRole;
}>;

export type AuthenticatedGatewayPrincipal = Readonly<{
  context: VerifiedPrincipalContext;
  keyId: string;
}>;

export type InvestigationPrincipalResolution = Readonly<{
  initiatingGateway: AuthenticatedGatewayPrincipal;
  effectiveBackgroundAgent: VerifiedPrincipalContext;
}>;

export type AuthenticationFailureCode =
  | "invalid_configuration"
  | "invalid_token"
  | "principal_not_authorized"
  | "principal_resolution_failed";

export class AuthenticationError extends Error {
  readonly code: AuthenticationFailureCode;

  constructor(code: AuthenticationFailureCode) {
    super("Authentication or principal authorization failed");
    this.name = "AuthenticationError";
    this.code = code;
  }
}

function fail(code: AuthenticationFailureCode): never {
  throw new AuthenticationError(code);
}

function assertVerifierConfig(config: TokenVerifierConfig): void {
  if (
    config.issuer.trim().length === 0
    || config.audience.trim().length === 0
    || config.algorithms.length === 0
    || config.algorithms.some(
      (algorithm) => algorithm.trim().length === 0 || algorithm.toLowerCase() === "none",
    )
    || (
      config.maximumLifetimeSeconds !== undefined
      && (!Number.isSafeInteger(config.maximumLifetimeSeconds) || config.maximumLifetimeSeconds <= 0)
    )
    || (
      config.clockToleranceSeconds !== undefined
      && (!Number.isSafeInteger(config.clockToleranceSeconds) || config.clockToleranceSeconds < 0)
    )
  ) {
    fail("invalid_configuration");
  }
}

function isHttpsUrl(value: string): boolean {
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}

function tokenSubject(payload: JWTPayload): string {
  if (typeof payload.sub !== "string" || payload.sub.trim().length === 0) {
    fail("invalid_token");
  }
  return payload.sub;
}

function tokenKeyId(header: ProtectedHeaderParameters): string {
  if (typeof header.kid !== "string" || header.kid.trim().length === 0) {
    fail("invalid_token");
  }
  return header.kid;
}

export class SignedTokenVerifier {
  readonly config: TokenVerifierConfig;
  readonly #verificationKey: VerificationKey;
  readonly #now: () => Date;

  constructor(
    config: TokenVerifierConfig,
    verificationKey: VerificationKey,
    now: () => Date = () => new Date(),
  ) {
    assertVerifierConfig(config);
    this.config = Object.freeze({ ...config, algorithms: [...config.algorithms] });
    this.#verificationKey = verificationKey;
    this.#now = now;
  }

  static fromRemoteJwks(
    config: TokenVerifierConfig,
    jwksUrl: string,
  ): SignedTokenVerifier {
    if (!isHttpsUrl(jwksUrl)) {
      fail("invalid_configuration");
    }
    return new SignedTokenVerifier(
      config,
      createRemoteJWKSet(new URL(jwksUrl)),
    );
  }

  async verify(token: string): Promise<VerifiedTokenIdentity> {
    if (typeof token !== "string" || token.length === 0 || token.length > 16_384) {
      fail("invalid_token");
    }

    const requiredClaims = this.config.requireIssuedAt || this.config.maximumLifetimeSeconds
      ? ["sub", "exp", "iat"]
      : ["sub", "exp"];
    const options: JWTVerifyOptions = {
      issuer: this.config.issuer,
      audience: this.config.audience,
      algorithms: [...this.config.algorithms],
      clockTolerance: this.config.clockToleranceSeconds ?? 0,
      currentDate: this.#now(),
      requiredClaims,
    };

    try {
      const { payload, protectedHeader } = await jwtVerify(
        token,
        this.#verificationKey,
        options,
      );

      const subject = tokenSubject(payload);
      const keyId = tokenKeyId(protectedHeader);
      this.#assertLifetime(payload);
      return Object.freeze({ subject, keyId });
    } catch (error) {
      if (error instanceof AuthenticationError) {
        throw error;
      }
      fail("invalid_token");
    }
  }

  #assertLifetime(payload: JWTPayload): void {
    if (this.config.maximumLifetimeSeconds === undefined) {
      return;
    }
    if (typeof payload.iat !== "number" || typeof payload.exp !== "number") {
      fail("invalid_token");
    }

    const nowSeconds = Math.floor(this.#now().getTime() / 1000);
    const tolerance = this.config.clockToleranceSeconds ?? 0;
    if (
      payload.exp <= payload.iat
      || payload.exp - payload.iat > this.config.maximumLifetimeSeconds
      || payload.iat > nowSeconds + tolerance
    ) {
      fail("invalid_token");
    }
  }
}

function assertUuid(value: string): void {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/iu.test(value)) {
    fail("principal_not_authorized");
  }
}

function normalizedEnvironmentIds(environmentIds: readonly string[]): readonly string[] {
  if (environmentIds.length === 0) {
    fail("principal_not_authorized");
  }
  const uniqueIds = [...new Set(environmentIds)];
  if (uniqueIds.length !== environmentIds.length) {
    fail("principal_not_authorized");
  }
  uniqueIds.forEach(assertUuid);
  return Object.freeze(uniqueIds);
}

function sameIds(left: readonly string[], right: readonly string[]): boolean {
  return left.length === right.length
    && new Set(left).size === left.length
    && left.every((value) => right.includes(value));
}

function assertInteractiveOperation(operation: InteractiveOperation): void {
  if (![
    "tenant_read",
    "tenant_admin",
    "observation_ingest",
    "investigation_advance",
    "action_approval",
  ].includes(operation)) {
    fail("principal_not_authorized");
  }
}

function assertOrganizationRole(role: OrganizationRole): void {
  if (!["administrator", "operator", "observer"].includes(role)) {
    fail("principal_resolution_failed");
  }
}

function assertRoleAllowsOperation(
  role: OrganizationRole,
  operation: InteractiveOperation,
): void {
  const allowed = role === "administrator"
    || (role === "operator" && operation !== "tenant_admin")
    || (role === "observer" && operation === "tenant_read");
  if (!allowed) {
    fail("principal_not_authorized");
  }
}

function assertGatewayOperation(operation: GatewayOperation): void {
  if (![
    "observation_ingest",
    "investigation_trigger",
    "pending_work",
    "action_claim",
    "action_result",
  ].includes(operation)) {
    fail("principal_not_authorized");
  }
}

async function resolveRecord<T>(lookup: () => Promise<T | undefined>): Promise<T> {
  try {
    const record = await lookup();
    if (record === undefined) {
      fail("principal_not_authorized");
    }
    return record;
  } catch (error) {
    if (error instanceof AuthenticationError) {
      throw error;
    }
    fail("principal_resolution_failed");
  }
}

export class PrincipalAuthenticationService {
  readonly #supabaseVerifier: SignedTokenVerifier;
  readonly #gatewayVerifier: SignedTokenVerifier;
  readonly #directory: PrincipalDirectory;

  constructor(input: Readonly<{
    supabaseVerifier: SignedTokenVerifier;
    gatewayVerifier: SignedTokenVerifier;
    directory: PrincipalDirectory;
  }>) {
    if (
      input.supabaseVerifier.config.issuer === input.gatewayVerifier.config.issuer
      && input.supabaseVerifier.config.audience === input.gatewayVerifier.config.audience
    ) {
      fail("invalid_configuration");
    }
    if (
      input.gatewayVerifier.config.requireIssuedAt !== true
      || input.gatewayVerifier.config.maximumLifetimeSeconds === undefined
    ) {
      fail("invalid_configuration");
    }
    this.#supabaseVerifier = input.supabaseVerifier;
    this.#gatewayVerifier = input.gatewayVerifier;
    this.#directory = input.directory;
  }

  async authenticateInteractive(input: Readonly<{
    accessToken: string;
    organizationId: string;
    environmentIds: readonly string[];
    operation: InteractiveOperation;
  }>): Promise<AuthenticatedInteractivePrincipal> {
    assertInteractiveOperation(input.operation);
    const identity = await this.#supabaseVerifier.verify(input.accessToken);
    assertUuid(input.organizationId);
    const requestedEnvironmentIds = normalizedEnvironmentIds(input.environmentIds);
    const record = await resolveRecord(() => this.#directory.resolveInteractivePrincipal({
      verifiedSubject: identity.subject,
      organizationId: input.organizationId,
      environmentIds: requestedEnvironmentIds,
    }));

    assertUuid(record.principalId);
    assertUuid(record.organizationId);
    assertOrganizationRole(record.role);
    if (
      record.organizationId !== input.organizationId
      || !sameIds(record.environmentIds, requestedEnvironmentIds)
    ) {
      fail("principal_not_authorized");
    }
    record.environmentIds.forEach(assertUuid);
    assertRoleAllowsOperation(record.role, input.operation);

    return Object.freeze({
      context: Object.freeze({
        principalId: record.principalId,
        principalType: "interactive_user",
        organizationId: record.organizationId,
        environmentIds: Object.freeze([...record.environmentIds]),
        operation: input.operation,
        organizationRole: record.role,
      }),
      role: record.role,
    });
  }

  async authenticatePhysicalActionApprover(input: Readonly<{
    accessToken: string;
    organizationId: string;
    environmentId: string;
  }>): Promise<AuthenticatedInteractivePrincipal> {
    const authenticated = await this.authenticateInteractive({
      accessToken: input.accessToken,
      organizationId: input.organizationId,
      environmentIds: [input.environmentId],
      operation: "action_approval",
    });
    if (authenticated.role !== "administrator" && authenticated.role !== "operator") {
      fail("principal_not_authorized");
    }
    return authenticated;
  }

  async authenticateGateway(input: Readonly<{
    token: string;
    operation: GatewayOperation;
  }>): Promise<AuthenticatedGatewayPrincipal> {
    assertGatewayOperation(input.operation);
    const identity = await this.#gatewayVerifier.verify(input.token);
    const record = await resolveRecord(
      () => this.#directory.resolveEnvironmentGateway(identity.subject),
    );
    assertUuid(record.principalId);
    assertUuid(record.organizationId);
    const environmentIds = normalizedEnvironmentIds(record.environmentIds);

    if (
      environmentIds.length !== 1
      || record.keyId === undefined
      || record.keyId.trim().length === 0
      || record.keyId !== identity.keyId
    ) {
      fail("principal_not_authorized");
    }

    return Object.freeze({
      context: Object.freeze({
        principalId: record.principalId,
        principalType: "environment_gateway",
        organizationId: record.organizationId,
        environmentIds,
        operation: input.operation,
      }),
      keyId: identity.keyId,
    });
  }

  async resolveInvestigationPrincipals(
    gatewayToken: string,
  ): Promise<InvestigationPrincipalResolution> {
    const initiatingGateway = await this.authenticateGateway({
      token: gatewayToken,
      operation: "investigation_trigger",
    });
    if (initiatingGateway.context.environmentIds.length !== 1) {
      fail("principal_not_authorized");
    }
    const environmentId = initiatingGateway.context.environmentIds[0];
    if (environmentId === undefined) {
      fail("principal_not_authorized");
    }

    const agent = await resolveRecord(() => this.#directory.resolveBackgroundAgent({
      organizationId: initiatingGateway.context.organizationId,
      environmentId,
    }));
    if (
      agent.organizationId !== initiatingGateway.context.organizationId
      || !sameIds(agent.environmentIds, [environmentId])
    ) {
      fail("principal_not_authorized");
    }
    assertUuid(agent.principalId);

    return Object.freeze({
      initiatingGateway,
      effectiveBackgroundAgent: Object.freeze({
        principalId: agent.principalId,
        principalType: "background_agent",
        organizationId: agent.organizationId,
        environmentIds: Object.freeze([environmentId]),
        operation: "investigation_advance",
      }),
    });
  }
}

type InteractivePrincipalRow = {
  principal_id: string;
  organization_id: string;
  environment_ids: string[];
  organization_role: OrganizationRole;
};

type ServicePrincipalRow = {
  principal_id: string;
  organization_id: string;
  environment_ids: string[];
  key_id: string | null;
};

function exactlyOne<Row>(rows: readonly Row[]): Row | undefined {
  if (rows.length > 1) {
    fail("principal_resolution_failed");
  }
  return rows[0];
}

export class PostgresPrincipalDirectory implements PrincipalDirectory {
  readonly #database: PrincipalQueryExecutor;

  constructor(database: PrincipalQueryExecutor) {
    this.#database = database;
  }

  async resolveInteractivePrincipal(input: Readonly<{
    verifiedSubject: string;
    organizationId: string;
    environmentIds: readonly string[];
  }>): Promise<InteractivePrincipalRecord | undefined> {
    const result = await this.#database.query<InteractivePrincipalRow>(
      `SELECT principal_id, organization_id, environment_ids, organization_role
       FROM app.resolve_interactive_principal($1, $2::uuid, $3::uuid[])`,
      [input.verifiedSubject, input.organizationId, [...input.environmentIds]],
    );
    const row = exactlyOne(result.rows);
    return row === undefined ? undefined : Object.freeze({
      principalId: row.principal_id,
      organizationId: row.organization_id,
      environmentIds: Object.freeze([...row.environment_ids]),
      role: row.organization_role,
    });
  }

  async resolveEnvironmentGateway(
    verifiedSubject: string,
  ): Promise<ServicePrincipalRecord | undefined> {
    const result = await this.#database.query<ServicePrincipalRow>(
      `SELECT principal_id, organization_id, environment_ids, key_id
       FROM app.resolve_environment_gateway($1)`,
      [verifiedSubject],
    );
    const row = exactlyOne(result.rows);
    return row === undefined ? undefined : Object.freeze({
      principalId: row.principal_id,
      organizationId: row.organization_id,
      environmentIds: Object.freeze([...row.environment_ids]),
      ...(row.key_id === null ? {} : { keyId: row.key_id }),
    });
  }

  async resolveBackgroundAgent(input: Readonly<{
    organizationId: string;
    environmentId: string;
  }>): Promise<ServicePrincipalRecord | undefined> {
    const result = await this.#database.query<ServicePrincipalRow>(
      `SELECT principal_id, organization_id, environment_ids, key_id
       FROM app.resolve_background_agent($1::uuid, $2::uuid)`,
      [input.organizationId, input.environmentId],
    );
    const row = exactlyOne(result.rows);
    return row === undefined ? undefined : Object.freeze({
      principalId: row.principal_id,
      organizationId: row.organization_id,
      environmentIds: Object.freeze([...row.environment_ids]),
      ...(row.key_id === null ? {} : { keyId: row.key_id }),
    });
  }
}
