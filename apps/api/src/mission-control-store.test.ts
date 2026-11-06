import {
  InMemoryObservationCharacterFlowRepository,
  type PersistedObservationCharacterTurn,
} from "@dead-reckoning/application";
import { createSeededMates, organizationId } from "@dead-reckoning/domain";
import type {
  PersistCharacterTurnInput,
  TenantRepositories,
  TenantTransactionRunner,
  VerifiedPrincipalContext,
} from "@dead-reckoning/postgres";
import { describe, expect, it } from "vitest";

import {
  LOCAL_MISSION_CONTROL_SCOPE,
  LocalMissionControlService,
  type DurableMissionControlRepository,
} from "./mission-control.js";
import { characterAgentFromEnvironment, PgMissionControlRepository } from "./mission-control-store.js";

const ORG = LOCAL_MISSION_CONTROL_SCOPE.organizationId;
const ENV = LOCAL_MISSION_CONTROL_SCOPE.environmentId;
const AGENT = "d504c891-d4d7-43ba-b30e-8fd9540f134b";

/** Stands in for PostgreSQL: one store shared by several service instances. */
class SharedStore extends InMemoryObservationCharacterFlowRepository implements DurableMissionControlRepository {
  latest: PersistedObservationCharacterTurn | undefined;
  override async persistTurn(...args: Parameters<InMemoryObservationCharacterFlowRepository["persistTurn"]>) {
    await super.persistTurn(...args);
    this.latest = args[1];
  }
  async loadLatestTurn() {
    return this.latest;
  }
}

describe("durable Mission Control", () => {
  it("shows a turn submitted through one instance from every other instance", async () => {
    const store = new SharedStore(createSeededMates(ORG));
    const first = new LocalMissionControlService({ durable: store });
    const second = new LocalMissionControlService({ durable: store });

    expect((await second.getView("local_fixture")).status).toBe("unavailable");
    await first.submitObservation({ summary: "The sunroom door is open." }, "local_fixture");

    const view = await second.getView("local_fixture");
    expect(view.status).toBe("ready");
    expect(view.observation?.summary).toBe("The sunroom door is open.");
    expect(view.responses.map((response) => response.mateName)).toEqual(["Moulder", "Scullery"]);
  });

  it("does not answer from memory when the store fails", async () => {
    const store = new SharedStore(createSeededMates(ORG));
    const service = new LocalMissionControlService({ durable: store });
    await service.submitObservation({ summary: "A shadow crossed the deck." }, "local_fixture");
    store.loadLatestTurn = async () => { throw new Error("database unavailable"); };
    await expect(service.getView("local_fixture")).rejects.toThrow("database unavailable");
  });
});

describe("PgMissionControlRepository", () => {
  const agent = { principalId: AGENT, organizationId: ORG, environmentId: ENV };

  function fakeRunner(characterTurns: Partial<TenantRepositories["characterTurns"]>) {
    const contexts: VerifiedPrincipalContext[] = [];
    const runner: TenantTransactionRunner = {
      run: async (context, operation) => {
        contexts.push(context);
        return operation({ characterTurns } as unknown as TenantRepositories);
      },
    };
    return { runner, contexts };
  }

  it("runs as the workspace's character agent and records manual turns as manual", async () => {
    const persisted: PersistCharacterTurnInput[] = [];
    const mates = createSeededMates(ORG);
    const { runner, contexts } = fakeRunner({
      loadMates: async () => mates,
      persistTurn: async (input) => { persisted.push(input); },
      latestTurn: async () => persisted[0]?.record ?? null,
    });
    const service = new LocalMissionControlService({ durable: new PgMissionControlRepository(runner, agent) });

    await service.submitObservation({ summary: "Something moved by the window." }, "local_fixture");

    expect(persisted[0]).toMatchObject({ environmentId: ENV, inputKind: "manual" });
    expect(persisted[0]?.expectedVersions).toEqual([
      { mateId: mates[0].id, version: 1 },
      { mateId: mates[1].id, version: 1 },
    ]);
    expect(contexts.every((context) =>
      context.principalType === "background_agent"
      && context.principalId === AGENT
      && context.environmentIds.length === 1
      && context.environmentIds[0] === ENV)).toBe(true);
    expect(contexts.some((context) => context.operation === "character_write")).toBe(true);
    expect((await service.getView("local_fixture")).observation?.summary).toBe("Something moved by the window.");
  });

  it("reports an empty workspace and refuses missing Mates or another Organization", async () => {
    const empty = new PgMissionControlRepository(fakeRunner({ latestTurn: async () => null, loadMates: async () => [] }).runner, agent);
    expect(await empty.loadLatestTurn()).toBeUndefined();
    await expect(empty.loadSeededMates(ORG)).rejects.toThrow("not in the workspace database");
    await expect(empty.loadSeededMates(organizationId("11111111-1111-4111-8111-111111111111"))).rejects.toThrow("outside");
  });

  it("reads the agent from the workspace deploy settings", () => {
    expect(characterAgentFromEnvironment({
      ANIMATES_CHARACTER_AGENT_ID: AGENT, ANIMATES_ORGANIZATION_ID: ORG, ANIMATES_ENVIRONMENT_ID: ENV,
    })).toEqual(agent);
    expect(characterAgentFromEnvironment({ ANIMATES_ORGANIZATION_ID: ORG })).toBeUndefined();
  });
});
