// Makes one world's Daily Episode draft. Runs as a one-off ECS task, started
// daily by EventBridge Scheduler or on demand from Mission Control.
// Usage: node packages/episodes/dist/cli/daily.js --organization <id> --environment <id> [--date YYYY-MM-DD]
// Env: SUPABASE_RUNTIME_DATABASE_URL, EVIDENCE_BUCKET, AWS_REGION, EPISODE_MODEL_ID (the Episode_Writer's model)
//
// Plan only (the live day, Requirement 8.6): add --plan-only --out DIR. It reads the day in one READ ONLY transaction with an
// administrator's connection (SUPABASE_MIGRATION_DATABASE_URL), plans it, and writes day.json, story.json, plan.json and
// calls.json to DIR; it stores, renders and posts nothing. --date defaults to the World's today so far.
//
// Render only: --render-only DIR renders that folder's plan.json and day.json into DIR/render/day-NNN.mp4 on this machine.
// It reads the shown captures from EVIDENCE_BUCKET (read only), voices the lines with Polly and renders with ffmpeg. It stores
// and posts nothing.
import { parseArgs } from "node:util";

import { S3Client } from "@aws-sdk/client-s3";
import { PgTenantTransactionRunner } from "@dead-reckoning/postgres";
import pg from "pg";

import { runDailyEpisode } from "../daily-job.js";
import { runPlanOnly } from "../plan-only.js";
import { runRenderOnly } from "../render-only.js";

const { values } = parseArgs({
  options: {
    organization: { type: "string" },
    environment: { type: "string" },
    date: { type: "string" },
    "plan-only": { type: "boolean" },
    out: { type: "string" },
    "render-only": { type: "string" },
  },
});

if (values["render-only"] !== undefined) {
  const evidence = process.env.EVIDENCE_BUCKET;
  if (!evidence) {
    console.error("Render only needs EVIDENCE_BUCKET to read the captures from.");
    process.exit(2);
  }
  const region = process.env.AWS_REGION ?? "us-east-1";
  const rendered = await runRenderOnly({ dir: values["render-only"], s3: new S3Client({ region }), bucket: evidence, region });
  console.log(JSON.stringify({ path: rendered.path, seconds: rendered.seconds, shots: rendered.shots }));
  process.exit(0);
}

if (values["plan-only"] === true) {
  const adminUrl = process.env.SUPABASE_MIGRATION_DATABASE_URL;
  if (!values.organization || !values.environment || !values.out || !adminUrl) {
    console.error("Plan only needs --organization, --environment, --out and SUPABASE_MIGRATION_DATABASE_URL.");
    process.exit(2);
  }
  const result = await runPlanOnly({
    databaseUrl: adminUrl, organizationId: values.organization, environmentId: values.environment,
    ...(values.date ? { localDate: values.date } : {}),
    region: process.env.AWS_REGION ?? "us-east-1", modelId: process.env.EPISODE_MODEL_ID ?? "global.moonshotai.kimi-k3", outDir: values.out,
  });
  console.log(JSON.stringify(result));
  process.exit(result.status === "failed" ? 1 : 0);
}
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
