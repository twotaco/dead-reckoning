export type CloudBaselineConfig = {
  databaseUrl?: string;
  supabaseUrl?: string;
  authJwksUrl?: string;
  authIssuer?: string;
  authAudience: string;
  authTestToken?: string;
  port?: string;
  awsRegion?: string;
  bedrockModelId?: string;
  evidenceBucket?: string;
  evidencePrefix: string;
  reportPath?: string;
};

function optional(value: string | undefined): string | undefined {
  const normalized = value?.trim();
  return normalized ? normalized : undefined;
}

function deriveSupabaseAuthUrl(
  supabaseUrl: string | undefined,
  pathname: string,
): string | undefined {
  if (!supabaseUrl) return undefined;
  try {
    const url = new URL(supabaseUrl);
    if (url.protocol !== "https:") return undefined;
    url.pathname = pathname;
    url.search = "";
    url.hash = "";
    return pathname.endsWith("/") ? url.toString() : url.toString().replace(/\/$/, "");
  } catch {
    return undefined;
  }
}

export function loadCloudBaselineConfig(env: NodeJS.ProcessEnv): CloudBaselineConfig {
  const supabaseUrl = optional(env.SUPABASE_URL);
  const explicitJwksUrl = optional(env.SUPABASE_AUTH_JWKS_URL);
  const config: CloudBaselineConfig = {
    authAudience: optional(env.SUPABASE_AUTH_AUDIENCE) ?? "authenticated",
    evidencePrefix: optional(env.EVIDENCE_PREFIX) ?? "smoke/cloud-baseline",
  };

  const optionalFields: Array<[keyof CloudBaselineConfig, string | undefined]> = [
    ["databaseUrl", optional(env.SUPABASE_RUNTIME_DATABASE_URL)],
    ["supabaseUrl", supabaseUrl],
    ["authJwksUrl", explicitJwksUrl ?? deriveSupabaseAuthUrl(supabaseUrl, "/auth/v1/.well-known/jwks.json")],
    ["authIssuer", optional(env.SUPABASE_AUTH_ISSUER) ?? deriveSupabaseAuthUrl(supabaseUrl, "/auth/v1")],
    ["authTestToken", optional(env.SUPABASE_AUTH_TEST_TOKEN)],
    ["port", optional(env.PORT)],
    ["awsRegion", optional(env.AWS_REGION)],
    ["bedrockModelId", optional(env.BEDROCK_MODEL_ID)],
    ["evidenceBucket", optional(env.EVIDENCE_BUCKET)],
    ["reportPath", optional(env.CLOUD_BASELINE_REPORT_PATH)],
  ];

  for (const [key, value] of optionalFields) {
    if (value !== undefined) {
      Object.assign(config, { [key]: value });
    }
  }
  return config;
}

export function isHttpsUrl(value: string | undefined): boolean {
  if (!value) return false;
  try {
    return new URL(value).protocol === "https:";
  } catch {
    return false;
  }
}
