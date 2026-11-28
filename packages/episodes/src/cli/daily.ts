// Makes one world's Daily Episode draft. Runs as a one-off ECS task, started
// daily by EventBridge Scheduler or on demand from Mission Control.
// Usage: node packages/episodes/dist/cli/daily.js --organization <id> --environment <id> [--date YYYY-MM-DD]
// Env: SUPABASE_RUNTIME_DATABASE_URL, EVIDENCE_BUCKET, AWS_REGION, EPISODE_MODEL_ID (the Episode_Writer's model)
import { parseArgs } from "node:util";

import { S3Client } from "@aws-sdk/client-s3";
import { PgTenantTransactionRunner } from "@dead-reckoning/postgres";
import pg from "pg";

import { runDailyEpisode } from "../daily-job.js";

const { values } = parseArgs({
  options: {
    organization: { type: "string" },
    environment: { type: "string" },
    date: { type: "string" },
  },
});
const databaseUrl = process.env.SUPABASE_RUNTIME_DATABASE_URL;
const bucket = process.env.EVIDENCE_BUCKET;
if (!values.organization || !values.environment || !databaseUrl || !bucket) {
  console.error("Need --organization, --environment, SUPABASE_RUNTIME_DATABASE_URL, and EVIDENCE_BUCKET.");
  process.exit(2);
}

const region = process.env.AWS_REGION ?? "us-east-1";
const pool = new pg.Pool({ connectionString: databaseUrl, max: 2, application_name: "animates-episodes" });
try {
  const result = await runDailyEpisode({
    runner: new PgTenantTransactionRunner(pool),
    resolveAgent: async (organizationId, environmentId) => {
      const agent = await pool.query<{ principal_id: string }>(
        "SELECT principal_id FROM app.resolve_background_agent($1::uuid, $2::uuid) LIMIT 1",
        [organizationId, environmentId],
      );
      const id = agent.rows[0]?.principal_id;
      if (!id) throw new Error("The world has no active character agent.");
      return id;
    },
    s3: new S3Client({ region }),
    bucket,
    region,
    modelId: process.env.EPISODE_MODEL_ID ?? "global.moonshotai.kimi-k3",
  }, {
    organizationId: values.organization,
    environmentId: values.environment,
    ...(values.date ? { localDate: values.date } : {}),
  });
  console.log(JSON.stringify(result));
  if (result.status === "failed") process.exitCode = 1;
} finally {
  await pool.end();
}
