import {
  CONNECTION_INTROSPECTION_OPERATION,
  buildMakerAccessView,
  buildMcpAccessManifest,
  type AccessManifest,
  type ManifestFailure,
  type MakerAgentConnectionView,
} from "@dead-reckoning/domain";

import {
  AgentConnectionError,
  type AgentConnectionService,
  type ConnectionTarget,
} from "./agent-connection-service.js";
import type {
  AgentRequest,
  AgentRunResult,
  AgentTenantTransactionRunner,
} from "./agent-tenant-transaction-runner.js";
import type { OrganizationRole, TenantTransactionRunner } from "./transaction-runner.js";

/**
 * Current access projections (task 5.1). Reads the latest committed rows
 * through the authorized repositories and hands them to the pure domain
 * builders. The web view and the MCP manifest are different projections of
 * the same facts; neither is cached.
 */

export const AGENT_ACCESS_VIEW_OPERATION = "agent_access_view";

/** The signed-in maker and the role their current Membership gives them. */
export type AccessViewer = Readonly<{
  userId: string;
  organizationId: string;
  organizationRole: OrganizationRole;
}>;

/** Web result: an explicit unavailable state, never a stale view dressed as current. */
export type MakerViewResult =
  | Readonly<{ status: "available"; view: MakerAgentConnectionView }>
  | Readonly<{ status: "unavailable"; reason: ManifestFailure }>;

/** Raised inside an Agent Request so a manifest that cannot be built returns no data and no success. */
export class ManifestUnavailableError extends Error {
  constructor(readonly reason: ManifestFailure) {
    super("The Access Manifest is unavailable");
    this.name = "ManifestUnavailableError";
  }
}

export type AgentAccessServiceOptions = Readonly<{
  runner: TenantTransactionRunner;
  agentRunner: AgentTenantTransactionRunner;
  connections: AgentConnectionService;
  now?: () => Date;
}>;

export class AgentAccessService {
  private readonly now: () => Date;

  constructor(private readonly options: AgentAccessServiceOptions) {
    this.now = options.now ?? (() => new Date());
  }

  /**
   * The maker view. The owner may see their own connection and a current
   * Administrator may see any in the Organization; anyone else gets not_found.
   * A read that fails, or a history that cannot be reconciled, is Unavailable.
   */
  async viewConnection(viewer: AccessViewer, target: ConnectionTarget): Promise<MakerViewResult> {
    const unavailable = (reason: ManifestFailure): MakerViewResult =>
      Object.freeze({ status: "unavailable", reason });
    try {
      let loaded = await this.load(viewer, target);
      const now = this.now();
      if (
        loaded.source.storedState === "active"
        && now.getTime() >= loaded.source.credentialExpiresAt.getTime()
        && viewer.organizationRole === "administrator"
      ) {
        // Time-derived expiry is finalized first. If that cannot commit, say so.
        await this.options.connections.finalizeExpiry(
          { userId: viewer.userId, organizationId: viewer.organizationId },
          target,
        );
        loaded = await this.load(viewer, target);
      }
      const built = buildMakerAccessView(
        {
          source: loaded.source,
          events: loaded.events,
          organizationId: viewer.organizationId,
          ownerUserId: loaded.ownerUserId,
          // shortcut: app_user stores no display name yet, so the owner is shown by id.
          ownerDisplayName: null,
          viewerIsAdministrator: viewer.organizationRole === "administrator",
        },
        this.now(),
      );
      return built.status === "available"
        ? Object.freeze({ status: "available", view: built.value })
        : unavailable(built.reason);
    } catch (error) {
      if (error instanceof AgentConnectionError && error.code === "not_found") {
        throw error;
      }
      return unavailable("read_failed");
    }
  }

  /**
   * The maker list for one World: each connection read through viewConnection,
   * so the list and the single view cannot disagree. An Administrator sees all
   * of the World's connections; anyone else only their own.
   */
  async listConnections(
    viewer: AccessViewer,
    environmentId: string,
  ): Promise<readonly Readonly<{ connectionId: string; result: MakerViewResult }>[]> {
    const ids = await this.options.runner.run(
      {
        principalType: "interactive_user",
        principalId: viewer.userId,
        organizationId: viewer.organizationId,
        environmentIds: [environmentId],
        organizationRole: viewer.organizationRole,
        operation: AGENT_ACCESS_VIEW_OPERATION,
      },
      ({ agentConnections }) => agentConnections.listConnectionIds(
        environmentId,
        viewer.organizationRole === "administrator" ? null : viewer.userId,
      ),
    );
    const items: Array<Readonly<{ connectionId: string; result: MakerViewResult }>> = [];
    for (const connectionId of ids) {
      try {
        items.push({ connectionId, result: await this.viewConnection(viewer, { connectionId, environmentId }) });
      } catch (error) {
        // Removed between the two reads: leave it out rather than fail the list.
        if (!(error instanceof AgentConnectionError && error.code === "not_found")) throw error;
      }
    }
    return Object.freeze(items);
  }

  private async load(viewer: AccessViewer, target: ConnectionTarget) {
    return this.options.runner.run(
      {
        principalType: "interactive_user",
        principalId: viewer.userId,
        organizationId: viewer.organizationId,
        environmentIds: [target.environmentId],
        organizationRole: viewer.organizationRole,
        operation: AGENT_ACCESS_VIEW_OPERATION,
      },
      async ({ agentConnections }) => {
        const found = await agentConnections.readManifestSource(target.connectionId);
        if (
          found === null
          || found.source.worldId !== target.environmentId
          || (viewer.organizationRole !== "administrator" && found.ownerUserId !== viewer.userId)
        ) {
          throw new AgentConnectionError("not_found");
        }
        const events = await agentConnections.listSecurityEvents(target.connectionId);
        return { source: found.source, ownerUserId: found.ownerUserId, events };
      },
    );
  }

  /**
   * Connection Introspection: the requesting connection's own manifest, through
   * the Agent transaction runner. If the manifest cannot be built the callback
   * throws, the transaction rolls back, nothing is returned and no success is
   * recorded.
   */
  async introspect(
    request: Omit<AgentRequest, "operation">,
  ): Promise<AgentRunResult<AccessManifest>> {
    return this.options.agentRunner.run(
      { ...request, operation: CONNECTION_INTROSPECTION_OPERATION },
      async ({ agentConnections }, authorization) => {
        const source = await agentConnections.readOwnManifestSource();
        if (source === null) {
          throw new ManifestUnavailableError("invalid_source");
        }
        // The role the request was authorized with, from the same locked snapshot.
        const built = buildMcpAccessManifest({ ...source, ownerRole: authorization.ownerRole }, this.now());
        if (built.status !== "available") {
          throw new ManifestUnavailableError(built.reason);
        }
        return built.value;
      },
    );
  }
}
