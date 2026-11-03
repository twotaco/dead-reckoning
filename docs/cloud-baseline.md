# Cloud baseline smoke checks

Run the checks before implementation depends on the managed-service baseline:

```sh
cp .env.example .env
# Load the values through your shell or secret manager. The command does not load .env itself.
npm run smoke:cloud
```

The command exits `0` only when every finding is `go`; missing configuration, inaccessible services, excessive IAM, invalid structured output, and unsafe runtime credentials produce `no-go`. Output is a machine-readable JSON report. Set `CLOUD_BASELINE_REPORT_PATH` to write the same redacted report with owner-only file permissions.

The checks are deliberately narrow:

- **Supabase PostgreSQL:** connects over TLS with the configured runtime role, rejects superuser or `BYPASSRLS` roles, and proves transaction-local context clears at transaction end.
- **Supabase Auth:** fetches signing keys over HTTPS and validates issuer/audience prerequisites. If `SUPABASE_AUTH_TEST_TOKEN` is set, it also verifies that token without printing it.
- **App Runner runtime:** checks the supported Node/runtime shape, HTTP port, and writable ephemeral temporary storage. It assumes durable state belongs in PostgreSQL, not the container filesystem.
- **Amazon Bedrock:** performs one bounded Converse call using a minimal JSON schema, then independently validates the returned JSON.
- **Private S3:** writes, reads, and deletes one synthetic object under the smoke prefix, confirms anonymous reads fail, and requires bucket listing to be denied to the runtime identity.

The report never includes connection strings, tokens, endpoint URLs, bucket names, object keys, role names, account IDs, request IDs, or provider error messages. Failed S3 cleanup produces a redacted `no-go`; an operator should inspect the configured smoke prefix using an authorized administrative path.

The Bedrock probe allows up to 130 seconds because first use of a new structured-output schema may require compilation. The smoke object contains no household evidence or private installation data.

References:

- [Amazon Bedrock structured outputs](https://docs.aws.amazon.com/bedrock/latest/userguide/structured-output.html)
- [Supabase database security](https://supabase.com/docs/guides/database/secure-data)
- [AWS App Runner service model](https://docs.aws.amazon.com/apprunner/latest/dg/manage-create.html)

Content from external sources was rephrased for compliance with licensing restrictions.
