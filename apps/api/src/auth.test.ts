import { beforeAll, describe, expect, it, vi } from "vitest";
import { generateKeyPair, SignJWT } from "jose";

import {
  AuthenticationError,
  PostgresPrincipalDirectory,
  PrincipalAuthenticationService,
  SignedTokenVerifier,
  type PrincipalDirectory,
  type PrincipalQueryExecutor,
  type TokenVerifierConfig,
} from "./auth.js";

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  otherEnvironment: "d55b46e1-71da-421d-8cdd-7fe71fe0225a",
  user: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
  backgroundAgent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
});

const nowSeconds = 1_800_000_000;
const now = () => new Date(nowSeconds * 1_000);
const supabaseConfig: TokenVerifierConfig = Object.freeze({
  issuer: "https://example.supabase.co/auth/v1",
  audience: "authenticated",
  algorithms: ["RS256"],
});
const gatewayConfig: TokenVerifierConfig = Object.freeze({
  issuer: "https://gateway.dead-reckoning.invalid",
  audience: "dead-reckoning-gateway",
  algorithms: ["RS256"],
  requireIssuedAt: true,
  maximumLifetimeSeconds: 300,
  clockToleranceSeconds: 5,
});

type GeneratedKeyPair = Awaited<ReturnType<typeof generateKeyPair>>;
let supabaseKeys: GeneratedKeyPair;
let otherSupabaseKeys: GeneratedKeyPair;
let gatewayKeys: GeneratedKeyPair;

beforeAll(async () => {
  [supabaseKeys, otherSupabaseKeys, gatewayKeys] = await Promise.all([
    generateKeyPair("RS256"),
    generateKeyPair("RS256"),
    generateKeyPair("RS256"),
  ]);
});

type TokenClaims = Readonly<{
  issuer?: string;
  audience?: string;
  subject?: string;
  issuedAt?: number;
  expiresAt?: number;
  keyId?: string;
}>;

async function signToken(
  privateKey: GeneratedKeyPair["privateKey"],
  defaults: Required<TokenClaims>,
  claims: TokenClaims = {},
): Promise<string> {
  const resolved = { ...defaults, ...claims };
  let token = new SignJWT({})
    .setProtectedHeader({ alg: "RS256", kid: resolved.keyId })
    .setIssuer(resolved.issuer)
    .setAudience(resolved.audience)
    .setIssuedAt(resolved.issuedAt)
    .setExpirationTime(resolved.expiresAt);
  if (resolved.subject !== "") {
    token = token.setSubject(resolved.subject);
  }
  return token.sign(privateKey);
}

function signSupabaseToken(
  claims: TokenClaims = {},
  privateKey = supabaseKeys.privateKey,
): Promise<string> {
  return signToken(privateKey, {
    issuer: supabaseConfig.issuer,
    audience: supabaseConfig.audience,
    subject: "verified-user-subject",
    issuedAt: nowSeconds,
    expiresAt: nowSeconds + 300,
    keyId: "supabase-key-1",
  }, claims);
}

function signGatewayToken(claims: TokenClaims = {}): Promise<string> {
  return signToken(gatewayKeys.privateKey, {
    issuer: gatewayConfig.issuer,
    audience: gatewayConfig.audience,
    subject: "gateway-token-subject",
    issuedAt: nowSeconds,
    expiresAt: nowSeconds + 120,
    keyId: "gateway-key-1",
  }, claims);
}

function createDirectory(
  role: "administrator" | "operator" | "observer" = "administrator",
): PrincipalDirectory {
  return {
    async resolveInteractivePrincipal() {
      return {
        principalId: ids.user,
        organizationId: ids.organization,
        environmentIds: [ids.environment],
        role,
      };
    },
    async resolveEnvironmentGateway() {
      return {
        principalId: ids.gateway,
        organizationId: ids.organization,
        environmentIds: [ids.environment],
        keyId: "gateway-key-1",
      };
    },
    async resolveBackgroundAgent() {
      return {
        principalId: ids.backgroundAgent,
        organizationId: ids.organization,
        environmentIds: [ids.environment],
      };
    },
  };
}

function createService(directory: PrincipalDirectory = createDirectory()): PrincipalAuthenticationService {
  return new PrincipalAuthenticationService({
    supabaseVerifier: new SignedTokenVerifier(
      supabaseConfig,
      supabaseKeys.publicKey,
      now,
    ),
    gatewayVerifier: new SignedTokenVerifier(
      gatewayConfig,
      gatewayKeys.publicKey,
      now,
    ),
    directory,
  });
}

async function expectAuthenticationFailure(
  operation: Promise<unknown>,
  code: AuthenticationError["code"],
): Promise<void> {
  await expect(operation).rejects.toMatchObject({
    name: "AuthenticationError",
    code,
    message: "Authentication or principal authorization failed",
  });
}

describe("Supabase interactive authentication", () => {
  it("verifies the token before mapping its subject to an active scoped Membership", async () => {
    const resolveInteractivePrincipal = vi.fn(createDirectory().resolveInteractivePrincipal);
    const service = createService({
      ...createDirectory(),
      resolveInteractivePrincipal,
    });

    const authenticated = await service.authenticateInteractive({
      accessToken: await signSupabaseToken(),
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      operation: "tenant_read",
    });

    expect(resolveInteractivePrincipal).toHaveBeenCalledWith({
      verifiedSubject: "verified-user-subject",
      organizationId: ids.organization,
      environmentIds: [ids.environment],
    });
    expect(authenticated).toEqual({
      context: {
        principalId: ids.user,
        principalType: "interactive_user",
        organizationId: ids.organization,
        environmentIds: [ids.environment],
        operation: "tenant_read",
        organizationRole: "administrator",
      },
      role: "administrator",
    });
  });

  it("fails before principal lookup for an invalid signature, issuer, audience, expiry, or subject", async () => {
    const resolveInteractivePrincipal = vi.fn(createDirectory().resolveInteractivePrincipal);
    const service = createService({
      ...createDirectory(),
      resolveInteractivePrincipal,
    });
    const invalidTokens = await Promise.all([
      signSupabaseToken({}, otherSupabaseKeys.privateKey),
      signSupabaseToken({ issuer: "https://attacker.invalid" }),
      signSupabaseToken({ audience: "wrong-audience" }),
      signSupabaseToken({ expiresAt: nowSeconds - 1 }),
      signSupabaseToken({ subject: "" }),
    ]);

    for (const accessToken of invalidTokens) {
      await expectAuthenticationFailure(service.authenticateInteractive({
        accessToken,
        organizationId: ids.organization,
        environmentIds: [ids.environment],
        operation: "tenant_read",
      }), "invalid_token");
    }
    expect(resolveInteractivePrincipal).not.toHaveBeenCalled();
  });

  it("fails closed for an unknown, inactive, or out-of-scope Membership", async () => {
    const directory = createDirectory();
    const service = createService({
      ...directory,
      async resolveInteractivePrincipal() {
        return undefined;
      },
    });

    await expectAuthenticationFailure(service.authenticateInteractive({
      accessToken: await signSupabaseToken(),
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      operation: "tenant_read",
    }), "principal_not_authorized");
  });

  it("authorizes interactive operations from the persisted role and denies observer writes", async () => {
    const observerService = createService(createDirectory("observer"));
    await expectAuthenticationFailure(observerService.authenticatePhysicalActionApprover({
      accessToken: await signSupabaseToken(),
      organizationId: ids.organization,
      environmentId: ids.environment,
    }), "principal_not_authorized");

    const operatorService = createService(createDirectory("operator"));
    const approver = await operatorService.authenticatePhysicalActionApprover({
      accessToken: await signSupabaseToken(),
      organizationId: ids.organization,
      environmentId: ids.environment,
    });
    expect(approver.role).toBe("operator");
    expect(approver.context.operation).toBe("action_approval");
  });
});

describe("separate gateway and Background Agent authentication", () => {
  it("requires a separately issued short-lived gateway token and persisted key and scope", async () => {
    const service = createService();
    const gateway = await service.authenticateGateway({
      token: await signGatewayToken(),
      operation: "observation_ingest",
    });

    expect(gateway).toEqual({
      context: {
        principalId: ids.gateway,
        principalType: "environment_gateway",
        organizationId: ids.organization,
        environmentIds: [ids.environment],
        operation: "observation_ingest",
      },
      keyId: "gateway-key-1",
    });

    await expectAuthenticationFailure(service.authenticateGateway({
      token: await signGatewayToken({ expiresAt: nowSeconds + 301 }),
      operation: "observation_ingest",
    }), "invalid_token");
    await expectAuthenticationFailure(service.authenticateGateway({
      token: await signSupabaseToken(),
      operation: "observation_ingest",
    }), "invalid_token");
  });

  it("fails closed when the persisted gateway key or single-Environment scope is absent", async () => {
    const base = createDirectory();
    for (const record of [
      {
        principalId: ids.gateway,
        organizationId: ids.organization,
        environmentIds: [ids.environment],
      },
      {
        principalId: ids.gateway,
        organizationId: ids.organization,
        environmentIds: [ids.environment, ids.otherEnvironment],
        keyId: "gateway-key-1",
      },
    ]) {
      const service = createService({
        ...base,
        async resolveEnvironmentGateway() {
          return record;
        },
      });
      await expectAuthenticationFailure(service.authenticateGateway({
        token: await signGatewayToken(),
        operation: "pending_work",
      }), "principal_not_authorized");
    }
  });

  it("selects the effective Background Agent server-side from the gateway's persisted scope", async () => {
    const resolveBackgroundAgent = vi.fn(createDirectory().resolveBackgroundAgent);
    const service = createService({
      ...createDirectory(),
      resolveBackgroundAgent,
    });

    const resolution = await service.resolveInvestigationPrincipals(await signGatewayToken());

    expect(resolveBackgroundAgent).toHaveBeenCalledWith({
      organizationId: ids.organization,
      environmentId: ids.environment,
    });
    expect(resolution.initiatingGateway.context).toMatchObject({
      principalId: ids.gateway,
      principalType: "environment_gateway",
      operation: "investigation_trigger",
    });
    expect(resolution.effectiveBackgroundAgent).toEqual({
      principalId: ids.backgroundAgent,
      principalType: "background_agent",
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      operation: "investigation_advance",
    });
  });

  it("rejects gateway verifier configuration without an issued-at claim and maximum lifetime", () => {
    const weakGatewayVerifier = new SignedTokenVerifier({
      issuer: gatewayConfig.issuer,
      audience: gatewayConfig.audience,
      algorithms: ["RS256"],
    }, gatewayKeys.publicKey, now);

    expect(() => new PrincipalAuthenticationService({
      supabaseVerifier: new SignedTokenVerifier(
        supabaseConfig,
        supabaseKeys.publicKey,
        now,
      ),
      gatewayVerifier: weakGatewayVerifier,
      directory: createDirectory(),
    })).toThrowError(AuthenticationError);
  });
});

describe("PostgresPrincipalDirectory", () => {
  it("maps only the narrow database function results used for each principal kind", async () => {
    const query = vi.fn(async (sql: string) => {
      if (sql.includes("resolve_interactive_principal")) {
        return { rows: [{
          principal_id: ids.user,
          organization_id: ids.organization,
          environment_ids: [ids.environment],
          organization_role: "administrator",
        }] };
      }
      if (sql.includes("resolve_environment_gateway")) {
        return { rows: [{
          principal_id: ids.gateway,
          organization_id: ids.organization,
          environment_ids: [ids.environment],
          key_id: "gateway-key-1",
        }] };
      }
      return { rows: [{
        principal_id: ids.backgroundAgent,
        organization_id: ids.organization,
        environment_ids: [ids.environment],
        key_id: null,
      }] };
    });
    const database: PrincipalQueryExecutor = {
      async query<Row extends object>(sql: string, values: readonly unknown[]) {
        void values;
        return query(sql) as unknown as Promise<{ rows: Row[] }>;
      },
    };
    const directory = new PostgresPrincipalDirectory(database);

    await expect(directory.resolveInteractivePrincipal({
      verifiedSubject: "verified-user-subject",
      organizationId: ids.organization,
      environmentIds: [ids.environment],
    })).resolves.toEqual({
      principalId: ids.user,
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      role: "administrator",
    });
    await expect(directory.resolveEnvironmentGateway("gateway-token-subject")).resolves.toEqual({
      principalId: ids.gateway,
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      keyId: "gateway-key-1",
    });
    await expect(directory.resolveBackgroundAgent({
      organizationId: ids.organization,
      environmentId: ids.environment,
    })).resolves.toEqual({
      principalId: ids.backgroundAgent,
      organizationId: ids.organization,
      environmentIds: [ids.environment],
    });
    expect(query).toHaveBeenCalledTimes(3);
  });
});
