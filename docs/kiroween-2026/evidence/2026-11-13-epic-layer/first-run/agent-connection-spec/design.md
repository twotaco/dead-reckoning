# Design Document: Agent Connection

## Overview

Agent Connection adds one standards-based remote MCP boundary to the existing Animates Hosted Web Service. A technical maker authorizes one named MCP client for one World through an interactive Animates sign-in and consent flow. The resulting connection can initialize MCP, discover its own status, and read a current Access Manifest. It cannot read World content, change World configuration, request device checks, or request actions in this release.

The design keeps the accepted Dead Reckoning architecture intact:

- the existing TypeScript/Fastify web and API container also hosts the MCP resource and delegated-authorization endpoints;
- Supabase Auth remains the only human identity provider;
- Supabase PostgreSQL remains authoritative for connection state, delegated grants, credential fingerprints, current membership inputs, and Security Events;
- every tenant read after agent authentication runs through the existing transaction-local RLS boundary;
- the web application remains the human setup, consent, review, renewal, and revocation interface; and
- no gateway, Mate, Director, device, observation, investigation, evidence, or action path is added or invoked.

The MCP endpoint uses Streamable HTTP at `POST /mcp`. The first release is deliberately non-streaming and stateless: `GET /mcp` returns `405 Method Not Allowed`, the server emits no server-initiated messages, and it does not issue `MCP-Session-Id`. Every POST is independently authenticated and authorized. This avoids in-memory session ownership, sticky routing, and state loss when ECS replaces a container. Initialization still performs MCP protocol-version and capability negotiation; later requests carry the negotiated `MCP-Protocol-Version` header.

The server advertises only the MCP `tools` capability. `tools/list` can expose at most these two Discovery Operations, according to the connection's grants and current Effective Authorization:

- `animates_connection_status`: return the non-secret connection identifier, client name, state, World scope, and credential expiry; and
- `animates_access_manifest`: return the complete current Access Manifest.

`tools/call` invokes only those names. No `resources`, `prompts`, `sampling`, `elicitation`, tasks, subscriptions, or list-change notifications are advertised. Unknown tools and all Product Operations return a method-unavailable result before private World content is read.

### Scope and non-goals

This story establishes connection, authentication, authorization, truthful discovery, review, expiry, renewal, revocation, and auditability. It does not expose Channel messages, Mates, devices, observations, cases, media, settings, checks, actions, or any other World content. It does not add an agent-only capability or a second product authorization policy. Later stories may add Product Operations only after equivalent web or API paths exist and only through the same current-membership, RLS, evidence, Ask/Auto, and Action Record controls.

### Research findings and protocol choices

- The current MCP HTTP authorization specification treats the MCP server as an OAuth protected resource, requires protected-resource metadata, authorization-server discovery, bearer tokens on every HTTP request, audience/resource binding, and Authorization Code with PKCE for interactive public clients. It also requires the client to send the `resource` parameter in authorization and token requests ([MCP authorization](https://modelcontextprotocol.io/specification/2025-11-25/basic/authorization)).
- Streamable HTTP uses one endpoint for POST and optional GET/SSE, requires Origin validation when an Origin is present, permits optional session IDs, and requires an `MCP-Protocol-Version` header after initialization. The first release can therefore use JSON responses without SSE or server-managed sessions ([MCP transports](https://modelcontextprotocol.io/specification/2025-11-25/basic/transports)).
- MCP initialization must be the first protocol interaction and negotiates protocol version, implementation information, and capabilities. Because this server has a fixed, discovery-only feature set, the negotiated result is deterministic and needs no durable session object ([MCP lifecycle](https://modelcontextprotocol.io/specification/2025-11-25/basic/lifecycle)).
- Supabase Auth can operate as an OAuth 2.1 authorization server and supports PKCE, consent UI, dynamic client registration, access tokens, and refresh tokens. Its current documented custom scopes are identity scopes, however, and its OAuth access tokens otherwise carry the user's broad session authority. That does not directly encode one Animates connection, one World, individual lifecycle state, or the requirements' absolute 30-day, individually revocable credential ([Supabase MCP authentication](https://supabase.com/docs/guides/auth/oauth-server/mcp-authentication), [Supabase OAuth flows](https://supabase.com/docs/guides/auth/oauth-server/oauth-flows)).
- The official TypeScript MCP SDK has had security-sensitive transport-instance sharing behavior. The implementation must pin a reviewed release and never share a mutable server or transport instance between concurrent clients. This design uses SDK protocol schemas and request-scoped dispatch rather than a process-global transport ([TypeScript SDK advisory](https://github.com/modelcontextprotocol/typescript-sdk/security/advisories/GHSA-345p-7cg4-v4c7)).

Content from external sources was rephrased for compliance with licensing restrictions.

### Requirements-versus-baseline tension

The accepted baseline names Supabase Auth for people and says the feature must not create a second access-control system. The clarified requirements also require a credential and lifecycle that are specific to one Agent Connection and one World, atomically tied to Animates Security Events, individually revocable, and absolutely expired after 30 days. Supabase's current hosted OAuth grant is user-and-client based and does not directly provide that connection-specific lifecycle.

The design resolves this tension by separating **human authentication** from **delegation**:

- Supabase Auth continues to authenticate the human and supplies no agent authorization by itself.
- A narrow OAuth 2.1 authorization-code/PKCE component inside the existing Hosted Web Service issues an Animates connection credential after a Supabase-authenticated administrator approves one World and the supported Discovery Operations.
- The component is not an alternate product authorization layer. It can only mint, verify, expire, replace, and revoke a connection credential. Effective Authorization still comes from the persisted Agent Connection plus the owner's current Membership and Organization Role, and RLS remains the final tenant boundary.

This is an explicit extension of the baseline, not a silent replacement of it. Using Supabase's hosted OAuth server as the sole issuer should be reconsidered later if it gains a stable way to express and revoke one grant per Animates connection with the required World scope and lifecycle. Until then, accepting an ordinary Supabase user access token at `/mcp` would violate Requirements 2, 3, 6, and 10.5.

### Resolved design decisions

| Decision | Choice | Reason |
|---|---|---|
| Remote transport | Streamable HTTP at `POST /mcp`; JSON responses only | Meets the remote-client requirement without SSE, sticky sessions, or another service. |
| MCP protocol implementation | Official SDK schemas with a request-scoped Fastify adapter; no shared mutable transport/server | Preserves existing Fastify conventions and prevents cross-client routing state. |
| Authorization protocol | OAuth 2.1 Authorization Code with mandatory PKCE S256 and exact redirect matching | Interoperable with remote MCP clients and keeps credential delivery out of the web view. |
| Human identity | Existing Supabase Auth session, freshly authenticated for approval and renewal | Preserves the accepted identity boundary. |
| Client registration | Pre-registration plus rate-limited Dynamic Client Registration for public clients; Client ID Metadata Documents deferred | Supports general MCP clients without server-side URL fetching and its SSRF risk. Registration grants no tenant access. |
| Credential | One opaque 256-bit bearer access token, issued once and valid for at most 30 days; no refresh token | Matches the clarified singular credential and explicit interactive renewal requirement. |
| Credential storage | HMAC-SHA-256 fingerprint under a server-held pepper; plaintext exists only in the token response | Supports indexed verification and immediate revocation without retaining a reusable credential. |
| MCP sessions | No server-issued session ID | Every request remains restart-safe and independently authorized. |
| First-release operations | Status and Access Manifest Discovery Operations only | Enforces the story boundary. |
| Current authorization | Recompute from connection, owner Membership and role, World, grant, and operation inside each request | Role, membership, state, and scope changes apply to the next request. |
| Expiry | Synchronous check on every affected request/view plus a periodic PostgreSQL-backed worker sweep | An expired connection is never used or displayed as Active even if a sweep is delayed. |
| Web placement | An `Agent connections` tab on each owned World plus an OAuth consent route | Matches the current `OwnedWorld` tab and `apiRequest` patterns. |

## Architecture

### Context

```mermaid
flowchart LR
    Client[MCP client]
    Browser[Maker browser]
    Auth[Supabase Auth]
    App[Existing Fastify Hosted Web Service]
    DB[(Supabase PostgreSQL)]

    Client -->|protected-resource and OAuth discovery| App
    Client -->|authorization request| App
    App -->|interactive sign-in| Browser
    Browser <-->|Supabase session| Auth
    Browser -->|approve one client, World, operations| App
    App -->|authorization code redirect| Client
    Client -->|code + PKCE verifier| App
    App -->|one-time 30-day bearer credential| Client
    Client -->|Bearer + MCP JSON-RPC| App
    App -->|transaction-local agent context| DB
    Browser -->|review / revoke / renew| App
    App -->|transaction-local user context| DB
```

The browser never receives the Connection Credential. The MCP client receives it only from the HTTPS token endpoint after redeeming a single-use authorization code. The server stores only a keyed fingerprint.

### Trust boundaries

```mermaid
flowchart TB
    Untrusted[Client metadata, redirects, browser fields, MCP JSON]
    Limits[Host/Origin/body/rate/protocol validation]
    OAuth[Authorization grant and credential verifier]
    Effective[Effective Authorization evaluator]
    Runner[TenantTransactionRunner]
    RLS[Forced RLS and constraints]
    Rows[Tenant rows]

    Untrusted --> Limits
    Limits --> OAuth
    OAuth -->|verified pending activation candidate or active connection| Effective
    Effective -->|AgentClientPrincipal| Runner
    Runner -->|SET LOCAL verified context| RLS
    RLS --> Rows
```

Client metadata is descriptive, not authoritative. Redirect URIs must match the registered value exactly. A client name is displayed with the redirect hostname so a hostile registration cannot impersonate a trusted client by name alone. `resource` must equal the configured canonical MCP URI, and issued credentials are accepted only at that resource.

### Authorization and activation sequence

```mermaid
sequenceDiagram
    participant C as MCP client
    participant A as Hosted Web Service
    participant U as Maker browser
    participant S as Supabase Auth
    participant P as PostgreSQL

    C->>A: POST /mcp without credential
    A-->>C: 401 + protected-resource metadata URL
    C->>A: read resource/auth metadata; register if needed
    C->>A: authorize(client, redirect, scopes, resource, PKCE challenge, state)
    A-->>U: Animates consent route
    U->>S: fresh sign-in when required
    S-->>U: verified Supabase session
    U->>A: choose one World and approve
    A->>P: store single-use approved grant
    A-->>C: exact redirect with authorization code and state
    C->>A: token(code, verifier, client, redirect, resource)
    A->>P: atomically consume code, create Pending connection + creation Security Event + credential fingerprint
    P-->>A: commit
    A-->>C: bearer credential shown once
    C->>A: initialize with Pending credential
    A->>A: validate request and supported protocol without tenant access
    A->>P: atomically set Active + activation Security Event
    P-->>A: commit
    A-->>C: InitializeResult advertising tools only
    C->>A: initialized notification
    A-->>C: 202 Accepted
    C->>A: tools/list or discovery tools/call with credential
    A->>P: verify current connection; set agent RLS context; recompute authorization
    P-->>A: current authorized projection
    A-->>C: JSON-RPC result
```

An authorization approval stores an approved, short-lived grant, not a reusable bearer credential. The token endpoint generates the credential immediately before its transaction, stores its fingerprint with `issued_at` and `expires_at = issued_at + 30 days`, creates the Pending Agent Connection and exactly one creation Security Event, consumes the code, commits, and only then returns plaintext. A failed commit returns no credential.

Initialization is the one exception to the normal Active-state gate. Verification of a Pending credential yields an `ActivationCandidate`, not an Agent Client Principal. The server validates only the MCP initialize envelope and protocol version, then calls a narrow database transition that commits Active state and exactly one activation Security Event. It returns successful initialization only after that commit. Failed protocol or credential validation leaves the connection Pending. Every non-initialize MCP request requires Active state before an Agent Client Principal exists.

### Request pipeline

The `/mcp` route applies checks in this order:

1. Fastify's route-specific byte limit rejects oversized bodies before the handler and credential verification.
2. Host and optional Origin checks reject an invalid browser origin with HTTP 403.
3. Content type, UTF-8 JSON parsing, JSON-RPC envelope shape, single-message-only policy, method name, request ID, and protocol header are validated.
4. The authentication throttle checks a keyed source/token fingerprint bucket. An exceeded bucket returns 429 before tenant access.
5. The bearer credential is HMAC-fingerprinted and resolved through a narrow credential lookup that returns no data for unknown values.
6. Pending credentials may proceed only for `initialize`; Active credentials continue; Revoked, Expired, replaced, unknown, or malformed credentials return 401.
7. The requested Discovery Operation is checked against the fixed implemented-operation registry and the connection's grant.
8. Effective Authorization is loaded from current persisted records, then the existing transaction runner establishes `agent_client` context before tenant repositories are exposed.
9. The handler performs one read-only discovery operation and returns one JSON response.

No credentials appear in URLs. Every POST requires `Authorization: Bearer`. Error bodies are generic at the authentication and authorization boundaries and never confirm another connection, World, membership, or operation.

### Lifecycle state machine

```mermaid
stateDiagram-v2
    [*] --> Pending: token exchange commits connection and creation event
    Pending --> Active: supported initialize commits activation event
    Pending --> Revoked: owner/admin revokes
    Pending --> Expired: absolute expiry reached
    Active --> Revoked: owner/admin revokes
    Active --> Expired: absolute expiry reached
    Active --> Pending: approved renewal replaces credential generation
    Revoked --> [*]
    Expired --> Pending: approved renewal replaces credential generation
```

`Revoked` and `Expired` are terminal for a credential generation, not necessarily for the stable Connection Identifier. Renewal preserves the Connection Identifier and explanatory history, increments `credential_generation`, stores a new fingerprint and 30-day expiry, invalidates all earlier generations, records exactly one renewal Security Event, and returns the connection to Pending until the replacement credential initializes. This makes replacement explicit and prevents an old short-lived initialization state from authorizing a new credential.

A periodic existing web-service worker claims due expiries from PostgreSQL. Every credential check and web projection also calls the same idempotent expiry transition before using or displaying state. A unique lifecycle-event key makes concurrent sweep/request/view expiry attempts converge on one state transition and one Security Event.

### Effective Authorization

Effective Authorization is calculated anew inside the request transaction as the intersection of:

1. the connection is Active and its presented credential generation is current and unexpired;
2. the connection's owner User and current Membership are active;
3. the current Membership still belongs to the connection's Organization;
4. the one scoped World is active, belongs to that Organization, and remains accessible under the current role;
5. the operation is in the connection's immutable granted operation set for that generation;
6. the operation exists in the server's implemented Discovery Operation registry; and
7. the equivalent Animates web/API read is allowed to the owner's current role.

The first-release role matrix permits both Discovery Operations to any active Administrator, Operator, or Observer who still has access to the World. Only Administrators may create or approve a new connection. The Connection Owner or a current Organization Administrator may revoke it. If later operations have narrower role rules, they are added to the same registry only in their own approved stories.

Authorization is deny-by-default. Missing inputs, unavailable records, inactive membership, foreign World IDs, or unsupported operations return a generic authorization or availability result and no Access Manifest. The server does not use a cached role or the role that existed at creation.

### RLS extension

The existing `VerifiedPrincipalContext` gains one principal variant:

```ts
type AgentClientPrincipalContext = Readonly<{
  principalId: string;          // stable Agent Connection UUID
  principalType: "agent_client";
  organizationId: string;
  environmentIds: readonly [string];
  operation: "agent_connection_status" | "agent_access_manifest";
  credentialGeneration: number;
}>;
```

This is a controlled baseline extension required by the accepted requirements. An Agent Client is not inserted into `app_user`, `membership`, or `service_principal`. The transaction runner snapshots the verified context, starts a transaction, sets the existing context fields plus `app.credential_generation`, validates them, and only then exposes repositories. PostgreSQL validation joins the Agent Connection to its active owner Membership and one World and verifies the current generation and operation grant. RLS grants an Agent Client access only to its own connection, its bound World's non-private identity, its owner display identity, and the rows needed to construct its own manifest. It receives no policy for World content tables.

The existing cleanup rule remains: `SET LOCAL` values disappear on commit or rollback. A rollback failure or unverifiable cleanup releases the `pg` client with an error so the pool destroys it. Tests must alternate users, gateways, background agents, and agent clients on the same physical pooled connection.

Credential bootstrap lookup cannot start with an Agent Client context because the principal is not known until the fingerprint matches. As with existing principal-resolution functions, one fixed-search-path, narrowly granted database function resolves an exact current or historical credential fingerprint to minimal lifecycle metadata. It does not return client name, owner display, World name, or private content. A second narrow function performs Pending-to-Active atomically after protocol validation. All post-authentication tenant reads use normal RLS context.

## Components and Interfaces

### `AgentAuthorizationService`

Owns client registration, authorization-request validation, consent preparation, approval, denial, authorization-code exchange, and renewal grants. It accepts only Authorization Code with PKCE S256. Implicit, password, client-credentials, device-code, plain-PKCE, and refresh-token grants are unsupported.

```ts
type DiscoveryOperation =
  | "agent_connection_status"
  | "agent_access_manifest";

type AuthorizationRequest = Readonly<{
  clientId: string;
  redirectUri: string;
  state?: string;
  codeChallenge: string;
  codeChallengeMethod: "S256";
  resource: string;
  requestedOperations: readonly DiscoveryOperation[];
  renewalConnectionId?: string;
}>;

interface AgentAuthorizationService {
  registerPublicClient(input: unknown): Promise<RegisteredMcpClient>;
  prepareConsent(input: AuthorizationRequest): Promise<ConsentRequest>;
  approve(input: Readonly<{
    authorizationRequestId: string;
    supabaseAccessToken: string;
    environmentId: string;
  }>): Promise<Readonly<{ redirectUrl: string }>>;
  deny(input: Readonly<{
    authorizationRequestId: string;
    supabaseAccessToken?: string;
  }>): Promise<Readonly<{ redirectUrl: string }>>;
  exchange(input: unknown): Promise<OneTimeCredentialResponse>;
}
```

`prepareConsent` validates client registration, exact redirect, canonical resource, supported scopes, PKCE challenge, and expiry before any sign-in. `approve` verifies a fresh Supabase session, current Administrator membership, and exactly one selected World, then stores a single-use approved grant. The browser receives only a redirect URL containing an authorization code and the client's original `state`, never the Connection Credential.

A registration stores public client metadata only. Dynamic registration is rate-limited, allows public clients with `token_endpoint_auth_method = none`, requires one or more exact HTTPS redirect URIs (loopback HTTP is allowed only where the OAuth rules permit it), rejects fragments and wildcard hosts, and caps names, URIs, and metadata size. Registered metadata confers no Animates access.

### `ConnectionCredentialVerifier`

```ts
type CredentialResolution =
  | Readonly<{ kind: "pending"; activation: ActivationCandidate }>
  | Readonly<{ kind: "active"; connection: VerifiedConnection }>
  | Readonly<{ kind: "invalid" }>;

interface ConnectionCredentialVerifier {
  verify(input: Readonly<{
    bearerToken: string;
    canonicalResource: string;
    now: Date;
  }>): Promise<CredentialResolution>;
}
```

The verifier enforces token syntax and maximum length, computes an HMAC fingerprint with a dedicated server secret, performs constant-shape database lookup, applies expiry idempotently, and confirms current generation and state. The plaintext is never passed to repositories, logs, metrics, errors, Security Events, or views. The token fingerprint is not accepted as a credential.

The HMAC pepper is supplied to ECS through protected runtime configuration and is distinct from Supabase, gateway, controller, database, and model-provider secrets. Rotation requires a controlled dual-pepper verification window and reauthorization of surviving connections; it is an operational procedure, not automatic credential renewal.

### `McpRequestService`

```ts
interface McpRequestService {
  handle(input: Readonly<{
    authorizationHeader: string | undefined;
    protocolVersionHeader: string | undefined;
    originHeader: string | undefined;
    body: unknown;
    receivedAt: Date;
  }>): Promise<McpHttpResult>;
}
```

The service uses the official SDK's protocol schemas to validate JSON-RPC and MCP messages, but keeps application authorization and handlers independent of SDK transport objects. It supports `initialize`, `notifications/initialized`, `ping`, `tools/list`, and `tools/call`. `notifications/initialized` returns HTTP 202 with no body. Unsupported protocol versions, batch requests, malformed requests, unsupported methods, and unknown tools follow the error mapping in Error Handling.

`initialize` advertises only `tools` and fixed server information. `tools/list` returns only granted and currently authorized discovery tools. `tools/call` dispatches by exact registered name; arguments for both first-release tools must be an empty object. A request can never supply an Organization, Connection Owner, or effective World override.

### `EffectiveAuthorizationService`

```ts
type EffectiveAuthorization = Readonly<{
  connectionId: string;
  ownerUserId: string;
  organizationId: string;
  organizationRole: "administrator" | "operator" | "observer";
  environmentId: string;
  credentialGeneration: number;
  allowedOperations: readonly DiscoveryOperation[];
  evaluatedAt: string;
}>;

interface EffectiveAuthorizationService {
  evaluate(
    verified: VerifiedConnection,
    requestedOperation: DiscoveryOperation,
  ): Promise<EffectiveAuthorization>;
}
```

Evaluation happens inside the same RLS transaction as the operation's read projection. There is no positive authorization cache. The operation registry is code-owned, small, and deny-by-default:

```ts
type OperationDefinition = Readonly<{
  name: DiscoveryOperation;
  purpose: string;
  access: "read";
  approval: "none";
  safeguardKinds: readonly [];
  allowedRoles: readonly ["administrator", "operator", "observer"];
}>;
```

The empty safeguards array is truthful: the two discovery reads do not invoke Ask/Auto, Action Records, or Evidence Requirements. The manifest states those safeguards are not applicable rather than implying a bypass.

### `AccessManifestService`

```ts
type AccessManifest = Readonly<{
  schemaVersion: 1;
  generatedAt: string;
  connection: Readonly<{
    id: string;
    clientName: string;
    state: "pending" | "active" | "revoked" | "expired";
    owner: Readonly<{ id: string; displayName: string }>;
    createdAt: string;
    lastAuthenticatedAt: string | null;
    credentialExpiresAt: string;
  }>;
  worldScope: Readonly<{ id: string; name: string }>;
  mcp: Readonly<{
    transport: "streamable-http";
    protocolVersions: readonly string[];
    features: readonly ["tools"];
  }>;
  effectiveAuthorization: Readonly<{
    role: "administrator" | "operator" | "observer";
    evaluatedAt: string;
  }>;
  availableOperations: readonly AccessManifestOperation[];
}>;
```

The service reads one database snapshot after the request begins. It obtains `generatedAt` from `clock_timestamp()` after transaction context validation and uses the same evaluated records for identity, state, scope, role, and available operations. It sorts operations by stable operation name. It omits every unimplemented, ungranted, unavailable, or unauthorized operation. The same service produces MCP JSON and the web view model; a human-readable web rendering does not maintain a second interpretation.

### `AgentConnectionLifecycleService`

```ts
interface AgentConnectionLifecycleService {
  activate(candidate: ActivationCandidate, initialized: SupportedInitialize): Promise<VerifiedConnection>;
  revoke(input: Readonly<{
    connectionId: string;
    actor: AuthenticatedInteractivePrincipal;
  }>): Promise<ConnectionLifecycleView>; // owner identity alone may revoke; administrators require current scope
  beginRenewal(input: Readonly<{
    connectionId: string;
    actor: AuthenticatedInteractivePrincipal;
  }>): Promise<RenewalIntent>;
  expireDue(now: Date, limit: number): Promise<number>;
}
```

Creation, activation, renewal, revocation, and expiry each use one transaction that locks the connection or approved grant, checks the expected prior state/generation, performs one transition, and inserts exactly one corresponding Security Event. Failure rolls back both. Repeated concurrent calls return the already committed state without a duplicate event.

Renewal uses a new authorization request tied to the stable Connection Identifier and original client registration. The Connection Owner initiates it. Approval requires a fresh Supabase sign-in and a current Administrator in the owning Organization; the common owner-administrator case completes in one browser flow, while a downgraded owner can create an intent for another administrator to approve. Token exchange atomically increments the generation, stores the replacement fingerprint and new 30-day expiry, marks earlier credential generations replaced, inserts the renewal event, and sets the connection Pending. The replacement plaintext is returned only to the MCP client. The client must initialize it before Product-independent discovery resumes.

### `AgentConnectionRepository`

A new repository is added to `TenantRepositories`; it receives only the transaction-bound client and verified context, following the existing `repositories.ts` pattern. It exposes typed methods rather than a generic query escape hatch:

```ts
interface AgentConnectionRepository {
  listForWorld(environmentId: string): Promise<readonly AgentConnectionSummary[]>;
  findForWeb(environmentId: string, connectionId: string): Promise<AgentConnectionDetail | null>;
  manifest(connectionId: string): Promise<AccessManifestRecord | null>;
  revoke(connectionId: string, now: string): Promise<ConnectionLifecycleRecord>;
  createRenewalIntent(connectionId: string, now: string): Promise<RenewalIntent>;
}
```

OAuth bootstrap, owner safety revocation after Membership loss, and due-expiry functions are separate narrow database gateways because they run before an Agent Client context exists, cannot rely on an active Membership, or run as the existing background worker. The owner-revocation gateway accepts a freshly verified Supabase subject and Connection Identifier, discloses no World data, and may only change an owned connection to Revoked while inserting its event. These gateways do not expose arbitrary tenant query capability.

### Authentication throttle and failed-authentication events

A small PostgreSQL-backed throttle uses HMAC-derived token/source fingerprints and fixed windows so limits survive container replacement and apply across scaled instances. The default design value is five failed attempts per 15 minutes per known connection and ten per 15 minutes per source fingerprint; both values are configuration, not authorization policy. Unknown credentials use only the non-tenant source/token bucket and produce no tenant Security Event because no trustworthy tenant can be attributed.

When a fingerprint matches a current or historical credential generation, the first failed attempt that changes the connection's count from below five to five inserts one `failed_authentication_threshold_crossing` Security Event for that window. Later failures in the same window insert none. Events contain no attempted token or raw source address. A successful authentication resets or closes the current failure window and updates `last_successful_authentication_at` only after the authenticated request has passed state verification. Rate limiting never changes connection or World content.

### Web routes and views

The existing React route model gains `/oauth/authorize` for consent and an `Agent connections` tab inside `/my-worlds/:environmentId`. Existing Supabase session helpers and `apiRequest` continue to carry the human token.

HTTP endpoints:

| Endpoint | Purpose |
|---|---|
| `GET /.well-known/oauth-protected-resource/mcp` | MCP resource metadata with canonical resource, authorization server, and supported discovery scopes. |
| `GET /.well-known/oauth-authorization-server` | Authorization server metadata. |
| `POST /oauth/register` | Rate-limited public-client dynamic registration. |
| `GET /oauth/authorize` | Validate request and route the browser to consent. |
| `POST /api/oauth/authorizations/:id/approve` | Supabase-authenticated approval with exactly one World. |
| `POST /api/oauth/authorizations/:id/deny` | Denial and safe redirect. |
| `POST /oauth/token` | Single-use code and PKCE exchange; never accepts Supabase, gateway, controller, device, background-agent, or model-provider credentials. |
| `POST /mcp` | Authenticated Streamable HTTP JSON-RPC. |
| `GET /api/me/agent-connections` | Minimal owner connection list and revoke links, including after later Membership loss; omits inaccessible World details/manifests. |
| `GET /api/worlds/:environmentId/agent-connections` | RLS-scoped list plus fresh manifests. |
| `GET /api/worlds/:environmentId/agent-connections/:connectionId` | RLS-scoped detail plus fresh manifest. |
| `POST /api/worlds/:environmentId/agent-connections/:connectionId/revoke` | Owner/admin revocation. |
| `POST /api/worlds/:environmentId/agent-connections/:connectionId/renew` | Owner renewal intent; approval still requires an administrator and fresh sign-in. |

The setup/consent screen shows client name, redirect hostname, selected World, requested operations, 30-day lifetime, and how to revoke before approval. The list shows client, owner, World, state, created time, last successful authentication or `No successful authentication`, expiry, and available operations. Detail renders the freshly generated Access Manifest. Revocation controls appear for the owner and current Organization administrators only. Views contain no credential, fingerprint, authorization code, PKCE value, redirect query secret, private World configuration, network address, or presigned URL.

Direct lookups outside current Organization or World permissions return the same `404 Not Found` shape as a nonexistent connection. Lists rely on RLS rather than post-query filtering. An owner whose Membership was later deactivated has one deliberately narrower safety path at `GET /api/me/agent-connections`: it can show the owner's client name, Connection Identifier, state, expiry, and Revoke control, but no World name, Access Manifest, operations, member data, or other tenant content. Revocation on that path verifies the Supabase subject against `owner_user_id` through the narrow lifecycle function described above.

## Data Models

All tenant-owned tables use UUID keys, UTC `timestamptz`, non-null `organization_id`, and, where scoped, non-null `environment_id`. They receive `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Composite foreign keys or constraint triggers enforce that each World belongs to the same Organization. Runtime grants are added only for required operations.

### `app.agent_client_registration`

Public OAuth client metadata, not an authorization grant.

| Field | Notes |
|---|---|
| `id` | Opaque client identifier. |
| `client_name` | Trimmed display name with bounded length. |
| `redirect_uris` | Validated exact URI array. |
| `token_endpoint_auth_method` | `none` in the first release. |
| `registration_source` | `pre_registered` or `dynamic`. |
| `created_at`, `disabled_at` | Registration lifecycle. |

Registration grants no tenant access and contains no Organization or World. The table is not readable through tenant repositories. OAuth metadata endpoints return only the minimum protocol metadata needed by the registering client.

### `app.agent_authorization_request`

Short-lived, single-use browser authorization/renewal state.

| Field | Notes |
|---|---|
| `id` | High-entropy request handle shown in the browser URL. |
| `client_id`, `redirect_uri`, `state` | Exact validated OAuth request values. `state` is returned unchanged and is never interpreted. |
| `resource` | Exact canonical MCP resource URI. |
| `requested_operations` | Non-empty subset of the fixed first-release Discovery Operations. |
| `code_challenge`, `code_challenge_method` | S256 only. |
| `renewal_connection_id` | Null for creation; stable connection ID for renewal. |
| `expires_at`, `consumed_at`, `denied_at` | Short request lifecycle. |

Before approval this table has no tenant ownership and grants no access. Approval atomically creates the tenant-owned approved grant below and invalidates the browser request. Unapproved requests expire quickly and are deleted by bounded retention.

### `app.agent_authorization_grant`

A short-lived approved authorization code record.

| Field | Notes |
|---|---|
| `id`, `code_fingerprint` | The code is returned once; only its keyed fingerprint is stored. |
| `owner_user_id`, `organization_id`, `environment_id` | Supabase-authenticated approver-selected scope. |
| `client_id`, `redirect_uri`, `resource` | Bound OAuth values. |
| `granted_operations` | Validated Discovery Operation subset. |
| `code_challenge` | Bound PKCE S256 challenge. |
| `renewal_connection_id`, `requested_by_user_id`, `approved_by_user_id` | Creation/renewal provenance. |
| `approved_at`, `expires_at`, `consumed_at` | Ten-minute, single-use lifecycle. |

The grant is not a Connection Credential and cannot call `/mcp`. Token exchange consumes it in the same transaction that creates or renews the Agent Connection.

### `app.agent_connection`

| Field | Notes |
|---|---|
| `id` | Stable non-secret Connection Identifier. |
| `organization_id`, `environment_id` | Exactly one owning Organization and one World scope. |
| `owner_user_id` | Connection Owner. |
| `client_id`, `client_name_snapshot` | Registered client plus reviewable historical name. Current UI can also show current registration metadata. |
| `state` | `pending`, `active`, `revoked`, or `expired`. |
| `granted_operations` | Non-empty subset of implemented Discovery Operations for current generation. |
| `credential_generation` | Positive integer, incremented on renewal. |
| `credential_issued_at`, `credential_expires_at` | Absolute lifetime; expiry is exactly 30 days after issuance. |
| `created_at`, `activated_at`, `revoked_at`, `last_successful_authentication_at` | Reviewable lifecycle timestamps. |
| `version` | Optimistic lifecycle version. |

Constraints require the Environment to belong to the Organization, owner to have belonged to that Organization at creation, one World only, valid state/timestamp combinations, and exactly the supported operation vocabulary. Current Membership is not copied into the connection.

### `app.agent_connection_credential`

| Field | Notes |
|---|---|
| `connection_id`, `organization_id`, `environment_id`, `generation` | Composite ownership and stable history link. |
| `credential_fingerprint` | Unique HMAC-SHA-256 digest; never accepted over the wire. |
| `issued_at`, `expires_at`, `replaced_at`, `revoked_at` | Verification and explanatory lifecycle. |

One row per generation permits immediate rejection of replaced credentials and attribution of known-connection failed-authentication thresholds without storing reusable secrets. Only the row matching the connection's current generation can authenticate.

### `app.agent_security_event`

Append-only tenant-owned audit record.

| Field | Notes |
|---|---|
| `id`, `organization_id`, `environment_id`, `connection_id` | Tenant and World ownership. |
| `event_type` | `created`, `activated`, `renewed`, `revoked`, `expired`, or `failed_authentication_threshold_crossing`. |
| `credential_generation` | Generation affected by the event. |
| `actor_type` | `interactive_user`, `agent_client`, or `system`. |
| `actor_id` | User/connection ID where applicable; null only for a defined system expiry actor. |
| `occurred_at` | Database timestamp. |
| `details` | Bounded redacted JSON with no credential, household secret, address, installation detail, or signed URL. |
| `deduplication_key` | Unique key for exactly-once transition/threshold events. |

Creation, activation, renewal, revocation, and expiry insert exactly one event in the same transaction as their transition. Events are immutable to runtime roles. RLS allows authorized interactive members to review only events permitted by their Organization and World permissions; the first-release MCP tools do not expose the event log.

### `app.agent_auth_failure_window`

Short-retention rate-limit state keyed by HMAC fingerprints. Known-connection rows include tenant ownership and generation; unknown-token/source rows do not. It stores bucket start, count, threshold-event flag, and expiry, never a raw token or network address. Cleanup is operational and does not change connection history.

### RLS policy outline

| Principal and operation | Allowed rows | Denied rows |
|---|---|---|
| Interactive Administrator, connection create/approve | Connections/grants for Worlds currently administered in own Organization | Foreign Organization/World, non-discovery grants |
| Connection Owner, read/revoke/renew intent | Own connection metadata; owner revocation remains available after Membership loss, while World details and manifests still require current World permission | Another member's connection unless current administrator |
| Interactive Administrator, read/revoke | Connections in currently administered Organization and accessible World | Foreign tenant/World |
| Interactive Operator/Observer, read | Connections visible under current Organization and World permissions | Lifecycle writes and unauthorized Worlds |
| Agent Client, status/manifest | Own active connection, bound World identity, owner display identity, current Membership input | All other connections and all World content tables |
| Expiry worker | Narrow definer transition for due rows only | Arbitrary reads or non-expiry writes |

### Data retention

Authorization requests and unredeemed grants are deleted after a short operational retention. Agent Connections and Security Events remain as non-secret explanatory history. Credential fingerprints may remain to reject and rate-limit former credentials; plaintext credentials, codes, PKCE verifiers, Supabase tokens, private configuration, and client-provided secrets do not. Authentication failure buckets expire after their configured window plus a short troubleshooting period.

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection consolidated overlapping positive/negative clauses into the properties below. Database transaction atomicity, RLS policy enforcement, OAuth browser redirects, UI rendering, process restart, and hosted-service wiring remain integration, component, or smoke tests because repeated generated in-memory examples would not validate those external boundaries.

### Property 1: Client names normalize or reject without effects

For all submitted client-name strings, validation either returns the leading-and-trailing-whitespace-trimmed non-empty name or rejects the input; every rejected input leaves connection persistence and credential issuance unchanged.

**Validates: Requirements 1.2, 1.9**

### Property 2: Connection creation eligibility is exact

For all current Users, Memberships, Organization Roles, World ownership sets, and requested World selections, connection creation is eligible if and only if the User has an active Membership with the Administrator role and the selection identifies exactly one World in that administrative scope; every ineligible combination leaves connections and credentials unchanged.

**Validates: Requirements 1.3, 1.10, 1.12, 1.13**

### Property 3: The operation boundary is discovery-only

For all requested operation sets and MCP method or tool names, authorization and exposure include an operation if and only if it is one of the implemented first-release Discovery Operations and is granted to the connection; every unknown, unimplemented, or Product Operation produces a method-unavailable result without invoking a tenant repository, Product Operation handler, or state-changing boundary.

**Validates: Requirements 1.4, 1.11, 3.8, 4.5, 4.6, 4.7, 5.1, 5.2**

### Property 4: Created connections preserve the approved binding and exact lifetime

For all valid approved grants and credential issuance instants, the created Pending connection preserves the approved owner, Organization, exactly one World, client, and granted Discovery Operations, assigns a unique Connection Identifier, and sets credential expiry to exactly 30 days after issuance.

**Validates: Requirements 1.5, 1.6, 6.6**

### Property 5: Only the current verified Active credential creates a principal

For all bearer values, persisted lifecycle states, credential generations, expiry instants, and conflicting request-supplied identity or scope fields, an Agent Client Principal is created if and only if the bearer verifies as the connection's current, unexpired generation and the persisted connection is Active; its Connection Identifier, owner, Organization, World, and grants equal persisted values, while missing, malformed, unknown, Pending, Revoked, Expired, replaced, cross-issuer, or wrong-purpose credentials create no principal, return no tenant data, invoke no operation, and leave state unchanged.

**Validates: Requirements 2.1, 2.2, 2.3, 2.4, 2.5, 2.6, 6.5, 6.8, 6.11, 10.5**

### Property 6: Sensitive credential material never enters retained or returned projections

For all current and former connection credentials, authorization codes, Supabase tokens, gateway credentials, device credentials, model-provider credentials, household credentials, private addresses, private installation details, and presigned-URL canaries, persisted connection metadata, retained history, Security Events, Access Manifests, web views, MCP results, public errors, and log-safe projections contain none of the complete canaries; only explicitly allowed non-reusable fingerprints and non-secret explanatory metadata may remain.

**Validates: Requirements 1.15, 2.7, 2.8, 6.13, 6.14, 7.10, 8.12**

### Property 7: Effective Authorization is the current least-authority intersection

For all Active connections, current owner Membership states and roles, Organization and World ownership relationships, grants, implemented operations, equivalent human authorization sets, and requested World/operation values, Effective Authorization equals the intersection of those current inputs and is always a subset of the owner's equivalent Animates authority; a missing, inactive, foreign, out-of-scope, or unauthorized input yields no operation, no tenant data, no existence disclosure, and no state change.

**Validates: Requirements 3.1, 3.2, 3.3, 3.4, 3.5, 3.6, 3.7, 3.8**

### Property 8: Access Manifest identity and time fields are complete and faithful

For all valid current connection, owner, World, protocol, and authorization records, Access Manifest projection includes every required identity, lifecycle, World, MCP feature, expiry, and current-role field exactly once, and its generation timestamp parses to the generation instant and includes `Z` or an explicit UTC offset.

**Validates: Requirements 4.2, 4.3, 7.2, 7.3**

### Property 9: Access Manifest operations equal the complete callable set

For all operation registries, connection grants, current authorization sets, availability states, and safeguard definitions, the Access Manifest's available operation names equal exactly the implemented ∩ callable ∩ granted ∩ currently authorized set, sorted stably, and every included operation contains its purpose, one-World scope, read/write classification, approval behavior, availability, and applicable safeguard description without claiming a bypass.

**Validates: Requirements 4.4, 4.5, 4.6, 4.7, 4.10**

### Property 10: Revocation authority is owner-or-current-administrator only

For all revocation actors, connection owners, Organizations, Membership states, and roles, a revocation transition is authorized if and only if the actor is the Connection Owner or an active Administrator in the owning Organization with current World access; every other actor leaves the connection and Security Events unchanged. Owner revocation remains available as a safety control even if the owner's Membership was later deactivated.

**Validates: Requirements 6.1, 6.2, 6.3, 7.5, 7.6, 7.7**

### Property 11: Credential generation replacement is monotonic and exclusive

For all valid renewal histories, each successful renewal increases the credential generation, assigns a new expiry exactly 30 days after replacement issuance, and makes only the new generation eligible for Pending initialization; all earlier generations remain permanently unusable.

**Validates: Requirements 6.10, 6.11, 6.13, 6.14**

### Property 12: Security Event construction is complete, redacted, and threshold-exact

For all lifecycle transitions, acting principals, connection scopes, credential generations, failure-window counts, and sensitive canaries, event construction includes the Connection Identifier, event type, actor, Organization, World, generation, and event time, excludes every sensitive canary, and emits a failed-authentication-threshold event if and only if that attempt changes the applicable count from below the threshold to meeting or exceeding it.

**Validates: Requirements 8.8, 8.10, 8.11, 8.12**

### Property 13: Protocol validation fails closed

For all unsupported protocol-version strings and malformed JSON-RPC or MCP message shapes, request handling returns the matching protocol-version or malformed-request category and does not authenticate a principal, return tenant data, invoke an Agent Operation, or change state.

**Validates: Requirements 9.2, 9.3, 9.10**

### Property 14: Authentication rate-limit selection is exact

For all configured rate limits and authentication-attempt window states, attempts at or below the limit follow the normal credential-verification path, while attempts above the limit return the rate-limit category without private data access, Agent Operation execution, or unauthorized state change.

**Validates: Requirements 9.8, 9.9, 9.10**

## Error Handling

Errors are typed internally and mapped once at the HTTP/MCP boundary. Logs may contain a correlation ID, error category, operation name, connection identifier only after verified attribution, and redacted technical cause. They never contain bearer values, authorization codes, PKCE verifiers, Supabase sessions, private World configuration, raw source addresses, or signed URLs.

### HTTP and MCP error mapping

| Condition | HTTP result | MCP/JSON-RPC result | State and disclosure rule |
|---|---|---|---|
| Missing or invalid bearer credential | `401 Unauthorized` with protected-resource challenge | No tenant-bearing JSON-RPC result | No principal; generic authentication message. |
| Valid credential with insufficient current grant/role | `403 Forbidden` | Authorization error with no unavailable-scope detail beyond the required discovery scope | No handler call; do not reveal foreign World, connection, or membership existence. |
| Invalid Origin | `403 Forbidden` | Optional JSON-RPC error with null ID | Checked before authentication; no tenant access. |
| Oversized body | `413 Payload Too Large` | Size-limit category where a safe ID is available | Rejected by Fastify before credential verification. |
| Wrong content type, invalid JSON, batch, or malformed envelope | `400 Bad Request` | Invalid Request (`-32600`) or Parse Error (`-32700`) as applicable | No operation or state change. |
| Unsupported MCP protocol version | `400 Bad Request` | Protocol-version error | Pending stays Pending; no tenant content. |
| Unknown method or Product Operation | `200` with JSON-RPC error, or protocol-required HTTP status | Method Not Found (`-32601`) / method-unavailable tool result | No private World read or write. |
| Unknown tool arguments | `200` with JSON-RPC error | Invalid Params (`-32602`) | No handler side effect. |
| Authentication rate exceeded | `429 Too Many Requests` with bounded `Retry-After` | Rate-limit category if request ID is safely known | No tenant operation; threshold event only for attributable crossing. |
| Current authorization records unavailable | `503 Service Unavailable` | Availability category | No cached broader permissions and no partial manifest. |
| Lifecycle/event transaction fails | `503 Service Unavailable` | Persistence category | Last committed state remains authoritative; report no durable success. |
| Connection/World direct web lookup missing or unauthorized | `404 Not Found` | Not applicable | Same status/body shape in both cases. |
| Dynamic registration invalid | `400 Bad Request` | OAuth registration error | No tenant access or registration grant. |
| OAuth authorization request invalid | OAuth `invalid_request` or `unauthorized_client` response | Not applicable | Redirect only when the redirect URI was already validated; otherwise render local error. |
| Consent denied | Exact validated redirect with `error=access_denied` and original state | Not applicable | No approved grant, connection, or credential. |
| Authorization code invalid, expired, consumed, redirect/resource/client mismatch, or PKCE failure | OAuth `invalid_grant` response | Not applicable | No connection/credential mutation and no identifying detail. |
| Credential commit succeeds but response is lost | Client receives no token | Not applicable | Plaintext cannot be reconstructed. The Pending connection expires; user authorizes a new connection. Never store plaintext for replay. |
| Activation commit succeeds but initialize response is lost | Client may retry initialize with same credential | Idempotent InitializeResult | Existing Active state is returned; no duplicate activation event. |
| Concurrent revoke/expire/renew | One versioned transition wins | Current committed state or conflict/retry response | Unique event key prevents duplicate lifecycle events. |

### Expiry and renewal failures

At `credential_expires_at`, verification first invokes the idempotent expiry transition. If expiry commits, authentication returns 401. If the expiry transition cannot persist, the server returns availability/persistence failure and does not treat the connection as Active. This fails closed while preserving the last committed row as the audit authority.

Renewal never returns a credential to the browser. If the client is not present to redeem the approved renewal code, no replacement occurs. If replacement commits but the HTTPS response is lost, the new plaintext cannot be recovered; the owner must repeat explicit authorization. This is preferable to storing recoverable plaintext or silently retaining the old credential.

### MCP availability and statelessness

The route accepts one JSON-RPC message per POST. `GET /mcp` returns 405, so there is no SSE stream to resume. A client disconnect does not cancel or roll back a committed lifecycle transition. Discovery calls are read-only and bounded. Container replacement loses no authorization state because connection, generation, grant, event, and throttle records live in PostgreSQL.

## Testing Strategy

The test plan uses Vitest for unit/component/integration tests, the existing `fast-check` dependency for pure and in-memory stateful properties, an isolated PostgreSQL database with production migrations and runtime roles for RLS tests, and protocol-level tests against the built Fastify app. Property tests never call Supabase, paid services, or physical devices.

### Property-based tests

Implement one fast-check test for each numbered property above. Each test runs at least 100 iterations, records the failing seed/path, and carries a comment in this exact form:

```text
Feature: agent-connection, Property {number}: {property title}
```

Generators include Unicode/whitespace names, UUID ownership graphs, role and membership states, operation sets with unknown/Product names, issuance instants around calendar and precision boundaries, lifecycle/generation histories, bearer tokens from every project credential class, secret/private-field canaries, malformed JSON-RPC shapes, supported and unsupported protocol versions, and rate-limit counts around thresholds.

Properties 5, 7, 9, 11, and 14 should use a small reference model and compare the production policy/state-transition function to that model. Property 6 runs every persistence DTO and response serializer through one recursive canary scanner. Property 3 uses handler and repository spies to prove unknown operations stop before I/O.

### Unit tests

Use focused examples for:

- HMAC credential fingerprinting, pepper separation, token syntax/length, and constant public failure shape;
- PKCE S256 challenge verification, exact redirect comparison, canonical resource comparison, authorization-code expiry and one-time consumption planning;
- protected-resource and authorization-server metadata documents;
- operation scope parsing and stable tool descriptor schemas;
- supported initialize response, `notifications/initialized`, ping, empty tool arguments, and JSON-RPC error IDs;
- Access Manifest null last-authentication mapping to `No successful authentication`;
- generated-at serialization and stable operation ordering;
- lifecycle transition plans, optimistic versions, expiry at the exact boundary, and idempotent repeated activation/revocation/expiry;
- error-category-to-HTTP/JSON-RPC/OAuth mappings; and
- redacted logging fields.

### React component tests

Extend the current `OwnedWorld` tab pattern and test:

- consent shows client name plus redirect hostname, exactly one selected World, requested Discovery Operations, 30-day lifetime, deny, approve, and revocation explanation before approval;
- signed-out consent preserves the authorization request through Supabase sign-in and returns to consent;
- non-administrators cannot approve creation;
- list and detail show every required field and current available operation;
- null authentication time renders exactly `No successful authentication`;
- owner and current Organization administrator see Revoke, while other members do not;
- revoked/expired/pending states and renewal instructions are explicit;
- no credential, fingerprint, authorization code, private World configuration, or private address appears in DOM snapshots; and
- direct unauthorized detail renders the same not-found state as a nonexistent connection.

### PostgreSQL, RLS, and atomicity integration tests

Apply the real migrations to an isolated disposable PostgreSQL database. Use only the non-owner `NOBYPASSRLS` runtime identity for behavior under test.

Cover:

- non-null and composite Organization/World ownership constraints for connections, credentials, grants, and Security Events;
- forced RLS flags and grants on every new tenant table;
- Interactive Administrators, Operators, Observers, inactive/missing members, Agent Clients, gateways, and background agents;
- cross-Organization and cross-World list, individual read, insert, update, and lifecycle attempts;
- Agent Client access to only its own connection/World identity/owner display and denial on every existing World-content table;
- context establishment order before repository access;
- pooled physical connection reuse across alternating principal types after commit, rollback, thrown callback, and canceled query;
- rollback/cleanup failure destroys the pooled client;
- exact credential bootstrap lookup returning only minimal metadata;
- concurrent creation, activation, renewal, revocation, expiry, and failed-auth threshold updates;
- event-insert failure rolling back its lifecycle transition;
- unique event keys producing exactly one event under races;
- product content table snapshots remaining unchanged across all lifecycle transitions; and
- last-successful-authentication time changing only after successful current-state verification.

### OAuth and MCP protocol integration tests

Run the built Fastify app with a fake Supabase verifier and real test PostgreSQL:

1. begin without a bearer and verify the `WWW-Authenticate` resource-metadata challenge;
2. discover resource and authorization metadata;
3. dynamically register a public test client, plus exercise a pre-registered client;
4. send an Authorization Code request with PKCE S256 and exact `resource`;
5. approve as an Administrator for one World and deny as each disallowed role;
6. exchange the one-time code and verify plaintext appears only in that response;
7. initialize the Pending credential and verify activation/event commit precedes InitializeResult;
8. send `notifications/initialized`, `tools/list`, and both discovery `tools/call` requests with the bearer on every POST;
9. verify no Product Operation, resources, prompts, or server-initiated capability is advertised;
10. revoke, expire, and renew, proving former generations fail immediately; and
11. recreate the Fastify service and verify persisted state controls requests without an open browser.

Negative cases include redirect mismatch, resource mismatch, plain/missing PKCE, expired/reused code, malformed OAuth request, unsupported protocol version, missing version after initialization where required, malformed JSON-RPC, batch input, invalid Origin, wrong content type, oversized request, forged Supabase/gateway/controller/background/model credential, unavailable authorization records, and rate-limit exhaustion.

Use the official MCP client SDK as a black-box compatibility client in addition to direct HTTP fixtures. Pin the SDK version and run dependency audit plus the transport-isolation regression test. No mutable SDK server/transport instance may be shared across concurrent client requests.

### Supabase Auth integration and smoke tests

Against the configured test project, verify that the consent API accepts a valid current Supabase session, rejects invalid/expired sessions, resolves the internal User and current Membership, and can require fresh authentication for approval/renewal. The test must not accept a Supabase user token at `/mcp`.

Build one container and smoke-test that the same Hosted Web Service serves the web consent/view routes, metadata, OAuth endpoints, and `/mcp`. Replace the process between activation and discovery and confirm PostgreSQL state is re-read. No gateway, Bedrock, S3, Mate, Director, device, observation, investigation, evidence, or action service should be configured or called by this test.

### Security tests

- Scan tracked files, test output, logs, HTML, JSON, database text/json columns, and Security Events for generated credential and private-data canaries.
- Verify HTTPS-only production metadata and redirects, exact redirect matching, state round-trip, PKCE S256, authorization-code single use, canonical resource/audience binding, restrictive CORS, and optional Origin rejection.
- Verify dynamic registration size/rate limits and reject wildcard, fragment-bearing, userinfo-bearing, and unsafe redirect URIs.
- Verify unknown credentials cannot be attributed to a tenant and cannot create a tenant Security Event.
- Verify known revoked/expired/replaced fingerprints can create at most one threshold-crossing event per window without retaining the attempted token.
- Review the pinned MCP SDK release and re-run the concurrent request-ID collision test before deployment.

## Requirements Traceability

| Requirement | Primary design coverage | Primary validation |
|---|---|---|
| 1 | Authorization sequence; AgentAuthorizationService; approved grants; connection/credential models | Properties 1–4; OAuth and atomicity integration |
| 2 | Credential verifier; request pipeline; credential model | Properties 5–6; protocol/security tests |
| 3 | Effective Authorization; RLS extension | Property 7; pooled-RLS integration |
| 4 | AccessManifestService and operation registry | Properties 8–9; freshness integration |
| 5 | Discovery-only MCP capability and dispatch | Property 3; SDK compatibility and no-product-call spies |
| 6 | Lifecycle state machine and renewal generation | Properties 5, 10–11; concurrent transaction tests |
| 7 | Web routes/views | Properties 6, 8, 10; React and RLS integration |
| 8 | Tenant-owned schema, RLS, Security Events | Properties 6 and 12; migration/RLS/atomicity integration |
| 9 | Request pipeline and error mapping | Properties 13–14; Fastify protocol integration |
| 10 | Existing Hosted Web Service, Supabase Auth, PostgreSQL, and restart behavior | Property 5; Supabase/container/restart tests |
