import {
  checkAppRunnerRuntime,
  checkBedrockStructuredOutput,
  checkPrivateS3,
  checkSupabaseAuth,
  checkSupabasePostgresql,
  defaultCloudCheckDependencies,
  type CloudCheckDependencies,
} from "./checks.js";
import type { CloudBaselineConfig } from "./config.js";
import type { CloudBaselineReport, CloudCheckResult } from "./types.js";

export type CloudCheckSet = {
  postgresql(config: CloudBaselineConfig, dependencies: CloudCheckDependencies): Promise<CloudCheckResult>;
  auth(config: CloudBaselineConfig, dependencies: CloudCheckDependencies): Promise<CloudCheckResult>;
  runtime(config: CloudBaselineConfig): Promise<CloudCheckResult>;
  bedrock(config: CloudBaselineConfig, dependencies: CloudCheckDependencies): Promise<CloudCheckResult>;
  s3(config: CloudBaselineConfig, dependencies: CloudCheckDependencies): Promise<CloudCheckResult>;
};

const defaultChecks: CloudCheckSet = {
  postgresql: checkSupabasePostgresql,
  auth: checkSupabaseAuth,
  runtime: checkAppRunnerRuntime,
  bedrock: checkBedrockStructuredOutput,
  s3: checkPrivateS3,
};

export async function runCloudBaseline(
  config: CloudBaselineConfig,
  dependencies: CloudCheckDependencies = defaultCloudCheckDependencies,
  checks: CloudCheckSet = defaultChecks,
): Promise<CloudBaselineReport> {
  const results = await Promise.all([
    checks.postgresql(config, dependencies),
    checks.auth(config, dependencies),
    checks.runtime(config),
    checks.bedrock(config, dependencies),
    checks.s3(config, dependencies),
  ]);
  return {
    schemaVersion: 1,
    generatedAt: dependencies.now().toISOString(),
    overall: results.every((result) => result.status === "go") ? "go" : "no-go",
    checks: results,
  };
}

export function assertReportContainsNoConfiguredSecrets(
  report: CloudBaselineReport,
  config: CloudBaselineConfig,
): void {
  const serialized = JSON.stringify(report);
  const privateValues = [
    config.databaseUrl,
    config.authTestToken,
    config.supabaseUrl,
    config.authJwksUrl,
    config.evidenceBucket,
  ].filter((value): value is string => typeof value === "string" && value.length >= 4);
  if (privateValues.some((value) => serialized.includes(value))) {
    throw Object.assign(new Error("Unsafe cloud baseline report"), { name: "UnsafeReportError" });
  }
}
