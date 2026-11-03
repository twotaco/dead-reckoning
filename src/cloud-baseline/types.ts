export const CLOUD_CHECK_IDS = [
  "supabase_postgresql",
  "supabase_auth",
  "app_runner_runtime",
  "bedrock_structured_output",
  "private_s3",
] as const;

export type CloudCheckId = (typeof CLOUD_CHECK_IDS)[number];
export type CheckStatus = "go" | "no-go";
export type SafeEvidenceValue = boolean | number | string | readonly string[];

export type CloudCheckResult = {
  id: CloudCheckId;
  status: CheckStatus;
  summary: string;
  evidence: Readonly<Record<string, SafeEvidenceValue>>;
};

export type CloudBaselineReport = {
  schemaVersion: 1;
  generatedAt: string;
  overall: CheckStatus;
  checks: readonly CloudCheckResult[];
};

export type SafeFailure = {
  category: "configuration" | "authentication" | "authorization" | "connectivity" | "validation" | "runtime" | "unknown";
  code: string;
  httpStatus?: number;
};
