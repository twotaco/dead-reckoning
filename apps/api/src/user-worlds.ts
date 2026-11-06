import type {
  TenantTransactionRunner,
  VerifiedPrincipalContext,
  WorldSetupRepository,
} from "@dead-reckoning/postgres";

import { projectWorld, type WorldView } from "./animates-world.js";

export type OrganizationRole = "administrator" | "operator" | "observer";

export type MemberWorld = Readonly<{
  userId: string;
  organizationId: string;
  environmentId: string;
  name: string;
  description: string | null;
  experience: string | null;
  role: OrganizationRole;
  personal: boolean;
}>;

export interface SessionVerifier {
  /** Verifies a Supabase access token and returns its subject (the auth user id). */
  verify(accessToken: string): Promise<Readonly<{ subject: string }>>;
}

export type ModelProposal = Readonly<{
  manufacturer: string;
  model: string;
  category: string;
  connectionType: "direct" | "vendor_cloud" | "local_bridge" | null;
  connectionDetail: string;
  capabilities: readonly Readonly<{ name: string; kind: "read" | "physical_action"; summary: string }>[];
  notes: string;
}>;

export interface WorldDirectory {
  listWorlds(subject: string): Promise<readonly MemberWorld[]>;
  createWorld(subject: string, name: string, description: string): Promise<Readonly<{ environmentId: string }>>;
  proposeModel(subject: string, proposal: ModelProposal): Promise<Readonly<{ id: string }>>;
}

type QueryExecutor = {
  query<Row extends object>(sql: string, values: readonly unknown[]): Promise<{ rows: Row[] }>;
};

type MemberWorldRow = {
  user_id: string;
  organization_id: string;
  environment_id: string;
  name: string;
  description: string | null;
  experience: string | null;
  organization_role: OrganizationRole;
  personal: boolean | null;
};

/** Calls the narrow definer functions that resolve a verified subject's worlds. */
export class PgWorldDirectory implements WorldDirectory {
  constructor(private readonly database: QueryExecutor) {}

  async listWorlds(subject: string): Promise<readonly MemberWorld[]> {
    const result = await this.database.query<MemberWorldRow>(
      `SELECT user_id, organization_id, environment_id, name, description, experience, organization_role, personal
       FROM app.list_user_worlds($1)`,
      [subject],
    );
    return result.rows.map((row) => ({
      userId: row.user_id,
      organizationId: row.organization_id,
      environmentId: row.environment_id,
      name: row.name,
      description: row.description,
      experience: row.experience,
      role: row.organization_role,
      personal: row.personal === true,
    }));
  }

  async createWorld(subject: string, name: string, description: string): Promise<Readonly<{ environmentId: string }>> {
    const result = await makerQuery(() => this.database.query<{ environment_id: string }>(
      "SELECT environment_id FROM app.create_owned_world($1, $2, $3)",
      [subject, name, description],
    ));
    const environmentId = result.rows[0]?.environment_id;
    if (environmentId === undefined) throw new Error("World creation returned no world");
    return { environmentId };
  }

  async proposeModel(subject: string, proposal: ModelProposal): Promise<Readonly<{ id: string }>> {
    const result = await makerQuery(() => this.database.query<{ id: string }>(
      "SELECT catalog.propose_device_model($1, $2, $3, $4, $5, $6, $7::jsonb, $8) AS id",
      [subject, proposal.manufacturer, proposal.model, proposal.category, proposal.connectionType,
        proposal.connectionDetail, JSON.stringify(proposal.capabilities), proposal.notes],
    ));
    const id = result.rows[0]?.id;
    if (id === undefined) throw new Error("Proposal returned no model");
    return { id };
  }
}

export type UserWorldsErrorCode = "unauthenticated" | "not_found" | "forbidden" | "invalid_input";

export class UserWorldsError extends Error {
  constructor(readonly code: UserWorldsErrorCode, message: string) {
    super(message);
    this.name = "UserWorldsError";
  }
}

export type MemberWorldView = WorldView & Readonly<{
  world: Readonly<{ id: string; role: OrganizationRole; canEdit: boolean }>;
}>;

/**
 * Signed-in makers: their worlds, creating one, and owner setup. Identity comes
 * from a verified Supabase token; every read and write then runs under RLS as
 * that user, so the database is the final word on what they may touch.
 */
export class UserWorldsService {
  constructor(
    private readonly verifier: SessionVerifier,
    private readonly directory: WorldDirectory,
    private readonly runner: TenantTransactionRunner,
  ) {}

  async listWorlds(accessToken: string | undefined): Promise<readonly MemberWorld[]> {
    return this.directory.listWorlds(await this.#subject(accessToken));
  }

  async createWorld(
    accessToken: string | undefined,
    input: Readonly<{ name?: unknown; description?: unknown }>,
  ): Promise<MemberWorld> {
    const subject = await this.#subject(accessToken);
    const name = typeof input.name === "string" ? input.name : "";
    const description = typeof input.description === "string" ? input.description : "";
    const { environmentId } = await this.directory.createWorld(subject, name, description);
    const world = (await this.directory.listWorlds(subject)).find((item) => item.environmentId === environmentId);
    if (world === undefined) throw new Error("The new world is not visible to its owner");
    return world;
  }

  async proposeModel(accessToken: string | undefined, input: Readonly<Record<string, unknown>>): Promise<Readonly<{ id: string }>> {
    const subject = await this.#subject(accessToken);
    const text = (value: unknown) => (typeof value === "string" ? value : "");
    const connection = text(input.connectionType);
    const capabilities = Array.isArray(input.capabilities) ? input.capabilities : [];
    return this.directory.proposeModel(subject, {
      manufacturer: text(input.manufacturer),
      model: text(input.model),
      category: text(input.category),
      connectionType: connection === "direct" || connection === "vendor_cloud" || connection === "local_bridge" ? connection : null,
      connectionDetail: text(input.connectionDetail),
      capabilities: capabilities.map((item) => {
        const capability = (item ?? {}) as Record<string, unknown>;
        return {
          name: text(capability.name).trim(),
          kind: capability.kind === "physical_action" ? "physical_action" as const : "read" as const,
          summary: text(capability.summary).trim(),
        };
      }),
      notes: text(input.notes),
    });
  }

  async getWorld(accessToken: string | undefined, environmentId: string): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    const snapshot = await this.runner.run(contextFor(membership, "tenant_read"), (repositories) =>
      repositories.world.loadWorkspace(environmentId));
    if (snapshot === null) throw new UserWorldsError("not_found", "World not found.");
    return {
      ...projectWorld(snapshot),
      world: { id: environmentId, role: membership.role, canEdit: membership.role === "administrator" },
    };
  }

  /** Runs one owner setup change, then returns the updated world. */
  async setup(
    accessToken: string | undefined,
    environmentId: string,
    change: (setup: WorldSetupRepository) => Promise<unknown>,
  ): Promise<MemberWorldView> {
    const membership = await this.#membership(accessToken, environmentId);
    if (membership.role !== "administrator") {
      throw new UserWorldsError("forbidden", "Only the world's owner can change its setup.");
    }
    await this.runner.run(contextFor(membership, "tenant_admin"), (repositories) => change(repositories.worldSetup));
    return this.getWorld(accessToken, environmentId);
  }

  /** True when the token belongs to an administrator or operator of the world. */
  async canOperate(accessToken: string | undefined, environmentId: string): Promise<boolean> {
    try {
      const membership = await this.#membership(accessToken, environmentId);
      return membership.role === "administrator" || membership.role === "operator";
    } catch (error) {
      if (error instanceof UserWorldsError) return false;
      throw error;
    }
  }

  async #subject(accessToken: string | undefined): Promise<string> {
    if (accessToken === undefined || accessToken.length === 0) {
      throw new UserWorldsError("unauthenticated", "Sign in to continue.");
    }
    try {
      return (await this.verifier.verify(accessToken)).subject;
    } catch {
      throw new UserWorldsError("unauthenticated", "Your session has expired. Sign in again.");
    }
  }

  async #membership(accessToken: string | undefined, environmentId: string): Promise<MemberWorld> {
    const worlds = await this.directory.listWorlds(await this.#subject(accessToken));
    const membership = worlds.find((world) => world.environmentId === environmentId);
    // Not a member and no such world look the same from outside.
    if (membership === undefined) throw new UserWorldsError("not_found", "World not found.");
    return membership;
  }
}

function contextFor(membership: MemberWorld, operation: "tenant_read" | "tenant_admin"): VerifiedPrincipalContext {
  return {
    principalId: membership.userId,
    principalType: "interactive_user",
    organizationRole: membership.role,
    organizationId: membership.organizationId,
    environmentIds: [membership.environmentId],
    operation,
  };
}

/** Definer functions raise 22023 with a message written for the maker. */
async function makerQuery<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (error) {
    const pgError = error as { code?: string; message?: string };
    if (pgError.code === "22023" && typeof pgError.message === "string") {
      throw new UserWorldsError("invalid_input", capitalize(pgError.message));
    }
    throw error;
  }
}

function capitalize(message: string): string {
  const trimmed = message.trim();
  return trimmed.length === 0 ? trimmed : `${trimmed[0]?.toUpperCase()}${trimmed.slice(1)}${trimmed.endsWith(".") ? "" : "."}`;
}
