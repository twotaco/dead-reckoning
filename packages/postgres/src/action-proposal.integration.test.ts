import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { Pool } from "pg";
import {
  CURRENT_PHYSICAL_ACTION_POLICY,
  PhysicalActionProposalService,
} from "@dead-reckoning/application";
import type { PhysicalActionProposalInput } from "@dead-reckoning/domain";

import { PgTenantTransactionRunner } from "./transaction-runner.js";

const databaseUrl = process.env.POSTGRES_TEST_DATABASE_URL;
const describeDatabase = databaseUrl ? describe : describe.skip;

const ids = Object.freeze({
  organization: "70adca9e-1562-4f58-bc85-d810278f33c1",
  environment: "f6f357b8-490c-437a-83ea-f0fb88a421de",
  backgroundAgent: "d504c891-d4d7-43ba-b30e-8fd9540f134b",
  moulder: "4a628c44-4a90-4b74-85a6-77078332bdbd",
  deviceModel: "c71ebd3e-896e-4c07-8cd1-e975cfe9f63a",
  provider: "76000000-0000-4000-8000-000000000001",
  capability: "76000000-0000-4000-8000-000000000002",
  permission: "76000000-0000-4000-8000-000000000003",
  observation: "76000000-0000-4000-8000-000000000004",
  investigation: "76000000-0000-4000-8000-000000000005",
  action: "76000000-0000-4000-8000-000000000006",
});

describeDatabase("PostgreSQL physical-action proposal persistence", () => {
  let pool: Pool;

  beforeAll(async () => {
    pool = new Pool({ connectionString: databaseUrl, max: 2 });
    await cleanup(pool);
    await pool.query(`
      INSERT INTO app.provider (id, organization_id, environment_id, kind, display_alias)
      VALUES ($1, $2, $3, 'installed_device', 'Action policy test device')
    `, [ids.provider, ids.organization, ids.environment]);
    await pool.query(`
      INSERT INTO app.installed_device (
        provider_id, organization_id, environment_id, device_model_id, private_config_reference
      ) VALUES ($1, $2, $3, $4, 'vault://private/action-policy-test')
    `, [ids.provider, ids.organization, ids.environment, ids.deviceModel]);
    await pool.query(`
      INSERT INTO app.provider_capability (
        id, organization_id, environment_id, provider_id, name, kind, status, limitations
      ) VALUES (
        $1, $2, $3, $4, 'local.action.bounded-start-stop', 'physical_action',
        'unverified', '["No exact-device action has been demonstrated."]'::jsonb
      )
    `, [ids.capability, ids.organization, ids.environment, ids.provider]);
    await pool.query(`
      INSERT INTO app.permission (
        id, organization_id, environment_id, mate_id, provider_id, capability_id, operation, status
      ) VALUES ($1, $2, $3, $4, $5, $6, 'request_action', 'active')
    `, [ids.permission, ids.organization, ids.environment, ids.moulder, ids.provider, ids.capability]);
    await pool.query(`
      INSERT INTO app.observation (
        id, organization_id, environment_id, provider_id, provider_kind, source_identity,
        source_time_status, observation_type, fact, idempotency_key
      ) VALUES (
        $1, $2, $3, $4, 'installed_device', 'action-policy-test',
        'unavailable', 'test', '{"recorded":true}'::jsonb, 'action-policy-test'
      )
    `, [ids.observation, ids.organization, ids.environment, ids.provider]);
    await pool.query(`
      INSERT INTO app.investigation (
        id, organization_id, environment_id, status, question, initiating_observation_id,
        payload, case_history
      ) VALUES (
        $1, $2, $3, 'deciding', 'Should Moulder move briefly?', $4,
        '{}'::jsonb, '{"status":"open"}'::jsonb
      )
    `, [ids.investigation, ids.organization, ids.environment, ids.observation]);
  });

  afterAll(async () => {
    await cleanup(pool);
    await pool.end();
  });

  it("persists a concise blocked proposal under Background Agent RLS context", async () => {
    const proposal: PhysicalActionProposalInput = {
      actionId: ids.action,
      organizationId: ids.organization,
      environmentId: ids.environment,
      investigationId: ids.investigation,
      mateId: ids.moulder,
      providerId: ids.provider,
      capabilityId: ids.capability,
      purpose: "Move briefly to inspect the observed area.",
      parameters: { durationSeconds: 3 },
      stoppingCondition: { kind: "duration_elapsed", durationSeconds: 3 },
      intendedObservableResult: { kind: "position_changed" },
    };
    const runner = new PgTenantTransactionRunner(pool);

    const result = await runner.run({
      principalId: ids.backgroundAgent,
      principalType: "background_agent",
      organizationId: ids.organization,
      environmentIds: [ids.environment],
      operation: "investigation_advance",
    }, async (repositories) => {
      const service = new PhysicalActionProposalService(
        repositories.actions,
        CURRENT_PHYSICAL_ACTION_POLICY,
        () => "2026-11-03T01:00:00.000Z",
      );
      return service.propose(proposal);
    });

    expect(result).toMatchObject({
      eligibleForApproval: false,
      blockedCode: "no_selected_action",
      capability: { status: "unverified" },
      approvalStatus: "pending",
      commandStatus: "not_claimed",
    });
    expect(JSON.stringify(result)).not.toContain("vault://private/action-policy-test");

    const persisted = await pool.query<{
      action_kind: string;
      approval_status: string;
      command_status: string;
      blocked_reason: string | null;
      purpose: string;
      parameters: { durationSeconds: number };
      approval: unknown;
      claim_id: string | null;
    }>(`
      SELECT action_kind, approval_status, command_status, blocked_reason, purpose,
             parameters, approval, claim_id
      FROM app.action_record
      WHERE id = $1
    `, [ids.action]);
    expect(persisted.rows).toEqual([{
      action_kind: "physical_action",
      approval_status: "pending",
      command_status: "not_claimed",
      blocked_reason: "No validated bounded physical action is selected for this exact Installed Device and capability.",
      purpose: proposal.purpose,
      parameters: { durationSeconds: 3 },
      approval: null,
      claim_id: null,
    }]);
  });
});

async function cleanup(pool: Pool): Promise<void> {
  await pool.query("DELETE FROM app.action_record WHERE id = $1", [ids.action]);
  await pool.query("DELETE FROM app.processing_checkpoint WHERE investigation_id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.investigation WHERE id = $1", [ids.investigation]);
  await pool.query("DELETE FROM app.observation WHERE id = $1", [ids.observation]);
  await pool.query("DELETE FROM app.permission WHERE id = $1", [ids.permission]);
  await pool.query("DELETE FROM app.provider_capability WHERE id = $1", [ids.capability]);
  await pool.query("DELETE FROM app.installed_device WHERE provider_id = $1", [ids.provider]);
  await pool.query("DELETE FROM app.provider WHERE id = $1", [ids.provider]);
}
