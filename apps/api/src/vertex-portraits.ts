import { readFile } from "node:fs/promises";

import { PortraitError, type PortraitPainter } from "@dead-reckoning/application";
import { defaultProvider } from "@aws-sdk/credential-provider-node";
import { AwsClient, type AwsClientOptions, type AwsSecurityCredentialsSupplier, GoogleAuth } from "google-auth-library";

/** Asks for an access token for Google Cloud; injectable for tests. */
export type GoogleTokenSource = () => Promise<string>;

export type VertexPortraitConfig = Readonly<{
  /** The Google Cloud project billed for portraits. */
  project: string;
  /** A Gemini image model name on Vertex AI; the "-preview" names answer 404. */
  model: string;
  tokens?: GoogleTokenSource;
  fetcher?: typeof fetch;
}>;

const CLOUD_PLATFORM = "https://www.googleapis.com/auth/cloud-platform";

/**
 * How the server signs in to Google from AWS: Workload Identity Federation, trading the
 * task role's own AWS credentials for a Google token as a service account. No secret is
 * kept. Undefined without PORTRAIT_GCP_AUDIENCE, where the machine's gcloud login is used.
 */
export function awsFederation(env: NodeJS.ProcessEnv, supplier: AwsSecurityCredentialsSupplier): AwsClientOptions | undefined {
  const audience = env.PORTRAIT_GCP_AUDIENCE;
  if (!audience) return undefined;
  const serviceAccount = env.PORTRAIT_GCP_SERVICE_ACCOUNT;
  return {
    audience,
    subject_token_type: "urn:ietf:params:aws:token-type:aws4_request",
    ...(serviceAccount
      ? { service_account_impersonation_url: `https://iamcredentials.googleapis.com/v1/projects/-/serviceAccounts/${serviceAccount}:generateAccessToken` }
      : {}),
    aws_security_credentials_supplier: supplier,
    scopes: [CLOUD_PLATFORM],
  };
}

/** The task role's credentials, as the AWS SDK finds them (on Fargate, the container endpoint). */
function awsTaskCredentials(region: string): AwsSecurityCredentialsSupplier {
  const credentials = defaultProvider();
  return {
    getAwsRegion: async () => region,
    getAwsSecurityCredentials: async () => {
      const found = await credentials();
      return { accessKeyId: found.accessKeyId, secretAccessKey: found.secretAccessKey, ...(found.sessionToken ? { token: found.sessionToken } : {}) };
    },
  };
}

/** The server's Google credentials: federated from AWS when configured, else the gcloud login. */
export function googleTokens(env: NodeJS.ProcessEnv = process.env): GoogleTokenSource {
  const federation = awsFederation(env, awsTaskCredentials(env.AWS_REGION ?? "us-east-1"));
  const auth = federation ? new AwsClient(federation) : new GoogleAuth({ scopes: [CLOUD_PLATFORM] });
  return async () => {
    const answer = await auth.getAccessToken();
    const token = typeof answer === "string" ? answer : answer?.token;
    if (!token) throw new PortraitError("Portraits can't reach the painter right now.");
    return token;
  };
}

const MAX_JPEG_BYTES = 2_000_000;

/** Nano Banana on Vertex AI: one square JPEG per prompt, matching the style references. */
export class VertexPortraitPainter implements PortraitPainter {
  readonly #tokens: GoogleTokenSource;
  readonly #fetch: typeof fetch;

  constructor(private readonly config: VertexPortraitConfig) {
    this.#tokens = config.tokens ?? googleTokens();
    this.#fetch = config.fetcher ?? fetch;
  }

  async paint(prompt: string, styleReferences: readonly Uint8Array[]): Promise<Uint8Array> {
    const url = `https://aiplatform.googleapis.com/v1/projects/${encodeURIComponent(this.config.project)}`
      + `/locations/global/publishers/google/models/${encodeURIComponent(this.config.model)}:generateContent`;
    const parts = [
      ...styleReferences.map((bytes) => ({ inlineData: { mimeType: "image/jpeg", data: Buffer.from(bytes).toString("base64") } })),
      { text: prompt },
    ];
    let response: Response;
    try {
      response = await this.#fetch(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${await this.#tokens()}` },
        body: JSON.stringify({
          contents: [{ role: "user", parts }],
          generationConfig: {
            responseModalities: ["IMAGE"],
            imageConfig: { aspectRatio: "1:1", imageSize: "1K", imageOutputOptions: { mimeType: "image/jpeg", compressionQuality: 85 } },
          },
        }),
        signal: AbortSignal.timeout(90_000),
      });
    } catch (failure) {
      if (failure instanceof PortraitError) throw failure;
      throw new PortraitError("The portrait painter didn't answer in time. Try again.");
    }
    if (response.status === 429) throw new PortraitError("The portrait painter is busy. Try again in a minute.");
    if (!response.ok) throw new PortraitError("The portrait didn't come out this time. Try again, or add a note.");
    const body = await response.json() as {
      candidates?: { content?: { parts?: { inlineData?: { mimeType?: string; data?: string } }[] }; finishReason?: string }[];
    };
    const image = body.candidates?.[0]?.content?.parts?.find((part) => part.inlineData?.data)?.inlineData;
    if (image?.data === undefined) {
      throw new PortraitError("The painter wouldn't paint that one. Try changing the Mate's description or the note.");
    }
    if (image.mimeType !== "image/jpeg") throw new PortraitError("The portrait came back in a format this site doesn't keep.");
    const jpeg = Uint8Array.from(Buffer.from(image.data, "base64"));
    if (jpeg.byteLength > MAX_JPEG_BYTES) throw new PortraitError("The portrait came back too large to keep.");
    return jpeg;
  }
}

/** Reads the style references once, from the built web app's homepage art. */
export function styleReferencesFrom(paths: readonly string[]): () => Promise<readonly Uint8Array[]> {
  let loaded: Promise<readonly Uint8Array[]> | undefined;
  return () => {
    loaded ??= Promise.all(paths.map(async (path) => new Uint8Array(await readFile(path)))).catch(() => {
      loaded = undefined;
      return [];
    });
    return loaded;
  };
}
