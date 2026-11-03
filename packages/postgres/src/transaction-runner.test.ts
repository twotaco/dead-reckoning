import { afterAll, describe, expect, it, vi } from "vitest";
import { Pool, type PoolClient, type QueryResult } from "pg";

import { createTenantRepositories, type TenantRepositories } from "./repositories.js";
import {
  assertVerifiedPrincipalContext,
  PgTenantTransactionRunner,
  type VerifiedPrincipalContext,
} from "./transaction-runner.js";

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  user: "f3986a6d-7f37-4da6-aa4a-b0dc74d696dc",
  gateway: "55e478d4-d028-454c-9507-15770978545d",
});

const interactiveContext: VerifiedPrincipalContext = Object.freeze({
  principalId: ids.user,
  principalType: "interactive_user",
  organizationId: ids.organization,
  environmentIds: Object.freeze([ids.environment]),
  organizationRole: "administrator",
  operation: "read",
});

function result<Row extends Record<string, unknown>>(rows: Row[]): QueryResult<Row> {
  return {
    command: "SELECT",
    rowCount: rows.length,
    oid: 0,
    fields: [],
    rows,
  };
}

class StatefulPoolClient {
  readonly history: string[] = [];
  readonly settings = new Map<string, string>();
  readonly releaseArguments: Array<Error | boolean | undefined> = [];
  inTransaction = false;
  currentRole = "pool_owner";
  failValidation = false;
  failCommit = false;
  failRollback = false;

  readonly query = vi.fn(async (query: unknown, values?: readonly unknown[]) => {
    const sql = typeof query === "string" ? query : String(query);
    const normalized = sql.replace(/\s+/gu, " ").trim();
    this.history.push(normalized);

    if (normalized === "BEGIN") {
      this.inTransaction = true;
      return result([]);
    }
    if (normalized === "SET LOCAL ROLE dead_reckoning_runtime") {
      if (!this.inTransaction) {
        throw new Error("SET LOCAL ROLE used outside a transaction");
      }
      this.currentRole = "dead_reckoning_runtime";
      return result([]);
    }
    if (normalized.includes("set_config('app.principal_id'")) {
      const names = [
        "app.principal_id",
        "app.principal_type",
        "app.organization_id",
        "app.environment_ids",
        "app.organization_role",
        "app.operation",
      ];
      names.forEach((name, index) => {
        this.settings.set(name, String(values?.[index] ?? ""));
      });
      return result([]);
    }
    if (normalized === "SELECT app.validate_runtime_context()") {
      if (this.failValidation) {
        throw new Error("runtime context validation failed");
      }
      return result([]);
    }
    if (normalized === "COMMIT") {
      if (this.failCommit) {
        throw new Error("commit failed");
      }
      this.endTransaction();
      return result([]);
    }
    if (normalized === "ROLLBACK") {
      if (this.failRollback) {
        throw new Error("rollback failed");
      }
      this.endTransaction();
      return result([]);
    }
    if (normalized.includes("FROM app.organization")) {
      return result([{
        id: ids.organization,
        name: "Seeded Organization",
        status: "active",
      }]);
    }
    if (normalized.includes("FROM app.environment")) {
      return result([{
        id: ids.environment,
        organization_id: ids.organization,
        name: "Seeded Environment",
        status: "active",
      }]);
    }

    return result([]);
  });

  readonly release = vi.fn((error?: Error | boolean) => {
    this.releaseArguments.push(error);
  });

  asPoolClient(): PoolClient {
    return this as unknown as PoolClient;
  }

  private endTransaction(): void {
    this.inTransaction = false;
    this.currentRole = "pool_owner";
    this.settings.clear();
  }
}

function createRunner(client: StatefulPoolClient): {
  runner: PgTenantTransactionRunner;
  connect: ReturnType<typeof vi.fn>;
} {
  const connect = vi.fn(async () => client.asPoolClient());
  return {
    runner: new PgTenantTransactionRunner({ connect } as unknown as Pick<Pool, "connect">),
    connect,
  };
}

describe("PgTenantTransactionRunner", () => {
  it("establishes and validates transaction-local context before exposing repositories", async () => {
    const client = new StatefulPoolClient();
    const { runner } = createRunner(client);
    let escapedRepositories: TenantRepositories | undefined;

    const organization = await runner.run(interactiveContext, async (repositories) => {
      escapedRepositories = repositories;
      expect(client.inTransaction).toBe(true);
      expect(client.currentRole).toBe("dead_reckoning_runtime");
      expect(Object.fromEntries(client.settings)).toEqual({
        "app.principal_id": ids.user,
        "app.principal_type": "interactive_user",
        "app.organization_id": ids.organization,
        "app.environment_ids": JSON.stringify([ids.environment]),
        "app.organization_role": "administrator",
        "app.operation": "read",
      });
      expect(client.history.slice(0, 4)).toEqual([
        "BEGIN",
        "SET LOCAL ROLE dead_reckoning_runtime",
        expect.stringContaining("set_config('app.principal_id'"),
        "SELECT app.validate_runtime_context()",
      ]);
      return repositories.organizations.getCurrent();
    });

    expect(organization).toEqual({
      id: ids.organization,
      name: "Seeded Organization",
      status: "active",
    });
    expect(client.history.at(-1)).toBe("COMMIT");
    expect(client.inTransaction).toBe(false);
    expect(client.currentRole).toBe("pool_owner");
    expect(client.settings.size).toBe(0);
    expect(client.release).toHaveBeenCalledWith(undefined);
    await expect(escapedRepositories?.organizations.getCurrent()).rejects.toThrow(
      "Tenant repositories cannot be used outside their transaction callback",
    );
  });

  it("rolls back callback failures and clears context before pooled reuse", async () => {
    const client = new StatefulPoolClient();
    const { runner, connect } = createRunner(client);
    const callbackError = new Error("callback failed");

    await expect(runner.run(interactiveContext, async () => {
      expect(client.settings.get("app.principal_id")).toBe(ids.user);
      throw callbackError;
    })).rejects.toBe(callbackError);

    expect(client.history.at(-1)).toBe("ROLLBACK");
    expect(client.settings.size).toBe(0);
    expect(client.currentRole).toBe("pool_owner");

    const gatewayContext: VerifiedPrincipalContext = {
      principalId: ids.gateway,
      principalType: "environment_gateway",
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      operation: "observation_ingest",
    };
    await runner.run(gatewayContext, async (repositories) => {
      expect(client.settings.get("app.principal_id")).toBe(ids.gateway);
      expect(client.settings.get("app.organization_role")).toBe("");
      expect(client.settings.get("app.operation")).toBe("observation_ingest");
      return repositories.environments.listAuthorized();
    });

    expect(connect).toHaveBeenCalledTimes(2);
    expect(client.release).toHaveBeenCalledTimes(2);
    expect(client.settings.size).toBe(0);
    expect(client.history.filter((entry) => entry === "COMMIT")).toHaveLength(1);
    expect(client.history.filter((entry) => entry === "ROLLBACK")).toHaveLength(1);
  });

  it("never exposes repositories when persisted scope validation fails", async () => {
    const client = new StatefulPoolClient();
    client.failValidation = true;
    const { runner } = createRunner(client);
    const callback = vi.fn(async () => undefined);

    await expect(runner.run(interactiveContext, callback)).rejects.toThrow(
      "runtime context validation failed",
    );

    expect(callback).not.toHaveBeenCalled();
    expect(client.history.at(-1)).toBe("ROLLBACK");
    expect(client.settings.size).toBe(0);
    expect(client.release).toHaveBeenCalledWith(undefined);
  });

  it("rolls back a failed commit and removes the repository binding", async () => {
    const client = new StatefulPoolClient();
    client.failCommit = true;
    const { runner } = createRunner(client);
    let escapedRepositories: TenantRepositories | undefined;

    await expect(runner.run(interactiveContext, async (repositories) => {
      escapedRepositories = repositories;
      return "not durable";
    })).rejects.toThrow("commit failed");

    expect(client.history.slice(-2)).toEqual(["COMMIT", "ROLLBACK"]);
    expect(client.settings.size).toBe(0);
    expect(client.release).toHaveBeenCalledWith(undefined);
    await expect(escapedRepositories?.mates.list()).rejects.toThrow(
      "Tenant repositories cannot be used outside their transaction callback",
    );
  });

  it("discards a connection when rollback cannot complete", async () => {
    const client = new StatefulPoolClient();
    client.failRollback = true;
    const { runner } = createRunner(client);
    const callbackError = new Error("callback failed");

    await expect(runner.run(interactiveContext, async () => {
      throw callbackError;
    })).rejects.toMatchObject({
      message: "Tenant transaction failed and rollback did not complete",
      errors: [callbackError, expect.objectContaining({ message: "rollback failed" })],
    });

    expect(client.releaseArguments).toEqual([
      expect.objectContaining({ message: "rollback failed" }),
    ]);
  });

  it("snapshots verified values before waiting for a pooled connection", async () => {
    const client = new StatefulPoolClient();
    let resolveConnection: ((client: PoolClient) => void) | undefined;
    const connection = new Promise<PoolClient>((resolve) => {
      resolveConnection = resolve;
    });
    const runner = new PgTenantTransactionRunner({
      connect: vi.fn(() => connection),
    } as unknown as Pick<Pool, "connect">);
    const environmentIds: string[] = [ids.environment];
    const mutableContext: VerifiedPrincipalContext = {
      principalId: ids.user,
      principalType: "interactive_user",
      organizationId: ids.organization,
      environmentIds,
      organizationRole: "administrator",
      operation: "read",
    };

    const running = runner.run(mutableContext, async () => ({
      environments: client.settings.get("app.environment_ids"),
      operation: client.settings.get("app.operation"),
    }));
    environmentIds.push("2639724c-567b-4cd3-b3fc-93120272575e");
    (mutableContext as { operation: string }).operation = "tenant_admin";
    resolveConnection?.(client.asPoolClient());

    await expect(running).resolves.toEqual({
      environments: JSON.stringify([ids.environment]),
      operation: "read",
    });
  });
});

describe("context and repository boundaries", () => {
  it("rejects malformed or mismatched principal role and scope values before pool access", async () => {
    const client = new StatefulPoolClient();
    const { runner, connect } = createRunner(client);
    const invalidContexts: unknown[] = [
      null,
      { ...interactiveContext, principalType: "browser" },
      { ...interactiveContext, organizationRole: "owner" },
      { ...interactiveContext, principalType: "background_agent", organizationRole: "administrator" },
      { ...interactiveContext, environmentIds: [] },
      { ...interactiveContext, operation: "   " },
    ];

    for (const context of invalidContexts) {
      expect(() => assertVerifiedPrincipalContext(context as VerifiedPrincipalContext)).toThrow(TypeError);
      await expect(runner.run(
        context as VerifiedPrincipalContext,
        async () => undefined,
      )).rejects.toThrow(TypeError);
    }

    expect(connect).not.toHaveBeenCalled();
  });

  it("rejects a bare pooled client at compile time and runtime", () => {
    const client = new StatefulPoolClient().asPoolClient();

    expect(() => {
      // @ts-expect-error A PoolClient is not a transaction-bound repository client.
      createTenantRepositories(client, interactiveContext);
    }).toThrow("Tenant repositories require a transaction-bound client");
  });
});

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

describeDatabase("PgTenantTransactionRunner PostgreSQL integration", () => {
  const pool = new Pool({ connectionString: databaseUrl, max: 1 });
  const runner = new PgTenantTransactionRunner(pool);

  afterAll(async () => {
    await pool.end();
  });

  it("clears committed and rolled-back context on the same physical pooled connection", async () => {
    await expect(runner.run(interactiveContext, (repositories) => repositories.mates.list()))
      .resolves.toHaveLength(2);

    await expect(runner.run(interactiveContext, async () => {
      throw new Error("force rollback");
    })).rejects.toThrow("force rollback");

    const client = await pool.connect();
    try {
      const cleared = await client.query<{
        principal_id: string | null;
        organization_id: string | null;
        operation: string | null;
        current_role: string;
      }>(`
        SELECT
          NULLIF(current_setting('app.principal_id', true), '') AS principal_id,
          NULLIF(current_setting('app.organization_id', true), '') AS organization_id,
          NULLIF(current_setting('app.operation', true), '') AS operation,
          current_user AS current_role
      `);
      expect(cleared.rows).toEqual([{
        principal_id: null,
        organization_id: null,
        operation: null,
        current_role: expect.not.stringMatching(/^dead_reckoning_runtime$/u),
      }]);
    } finally {
      client.release();
    }
  });
});
