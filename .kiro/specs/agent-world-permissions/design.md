# Design Document: Agent World Permissions

## Overview

Agent World Permissions adds a narrow external-agent authority boundary to the existing Animates web/API service. A maker signs in through Supabase Auth, names an MCP-compatible agent, selects exactly one World, explicitly selects one or more setup permissions, chooses an absolute credential expiry from 1 minute through 30 days after credential creation, reviews the final summary, and confirms it in Animates. One database transaction creates the Agent Connection directly in `Active` state, stores the exact grants and nonrecoverable credential metadata, and appends the required created and activated Security Events. Only after that transaction commits does the successful web response display the raw Connection Credential, exactly once.

This design preserves the accepted Dead Reckoning architecture:

- the React web application and Fastify API remain in the one Amazon ECS Express Mode container;
- Supabase PostgreSQL remains authoritative for tenant records, lifecycle state, authorization state, and security history;
- the existing non-owner `dead_reckoning_runtime` database role, forced row-level security (RLS), and transaction-local context remain the tenant boundary;
- Interactive User, Background Agent, and Environment Gateway principals keep their current meanings;
- Supabase Auth authenticates human web users only and does not issue Agent Connection credentials;
- no MCP Agent receives direct database, device, Mate, Director, Channel, Memory, Scenario, Heartbeat, Body, approval, or physical-action authority; and
- no setup tool named by the permission catalog becomes implemented in this story.

The additive principal is **Agent Client**. It is derived from a verified active Agent Connection and exists only for one request, one Agent Operation, and the connection's single World. It is neither a User nor an existing Service Principal and cannot be substituted for an existing principal kind. Possessing a credential alone is insufficient: authorization is the intersection of current credential validity, Active connection state, exact World match, an explicitly granted permission, an implemented operation, the Connection Owner's current authority for the equivalent Animates web operation, and RLS.

The MCP surface is a stateless, JSON-only Streamable HTTP endpoint at exactly `POST /mcp`. It issues no protocol session identifier, stores no MCP lifecycle session, and independently authenticates and authorizes every POST. The server supports protocol initialization and the built-in Connection Introspection tool, but advertises no capability that this story does not implement. `GET /mcp` returns `405 Method Not Allowed` and never opens an SSE stream.

### Scope delivered by this design

- maker-facing connection creation, history, manifest, rotation, and revocation surfaces;
- a closed six-item setup permission catalog, with every item unselected by default;
- current availability reporting independent of grant state;
- finite-lived opaque static bearer credentials whose raw values are never persisted or recoverable;
- a stateless JSON-only MCP Streamable HTTP boundary at `POST /mcp`, with request-scoped SDK dispatch and one built-in Connection Introspection operation;
- one-time credential display and manual Kiro configuration instructions using an environment variable and static request header;
- current-owner authority checks and a distinct transaction-local Agent Client context;
- forced-RLS policies, operation-specific safe projections, lifecycle/security events, and restart restoration; and
- future-facing interfaces that later setup-tool stories must use for Review Requests and Device Checks.

The six setup permissions are grantable now, but their corresponding Agent Operations are all `Unavailable` until later stories implement and register them. Connection Introspection is built in and is not a seventh setup permission. It returns only the requesting connection's current Access Manifest.

MCP OAuth onboarding is deferred to a planned story in the Animates MCP epic. This design does not prescribe that future story's architecture.

### Research findings and protocol constraints

Streamable HTTP permits a server to omit session management, requires the negotiated `MCP-Protocol-Version` on later HTTP requests, and requires a bounded error for an invalid or unsupported supplied version ([MCP Streamable HTTP transport](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)). MCP initialization is the first conforming client-server interaction and negotiates version, implementation identity, and capabilities before normal operation ([MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)). Animates applies these protocol rules without deriving authority from protocol state.

The public MCP resource is exactly `POST /mcp` over HTTPS. It returns JSON only, opens no SSE stream, sends no server-initiated request or notification, and never issues `MCP-Session-Id`. Every POST creates an isolated request lifecycle and independently validates its single bearer credential, route binding, protocol envelope, current Agent Connection, current owner authority, exact World, and requested operation. Request correlation uses an application-generated log correlation ID that is never returned as protocol session authority.

The implementation pins exact `@modelcontextprotocol/sdk` version `1.32.2`, the reviewed npm release selected for this story ([npm package metadata](https://registry.npmjs.org/@modelcontextprotocol%2Fsdk/1.32.2)). Version 1.32.2 is newer than the 1.26.0 patch for GHSA-345p-7cg4-v4c7/CVE-2026-25536. That advisory describes cross-client response or notification misrouting when a Streamable HTTP transport or MCP server instance is shared across clients with overlapping JSON-RPC identifiers ([official TypeScript SDK advisory](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-345p-7cg4-v4c7)). Animates uses the SDK protocol schemas with request-scoped dispatch. Each HTTP request gets a fresh `McpServer`/`Server` and fresh stateless `StreamableHTTPServerTransport`, or an equivalently isolated adapter with no shared protocol routing state. The request closes and disposes them. No SDK server or transport instance is reused across requests or clients.

Kiro's current MCP configuration supports remote server URLs, static `headers`, and `${VARIABLE_NAME}` expansion in configuration values. Saving changed configuration reconnects the server ([Kiro MCP configuration](https://kiro.dev/docs/mcp/configuration/)). The one-time setup result therefore shows this configuration, with the raw secret held in `ANIMATES_AGENT_TOKEN` rather than committed in the JSON file:

```json
{
  "mcpServers": {
    "animates": {
      "url": "https://animates.world/mcp",
      "headers": {
        "Authorization": "Bearer ${ANIMATES_AGENT_TOKEN}"
      }
    }
  }
}
```

The instructions tell the maker to store the value in a secret or environment variable, keep it out of committed configuration, reload changed environment or configuration values, and reconnect the MCP client. Animates cannot recover or redisplay the credential if the response is lost.

Supabase Auth remains the human identity provider. A valid Supabase user session token is rejected at `/mcp`: accepting it would collapse the broad authority of an Interactive User into delegated Agent Client authority and bypass the connection's one-World grant. The `/mcp` route recognizes only the dedicated opaque Agent Connection credential format and verifies its server-side metadata. Because the credential is opaque, it carries no trusted World, permission, role, or resource claim. Its use is restricted to the canonical `/mcp` route by server routing and persisted credential metadata.

Content derived from external sources was rephrased for compliance with licensing restrictions.

### Key design decisions

| Decision | Choice | Rationale |
|---|---|---|
| Principal model | Add `agent_client`; do not insert an Agent Connection into `app_user` or `service_principal` | Prevents accidental inheritance of human, background-worker, or gateway policy. |
| Connection lifecycle | Create directly as `Active` in one confirmed web transaction | Matches the static-credential flow and removes any separate activation state or exchange. |
| MCP transport | Streamable HTTP at exactly `POST /mcp`; JSON only; `GET /mcp` is 405; no SSE, server-initiated messages, or `MCP-Session-Id` | Keeps every request independently authenticated, horizontally replaceable, and free of sticky protocol state. |
| MCP SDK | Pin `@modelcontextprotocol/sdk` at exact `1.32.2`; create fresh server and stateless transport instances per request | Uses reviewed schemas while preventing cross-client routing state and JSON-RPC ID collisions from crossing requests. |
| Human and agent credentials | Supabase Auth authenticates the confirming User; Animates generates a separate opaque static Agent Connection credential | Preserves human identity while preventing a human session token from becoming delegated one-World agent authority. |
| Scope | Persist one non-null `environment_id` per Agent Connection | Makes wildcard, all-World, multi-World, and organization scope structurally incapable of granting access. |
| Credential storage | Generate at least 256 random secret bits; persist a non-secret lookup ID, server-peppered keyed digest, route binding, and lifecycle metadata only | Supports verification, rotation, and revocation without storing a recoverable bearer secret. |
| One-time delivery | Return the raw credential only from the original successful post-commit response; retries return metadata without the secret | Prevents recovery or redisplay while making response loss explicit and recoverable through a fresh rotation. |
| Permission model | Closed catalog plus a separate runtime operation registry | A permission can remain Granted while its operation is Unavailable; grants never imply implementation. |
| Owner authority | Re-read active Membership and current role inside every Agent Request transaction | Role removal or downgrade affects the next request without credential replacement. |
| Denial privacy | One constant-shape authorization path, one serialized denial, and a response-time gate | Makes inaccessible and nonexistent World denials testably identical at the application boundary without claiming control of public-network latency. |
| Review approval | Immutable proposal revision and exact approval binding | Changed values invalidate stale approval; only the originating Agent Operation can submit a new proposal. |
| Audit | Append-only Security Events with per-connection sequence and idempotency keys | Gives deterministic ordering and exactly-once lifecycle history. |

## Architecture

### Context and trust boundaries

```mermaid
flowchart LR
    Agent[MCP-compatible agent]
    Browser[Maker browser]
    Auth[Supabase Auth]
    App[Existing ECS Express Mode web/API service]
    Web[Agent access web APIs]
    MCP[POST /mcp JSON resource]
    Policy[Agent authorization policy]
    Runner[Agent tenant transaction runner]
    DB[(Supabase PostgreSQL with forced RLS)]

    Browser <-->|sign in| Auth
    Browser <-->|create, display once, inspect, rotate, revoke| Web
    Web --> App
    Agent -->|one static Bearer credential per POST| MCP
    MCP --> App
    App --> Policy
    Policy --> Runner
    Runner -->|SET LOCAL verified agent context| DB
```

The browser remains the only place where a User creates a connection, chooses permissions, confirms setup, starts rotation, or revokes access. The MCP endpoint is a resource endpoint, not an alternate administration interface. The raw Agent Connection credential is created by the Hosted Web Service during the confirmed transaction, shown in the successful response after commit, and manually configured in the MCP client.

### Direct Active connection creation

```mermaid
sequenceDiagram
    participant U as Administrator browser
    participant A as Animates web/API service
    participant P as PostgreSQL

    U->>A: Start setup
    A-->>U: Empty form, six unchecked permissions, expiry bounds, revocation notice
    U->>A: Name, one World, explicit grants, expiry
    A-->>U: Final confirmation summary with timezone
    U->>A: Confirm with one-use submission identifier
    A->>P: BEGIN; lock current Membership and World
    A->>A: Generate lookup ID and 256-bit secret; derive keyed digest
    A->>P: Insert Active connection, exact grants, credential metadata, created event, activated event
    A->>P: COMMIT
    A-->>U: One response containing raw credential and setup instructions
```

The server renders every permission exactly once and unselected. It trims the name and enforces 1–100 characters. It validates that the selected World exists in the current Administrator's Organization, that the permission set is non-empty and contains only catalog values, and that expiry falls inclusively between 60 seconds and 30 days after credential creation. It does not trust submitted owner, Organization, role, availability, or lifecycle fields.

The final confirmation summary repeats the trimmed name, exactly one World, selected permissions, and expiry date, time, and timezone. Confirmation carries a server-generated `setup_submission_id`. The creation transaction locks the current Membership and World and rechecks Administrator authority. A unique constraint on the submission identifier makes browser/network retries idempotent: the original committed request may contain the raw credential; any retry or later lookup returns the created connection metadata with the raw credential omitted.

The service generates the secret inside the creation transaction and retains it only in request-local memory. It inserts the Active connection, exact grant rows, one credential metadata row, one connection-created event, and one connection-activated event atomically. The activated event follows the created event in per-connection sequence order and is the state-bearing event for `Active`. If any validation or write fails, the transaction rolls back, request memory containing the secret is cleared, and no raw credential is returned. After commit, the service sends the raw credential once with `Cache-Control: no-store`. If delivery is interrupted, committed validity remains, but no endpoint or persisted value can reconstruct, redisplay, or reissue the secret; an Administrator must perform a fresh rotation.

### Stateless MCP transport and lifecycle

The Hosted Web Service exposes one Streamable HTTP resource route at exactly `POST /mcp` over HTTPS. `GET /mcp` returns `405 Method Not Allowed` with `Allow: POST`; the route never opens an SSE response, never advertises or sends server-initiated messages, and never emits `MCP-Session-Id`. Each POST is a complete request lifecycle: validate public request bounds, extract exactly one credential, authenticate, validate protocol shape, create request-scoped protocol objects, dispatch at most one JSON-RPC message, serialize one JSON response when the message expects one, close and dispose the protocol objects, and release the request. ECS replacement or concurrent load therefore requires no protocol-session restoration or sticky routing.

The route enforces these public-boundary checks before Agent Client tenant access:

1. require HTTPS as established by the trusted load balancer forwarding context; reject direct or untrusted downgrade assertions;
2. accept only `POST`, `Content-Type: application/json`, UTF-8 JSON, one non-batch JSON-RPC message, and an `Accept` header that lists both `application/json` and `text/event-stream` as required from a Streamable HTTP client, while always selecting `application/json` for the response;
3. enforce a Fastify raw-body limit of 1 MiB, bounded header lengths, bearer-token length, JSON nesting, method/name lengths, and operation-specific argument schemas before dispatch;
4. validate `Host` against the configured public origin and, when `Origin` is present, require an exact configured allowed origin, rejecting `null`, wildcard, malformed, and unlisted origins;
5. inspect raw HTTP header entries before framework normalization and accept the Connection Credential only from exactly one `Authorization` header whose value contains exactly one case-sensitive `Bearer` scheme followed by exactly one non-empty token and no comma-list or extra authentication value;
6. require the credential metadata's canonical route binding to equal `/mcp` and invoke the verifier only for that route; and
7. omit bearer values, request bodies, private identifiers, and sensitive parser details from access logs and errors.

MCP lifecycle handling remains stateless:

- `initialize` is the first interaction required of a conforming client. The request declares a protocol version and client capabilities. Animates accepts a configured finite set of reviewed protocol versions, returns the selected supported version and implementation identity, and advertises only `tools`, without list-change notifications. It advertises no resources, prompts, logging, sampling, elicitation, tasks, subscriptions, SSE, or server-initiated capability.
- `notifications/initialized` must carry the selected `MCP-Protocol-Version`, is schema-validated, and is acknowledged with HTTP `202 Accepted` and no JSON body. It creates no durable row, memory entry, session map, or server/transport object that survives the request.
- `ping`, `tools/list`, and `tools/call` are operation-phase messages. Every POST after the initialize response, including `notifications/initialized`, must carry `MCP-Protocol-Version` equal to a currently supported protocol version. A missing, malformed, or unsupported version receives the documented bounded protocol/HTTP failure. No remembered negotiated-version state is consulted.
- `tools/list` returns only `animates_access_manifest`, which implements Connection Introspection in this story. `tools/call` accepts only that exact registered name and an empty argument object. Unknown methods, tools, capabilities, notifications, client-sent JSON-RPC responses, and batch messages fail without World data or operation effects.

Initialization does not grant authority. Every request still rechecks the static credential, route binding, connection state, exact World, current owner authority, and operation. Contract tests execute the complete initialize → initialized → operation sequence and separately verify the bounded behavior for operation-phase messages that do not follow the conforming client sequence. No test or authorization rule depends on in-memory lifecycle state.

### Request-scoped MCP SDK isolation

The application pins `@modelcontextprotocol/sdk` to exact version `1.32.2` and uses its protocol schemas at the HTTP boundary. A `McpRequestDispatchFactory` creates a fresh server/protocol dispatcher and a fresh stateless Streamable HTTP transport for each POST, with `sessionIdGenerator: undefined`, or creates an adapter that provides the same one-request isolation without mutable SDK routing state. Tool definitions are immutable application metadata copied into the request-scoped server; handler closures capture only the current verified request context.

No `McpServer`, lower-level `Server`, `StreamableHTTPServerTransport`, handler extra, abort controller, or protocol callback survives or is shared with another request. Disposal runs in `finally` after success, notification acknowledgement, parse error, authorization denial, handler failure, or client cancellation. If disposal cannot be established, the objects are abandoned rather than pooled and no later request can access them.

Concurrency tests send authenticated requests from different Agent Connections at the same time with identical and overlapping JSON-RPC IDs. They assert that response IDs and bodies, authorization/RLS context, errors, aborts, and disposal remain request-local. Because no notifications or server-initiated features are advertised, tests instrument every outbound channel and fail if a request emits progress, logging, list-change, sampling, elicitation, or another unsolicited message.

### Static credential format, storage, and one-time delivery

A Connection Credential has a versioned opaque format containing:

- a fixed format/version prefix;
- a random non-secret lookup identifier; and
- a base64url-encoded cryptographically secure random secret containing at least 256 generated entropy bits.

The database stores the lookup identifier, credential generation, issue and expiry times, canonical route binding `/mcp`, invalidation time, and a fixed-length HMAC-SHA-256 digest derived with an application pepper stored outside PostgreSQL. It stores no raw secret, reversible encryption, suffix, prefix suitable for authentication, or other representation from which Animates can recover the credential. The raw value is excluded from URLs, `Location` headers, persisted records, later web views, Access Manifests, World views, Security Events, logs, telemetry, traces, and error responses.

Verification parses and bounds the token before cryptographic work, looks up the metadata by non-secret identifier, computes the keyed digest, and compares fixed-length bytes in constant time. An unknown lookup identifier uses a fixed dummy digest and the same comparison path. Format, digest, route, generation, invalidation, connection state, and expiry checks all fail closed. Authentication throttling limits online guessing without logging tokens.

The successful creation or rotation handler keeps the raw secret in a non-serializable request-local holder until commit. Only the original handler may consume that holder to create the one-time JSON response. The holder is cleared immediately after serialization attempt or any failure. The response uses `Cache-Control: no-store`, `Pragma: no-cache`, and `Referrer-Policy: no-referrer`; the browser keeps it only in ephemeral component state and clears it on navigation or reload. Idempotency records retain only request identifiers and committed result identifiers, never the secret. A retried request returns `credential: omitted` plus instructions to rotate if the original value was lost.

### Agent Request authorization and transaction sequence

Every `POST /mcp` request carries the bearer credential and is independently authenticated. The route verifies the credential's persisted `/mcp` binding before protocol dispatch. It then invokes an additive `AgentTenantTransactionRunner` that performs current authorization, context establishment, the operation, and success bookkeeping on one checked-out PostgreSQL connection.

```mermaid
sequenceDiagram
    participant C as MCP client
    participant A as Agent request runner
    participant P as PostgreSQL

    C->>A: one Authorization header, Bearer credential, protocol request
    A->>P: BEGIN
    A->>P: verify digest; lock current credential, connection, owner Membership, World
    alt credential invalid
        A->>P: ROLLBACK
        A-->>C: generic 401
    else credential verified but Effective Authorization denied
        A->>P: append non-secret denial event
        A->>P: COMMIT
        A-->>C: generic 403, equalized for World denial
    else Effective Authorization succeeds
        A->>P: SET LOCAL agent_client, organization, one World, operation
        A->>P: validate runtime context again
        A->>P: execute registered operation under RLS and safe projection
        A->>P: update last successful use
        A->>P: COMMIT
        A-->>C: operation response
    end
```

The authorization linearization point is the locked committed database snapshot used to validate the credential generation, Agent Connection, owner Membership, role, World, permission, and operation registry entry. Revocation, rotation, Membership, or role changes that commit before this point affect the request. A lifecycle or authority change that orders after an already linearized request applies to every later request; it does not retroactively undo the in-flight decision.

Effective Authorization for a setup operation requires all of the following:

1. valid request framing and exactly one syntactically valid Animates Agent Connection credential;
2. matching digest and `/mcp` route binding for a current, non-invalidated generation before expiry;
3. an Active Agent Connection;
4. the connection's active Organization and exact active World;
5. an active Connection Owner Membership in that Organization;
6. the owner's current role satisfying the equivalent existing Animates web operation;
7. one requested Agent Operation registered by the server;
8. exactly one required Setup Permission, present in the current grant rows;
9. `Implemented` current availability for that operation; and
10. valid transaction-local Agent Client context and RLS authorization.

Connection Introspection uses the same credential, connection, World, transaction, and RLS checks, but it requires no setup permission. Its owner-authority rule is the existing web manifest rule: the Connection Owner must retain a current active Membership, with no additional setup-operation role requirement. It reads only the requesting connection. A Revoked or Expired connection cannot introspect itself. Every successful Agent Request, including introspection, commits `last_successful_use_at` before success is returned.

### Equalized inaccessible/nonexistent World denial

The service must not reveal whether an out-of-scope World exists. It never looks up a caller-supplied World merely to classify denial. The request runner:

1. parses a valid UUID into a fixed 16-byte buffer, or uses a fixed zero buffer plus an invalid flag;
2. loads only the authenticated connection's persisted one-World scope as part of the same fixed-shape authorization query;
3. compares requested and scoped UUID buffers with a constant-time byte comparison and folds parse validity into the same final decision;
4. executes the same denial-event insert shape for every post-verification World denial, using only `scope_denied` and never the requested World's existence or identifier;
5. serializes one immutable 403 response template with one application error code and message; and
6. releases the response through a monotonic response-time gate.

The gate has a configured floor and fixed-size deadline buckets. For example, with a 100 ms floor and 25 ms buckets, the response is released at the first bucket deadline at or after the floor and completed authorization work. The floor is set above the measured local p99 of this fixed query path and monitored; an over-floor request moves to the next bucket rather than returning immediately. No random delay is used.

For requests that differ only by inaccessible versus nonexistent valid World identifier, the application emits the same HTTP status, fixed headers, content length, error code, message, serialized body bytes, denial category, and release-deadline algorithm. Dynamic `Date`, trace, and server-timing headers are omitted from this denial. The design does not claim control over TLS records, proxies, routing, client clocks, or public-network latency.

### Permission catalog and operation availability

The closed catalog is:

- `inspect_world_setup`
- `inspect_registry`
- `draft_device_model`
- `draft_device_setup`
- `draft_mate_onboarding`
- `request_device_check`

A startup assertion compares the application catalog with the database constraint/seed and refuses startup on drift, duplicates, missing values, or extra values. The operation registry is separate:

```ts
type SetupPermission =
  | "inspect_world_setup"
  | "inspect_registry"
  | "draft_device_model"
  | "draft_device_setup"
  | "draft_mate_onboarding"
  | "request_device_check";

type AgentOperationDefinition = Readonly<{
  operation: string;
  requiredPermission: SetupPermission;
  equivalentWebOperation: string;
  minimumOwnerRole: "administrator" | "operator" | "observer";
  availability: "implemented" | "unavailable";
  projectSafeResponse: (authorizedRows: unknown) => unknown;
}>;
```

This story registers no setup operation as implemented. The Access Manifest still reports each granted permission and its current availability independently. Unknown permission or operation values fail closed. Wildcard or aggregate scope assertions are rejected and never add authority.

### Rotation, expiry, and revocation

Rotation starts only from the Animates web application. The maker reviews the same connection, grants, and World, chooses a new expiry, and explicitly confirms with a server-generated `rotation_request_id`. The transaction locks the connection and the Administrator's current Membership, rejects Revoked connections, generates a replacement secret with at least 256 entropy bits, inserts its metadata, invalidates every prior generation, updates the connection's credential expiry, and appends exactly one credential-rotated event. It preserves the Connection Identifier, owner, Organization, World, grants, creation time, and `last_successful_use_at`.

A unique rotation request identifier makes retry behavior deterministic. The original successful post-commit response may display the replacement raw credential once. A retry returns rotation metadata with the secret omitted. Any failure before commit rolls back replacement metadata, invalidation, expiry update, and event; the previously committed credential remains valid until its prior expiry, and no replacement raw credential is revealed. If the successful response is lost, the new credential remains authoritative and prior credentials remain invalid; the maker must start another fresh rotation.

At `now >= expires_at`, every request rejects the credential. The first expiry-finalization transaction locks the connection, changes its state to Expired, invalidates current credentials, and appends exactly one connection-expired event under an idempotency key before reporting lifecycle finalization. If event persistence fails, the previous lifecycle row remains committed, but the timestamp guard still denies access. Current manifest reads first finalize time-derived expiry; if finalization cannot commit, the web view marks the current manifest unavailable rather than showing an Active state as current.

Revocation locks the connection and atomically sets Revoked, invalidates all credential generations, and appends exactly one connection-revoked event. Repeated revocation uses the lifecycle idempotency key and changes nothing. Revocation never needs the Agent Connection credential. A Revoked connection cannot rotate or renew. Reconnecting the same named agent creates a new Agent Connection and identifier.

On restart, the service loads persisted connection, credential, grant, and Security Event records. It verifies that the latest state-bearing event agrees with the persisted state and overlays the timestamp expiry guard before accepting requests. It restores no credential or authorization authority from memory, caches, or protocol history.

### Review Request approval contract for later tools

No setup tool is implemented here, but every future proposal operation must use this contract:

- a Review Request is immutable after submission and records the originating Agent Operation, Agent Connection, World, affected targets, canonical current values, canonical proposed values, and proposal revision/digest;
- before persistence or display, an operation-specific allowlist projects current and proposed values and rejects any Sensitive Configuration, credential, private installation detail, or unrelated tenant field;
- the web page displays the requesting MCP Agent, affected World, originating operation, affected targets, safe current values, safe proposed values, and authorized human decision controls, then sends the displayed request ID, revision, and digest with the decision;
- the approval transaction locks the Review Request and rechecks that its status is `awaiting_decision` and that the requesting agent, World, targets, current values, proposed values, revision, and digest still match;
- any mismatch or `superseded` status rejects the prior approval and applies no setup change;
- a stale approval attempt never clones, edits, or automatically replaces the request; and
- only a fresh call to the originating Agent Operation may submit changed values, atomically mark the earlier request `superseded`, and create a new proposal with a new identifier.

An MCP Agent can propose through a later implemented operation but can never decide or apply its Review Request. The same exclusion applies to Device Check approval and Human Approval. `draft_mate_onboarding` will be limited to one new Mate and cannot edit existing continuity. `request_device_check` will be limited to one Installed Device and one capability and cannot approve or execute the check.

## Components and Interfaces

### Animates web access management

The existing owned-World page gains an **Agent access** section rather than a separate application. It contains:

- a connection list showing Active, Revoked, and Expired current and historical entries;
- a creation form with separate agent name, exactly-one-World selector, six initially unchecked permission controls, timezone-aware expiry control, and revocation notice;
- a confirmation view that repeats the trimmed name, World, selected permissions, expiry date/time/timezone, and the fact that grants do not approve changes or actions;
- a one-time credential result with copy control, non-recovery warning, `ANIMATES_AGENT_TOKEN` instructions, static-header Kiro example, committed-secret warning, and reload/reconnect instruction;
- a current Access Manifest view with exactly `Never used` when `last_successful_use_at` is absent and an explicit unavailable state when current data cannot be loaded;
- rotation and revocation controls available only under current Interactive User authorization; and
- Security Events in ascending `(event_time, sequence)` order.

Connection creation, grant review, rotation, revocation, Review Request decisions, Device Check approval, and Human Approval have no MCP equivalents. Creating or replacing authority requires a current active Administrator Membership. A Connection Owner with a current active Membership can view the owned connection manifest; another current Administrator in the Organization may inspect and revoke Organization-owned connections.

### Web lifecycle API

The web API accepts a verified Supabase User session only on maker-facing routes. It maps the verified subject to the internal User and current Membership and never accepts submitted owner or Organization authority.

```ts
type ConfirmAgentConnectionInput = Readonly<{
  setupSubmissionId: string;
  agentName: string;
  environmentId: string;
  permissions: readonly SetupPermission[];
  credentialExpiresAt: string;
}>;

type OneTimeCredentialResponse = Readonly<{
  connectionId: string;
  credentialExpiresAt: string;
  rawCredential:
    | Readonly<{ status: "display_once"; value: string }>
    | Readonly<{ status: "omitted"; reason: "already_delivered_or_unavailable" }>;
  setupInstructions: Readonly<{
    environmentVariable: "ANIMATES_AGENT_TOKEN";
    endpoint: "https://animates.world/mcp";
    authorizationHeaderTemplate: "Bearer ${ANIMATES_AGENT_TOKEN}";
    keepOutOfCommittedConfiguration: true;
    reloadAndReconnect: true;
  }>;
}>;
```

Creation and rotation handlers return the `display_once` variant only from the original successful request after commit. Reloads, retries, subsequent GETs, manifests, history, and errors use the omitted variant or contain no credential field. All maker responses and application logs pass explicit redaction serializers.

### MCP protocol adapter

The adapter provides:

- Streamable HTTP at exactly `POST /mcp`, with JSON responses only;
- `405 Method Not Allowed` for `GET /mcp`, no SSE, no server-initiated message path, and no issued `MCP-Session-Id`;
- strict extraction from one raw `Authorization` header containing one `Bearer <credential>` value;
- HTTPS, canonical Host, conditional Origin, media-type, Accept, body-size, header/token, JSON-depth, message-shape, and argument-schema bounds;
- persisted `/mcp` route-binding verification for the opaque credential;
- lifecycle dispatch for `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call` only;
- required supported `MCP-Protocol-Version` on `notifications/initialized` and every operation-phase request;
- fixed generic 401 responses for absent, malformed, unknown, expired, revoked, wrong-kind, or wrong-route credentials;
- fixed generic 403 responses for a verified credential that lacks effective operation authority; and
- one `animates_access_manifest` tool that implements Connection Introspection and returns the current Access Manifest.

The 401 may carry the fixed challenge `WWW-Authenticate: Bearer`; it includes no dynamic tenant, World, connection, permission, or operation detail.

The adapter uses protocol schemas from exact `@modelcontextprotocol/sdk@1.32.2`, but it does not expose SDK transport objects to authorization or tenant repositories. `McpRequestDispatchFactory.create()` returns a request-owned dispatcher, server/protocol instance, and stateless transport with no session ID generator. The Fastify request calls it once and closes it once in `finally`; application startup contains no singleton MCP server or transport.

```ts
interface McpRequestDispatchFactory {
  create(input: Readonly<{ correlationId: string }>): McpRequestDispatch;
}

interface McpRequestDispatch {
  handle(input: Readonly<{
    rawAuthorizationHeaders: readonly string[];
    protocolVersionHeader: string | undefined;
    forwardedProtocolFromTrustedProxy: string | undefined;
    hostHeader: string | undefined;
    originHeader: string | undefined;
    acceptHeader: string | undefined;
    contentTypeHeader: string | undefined;
    canonicalPath: string;
    body: unknown;
  }>): Promise<Readonly<{
    statusCode: number;
    headers: Readonly<Record<string, string>>;
    body?: unknown;
  }>>;
  close(): Promise<void>;
}
```

The protocol adapter never derives tenant authority from SDK state. After header parsing it passes the raw bearer token and canonical path to the Agent Request runner for in-transaction verification. The raw value is dropped immediately after verification. Logs receive only a correlation ID and, after successful verification, the Connection Identifier. No protocol state, negotiated-version map, request-ID map, or SDK object is shared across requests.

### Agent connection service

Responsibilities:

- validate setup input and current Administrator authority;
- generate the raw credential and nonrecoverable metadata;
- create one Active connection, exact grant rows, credential metadata, and created/activated events atomically;
- enforce one-time response semantics through unique setup and rotation request identifiers without storing the raw credential;
- rotate and revoke atomically;
- derive and finalize Expired state from time;
- generate maker and agent Access Manifests from current data; and
- append exactly-once lifecycle Security Events.

All lifecycle methods accept an Interactive User context from the existing authentication service. No method accepts owner, Organization, role, state, or current authority as trusted request data.

### Agent credential generator and verifier

```ts
type GeneratedAgentCredential = Readonly<{
  rawCredential: string;
  lookupId: string;
  keyedDigest: Uint8Array;
  entropyBits: number;
}>;

type VerifiedAgentCredential = Readonly<{
  connectionId: string;
  credentialId: string;
  generation: number;
  expiresAt: string;
  routeBinding: "/mcp";
}>;

interface AgentCredentialService {
  generate(): GeneratedAgentCredential;
  verifyInTransaction(input: Readonly<{
    bearerToken: string;
    canonicalPath: "/mcp";
    now: Date;
  }>): Promise<VerifiedAgentCredential>;
}
```

`generate()` obtains at least 32 random bytes from the platform cryptographic random source. The implementation validates token shape and maximum length before deriving the keyed digest. Invalid lookup IDs still execute a dummy fixed-length digest comparison. It returns no Organization, World, permission, or role from token contents; those values come only from the persisted Agent Connection.

### Effective authorization evaluator

```ts
type AgentRequest = Readonly<{
  requestedWorldId: string;
  operation: string;
}>;

type EffectiveAgentAuthorization = Readonly<{
  connectionId: string;
  ownerUserId: string;
  organizationId: string;
  environmentId: string;
  operation: string;
  requiredPermission?: SetupPermission;
}>;
```

The evaluator runs inside the request transaction. It reads and locks the current connection, credential generation, owner Membership, Organization, and World; consults the immutable operation registry; verifies the grant when one is required; and returns only one Organization, one World, and one operation. Any unknown or inconsistent value is denial, not fallback.

### Agent tenant transaction runner

The accepted `VerifiedPrincipalContext` gains a fourth discriminant:

```ts
type AgentClientContext = Readonly<{
  principalId: string; // Agent Connection ID
  principalType: "agent_client";
  organizationId: string;
  environmentIds: readonly [string];
  operation: string;
}>;
```

`AgentTenantTransactionRunner` differs from the existing runner because credential resolution and current authority evaluation occur in the same database transaction that establishes context. It sets `SET LOCAL ROLE dead_reckoning_runtime`, then transaction-local principal ID/type, Organization, a one-element World array, and operation. The extended `app.validate_runtime_context()` rechecks that:

- the principal ID identifies the same Active Agent Connection;
- Organization and sole World match persisted ownership;
- the connection is not time-expired or revoked;
- the owner still has an active Membership and sufficient current role;
- the operation is registered, available, and maps to the required granted permission; and
- no Organization Role is asserted for the non-human Agent Client principal.

Only after validation does the runner bind tenant repositories. Commit, rollback, callback failure, cancellation, and connection release deactivate repositories and clear `SET LOCAL` state exactly as the accepted runner does. A pooled connection with absent, malformed, stale, or prior Agent Client context receives no tenant rows.

### RLS and safe projection layer

RLS helpers add an explicit `agent_client` branch; they do not treat every non-interactive principal as a Service Principal. Agent policies require all of:

- `current_principal_type() = 'agent_client'`;
- current principal ID equals the connection ID;
- Organization and one World match the connection;
- `app.current_operation()` equals the registered one-operation context; and
- an operation-specific policy permits the table and action.

The runtime role receives no broad new DML grants. Each later setup operation must add only the table/function grants and `USING`/`WITH CHECK` policy it needs. In this story, Agent Client access is limited to a narrow function or view that projects its own connection and grant rows for introspection; credential rows and Security Event rows are not directly readable by an Agent Client. Direct registry or World-table access is not granted merely because an inspect permission exists. The Hosted Web Service never returns a PostgreSQL connection string, runtime credential, migration credential, or database proxy capability to an MCP Agent; all Agent Client data access passes through the authenticated application transaction runner.

Every implemented operation must define a Setup Safe Projection as an explicit field allowlist. Projection begins from authorized rows and recursively constructs a new DTO; it never removes fields from an already broad object. Tests place canaries in direct, nested, aliased, and referenced sensitive fields. Excluded fields include credentials and digests, secret references, RTSP/private network addresses, physical installation details, signed URLs, raw provider configuration, unrelated Membership data, internal denial rules, and transaction context.

### Access Manifest projector

```ts
type AccessManifest = Readonly<{
  generatedAt: string;
  connectionId: string;
  agentName: string;
  world: Readonly<{ id: string; name: string }>;
  state: "active" | "revoked" | "expired";
  createdAt: string;
  credentialExpiresAt: string;
  revokedAt: string | null;
  lastSuccessfulUseAt: string | null;
  lastSuccessfulUseLabel: string;
  permissions: readonly Readonly<{
    id: SetupPermission;
    grant: "granted";
    availability: "implemented" | "unavailable";
  }>[];
  approvalsGranted: false;
}>;

type MakerAgentConnectionView = Readonly<{
  manifest: AccessManifest;
  owner: Readonly<{ userId: string; displayName: string | null }>;
  revocationControlAvailable: boolean;
  securityEvents: readonly unknown[];
}>;
```

The projector sets `lastSuccessfulUseLabel` to exactly `Never used` if and only if `lastSuccessfulUseAt` is absent; otherwise it renders the committed timestamp. Creation leaves both values absent/`Never used`, and rotation preserves them unchanged. The maker view adds the Connection Owner, revocation control, and Security Events after current Interactive User authorization. The MCP projection is the base manifest only: it returns the requesting connection and excludes owner details, management controls, and Security Events. Both projections use latest committed rows and the current operation registry and include generation time. A failed current read returns an explicit unavailable state in the web application; cached data is not labeled current.

### Security event service

Security Events are factual authorization records, not an event-sourced replacement for connection rows. Event kinds include connection created, activated, rotated, revoked, expired, and request denied. Each records actor kind/ID when known, non-secret category/outcome, immutable event time, and a per-connection sequence. Lifecycle methods use deterministic idempotency keys such as `(connection_id, lifecycle_version, event_kind)` so a successful transition has exactly one event. Denials after successful credential verification commit one event before the response. Invalid-credential attempts use redacted aggregate operational metrics because no connection can be safely attributed.

Created and activated events commit in the same creation transaction with consecutive sequence values; activated is the first state-bearing event. Rotation does not change connection state. Revoked and expired are state-bearing. Restart restoration orders by sequence, verifies state-bearing progression, and derives current state from the greatest committed state-bearing sequence before applying the expiry-time guard.

### Future Review Request policy port

```ts
interface AgentReviewRequestPort {
  submitFromOriginatingOperation(input: Readonly<{
    connectionId: string;
    operation: string;
    environmentId: string;
    affectedTargets: readonly unknown[];
    currentValues: unknown;
    proposedValues: unknown;
  }>): Promise<Readonly<{ reviewRequestId: string; revision: number; digest: string }>>;

  decideAsInteractiveUser(input: Readonly<{
    reviewRequestId: string;
    expectedRevision: number;
    expectedDigest: string;
    approve: boolean;
  }>): Promise<void>;
}
```

This port has no Agent Operation caller in this story. It has no method that lets an Agent Client decide or apply a request and no method that creates a replacement from a stale decision.

## Data Models

All tenant-owned tables carry non-null `organization_id` and `environment_id`, use UUID identifiers and UTC timestamps, have composite same-scope references, and enable and force RLS. Raw credentials are never stored.

### Agent authority records

| Table | Key fields | Invariants and use |
|---|---|---|
| `agent_connection` | `id`, `organization_id`, `environment_id`, `owner_user_id`, `agent_name`, `state`, `active_credential_expires_at`, `created_at`, `revoked_at`, `last_successful_use_at`, `lifecycle_version`, `setup_submission_id` | Exactly one World; trimmed name length 1–100; state is Active/Revoked/Expired; owner and World belong to the same Organization; unique setup submission ID gives secret-free retry behavior. Connection ID is the Agent Client principal ID. |
| `agent_connection_permission` | `organization_id`, `environment_id`, `connection_id`, `permission_id`, `granted_at` | Composite primary key prevents duplicates. Permission ID is constrained to the six closed values. At least one row must commit with creation. No wildcard value exists. |
| `agent_credential` | `id`, scope ownership, `connection_id`, `generation`, `lookup_id`, `token_digest`, `route_binding`, `issued_at`, `expires_at`, `invalidated_at`, `rotation_request_id` | Unique lookup ID and `(connection_id, generation)`; one current generation; digest and lookup metadata never enter manifests/events/logs; route is exactly `/mcp`; expiry is 60 seconds–30 days after issuance; unique rotation request ID gives secret-free retry behavior. |
| `agent_security_event` | `id`, scope ownership, `connection_id`, `sequence`, `event_time`, `event_kind`, `actor_kind`, `actor_id`, `outcome_category`, `lifecycle_version`, `idempotency_key` | Append-only. Unique `(connection_id, sequence)` and lifecycle idempotency key. Contains no credential material, payload secrets, requested foreign World identity, sensitive configuration, or internal transaction context. |

The keyed digest pepper is application secret material held outside PostgreSQL. Database backups alone cannot verify guesses without that pepper, and no persisted field can reconstruct the raw secret.

### Closed permission catalog and availability

The permission identifier domain contains exactly the six values in the requirements. A read-only catalog seed supplies stable labels and descriptions. The application startup assertion compares that seed with its TypeScript exhaustive set. Current availability comes from the operation registry rather than the grant table:

```text
Granted Permission Set  = persisted explicit permission rows
Permission Availability = whether one registered operation currently implements that permission
Effective Authorization = active connection ∩ current credential ∩ exact World ∩ grant ∩ current owner authority ∩ implemented operation
```

During this story, all six availability values are `Unavailable` and only Connection Introspection is callable.

### Lifecycle invariants

- Creation inserts one Active connection, all grant rows, one current credential generation, and exactly one created and one activated event in one transaction. Validation or write failure creates none.
- The raw credential is exposed only by the original successful creation response after commit. Retried or later responses omit it.
- Rotation inserts one replacement generation, invalidates all older generations, updates current expiry, preserves last successful use, and appends one rotation event atomically.
- Revocation sets Revoked, invalidates every generation, and appends one revocation event atomically and idempotently.
- Expiry authorization is derived from `now >= expires_at` even before Expired lifecycle finalization can commit.
- Latest committed state-bearing event and connection state must agree. Unknown or inconsistent state rejects requests.
- Reconnecting after revocation inserts a new connection; a revoked row never returns to Active.
- Lifecycle operations on one connection lock the same connection row. Concurrent outcomes are equivalent to one serial order.

### Principal and transaction context changes

The existing principal domain becomes:

```text
interactive_user | background_agent | environment_gateway | agent_client
```

`agent_client` is valid only when `environment_ids` has exactly one value, no Organization Role is present, the principal ID is an Agent Connection, and operation context matches one registered Agent Operation or Connection Introspection. Existing Service Principal tables and kind constraints remain unchanged.

### Access Manifest views

Database queries return a narrow manifest source row plus ordered grant rows. The application joins current availability from the immutable operation registry and emits one DTO. The MCP query predicate is fixed to `connection_id = current principal_id`; no caller-supplied connection ID can select another manifest. Revoked and Expired connections remain queryable only from authorized web history, not through invalid credentials.

### Review Request model reserved for later stories

Later setup-tool work may add `agent_review_request` and interactive approval records. Their required relational identity is:

```text
review_request(id, organization_id, environment_id, connection_id,
               originating_operation, revision, proposal_digest,
               affected_targets, current_values, proposed_values,
               status, created_at)
```

Proposal fields are immutable. Only an explicit changed proposal from the originating Agent Operation may atomically mark the earlier `awaiting_decision` row `superseded` and create a new row with a new identifier. Interactive approval stores the exact request ID, revision, digest, connection, World, targets, and values shown and requires the row still to be awaiting decision. A stale approval attempt never creates a replacement. This story creates no Review Request table or setup mutation because no proposal operation is implemented; the interface and invariants constrain later stories.

### Dependencies and version constraints

| Dependency | Decision | Verification |
|---|---|---|
| `@modelcontextprotocol/sdk` | Exact production dependency `1.32.2`; no caret, tilde, tag, or floating range | Lockfile and startup/build evidence show exactly 1.32.2. Dependency updates require advisory review plus protocol, concurrency, and Kiro interoperability suites. |
| Node.js crypto | Platform cryptographic random bytes and HMAC-SHA-256 with an externally supplied pepper | Unit tests assert 32-byte minimum randomness requests, fixed digest size, constant-time comparison path, and fail-closed pepper absence. |
| Fastify | Existing Hosted Web Service framework and route-level body/header controls | Local HTTP contract tests exercise raw duplicate-header detection, parser limits, HTTPS context, Origin validation, and method handling. |
| Supabase Auth | Human web authentication only | Tests reject valid Supabase User session tokens at `/mcp` and require a separately generated opaque Agent Connection credential. |
| Supabase PostgreSQL | Authoritative connection, grant, credential metadata, current Membership, RLS context, and Security Events | Existing migration/runtime-role integration suite remains the final tenant-isolation test. |
| Kiro IDE/CLI | Remote MCP client configured with static `headers.Authorization` and `${ANIMATES_AGENT_TOKEN}` | A smoke test with the current selected build completes initialization, introspection, rotation/reconnect, and revocation. |

### Risks and mitigations

| Risk | Mitigation and acceptance boundary |
|---|---|
| One-time response is lost after commit | Credential remains valid but unrecoverable; idempotent retry omits the secret and directs an Administrator to perform a fresh rotation. |
| Browser or middleware persists the raw token | Secret appears only in a no-store JSON body and ephemeral UI state; serializers, logs, traces, URLs, history, and browser persistence are tested with canaries. |
| Duplicate Authorization values are normalized ambiguously | Inspect raw header entries, require exactly one header and one bearer value, reject comma-lists and extra values before principal creation. |
| Static token is copied to the wrong destination | Setup instructions use an environment variable, warn against commits, and the server accepts the token only at the canonical HTTPS `/mcp` route. |
| A Supabase User session token is accepted as an agent credential | Distinct formats and verifier paths plus negative contract tests keep Interactive User and Agent Client credentials non-interchangeable. |
| Shared SDK state routes a response or error to another client when JSON-RPC IDs overlap | Fresh server and stateless transport per POST, `finally` disposal, no singleton protocol objects, and concurrent two-client collision tests. |
| Stateless handling cannot use remembered negotiation state | Initialization returns a deterministic supported version/capability set; every later POST supplies and validates `MCP-Protocol-Version`; no authorization decision depends on a protocol session. |
| A future developer enables SSE, sessions, or server-initiated features | Route contract rejects GET, emits JSON only and no session ID; capability snapshots and outbound-message instrumentation fail on unapproved behavior. |
| Credential database rows leak verification material | RLS excludes credential rows from agent and ordinary manifest access; projections omit lookup/digest fields; the pepper remains outside PostgreSQL. |
| Revocation, rotation, or role changes race a request | All operations lock the same authority rows and use one authorization linearization point, yielding an outcome equivalent to one serial order. |
| Safe projection misses a nested secret | Construct DTOs from explicit output allowlists and reject unknown fields; recursive generated canaries cover direct, nested, aliased, and referenced values. |
| Public endpoint parsing consumes excess resources | Method/content negotiation, exact Origin checks when present, 1 MiB body cap, bounded headers/JSON/method/arguments, authentication throttling, and no streaming response limit work per request. |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

The prework classified pure normalization, authorization, lifecycle, projection, and isolation logic as suitable for property-based testing. The reflection step consolidated overlapping criteria into nine independent properties. UI rendering, database transaction failure, protocol contracts, and restart behavior receive focused example or integration tests rather than weaker duplicate properties.

### Property 1: Connection setup normalizes to one explicit authority boundary

For any submitted connection setup and current ownership graph, the normalized command is valid if and only if the trimmed agent name contains 1 through 100 characters, the selection identifies exactly one existing World in the current Administrator's Organization, the expiry is inclusively from 1 minute through 30 days after credential creation, and the deduplicated permission set is a non-empty subset of the exact six-item catalog; every valid command contains exactly one owner, one Organization, one World, and exactly the permissions shown in its confirmation summary, while every invalid command produces neither authority nor credential output.

**Validates: Requirements 1.6, 1.7, 1.8, 1.9, 1.10, 1.11, 1.19, 1.23, 1.26, 1.27**

### Property 2: Credential lifecycle and one-time delivery are finite, atomic, and monotonic

For any valid connection and any sequence of create, original-response delivery, retry, reload, successful use, time advance, rotation, revocation, and injected pre-commit failure commands, a credential authenticates only while its connection is Active, its generation is current, its route binding is `/mcp`, and current time is earlier than expiry; creation and successful rotation request at least 256 generated entropy bits, only the original successful post-commit response may contain the corresponding raw credential, failed rotation preserves prior validity and reveals no replacement, successful rotation invalidates every prior generation while preserving identity, scope, grants, and last successful use, expiry denies at equality or later, and Revoked is absorbing.

**Validates: Requirements 1.16, 1.17, 2.2, 2.10, 2.11, 2.14, 2.16, 2.19, 2.21, 2.23, 2.24, 2.25, 2.26, 2.31, 2.32, 2.40, 2.41, 5.4, 5.5, 5.6**

### Property 3: Effective Authorization is the exact current intersection

For any parsed Agent Request, persisted connection, credential generation, requested World, requested operation, grant set, operation registry, Permission Availability, and current owner Membership and role, authorization succeeds if and only if exactly one valid Agent Connection credential is current and bound to `/mcp`, the connection is Active and unexpired, the requested World equals its one persisted World, the operation is known and Implemented, its one required permission is explicitly granted when applicable, and the owner currently may perform the equivalent Animates web operation; broad, missing, malformed, inconsistent, stale, Supabase User, other-principal, or substituted identity, scope, and operation values never add authority, and every success binds exactly one Agent Client, Organization, World, and operation.

**Validates: Requirements 2.3, 2.4, 2.5, 2.6, 2.9, 2.34, 3.2, 3.3, 3.4, 3.5, 3.6, 3.9, 3.10, 3.11, 3.12, 3.17, 3.18, 6.10, 6.12, 7.1, 7.2, 7.4, 7.5, 7.6, 7.8**

### Property 4: Inaccessible and nonexistent World denials are application-indistinguishable

For any Active verified Agent Connection and any pair of syntactically valid requested World identifiers where one identifies an inaccessible World and the other identifies no World, when all other request bytes including the JSON-RPC identifier are equal, both requests use the same no-existence-lookup authorization class and produce byte-for-byte identical application responses with the same HTTP status, fixed headers, content length, error code, message, serialized body, non-secret denial category, and monotonic response-gate release deadline.

**Validates: Requirements 3.7, 3.9, 8.17**

### Property 5: Access Manifests are current, connection-local, and authority-neutral

For any connection histories, grants, availability values, credential metadata, last-successful-use values, and unrelated or sensitive tenant records, a successful manifest projection uses the latest committed state and supplied generation time, returns exactly the authorized connection, reports each persisted grant independently from Implemented or Unavailable availability, reports no grant as an approval, emits exactly `Never used` if and only if last successful use is absent, and contains no raw credential, lookup identifier, digest, Sensitive Configuration, unrelated Membership, World record, or connection.

**Validates: Requirements 2.30, 2.31, 2.40, 2.41, 4.2, 4.3, 4.6, 4.7, 4.8, 4.9, 4.10, 4.12**

### Property 6: Agent proposals cannot approve themselves and stale approval has no effect

For any future Review Request and any attempted decision, application, Device Check approval, Human Approval, or Excluded Control by an Agent Client, the attempt changes no protected setup, Mate, continuity, Memory, Channel, Scenario, Heartbeat, autonomy, Body, check, or action state; for any Interactive User approval, changing any bound requesting agent, World, target, current value, proposed value, revision, or digest after presentation invalidates the approval, applies no change, creates no replacement Review Request, and permits a replacement only through a new submission by the originating Agent Operation; valid Mate and Device Check drafts remain limited respectively to one new Mate and to one Installed Device plus one capability.

**Validates: Requirements 6.1, 6.2, 6.4, 6.5, 6.6, 6.7, 6.8, 6.9, 6.11, 6.13, 6.14**

### Property 7: MCP and Agent Client request context remain distinct and isolated

For any concurrent or sequential set of MCP POSTs with overlapping JSON-RPC identifiers and any reuse order of pooled PostgreSQL connections across Agent Client, Interactive User, Background Agent, and Environment Gateway principals, each response, error, cancellation, authorization decision, protocol object, transaction context, and allowed row remains bound only to the HTTP request and principal that produced it; no server, transport, callback, unsolicited message, credential, prior-request context, or database context crosses requests, and every completion mode disposes request-local protocol and authorization state.

**Validates: Requirements 7.1, 7.3, 7.4, 7.5, 7.7, 7.8, 7.9, 7.10, 7.14, 7.15**

### Property 8: Setup-safe projections contain only operation-allowlisted fields

For any authorized source aggregate containing arbitrary direct, nested, aliased, and referenced fields, each Agent Operation's Setup Safe Projection contains only fields in that operation's explicit allowlist and excludes every credential, secret, private address, installation detail, secret reference, signed URL, unrelated record, request-payload secret, and internal authorization-context canary regardless of nesting or alias.

**Validates: Requirements 4.10, 7.16, 7.17, 8.9**

### Property 9: Security history and restored lifecycle are ordered, scope-bound, and fail-closed

For any Agent Connection and any sequence of lifecycle commands, verified request outcomes, equal event times, expiry times, restart reductions, and unknown authorization values, every emitted Security Event has the connection's one Organization and World, immutable time, and a unique strictly increasing per-connection sequence; event presentation orders by time then sequence, repeated revocation and lifecycle retries do not duplicate successful transition events, restoration derives state from the greatest state-bearing sequence and then applies the expiry guard, only Active, Revoked, or Expired can be represented, and every unknown or inconsistent value denies access without tenant data or effects.

**Validates: Requirements 5.4, 5.5, 5.6, 8.7, 8.8, 8.9, 8.10, 8.11, 8.16, 8.17, 8.18, 8.19, 8.20, 8.21**

## Error Handling

The service returns the least information needed for recovery. Operator details remain in redacted logs and Security Events. No response distinguishes protected record existence.

| Failure | Behavior | Durable result and recovery |
|---|---|---|
| Missing, malformed, duplicate, comma-combined, unknown, expired, revoked, wrong-route, or non-Agent bearer credential, including a valid Supabase User session token | Return one fixed generic 401 challenge; do not create an Agent Client Principal or expose connection, Organization, World, or operation existence. | No Agent Operation or tenant-owned World query runs. Unattributed attempts use aggregate redacted metrics. |
| `GET /mcp` or another unsupported MCP route method | Return 405 with fixed `Allow: POST`; never negotiate SSE or create protocol objects. | No credential or tenant lookup is required. |
| Untrusted non-HTTPS request context | Reject before credential processing. | No Agent Client Principal, tenant query, or operation. |
| Missing/wrong content type or Accept, oversized body/header/token, malformed/deep/batch JSON, invalid Host, or present but unlisted Origin | Return bounded 4xx before Agent Client tenant access; parser text contains no request body or credential. | No SDK handler or Agent Operation runs; use aggregate redacted metrics and rate limits. |
| `initialize` has no supported version, or a subsequent request has a missing, malformed, or unsupported `MCP-Protocol-Version` | Return the documented bounded protocol/HTTP error without capability or tenant data. | No remembered protocol state is created. The client reinitializes with a supported version. |
| `notifications/initialized` is valid | Return 202 with no body and dispose request-scoped objects. | No database or memory protocol-session state is created. |
| Unsupported method, tool, capability, notification, or argument schema | Return a bounded JSON-RPC method or invalid-params result. | No World data or effect; request-scoped objects are disposed. |
| Request-scoped SDK construction, dispatch, or disposal fails | Return a generic service error if no response committed; abort the request and emit no alternate-client response or notification. | Tenant transaction rolls back. No protocol object enters a pool. Log correlation/error class only. |
| Valid credential but insufficient grant/current owner role, unavailable operation, scope mismatch, or inconsistent connection | Append one non-secret denial event, commit it, then return generic 403 through the equalized path when World scope is involved. | No tenant projection or operation effect. Maker changes grants/role through Animates or a later story implements the operation. |
| Inaccessible versus nonexistent World | Do not query requested-World existence. Return one fixed 403 byte sequence through the monotonic deadline gate. | One `scope_denied` event for the authenticated connection, containing no requested foreign identifier. |
| Setup validation fails | Return field-safe validation details only to the authenticated maker. | No connection, grant, credential metadata, lifecycle event, or raw credential. |
| Creation write or required event fails | Report setup incomplete. | Entire transaction rolls back; no Active connection or valid credential and no raw credential response. |
| Creation response is lost after commit | The raw credential cannot be recovered or redisplayed. | Active state and credential validity remain correct. Retry omits the credential and instructs an Administrator to perform a fresh rotation. |
| Rotation authority check or transaction fails before commit | Report rotation incomplete and reveal no replacement. | Previous credential state and last successful use remain unchanged; no replacement metadata or rotation event commits. |
| Rotation response is lost after commit | Previous generations remain invalid and replacement cannot be reconstructed. | Maker starts another explicit rotation; history records each committed rotation. |
| Revocation transaction or required event fails | Report revocation incomplete. | Prior committed state remains; do not claim access was revoked. Maker retries. |
| Repeated revocation | Return the existing Revoked result without another event. | No credential is reactivated and history remains unchanged. |
| Expiry event cannot persist | Reject the credential from the timestamp guard and return no tenant data. | Keep the prior lifecycle record until idempotent expiry finalization succeeds; current manifest is unavailable meanwhile. |
| Access Manifest read fails | Web UI displays `Access manifest unavailable` and does not label cached data current; MCP returns no manifest. | No authorization state changes. Retry current read. |
| Security Event for a verified denial cannot persist | Fail closed with a generic service error; do not run the Agent Operation. | No operation effects. Retry is allowed and authorization remains current. |
| Owner Membership or role changes concurrently | Serialize against the request's authorization lock/snapshot. | A change committed before linearization applies; a later change applies to subsequent requests. |
| Transaction-local context validation fails | Do not bind repositories; roll back and discard the connection if cleanup is uncertain. | Generic denial/service error and no tenant data or effects. |
| RLS or same-scope constraint rejects a query | Return generic not-authorized semantics without record existence. | Statement and transaction changes remain uncommitted. |
| Safe projection encounters an unknown field or type | Reject projection rather than serializing the broad source object. | No partial response. Log schema path and correlation ID only. |
| Unknown Connection State, permission, operation, principal type, or World scope | Reject before tenant access or handler invocation. | Preserve committed records for diagnosis; never coerce to a known value. |
| Stale Review Request approval | Return a changed-request result to the authorized web user without applying setup. | The stale decision creates no replacement; only fresh submission through the originating operation may create one. |
| Agent attempts approval, direct setup application, or Excluded Control | Return generic forbidden/unavailable response. | No approval or protected World state changes; append a non-secret denial event after credential verification. |
| Service restarts with unreadable or inconsistent connection/event history | Reject the Agent Request before tenant World access. | Restore only after records validate; never infer authority from a credential or cache alone. |

Logs exclude raw bearer tokens, credential lookup IDs and digests, Supabase tokens, private configuration, signed URLs, and internal transaction settings. HTTP middleware must not log `Authorization` headers or lifecycle response bodies containing one-time credentials.

## Testing Strategy

Testing combines fast-check properties, Vitest examples/components, PostgreSQL integration tests against real migrations and the runtime role, request-scoped MCP transport/protocol contract tests using exact `@modelcontextprotocol/sdk@1.32.2`, concurrency and failure injection, a real Kiro static-header smoke test, and restart tests. Tests never call devices, Bedrock, S3, or paid services.

### Property-based tests

Use the repository's existing `fast-check` library. Implement each design property as one property-based test with at least 100 generated cases. Each test retains its seed on failure and includes this exact comment format:

```text
Feature: agent-world-permissions, Property {number}: {property title}
```

The nine tests are:

1. generated names, ownership graphs, World selections, expiries, permission arrays, and normalization outcomes for Property 1;
2. generated lifecycle and response-delivery command sequences against a small reference model, including issue/expiry boundaries, generation changes, last-use preservation, and pre-commit failure outcomes, for Property 2;
3. generated authorization-input cross-products, raw header forms, principal kinds, and substitution attempts compared with a simple conjunction oracle for Property 3;
4. paired inaccessible/nonexistent UUIDs with a fake monotonic clock, fake sleeper, fixed authorization result, and byte-array response comparison for Property 4;
5. generated connection histories, grants, availability, last-use states, credential metadata, sensitive canaries, and unrelated records for Property 5;
6. generated Review Request field mutations and excluded principal/control combinations for Property 6;
7. generated principal/context/pool-reuse sequences plus concurrent request-scoped MCP dispatches with overlapping JSON-RPC IDs, distinct credentials, errors, and cancellations for Property 7;
8. recursively generated source objects with sensitive-key aliases and canary values for Property 8; and
9. generated lifecycle/event histories, timestamp ties, expiry guards, repeated commands, and unknown enum values against a reference reducer for Property 9.

Property 7 uses bounded concurrent integration fixtures for PostgreSQL context while keeping its schedule/reference checks deterministic. The remaining properties use pure functions or in-memory fakes so 100 or more runs stay cheap. Representative database integration tests independently verify model-to-SQL mapping and constraints.

### Unit and component tests

Use focused examples for:

- all setup form fields, exactly six unique unchecked permission controls, timezone-aware expiry display, confirmation summary, explicit confirmation, and revocation notice;
- inclusive name and expiry boundaries, including Unicode whitespace and server clock changes;
- one-time result copy control, no-recovery warning, `ANIMATES_AGENT_TOKEN` instruction, exact Kiro static-header configuration, committed-secret warning, and reload/reconnect instruction;
- raw Authorization header parsing, including absent headers, duplicate raw entries, comma-lists, extra bearer values, whitespace variants, scheme spelling, and bounded token length;
- credential format/version parsing, at-least-32-byte randomness requests, fixed-length keyed digest, missing pepper failure, dummy digest path for unknown lookup IDs, and constant-time comparison invocation;
- rejection of Supabase User, gateway, and background credentials by the `/mcp` credential parser;
- public `/mcp` method, trusted HTTPS context, Host, conditional Origin, content-type, Accept, body/header/depth/message-shape, and operation-argument bounds;
- deterministic initialization version/capability projection with tools-only advertisement and no session ID or server-initiated features;
- request-factory ownership and `finally` disposal on success, notification, denial, parse failure, handler failure, and cancellation;
- operation-registry startup drift, unknown permission/operation failure, and all six `Unavailable` results in this story;
- current owner role mapping to equivalent web operations;
- manifest `Never used` exactness, inactive history, generation time, approval distinction, and unavailable-read UI;
- deterministic denial serializer with no dynamic headers or protected identifiers;
- monotonic response-time gate deadlines at floor, bucket edge, and over-floor duration;
- immutable Review Request canonicalization/digest and every stale-field mutation;
- one-new-Mate and one-device/one-capability future request validators; and
- error/log/URL redaction with raw-token, lookup, digest, address, secret-reference, signed-URL, and transaction-context canaries.

UI tests assert semantic labels and keyboard-accessible controls and do not rely on color alone.

### PostgreSQL, RLS, and concurrency integration tests

Apply the complete migration set to an isolated PostgreSQL database and use `dead_reckoning_runtime`, never the migration owner, for operations under test. Cover:

- atomic Active connection, exact grant, credential metadata, and created/activated event creation, with rollback at each injected write failure;
- current Administrator revalidation inside creation and rotation transactions;
- unique setup submission retry returning one connection and no raw credential on the retry;
- raw credential response only after commit, plus simulated response loss that preserves validity without enabling recovery;
- atomic rotation under concurrent old/new requests, including all-prior invalidation, expiry update, last-use preservation, rollback, idempotent retry, and response loss;
- revocation without agent credential, repeated revocation idempotence, credential invalidation, restart, and new-ID reconnect;
- timestamp-derived expiry when expiry-event persistence fails, followed by idempotent finalization;
- owner Membership removal and role downgrade between requests;
- Agent Client context validation with exactly one World and no claimed Organization Role;
- cross-Organization and cross-World select/insert/update/delete/reference attempts on every table exposed to Agent Operations;
- connection reuse after commit, rollback, thrown callback, canceled statement, and context-validation failure;
- absence, malformation, mismatch, and prior-request Agent Client context;
- exactly-once lifecycle event keys, denial events, last-successful-use commit ordering, and tied-time sequence ordering; and
- restoration from state-bearing events plus current credential expiry.

Concurrency tests use barriers around the authorization linearization point. They verify that revocation, rotation, or role changes committed first affect the request, while a request that locks and authorizes first may finish before the later transaction commits. Concurrent lifecycle operations must match one legal serial ordering.

### MCP, SDK-isolation, and static credential contract tests

Against the local Fastify server with exact `@modelcontextprotocol/sdk@1.32.2`, verify:

- the dependency and lockfile resolve exactly 1.32.2 and startup/build rejects an unexpected version;
- `POST /mcp` is the only MCP transport operation, `GET /mcp` returns 405 with `Allow: POST`, responses never use SSE, and no response includes `MCP-Session-Id`;
- a conforming client starts with authenticated `initialize`, negotiates only a supported protocol version, and sees only `tools` without list-change or server-initiated capabilities;
- `notifications/initialized` with the selected version returns 202 with no body and leaves no process-memory or database protocol-session state;
- every operation-phase POST requires a supported `MCP-Protocol-Version`; missing, malformed, and unsupported values follow the bounded failure contract and no prior-version cache is consulted;
- `ping`, `tools/list`, and `tools/call` are the only operation-phase methods; batch requests, unknown methods/tools, non-empty introspection arguments, and unadvertised notifications/capabilities fail without tenant access;
- content type, required dual-value Streamable HTTP Accept header, JSON-only response selection, 1 MiB body limit, header/token bounds, JSON nesting/message shape, trusted HTTPS context, Host, and present-Origin allowlisting reject invalid input before handler or tenant access;
- exactly one raw Authorization header with exactly one `Bearer <credential>` value is required on every POST, and framework-normalized duplicate ambiguity cannot bypass raw-header validation;
- each accepted opaque credential has matching persisted `/mcp` route binding; tokens carry no trusted World, permission, role, or route claims;
- missing, malformed, duplicate, unknown, expired, revoked, wrong-route, valid Supabase User, gateway, and background credentials receive the same fixed generic 401 shape;
- verified but insufficient authority receives generic 403 without handler invocation;
- raw credentials occur only in the original successful creation or rotation response and never in URLs, `Location` headers, logs, records, manifests, events, later views, retry responses, or errors;
- tool discovery exposes Connection Introspection but no setup operation while all six permissions are unavailable; and
- no token passthrough to Supabase or another service occurs.

A dedicated concurrency suite starts barriers inside request handlers and sends multiple client requests with identical and overlapping JSON-RPC IDs, different credentials and Worlds, mixed successful and failing handlers, cancellation, and reversed completion order. It proves each response ID/body/error reaches only its originating HTTP response, each handler sees only its own Agent Client and RLS context, no request receives another client's abort/error, and no unsolicited message is emitted. Instrumentation records constructed and closed request-scoped servers/transports and fails if an object handles more than one POST or remains live after completion.

### Kiro static-header interoperability smoke test

Use the current Kiro IDE or CLI build selected for the demo and the documented remote MCP static-header configuration. The test:

1. creates an Agent Connection as a Supabase-authenticated current Administrator and captures the one-time raw credential;
2. stores it in `ANIMATES_AGENT_TOKEN` outside committed configuration;
3. configures `https://animates.world/mcp` with `headers.Authorization` equal to `Bearer ${ANIMATES_AGENT_TOKEN}`;
4. connects, initializes, sends the initialized notification, lists tools, and calls Connection Introspection;
5. rotates through the Animates web application, confirms the old token is rejected, updates the environment value, reloads or reconnects Kiro, and confirms the new token succeeds;
6. verifies rotation did not change the prior last successful use until the new successful request commits a later value; and
7. revokes through Animates and confirms the replacement token is rejected after reconnect and after service restart.

The smoke test also confirms that the raw token never appears in the checked-in MCP configuration, Kiro-facing URL, application logs, Access Manifest, or Security Events.

### Equalized-denial timing validation

Timing tests make only the application-boundary claim defined in Architecture:

1. unit tests inject a fake monotonic clock and deterministic sleeper, then assert exactly equal release deadlines and response bytes for generated inaccessible/nonexistent pairs;
2. integration tests send matched request pairs over loopback using the same connection reuse pattern and controlled load, assert identical status/headers/body bytes, and compare bucket assignment plus p50/p95/p99 distributions within a predeclared tolerance;
3. a load calibration test confirms the configured floor exceeds the fixed authorization path's measured local p99 with margin; and
4. monitoring records only aggregate over-floor counts, never requested World identifiers.

These tests do not use Internet round-trip time as an oracle and do not claim to equalize external proxies, TLS packetization, routing, or client scheduling.

### Safe projection and disclosure tests

For each implemented operation, a schema test must fail until an explicit allowlist projector exists. Generated and fixture aggregates place secrets in direct fields, nested JSON, referenced Provider configuration, Membership records, URLs, error causes, and security metadata. Assertions inspect JSON bodies, MCP content, logs, snapshots, Security Events, and manifest DTOs. No test merely checks a blacklist; output keys must be a subset of the operation-specific schema.

### Web authorization and restart tests

Use verified Supabase session fixtures and real Membership rows to cover Administrator creation/rotation/revocation, owner manifest viewing, another Organization Administrator's permitted management, and Operator/Observer/inactive/foreign denials. Recreate application services and database pools after creation, rotation, revocation, and expiry to prove that caches and in-process state grant no authority. Verify creation starts Active with absent last successful use and that the manifest says exactly `Never used` until the first successful Agent Request commits.

### Requirements traceability

| Requirement | Primary design sections | Primary validation |
|---|---|---|
| 1 | Direct Active connection creation; web lifecycle API; static credential generator; authority records | Property 1; UI, transaction, entropy, rollback, and one-time-response tests |
| 2 | Static credential storage and one-time delivery; header parser; rotation/expiry/revocation; setup instructions | Properties 2–3 and 5; parser, redaction, transaction, response-loss, and Kiro static-header tests |
| 3 | Agent Request sequence; Effective Authorization; equalized World denial; transaction runner | Properties 3–4; current-owner, protocol, timing, and concurrency tests |
| 4 | Access Manifest projector; Connection Introspection; web history | Property 5; component, API, current-read, and RLS tests |
| 5 | Rotation, expiry, revocation, lifecycle invariants | Properties 2 and 9; restart, rollback, and idempotence tests |
| 6 | Operation registry; approval boundaries; future Review Request port | Properties 3 and 6; tool-discovery, registry, future-validator, and no-effect tests |
| 7 | Request-scoped SDK isolation; Agent Client context; forced RLS; safe projections | Properties 7–8; overlapping-ID concurrency and PostgreSQL pool/isolation suites |
| 8 | Security event service; lifecycle restoration; generic errors and redaction | Properties 4, 8, and 9; event failure, ordering, restart, and public-boundary tests |

Implementation of World or registry inspection, Device Model drafting, device setup drafting, Mate onboarding drafting, Review Request submission, and Device Check request operations remains outside this story. Their permission identifiers and required policy ports are designed here so later stories cannot bypass this authority boundary.
