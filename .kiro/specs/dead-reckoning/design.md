# Design Document: Dead Reckoning

> **Frozen on 2026-11-13.** This spec records the Dead Reckoning proof of concept as built to that date, and is the one story in the [Foundation epic](../../../docs/epics/foundation.md). The implementation moved from the gateway and Investigation design described here to a board and Channel design; the dated notes in `tasks.md` say where.
>
> Do not edit it. Open work now lives in the epics under `docs/epics/`. A change to anything described here becomes a story in an epic; that story says which requirements it replaces, and the "Replaced requirements" table in `requirements.md` records it. Adding a row to that table is the only edit this spec receives.

## Overview

Dead Reckoning is the primary experience built on a small reusable Animates core; product intent lives in `.kiro/steering/product-vision.md`. Animates hosts many self-contained Worlds. Everything specific to one World (its devices, Mates, personalities, voices, Scenario, and skin) is configuration, and the platform code contains nothing specific to Dead Reckoning. It uses a small hybrid architecture. One container on Amazon ECS Express Mode hosts the World pages and the application API, plus a small worker that claims pending work from PostgreSQL; no progress is ever held only in process memory, so a replaced container loses nothing. EventBridge Scheduler starts the nightly Daily Episode render. Supabase provides PostgreSQL and browser authentication. Amazon Bedrock supplies character reasoning behind a portable model interface. Private Amazon S3 stores evidence media. One always-on outbound local Environment Gateway per World connects devices that cannot reach Animates themselves, persists a tiny local outbox, submits observations, and executes approved commands.

The architecture preserves two product loops:

1. **Living character continuity:** each Mate, such as Moulder, Scullery, and Deep Focus, keeps a stable identity, profile, beliefs, goals, relationships, and memories within its World.
2. **Grounded physical investigation:** a real Observation reaches the Mate whose Body captured it, and the World's Channel carries the conversation that follows; when a Mate or the Director decides something needs looking into, a case (Investigation) opens; disagreement affects a recorded decision; a human approves one bounded physical action where its setting asks; post-action evidence determines the outcome; and the case becomes a persisted Case History. Each Mate's beliefs, goals, feelings about the others, and Memories grow when an exchange it took part in winds down, and from cases, only when warranted.

The model can propose interpretations and continuity changes, but it cannot access device credentials or invoke device tools. Deterministic application code owns authorization, capability checks, approval binding, checkpoint transitions, command claims, outcome classification, citation validation, persistence, and fact/fiction labels.

### Approved implementation baseline

- **Hosted application:** TypeScript on a supported Node.js LTS release, Fastify for HTTP, and React with Vite for the World pages, deployed as one container on Amazon ECS Express Mode (Fargate, `us-east-1`, chosen for the widest Bedrock model selection), with the image in Amazon ECR. `infra/aws/bootstrap.sh` and `infra/aws/deploy.sh` create and deploy it.
- **Authoritative data:** Supabase PostgreSQL with checked-in SQL migrations and a conventional PostgreSQL client such as `pg`. PostgreSQL row-level security (RLS) enforces pooled Organization and Environment isolation.
- **Interactive identity:** Supabase Auth in the browser. The web service verifies access-token signatures and claims, then maps the verified subject to an internal User and active Membership.
- **Service identity:** separately provisioned Background Agent and Environment Gateway principals. Neither principal is represented as a User.
- **Character model:** `CharacterModel` remains provider-independent; `BedrockCharacterModel` is the approved adapter.
- **Evidence media:** one private S3 bucket. PostgreSQL stores RLS-protected metadata and server-generated object keys.
- **Local edge:** one minimal Environment Gateway per World, on the household computer (the older iMac for the cottage), for devices that cannot reach Animates themselves. For now it connects every cottage device, Tuya devices included. It monitors validated sources, does light preparation such as taking a still from a camera stream, persists only an outbound spool and command-execution ledger locally, sends idempotent API requests, and executes approved commands. It has no character and does no reasoning.
- **Live UI updates:** ordinary polling is sufficient for the first slice. Server-Sent Events may be added within the same web service if polling harms the demo, but no workflow depends on a connected browser.
- **Testing:** Vitest for examples and integration tests, fast-check for the small pure-invariant core, PostgreSQL/RLS integration tests against an isolated test database, and supervised hardware checks.

The browser never connects directly to tenant tables with a privileged key. The web service is the application boundary for all tenant operations. Supabase documents that secret and service-role credentials bypass RLS, so those credentials are excluded from runtime tenant access ([Supabase: Securing your data](https://supabase.com/docs/guides/database/secure-data)).

### Minimum implementation path

The first vertical slice requires:

- one web/API container deployment on ECS Express Mode;
- one Supabase project with a global Device Model catalog, lean tenant schema, forced RLS, seed data, and a small connection pool;
- one private S3 bucket and least-privilege web service IAM role;
- one Environment Gateway with a tiny durable SQLite spool or equivalent embedded store;
- one validated observation path and one validated physical Device Adapter;
- one `CharacterModel` implementation for a bootstrap-validated Bedrock model;
- a bounded, idempotent observation-ingest endpoint and the pending-work worker;
- one World page with the Channel, characters, evidence, approval, command/result status, Case History, and unavailable states; and
- restart tests for the gateway, web service request flow, Processing Checkpoints, Mates, and Case History.

The gateway spool is not a second system of record. It stores only outbound event envelopes, delivery/idempotency state, and command IDs needed to prevent repeat physical execution. PostgreSQL remains authoritative for identities, permissions, observations, investigations, approvals, character continuity, Memory Decisions, and Case Histories. A browser is never required for observation ingest, Investigation advancement, approval waiting, or restart recovery.

### Decisions required now

- Confirm the deployment region supports the chosen Bedrock model, S3, and acceptable Supabase connectivity and latency.
- Bootstrap-test the chosen Bedrock model and exact structured-output schema. Bedrock structured outputs vary by model, endpoint, region, and schema limits, so application-side validation remains mandatory ([Amazon Bedrock: Structured outputs](https://docs.aws.amazon.com/bedrock/latest/userguide/structured-output.html)).
- Select the direct PostgreSQL connection or Supabase session-pooler path after a connection/restart test from the web service. The web service is a long-lived service, so the design does not assume transaction-pooler behavior.
- Select one physical action and one post-action observation after exact-device validation, preferring a different source such as the fixed camera.
- Choose a short gateway token lifetime and a manual rotation procedure appropriate for the five-week release.

### Deferred options

Account-administration UI, invitations, billing, enterprise RBAC, external queues, Lambda, Step Functions, Supabase Edge Functions, AWS IoT Core, generic workflow engines, generic External Source connectors, IoT fleet management, generalized plugins, production observability, and SaaS operations are deferred. A second robot, outdoor operation, extra sensors, and public publishing remain behind the Release Gate.

No additional AWS service is justified beyond EventBridge Scheduler for the nightly episode render. PostgreSQL already supplies durable pending work, checkpoints, row locking, version checks, and idempotency records. A small worker in the web service claims pending work with `FOR UPDATE SKIP LOCKED`, performs one step, and commits; because nothing lives only in memory, a replaced or second container simply carries on. The gateway delivers device events and executes commands. S3 supplies private media, and Bedrock supplies model inference. Adding a queue, function platform, orchestration system, or IoT control plane would duplicate these narrow roles.

### Goals

- Complete one authentic, reliable vertical slice in five weeks.
- Keep Moulder and Scullery recognizable while allowing cited real experience to change continuity.
- Enforce Organization and Environment ownership at the database boundary.
- Continue observation and Investigation processing without a browser session or web service background thread.
- Make physical execution impossible without an available capability, explicit Permission, hard bounds, one execution claim, and Human Approval where the capability's setting requires it.
- Never infer physical success from transmission or acknowledgment.
- Keep factual records distinct from character interpretation.
- Preserve enough evidence to restore and explain the demonstrated case after restart.

### Non-goals

The release does not include account-administration screens, invitations, billing, enterprise roles, autonomy beyond each capability's setting, autonomous publishing, generic device discovery, production fleet management, generic External Source integrations, numeric belief confidence, event sourcing, distributed transactions, multi-region failover, or a generalized agent platform. Organization-based tenancy, Supabase Auth, PostgreSQL, cloud deployment, and RLS are foundational requirements, not non-goals.

### Research findings that constrain the design

- Supabase Auth issues and refreshes JWTs and stores Auth records in its protected Auth schema. The web service API can verify a bearer token and map its subject to application-owned User and Membership records; authorization still comes from the internal Membership rather than untrusted client-supplied tenant fields ([Supabase Auth architecture](https://supabase.com/docs/guides/auth/architecture), [JWT signing keys](https://supabase.com/docs/guides/auth/signing-keys)).
- Supabase warns that secret and service-role credentials bypass RLS. Runtime tenant queries therefore use non-owner, `NOBYPASSRLS` PostgreSQL roles; privileged credentials are limited to tightly controlled setup operations, not request handling ([Supabase: Securing your data](https://supabase.com/docs/guides/database/secure-data)).
- Supabase distinguishes persistent-server connection choices from transient/serverless choices, and its tooling documents different session and transaction pooling behavior. The long-lived web service process should use a small pool over the direct managed path or session pooler after a bootstrap test, rather than assume transaction-pooler session semantics ([Supabase connection management](https://supabase.com/docs/guides/database/connection-management), [Supavisor](https://supabase.com/docs/guides/database/supavisor)).
- AWS pooled PostgreSQL guidance recommends database RLS for pooled tenant isolation and describes application-established tenant context. This design follows that pattern while explicitly treating the web service as trusted to establish verified context ([AWS pooled PostgreSQL RLS guidance](https://docs.aws.amazon.com/prescriptive-guidance/latest/saas-multitenant-managed-postgresql/rls.html)).
- AWS closed App Runner to new customers on April 30, 2026, plans no new features, and recommends ECS Express Mode. Express Mode has no separate charge beyond the Fargate, load balancer, log, and data-transfer resources it creates. It places the load balancer and tasks in one set of subnets, which suits this service because it needs no static outbound address. Any automatically scaled web service provides bounded API requests but no durable scheduler contract, so the design keeps PostgreSQL as the authority for all pending work; the web service's worker only claims and commits work there, and a replacement container picks up where the last one stopped ([App Runner availability change](https://docs.aws.amazon.com/apprunner/latest/dg/apprunner-availability-change.html), [ECS Express Mode](https://docs.aws.amazon.com/AmazonECS/latest/developerguide/express-service-overview.html)).
- Bedrock structured output is constrained by supported models, endpoints, regions, and schema limits. The exact model/schema combination must pass bootstrap tests, and every response must still pass application schema and citation validation ([Amazon Bedrock: Structured outputs](https://docs.aws.amazon.com/bedrock/latest/userguide/structured-output.html)).
- Bedrock accepts only a JSON Schema subset and returns a 400 for unsupported features. `minLength` is documented as unsupported, `oneOf` and `uniqueItems` are not on the supported list (`anyOf` is), `minItems` allows only 0 or 1, and every object must set `additionalProperties` to `false`. First use of a new schema can take about 90 seconds to compile, and AWS advises a client read timeout of at least 120 seconds. The application validator therefore carries constraints the provider schema cannot express ([Amazon Bedrock: Structured outputs](https://docs.aws.amazon.com/bedrock/latest/userguide/structured-output.html)).
- iRobot states that Wi-Fi-connected Roombas do not expose an open API. Roomba support remains experimental until the exact Roomba 960 and firmware pass supervised checks ([iRobot Open API availability](https://answers.irobot.com/en-GB/knowledge/9840)).
- TP-Link documents local RTSP and ONVIF Profile S for supported Tapo cameras, with a dedicated camera account and local-network constraints. Exact C520WS stream, event, and PTZ behavior still requires validation ([TP-Link RTSP/ONVIF guidance](https://www.tp-link.com/uk/support/faq/2748/)).
- The attached Kiroween reference requires a working new application, a public GitHub repository containing the root `.kiro` directory, a public YouTube demonstration under three minutes, concrete Kiro-use evidence, and disclosure of pre-existing and third-party work. The live rules remain authoritative ([planning brief](../../../docs/kiroween-2026/README.md), [local rules reference](../../../docs/kiroween-2026/official-rules.md), [live rules](https://kiroween.devpost.com/rules)).

Content from external sources was paraphrased for compliance with licensing restrictions.

## Architecture

### Context and deployment

```mermaid
flowchart LR
    Browser[Mission Control browser]
    Auth[Supabase Auth]
    App[One ECS Express Mode web/API service]
    DB[(Supabase PostgreSQL)]
    S3[(Private Amazon S3 media)]
    Bedrock[Amazon Bedrock]
    Gateway[Always-on outbound local Environment Gateway]
    Spool[(Tiny local durable outbox)]
    Devices[Validated physical devices]

    Browser <-->|sign-in / refresh| Auth
    Browser <-->|verified JWT, HTTP| App
    App <-->|contextual RLS transactions| DB
    App <-->|short-lived presigned operations| S3
    App -->|portable CharacterModel| Bedrock
    Gateway <-->|gateway token, ingest / command poll| App
    Gateway <--> Spool
    Gateway <--> Devices
```

ECS may replace or scale container instances at any time without changing correctness. The worker claims one pending step at a time from PostgreSQL and returns success only after the step's state and checkpoint commit; otherwise it commits nothing and the step is claimed again later. A browser is never part of this loop.

### Trust boundaries

```mermaid
flowchart TB
    UntrustedBrowser[Browser and request fields]
    LocalGateway[Provisioned Environment Gateway]
    AuthVerifier[JWT or gateway-token verification]
    AppPolicy[Trusted web service authorization/context layer]
    RuntimeRole[Non-owner NOBYPASSRLS runtime role]
    RLS[Forced PostgreSQL RLS and constraints]
    TenantRows[Tenant-owned rows]
    Bucket[Private S3 bucket]

    UntrustedBrowser --> AuthVerifier
    LocalGateway --> AuthVerifier
    AuthVerifier --> AppPolicy
    AppPolicy -->|SET LOCAL verified context| RuntimeRole
    RuntimeRole --> RLS
    RLS --> TenantRows
    AppPolicy -->|only after authorized metadata transaction| Bucket
```

RLS protects against omitted application filters and rejects unauthorized row access and cross-tenant references for correctly authenticated principals. It does not protect against a fully compromised web service backend that controls the runtime database credential and context-setting code. The backend, migration pipeline, signing keys, and AWS IAM role remain trusted components and require least privilege, secret protection, review, and tests.

### Runtime module boundaries

```mermaid
flowchart TB
    UI[Mission Control]
    API[Fastify routes and authentication]
    Context[Principal Context Transaction Runner]
    Coordinator[Investigation Coordinator]
    Character[Character Orchestrator]
    Actions[Action Policy and Command Service]
    Evidence[Observation and Evidence Service]
    Media[Media Authorization Service]
    Provider[Provider Registry]
    Repos[PostgreSQL repositories]
    Model[Bedrock CharacterModel adapter]

    UI --> API
    API --> Context
    Context --> Coordinator
    Context --> Actions
    Context --> Evidence
    Context --> Media
    Coordinator --> Character
    Character --> Model
    Coordinator --> Actions
    Actions --> Provider
    Coordinator --> Repos
    Actions --> Repos
    Evidence --> Repos
    Media --> Repos
```

These are TypeScript modules in one deployable web service, not network services.

### Unattended processing sequence

```mermaid
sequenceDiagram
    participant D as Local source/device
    participant G as Environment Gateway
    participant A as Web service API
    participant P as PostgreSQL
    participant B as Bedrock
    participant U as Mission Control user

    D-->>G: validated local event
    G->>G: persist outbound envelope
    G->>A: PUT observation with idempotency key
    A->>P: gateway-context transaction: insert or return existing
    P-->>A: committed Observation
    A-->>G: Observation ID
    A->>P: record pending work for the Observation's Mate
    A->>P: worker, as the World's character agent: claim one step
    A->>B: optional single character request
    B-->>A: structured proposal
    A->>P: validate and commit state + checkpoint
    loop until terminal or waiting
        A->>P: worker claims and commits the next step
    end
    A-->>U: approval needed
    U->>A: approve exact bounds
    A->>P: user-context transaction: verify role and commit approval
    G->>A: request next approved command
    A->>P: gateway-context transaction: atomic claim
    A-->>G: signed/identified bounded command
    G->>G: persist command ID and local policy decision
    G->>D: execute once if local allowlist/bounds pass
    D-->>G: response / observation
    G->>G: persist result envelope
    G->>A: post result Observation and command result
    A->>P: worker resumes the Investigation
```

The worker performs one step at a time and records the next pending step until the durable state is `Completed`, `Incomplete`, or `Waiting_For_Approval`. A step performs at most one model call and one defined state transition. It succeeds only after committing the work state, completed-effect IDs, pending work, retry state, Processing Checkpoint version, and applicable Unattended Outcome State. Concurrent claims use row locking, an expected checkpoint version, unique effect/idempotency keys, and conditional updates so at most one claim advances a given version.

When the web service is replaced, no recovery action is required: the next worker claims the pending step from the authoritative committed prefix. When the gateway restarts, it reloads its tiny outbox and command ledger and redelivers anything unsent. It does not infer progress from a lost HTTP response or web service memory.

### Investigation state flow

```mermaid
stateDiagram-v2
    [*] --> Gathering: genuine Observation committed
    Gathering --> Interpreting: checkpoint committed
    Interpreting --> Deciding: validated Channel turns between Mates
    Deciding --> Waiting_For_Approval: permitted physical proposal set to Ask
    Deciding --> Command_Ready: permitted physical proposal set to Auto
    Deciding --> Concluding: no physical action
    Waiting_For_Approval --> Concluding: rejected or expired
    Waiting_For_Approval --> Command_Ready: exact approval committed
    Command_Ready --> Observing: gateway claims and attempts once
    Observing --> Concluding: result evidence available or insufficient
    Concluding --> Memory_Decisions: Case History draft and continuity proposals validated
    Memory_Decisions --> Completed: per-Mate decisions, optional Memories, continuity, and Case History commit
    Gathering --> Incomplete_Finalizing: required step cannot continue
    Interpreting --> Incomplete_Finalizing: bounded retry exhausted
    Observing --> Incomplete_Finalizing: required evidence path unavailable
    Incomplete_Finalizing --> Incomplete: partial Case History and per-Mate Memory Decisions committed
```

`Waiting_For_Approval`, `Completed`, and `Incomplete` are durable PostgreSQL states. For a capability set to Ask, no physical command can be returned before the approval transaction commits.

### PostgreSQL identity and RLS design

#### Principals

- **Interactive User Principal:** verified Supabase JWT subject mapped to an internal User and active Membership. Organization and Environment selection must also be authorized by that Membership.
- **Environment Gateway Principal:** verified separately issued, signed, rotatable token whose subject maps to an active Service Principal of kind `environment_gateway`, one Organization, and one Environment. It is never inserted into the User or Membership model. A Controller is the same kind of principal with one more limit: it is bound to the one Installed Device it was paired to, and may report Observations, inventory, and check results only for that device. It authenticates with a random controller token issued at pairing, stored only as a hash in `app.controller`, rather than a signed token.
- **Background Agent Principal:** seeded Service Principal of kind `background_agent`, scoped to one Organization and allowed Environments. The API selects it server-side when executing character/investigation steps. A request cannot name an arbitrary effective principal.
- **Migration Owner:** used only by controlled migrations and seeding. It is not available to web service request handling.

The worker runs character and Investigation work as the World's Background Agent and records what started it (a device event, a member's message, or the Heartbeat). A request cannot name an arbitrary effective principal.

#### Runtime database roles and connection path

Runtime SQL uses one or more least-privilege, non-owner PostgreSQL roles with `NOBYPASSRLS`. Every tenant-owned table has `ENABLE ROW LEVEL SECURITY` and `FORCE ROW LEVEL SECURITY`. Runtime roles receive only required table, sequence, and function grants. The Supabase secret/service-role credentials are never the runtime database identity because Supabase documents that they bypass RLS.

The web service uses a small application connection pool over either:

1. the direct managed PostgreSQL connection path, when network support and connection limits are acceptable; or
2. Supabase's session pooler, when direct connectivity is unsuitable.

The bootstrap must test prepared statements, transaction-local settings, reconnect behavior, TLS, and pool limits. Transaction-pooler mode is not selected unless a later test proves all context and driver behavior safe without session assumptions.

#### Contextual transaction rule

No tenant repository method receives a bare pooled client. All tenant operations use a single wrapper resembling:

```ts
type VerifiedPrincipalContext = {
  principalId: string;
  principalType: "interactive_user" | "background_agent" | "environment_gateway";
  organizationId: string;
  environmentIds: readonly string[];
  operation: string;
};

interface TenantTransactionRunner {
  run<T>(
    verified: VerifiedPrincipalContext,
    operation: (tx: TenantRepositories) => Promise<T>
  ): Promise<T>;
}
```

The runner begins an explicit transaction, sets transaction-local principal ID, principal type, Organization, authorized Environments, and operation, invokes a security-definer context-validation function with a fixed `search_path`, and only then exposes tenant repositories. Context values derive from verified JWT/service-principal records and server-side routing, never from request fields alone. `SET LOCAL` context disappears on commit or rollback before the connection returns to the pool. Failure to set or validate context causes fail-closed RLS helpers and no tenant query runs.

RLS policies use both `USING` and `WITH CHECK` as appropriate. Stable helper functions validate Membership role or Service Principal scope without accepting caller assertions. Organization/Environment columns are indexed. Composite foreign keys such as `(organization_id, environment_id, provider_id)` reference matching unique keys, or equivalent constraint triggers are used where PostgreSQL cannot express the relationship directly. These controls reject cross-Organization and cross-Environment references as well as row reads.

#### S3 authorization boundary

The S3 bucket blocks public access. Browser and gateway clients cannot list it and receive no AWS credentials. An upload flow first creates an RLS-authorized pending media-metadata row. The web service generates an opaque key such as `org/{organization_uuid}/env/{environment_uuid}/media/{media_uuid}` and returns a short-lived presigned PUT limited to that key, content type, and size policy. Finalization verifies object metadata before marking the row available. A download flow first reads the metadata under RLS and only then issues a short-lived presigned GET.

The web service IAM role receives only required object operations on the evidence prefix and no bucket-administration permissions. Deleting media is a separately authorized operation. Presigned URLs are bearer capabilities, so their expiry is short and they are not logged or sent to Bedrock.

### Key architectural decisions

| Decision | Choice | Rationale and consequence |
|---|---|---|
| Hosted runtime | One container on ECS Express Mode | App Runner is closed to new customers. A plain container keeps hosting portable, and Express Mode avoids hand-built load balancer and networking work. Correctness never depends on an in-memory worker or one container instance. |
| Unattended work | Pending work in PostgreSQL, claimed by a small worker in the web service | Works for every World, with or without a gateway, and for conversations started by members or the Heartbeat. Correctness lives in PostgreSQL, so container replacement is safe. |
| Durable workflow | PostgreSQL Investigation plus Processing Checkpoint | Each bounded request commits progress before response. No generic queue or workflow service is needed. |
| Tenant model | Pooled Organization rows with forced RLS and contextual transactions | Database policy catches omitted filters and invalid references while keeping one lean schema. |
| Authentication | Supabase Auth for people; separate signed tokens for gateways | Human and machine identities remain distinct. Internal roles/scopes remain authoritative. |
| Model | Portable `CharacterModel`, Bedrock adapter | Model-specific requests, structured output, and error translation stay outside the domain. |
| Media | Private S3 plus RLS-owned metadata | Keeps binary evidence out of PostgreSQL while preserving tenant authorization and provenance. |
| Gateway durability | Tiny local SQLite spool or equivalent | Supports network outage and at-most-once command safety without duplicating authoritative state. |
| Device/source integration | Separate physical and external adapter contracts over one Provider model | Both normalize Observations, but action safety differs by provider/action kind. |
| Physical delivery | Atomic server claim plus local execution ledger; no silent retry | A timeout or crash becomes uncertain/inconclusive rather than causing duplicate movement. |
| Data shape | Relational ownership/reference columns plus validated JSON aggregates | RLS and references stay enforceable without turning every character concept into a table. |

## Components and Interfaces

### API authentication and principal mapping

The browser signs in through Supabase Auth and sends the access token to the web service. The API validates signature, issuer, audience, expiry, and relevant token claims against the project's current signing-key/JWKS configuration. It maps the verified `sub` to an internal User, then requires an active Membership for the requested Organization. Role checks use the internal Membership record, not mutable browser metadata.

Gateway calls use a distinct issuer/audience and a signed, rotatable token provisioned to one gateway. The token subject maps to an active Service Principal; the database supplies Organization and Environment scope. Rotation supports overlapping key identifiers for a short controlled window and explicit revocation. Gateway credentials are stored in local protected configuration and never in the spool, logs, evidence, or public repository.

### Environment Gateway

The gateway is intentionally small. It has no Mate profiles, tenant-authoritative state, Bedrock access, approval authority, or public inbound control port.

Responsibilities:

- monitor only configured and validated local observation sources;
- normalize adapter output into a versioned outbound envelope;
- assign stable idempotency keys and persist envelopes before sending;
- post Observations and media-finalization events to the web service;
- poll for an approved command, atomically claim it through the API, and validate the returned command against local allowlists and hard bounds;
- persist the command ID and pre-execution state before device I/O;
- execute the command at most once;
- persist and post sanitized device response and result Observation envelopes; and
- expose local health information without credentials or private addresses.

A minimal local schema is sufficient:

```text
outbox(idempotency_key, envelope_json, state, attempt_count, next_attempt_at, created_at)
command_ledger(command_id, bounds_hash, state, first_seen_at, execution_started_at, result_outbox_key)
```

Outbox delivery uses bounded backoff while offline. Reposting an envelope is safe because the API deduplicates by principal/source/idempotency key. Physical execution is different: once `execution_started_at` is durable, the gateway never executes that command ID again. If it restarts without a durable result, it first attempts one Safe Stop for that device, then reports execution uncertainty and gathers observations; it does not silently retry. A stop is not a re-execution: the action's duration limit lives in the gateway process, so a crash between start and stop would otherwise leave the device running without any bound.

### Observation ingest and evidence service

Responsibilities:

- authenticate the source principal and derive ownership scope;
- validate envelope version, source identity, Provider, provider kind, payload, source-time status, media references, and idempotency key;
- require the Provider to belong to the derived Organization and Environment;
- preserve source time when available and receive time in every case;
- store the normalized factual Observation before returning success;
- return the existing Observation for an exact duplicate; and
- reject an idempotency-key collision with non-equivalent content.

```ts
type ObservationEnvelope = {
  schemaVersion: 1;
  idempotencyKey: string;
  providerId: string;
  providerKind: "installed_device" | "external_source";
  sourceObservationId?: string;
  sourceTimeStatus: "available" | "unavailable";
  sourceTime?: string;
  observationType: string;
  fact: unknown;
  mediaIds: string[];
};
```

The API assigns receive time and ownership. A Provider is never converted into an Observation, and model-generated text cannot become a physical Observation.

### Provider Registry and adapter contracts

The shared Provider model supplies identity, ownership, capabilities, and Permissions. Physical Device Adapters and future External Source Adapters remain distinct:

```ts
interface PhysicalDeviceAdapter {
  readonly adapterKind: string;
  probe(device: InstalledDeviceRef): Promise<CapabilityProbeResult[]>;
  observe(request: DeviceObservationRequest): Promise<ObservationEnvelopeDraft>;
  executeOnce(command: LocallyBoundedPhysicalCommand): Promise<DeviceCommandResult>;
  safeStop(device: InstalledDeviceRef): Promise<SafeStopResult>;
}

interface ExternalSourceAdapter {
  readonly adapterKind: string;
  probe(source: ExternalSourceRef): Promise<CapabilityProbeResult[]>;
  read(request: ExternalReadRequest): Promise<ObservationEnvelopeDraft[]>;
  // No write method in the hackathon interface.
}
```

Both drafts pass through the same gateway/API normalization rules. A future external-write port may be added behind explicit capability and Permission checks, but it is not implemented for this release. Physical actions additionally require Human Approval, hard server bounds, local gateway bounds, single execution, and an observed outcome.

### Capability Registry

Responsibilities:

- maintain global Device Model capability definitions separately from tenant Provider capabilities;
- store practical-check evidence, status, limitations, exact installed Provider, and check time;
- expose a capability as `Available` only after the exact configured provider demonstrates the required behavior;
- keep unsupported or untested capabilities `Unavailable` or `Unverified`; and
- provide Mission Control with safe status and fallback information.

No connectivity check silently upgrades an action capability. External Sources use the same capability-status vocabulary, but are not Device Models or Installed Devices.

### Investigation Coordinator and Processing Checkpoint

The coordinator is a bounded state-transition service. Each step the worker claims:

1. authorizes the initiating principal and chooses the server-owned effective Background Agent scope;
2. locks or conditionally updates the current checkpoint;
3. identifies exactly one pending checkpoint-defined step;
4. performs at most one model call or one deterministic transition;
5. validates all proposed IDs, citations, Memory Decisions, and continuity effects;
6. commits the Investigation aggregate, completed-effect identity, pending work, retry state, checkpoint version, and applicable outcome state in one transaction; and
7. returns success only for that committed step.

The worker records the next pending step after each commit and claims it in turn. If a model request times out, the transaction does not claim a completed effect. A later claim may retry the same character step with the same frozen evidence and idempotent effect identity. Accepted continuity effects and Memory Decisions are never appended twice. Physical command transmission is never performed by the coordinator and is never retried by this mechanism.

Every Investigation has a Case History record from creation onward. Conclusion of a completed, incomplete, routine, or no-change Investigation fills the available evidence, decisions, action state, observed outcome, preserved or changed continuity, one Memory Decision for each participating Mate, optional resulting Memory IDs, and unresolved questions. An Investigation cannot enter a durable terminal state until this Case History and the required per-Mate decisions commit.

### Character Orchestrator and Bedrock adapter

The portable interface remains independent of Bedrock:

```ts
interface CharacterModel {
  interpret(input: CharacterTurnInput): Promise<unknown>;
  reply(input: CharacterReplyInput): Promise<unknown>;
  proposeDecision(input: DecisionInput): Promise<unknown>;
  proposeContinuityUpdate(input: ContinuityUpdateInput): Promise<unknown>;
  proposeMemoryDecision(input: MemoryDecisionInput): Promise<unknown>;
}
```

At conclusion, the Character Orchestrator requests a separate schema-shaped Memory Decision for each participating Mate. The portable proposal shape is provider-independent:

```ts
type MemoryDecisionProposal = {
  mateId: string;
  decision: "create_memory" | "no_memory";
  reason: string;
  caseHistoryId: string;
  factualRecordIds: string[];
  interpretation?: {
    text: string;
    label: "character_interpretation" | "speculation";
  };
  proposedMemory?: {
    title: string;
    recollection: string;
    factualRecordIds: string[];
    labels: Array<"fact" | "character_interpretation" | "speculation">;
  };
};
```

The decision is qualitative. The prompt may ask the Mate to consider novelty, relevance to current beliefs, goals, or relationships, emotional or narrative significance, and likely future usefulness, but it defines no numeric score or fixed threshold. `no_memory` is a valid result and does not require a continuity mutation. Routine Investigations may therefore conclude with only a Case History, a no-memory decision for each participating Mate, and unchanged character state.

`BedrockCharacterModel` owns AWS request formatting, model ID/profile selection, structured-output settings, timeouts, response extraction, and provider-error translation. Bootstrap checks confirm regional model access, schema support, first-use schema compilation behavior, latency, and output limits. Application Zod/JSON Schema validation remains authoritative even when Bedrock structured output is enabled.

Each character request includes only the selected Mate profile, relevant continuity, cited factual Evidence Items, relevant prior Memory IDs, and the task schema. It excludes device credentials, private addresses, presigned URLs, raw tenant configuration, and unrelated household media. Each Mate turn is its own call with the recent Channel and that Mate's own Memories, never the whole Channel history, and produces a separately attributed proposal.

#### Visual evidence

A camera frame enters as an ordinary Observation whose facts are capture time, source, dimensions, hash, and any deterministic measurement the gateway computes, such as a frame-difference value. The frame is linked as Evidence Media and sent to the model as image bytes within the Bedrock request, never as a presigned URL. A model's description of the image is character interpretation or speculation and can never become a factual field. This is how model output stays out of Factual Records while the Mates still have something real to look at.

The first initiating Observation is chosen after the hardware probes. Roomba telemetry events such as stuck, bin-full, or a mission-phase change are good candidates because they are real events with structured facts, and a camera frame can accompany them as Visual Evidence.

#### Worlds, Mates, and the Channel

**Configuration, not code.** A World is self-contained: its devices, data sources, Mates, personalities, voices, Scenario, Heartbeat, and skin are configuration. Nothing in the platform is specific to Dead Reckoning; what works for the cottage is achieved through the same settings any maker has.

**Devices and Mates.** Setup is two steps. First the owner registers a device, choosing its parts from the registry; a device may combine several parts, such as a Roomba with the Raspberry Pi and camera it carries, and has the capabilities of all of them. Second, the owner puts a Mate in it or leaves it without one. When a Mate is added, the AI drafts a name and personality from the device and its placement, and the owner edits them. A Mate wraps one device, its Body, and lives in one World: it is a bubble. A device without a Mate is a Shared Tool, such as the indoor humidity sensor or the door lock. A Mate senses and acts only through its own Body, plus the World's Shared Tools and External Sources; everything else it learns by asking. That limit is the point: if any Mate could use every device, there would be no reason for a second Mate and nothing to talk about.

**The Channel.** Each World has one shared conversation. Every Mate and every member hears all of it, and there are no private messages between Mates. A message is addressed to the Channel or names Mates ("Deep Focus, is something out there?"), but everyone hears it. Senses stay private: what Moulder's Body detects is his until he says or shows it. Readings and alerts from Shared Tools and External Sources appear as cards. Members speak in it too.

**Triggers.** An Observation names the capability that produced it (`fact.capability`, or its observation type), and a reading carries a numeric `fact.value`. Ingest queues an `observation` job in the same commit; the worker decides whether it is a Trigger and who wakes. The registry declares which capabilities can be Triggers, either events (motion, sound, stuck, docked) or readings with thresholds (humidity above 80%, a fast temperature drop), with default parameters. Triggers are on by default; the owner adjusts them only if they want to. A Trigger on a Mate's Body wakes that Mate, which may speak or decide it is not worth saying. A Trigger on a Shared Tool or External Source posts a card, and the Director decides who reacts.

**The Director.** Each World has a Director with no character of its own. It runs the World's **Scenario**, a short brief the owner writes, such as "keep the house safe" or the Dead Reckoning storyline, and the Scenario also says what kind of World it is: a story to move forward, a place to watch and report on, or something else. The platform's instructions are the same for every World; the Scenario is the configuration. In a story it lets the characters' differences carry things toward a finding, a decision, or an open question; in a watching World it keeps to what was sensed, what it means, and whether anyone needs to know or do anything. It never writes a Mate's lines: at most a few words point a Mate at something real it has ("your run just finished"), shown in the Channel as direction. It does two jobs:

- **After each Channel message,** one cheap model step decides who speaks next, if anyone. A Mate a member names always gets a turn (it may decline). Someone speaks next only with something new to add: a reading only their device has, an answer to a question put to them, a real disagreement, or a decision. When Mates address each other, the named Mate usually answers. Otherwise silence is the normal answer, and most exchanges end within a few turns.
- **On each Heartbeat,** the Director reviews the World against its Scenario and decides whether anything needs doing. In a "keep the house safe" World it wakes the Mate whose device has something new or out of the ordinary. In Dead Reckoning it may send Moulder on a round of the sunroom or pick an open question back up. An uneventful Heartbeat posts nothing, a Heartbeat lets a conversation going on carry on rather than start another, and a Mate is never woken just to chat.

**One conversation at a time.** Each World has one exchange going at a time. The Director decides under a per-World hold (a transaction-scoped advisory lock) and carries on only if nobody has spoken since the message it is answering; otherwise the newer exchange carries on.

**The situation: a running summary.** Every Mate and the Director work from the World's running summary of its Channel (`world_summary`) plus the latest dozen lines word for word, so the whole crew knows the whole situation however long the Channel gets. The summary covers what is going on, what is known and who said or sensed it, what is still open, and where each Mate stands. About 45 seconds after an exchange winds down (the Director chooses nobody, a Mate has nothing to add, or the fuse), a `wrap_up` job folds the new lines into it. It covers only what was said in the Channel: a Mate's own readings stay its own until it shares them.

**Inner life.** In the same `wrap_up`, each Mate that spoke reflects on the exchange as itself, through its identity, traits, voice, and lens: its beliefs (each suspected, supported, disputed, rejected, or unresolved), what it wants to find out or do, how it feels about each of the others, and, only if the exchange mattered to it, a Memory in its own words. It is stored in the Mate's continuity, with beliefs citing the Observations the exchange was about, and every turn draws on it. Change comes only from what was said or sensed, and slowly, so a character grows from real events: the same deer becomes familiar, a disproved theory is remembered. Profiles carry the fixed part: identity, traits, concerns, facts, and an optional voice, lens (how its kind of device makes sense of the world), and sample lines.

**Setting up and Live.** Each World has one mode, kept with its Director settings. Setting up, every action a Mate proposes waits for a person; Live, a tested action runs on its own. Optional Operating_Hours bound both the Heartbeat and Live autonomy. Whatever the mode, a member who may approve and asks a Mate to act has approved that one action. Per-device preferences go in the Scenario.

A new World works with defaults alone: Triggers on, no Scenario, and no Heartbeat until the owner writes one. Dead Reckoning sets a Scenario and a Heartbeat in its configuration.

**Where it runs.** In the cloud. Device Triggers arrive as Observations, member messages through the API, and the Heartbeat from the worker's own check of which Worlds are due (`app.enqueue_due_heartbeats()`, run when the queue is empty). Each creates pending work in PostgreSQL, and the worker performs one Mate or Director turn per claim. Mate turns and reflections use the character model (`MATE_MODEL_ID`); the Director and the summary use `DIRECTOR_MODEL_ID`. A fuse stops an exchange after 10 turns, which only a loop reaches; a spending alarm is the second guard, and settings are tuned after watching real runs.

**What a Mate knows.** Each turn gives the Mate the World's Scenario and situation, the latest lines without the Director's, its abilities, each marked working or not yet (only an `available` capability works), its device's latest reports, what it just sensed (with the still, when there is one), and its inner life. Its senses are only its working abilities, and it cannot act or take readings inside a turn, so it never claims a reading, sight, or result it was not given. It speaks only to add something new, and digests what it knows rather than relaying it: what it means, given the situation, the Scenario, and who it is. The Director's pointer reaches it privately; Mates never address the Director.

**Where it is stored.** `channel_message` rows in Supabase PostgreSQL under RLS, each with sender (a Mate, a member, the Director, or a device or source card), any named addressees, what woke the sender, words, cited Evidence Items and earlier messages, and any shared image or request.

**Memory.** A Mate's Memories, Beliefs, Goals, and Relationship states grow in the `wrap_up` reflection after each exchange it took part in (see Inner life), and cases also make Memory Decisions when they close. A Mate keeps its latest 30 Memories.

**Cases.** A case (Investigation) opens in the Channel when a Mate or the Director decides something needs looking into or acting on. It groups the messages, evidence, decisions, and any Action Record for that question, and ends with a Case History. Ordinary chatter opens no case.

**No Body yet.** A Mate whose Body is not connected (Scullery until the Braava arrives) converses but cannot sense or act, and its prompt says so.

**Actions across Bodies.** A Mate requests physical actions only from its own Body or a Shared Tool in its World. To move another Body, it asks that Body's Mate in the Channel, whose own turn proposes the action, so the requesting and acting Mates are both on record. Moulder's Heartbeat rounds run unattended only when the World is Live and inside its Operating_Hours, and his run has been tested with Try it; otherwise they wait for a person, and the Director asks only for looking and reporting.

**Mission Control is the World page.** Every World uses the same page; Mission Control is the Dead Reckoning World's. It is not local hardware. The household computer's only job is the gateway.

#### Reply turn and decision rule

After the capturing Mate's interpretation commits, it speaks in the Channel, and the Director gives the next turn. The exchange continues one checkpoint step per message until the Mates reach a decision or nobody has more to say. Each turn is persisted with its own effect identity before the next begins, so attribution stays honest and the exchange is a relationship rather than parallel monologues.

`make_decision` then performs one model call for the Mate whose Body, or Shared Tool, would act. Its proposal must either conclude without action, or request one Available permitted capability with an intended observable result that addresses the other Mate's stated challenge, citing that claim. Deterministic validation rejects a physical proposal that cites no challenge when a disagreement exists. The recorded decision therefore shows how the disagreement changed what the action must prove.

#### Character voice

The writing is what viewers remember, so voice is treated as product work. Each Mate has profile-driven voice guidance in its prompt, and narrative turns use a non-zero temperature while deterministic validation remains the safety boundary. A small set of fixed fixture Observations is reviewed by a person whenever prompts change. There is no automated scoring.

Validated interpretation, continuity, and Memory Decision proposals remain compact JSON with stable nested IDs. Deterministic validation checks the participating Mate attribution, allowed shape and writable paths, known Case History and Factual Record citations, applicable fact/character-interpretation/speculation labels, and grounded motivation for any Belief, Goal, or Relationship change. It rejects the wrong Mate, unknown citations, factual claims without evidence, unsupported capabilities, mutation of stable profile facts, and unlabeled speculation. Validation never converts `no_memory` to `create_memory` and never forces a Memory merely because an Investigation concluded. If a Memory Decision model call cannot produce a valid proposal within the bounded retry policy, deterministic conclusion logic records `no_memory` with a character-specific unavailable-evaluation reason and preserves current continuity, so the Investigation can still retain an honest Case History.

### Permission and physical-action policy

The server validates, in order:

1. Mate, Provider, and capability are distinct records in the same Organization and Environment context.
2. The Provider is an Installed Device for a physical action.
3. The exact capability is `Available`.
4. The capability belongs to the requesting Mate's own Body or to a Shared Tool in its World. Nothing lets a Mate act through another Mate's Body.
5. Parameters satisfy the capability schema and server hard limits.
6. Stopping condition and intended observable result are explicit.
7. If the capability's setting is Ask, an authorized Interactive User approves the stored bounds for one execution. If it is Auto, the action runs within its recorded bounds.
8. The Action Record has not already been claimed.

Approval applies to the stored Provider, capability, parameters, stopping condition, intended result, expiry, and one-execution limit. Changing any of them clears it. Simple comparison of stored values is enough; no canonical hash is needed.

The gateway claims a command through one conditional PostgreSQL update. Before device I/O, it checks the capability against its configured devices and enforces a hard time limit on the action. A failed check is posted as a factual result. No automatic or silent command retry occurs.

### Autonomy settings

Each physical capability has one setting, Ask or Auto, stored with the capability and shown on the World page. Ask is the default. Auto is allowed only after the bounded action has been tested on the exact device, and it applies when the cottage is unoccupied. The demo still shows one Ask moment, because a character asking permission is a good story beat. Smart door locks are read-only and offer no unlock action. Proportionate protections stay in place for every action: recorded bounds, a hard time limit, one Safe Stop on restart, and an honest record of what happened.

### Outcome verifier

The outcome classifier is a pure function over intended result and post-action Observations. Transmission and device acknowledgment remain separate facts. Matching sufficient evidence yields `successful`; sufficient contradictory evidence yields `failed`; missing, stale, or ambiguous evidence yields `inconclusive`. A process or network failure after a possible transmission also stays inconclusive until observation supports another result.

### Media authorization service

The service coordinates RLS metadata and presigned S3 operations. It never trusts an object key from the browser. Upload initialization, upload finalization, download authorization, and deletion each run in contextual transactions. Media links in Observations must reference metadata in the same Organization and Environment. A missing S3 object leaves its factual metadata/citation visible with an unavailable-artifact status.

### World page

Every World uses one page, centered on its Channel and its characters:

- **Channel:** the shared conversation, with device and source cards showing source and time, and each Mate's speech attributed to it, including what woke it.
- **Mates:** a card per Mate with its Body (or that it is not connected yet), goal, salient beliefs, relationship context, and recent memory.
- **Active Investigation:** initiating factual Observation, current question, the attributed conversation between Mates, prior-memory influence, disagreement, decision, and checkpoint state.
- **Approval alert:** after Waiting For Approval commits, the API attempts one notification by email or push containing only a link to the World page. Failure is logged and changes no durable state.
- **Approval sheet:** usable at phone width, showing the requesting Mate, Installed Device, capability, exact parameters, stopping condition, intended observable result, status/limitations, expiry, and one-execution statement.
- **Action timeline:** proposal, approval/rejection, server claim, local policy result, attempted transmission, device response, post-action Observation, and Observed Outcome.
- **Case History:** available evidence, Mate contributions, decisions, action information, observed outcome, changed or explicitly preserved continuity, one separately attributed Memory Decision per participating Mate with its character-specific reason, any selectively created Memories, and unresolved questions. Routine, incomplete, and no-change cases remain accessible even when no lasting Memory was created.
- **Providers:** Device Model information separate from tenant Installed Device and External Source status, with safe aliases, capability status, limitations, and fallback.

Facts and character speech are distinguished by form and text, not color alone: observations and readings are cards with source and time, and Mates' words are attributed speech. Lines of speech are not badged as fiction. The stored records keep facts, interpretation, and speculation separate. Missing, unavailable, and unverified information remains explicit while the last verified fact retains source and time attribution.

### Hardware validation strategy

Hardware uncertainty is resolved before a capability becomes Available. A physical-action check must demonstrate that the action stopped as well as started, using telemetry or direct observation rather than only a returned publish call.

| Priority | Experiment | Go/no-go rule | Fallback |
|---|---|---|---|
| 0 | ECS Express Mode/Supabase/Bedrock/S3 bootstrap | Adopt only when JWT verification, contextual transactions, RLS, Bedrock schema, and media flow work after restart. | Change library or region while preserving interfaces. |
| 1 | Gateway network/outbox | Confirm authenticated retry, duplicate ingest, restart recovery, and no repeated command ID. | Use the capable host directly; do not add AWS IoT or a queue. |
| 2 | Low-risk smart light/switch, if owned | Mark only one allowlisted transition Available when bounded and independently observable. | Try another already-owned low-risk device. |
| 3 | Roomba 960 | Mark telemetry and command capabilities independently after supervised timeout, stop, disconnect, and observation checks. | Moulder stays the Roomba. If its commands fail, he asks another Mate whose Body can act, and the substitution is disclosed. |
| 4 | Tapo C520WS stream | Mark frame observation Available only after repeatable local capture, timestamp, reconnect, and S3 evidence upload. | Attributed human still or another validated sensor. |
| 5 | Tapo events/PTZ | Treat stream, event, position, and PTZ as separate capabilities. | Use stream only; choose another physical action. |

No generated test sends a hardware command. If no safe action and independent observation path validate, the Vertical Slice is honestly Incomplete.

### Minimum vertical slice

1. The Environment Gateway captures and spools a genuine physical Observation.
2. The web service ingests it idempotently under gateway RLS context.
3. The worker gives the Observation to the Mate whose Body captured it, which interprets it using Bedrock (with Visual Evidence when present) and speaks in the Channel; the Director gives the next turns, one message per claim, and a case opens.
4. A material disagreement influences a recorded Investigation Decision.
5. A Mate proposes one Available physical capability of its own Body, or of a Shared Tool, possibly because another Mate asked it to.
6. The World page records exact Human Approval and bounds.
7. The gateway claims the approved command, applies local bounds, records the ID, and attempts it once.
8. The gateway posts device response and post-action Observation separately. A different source such as the fixed camera is preferred. The device's own telemetry may be used when no other source can see the result, and the record says which source was used.
9. The API classifies success, failure, or inconclusive from observation evidence.
10. Bounded advances build and persist the Case History, obtain one schema-validated Memory Decision separately for each participating Mate, create only the Memories those decisions select, and commit any cited Belief, Goal, or Relationship changes or explicitly preserved states.
11. The demonstrated Investigation produces at least one meaningful continuity outcome across Moulder and Scullery: a selectively created Memory, Belief change, Goal change, or Relationship State change. Neither Mate is required to create a Memory, and routine Investigations may preserve both Mates unchanged with no-memory decisions.
12. After restart, the worker resumes pending work and the World page restores the Mates, their Memory Decisions and continuity, and the demonstrated Case History from PostgreSQL.
13. The system runs at home long enough for a second genuine Investigation on a later day to show the effect of a Memory from the first. This history cannot be manufactured late, so the thin path must be running by mid-November.

### Lean extensibility proof

Add one configured External Source subtype and one example normalized Observation through seed/test configuration, using an earthquake or fire alert because it is concrete and easy to explain. It appears in the Channel as a card. The proof shows:

- the External Source remains a non-device Provider;
- Observation ownership and provenance use the shared envelope;
- existing Mate IDs, Device Models, Installed Devices, and history remain unchanged; and
- no live weather, calendar, fire, earthquake, webhook, or external write integration is required.

### More than one World

Cottage Guardian is a second World the maker sets up through configuration only: its own sensors and data sources, a plain-spoken Mate, and a "keep the house safe" Scenario. It shows that Animates supports many Worlds and practical purposes on the same platform, with no code of its own. A replayed historical alert, such as a Japanese earthquake alert, arrives through the normal Observation envelope with an explicit replay label and appears in that World's Channel as a card. It is optional and the first thing to cut.

### Animates web app

The single container serves the Animates web app. Routes are client-side, and the server already falls back to `index.html` for non-API paths:

- `/` — Animates home: what Animates is, the featured world, and other worlds.
- `/worlds/:id` — the World page, the same for every World: the Channel, Mates (identity, Body, and what that Body can sense and do), devices (connection type, Mate or Shared Tool, and tested capability status), episodes, approvals, and setup for the owner. `/world` opens the Dead Reckoning World, whose page is Mission Control.
- `/registry` — global Device Models: manufacturer, model, ways to connect, candidate capabilities, and public notes.
- `/sign-in`, `/my-worlds` — sign-in and the maker's Worlds.

`GET /api/world` returns one read-only projection for these views, read from PostgreSQL under RLS: the Environment (name, description, which experience it runs), its Mates, Providers and Installed Devices with placement, `provider_capability` status, and the global `catalog.device_model` registry. Each workspace is configuration, not code: a workspace file such as `workspaces/yamanakako-cottage.json` is applied with `npm run workspace:apply`, and the setup screen writes the same rows. The public site reads its configured workspace as a seeded read-only observer membership. It never includes private configuration such as addresses, credentials, or RTSP URLs.

**Sign-in and owned worlds.** The browser signs in with a Supabase Auth email link; the URL and publishable key come from `GET /api/config`. The API verifies the access token against the project's JWKS and uses the token subject only to look up memberships through `app.list_user_worlds`. Creating a world calls `app.create_owned_world`, which creates the maker's personal Organization on first use, the Environment, the administrator membership, and a character agent for that world; these are definer functions because RLS cannot authorize a scope that does not exist yet. Everything else (reading a World, registering a device, putting a Mate in it, the Scenario and Heartbeat, removing a device) runs in a contextual transaction as that user, so the existing administrator RLS policies decide. A Mate lives in one World. A removed device keeps its row (`removed_at`) for history. Speaking in a World's Channel requires a membership; `npm run workspace:add-member` grants one to a signed-up account.

**World skins.** The owner describes a look, such as "a haunted house", and gets a whole skin back in about 20 seconds, inside one web request:

1. **Design.** One structured-output call to a fast model (`THEME_MODEL_ID`, default Qwen3 Next) returns a name, an image prompt, twelve role colors, any Google Fonts heading and body family, heading case, and corner radius. Fonts are checked against Google Fonts; an unknown family regenerates once.
2. **Paint.** Stable Diffusion 3.5 Large on Bedrock (`SKIN_IMAGE_MODEL_ID`, offered in us-west-2) paints a 16:9 JPEG from the prompt. The picture is stored with the world's media at `org/{org}/env/{env}/skins/{id}.jpg`. A refused or failed painting still returns the palette and fonts, with a note.
3. **Match.** A vision model (`SKIN_PALETTE_MODEL_ID`, default Qwen3 VL) looks at the painted picture and re-picks the colors from it, so page and picture read as one piece.
4. **Check.** The application repairs any failing contrast while keeping hues (moving text toward black or white, and cards toward the page color when a pale page has dark cards), then validates the WCAG AA ratios.

The skin stored in `environment.theme` is data: the colors, two font names (letters, digits, and spaces only), heading case, radius, and `backdrop.imageId`. The stylesheet reads design tokens, and a world page sets them on a wrapper, so a skin restyles that world's pages without code. The picture is laid under a tint of the page color that deepens down the page, and cards sit slightly see-through over it.

**Skin pictures.** A designed picture is a draft under `skin-drafts/{org}/{env}/{id}.jpg`, which a bucket lifecycle rule deletes after a day. Saving the skin moves it to the world's media at `org/{org}/env/{env}/skins/{id}.jpg`; an id that is not a draft or picture of that world is refused. Replacing or resetting a saved skin deletes its picture. Pictures pass the same access checks as the world: a member's world serves them at `/api/worlds/{env}/skin/{id}.jpg` to signed-in members (drafts to the owner only), and the page fetches them with the session and keeps them in browser memory; the public world serves only its saved picture at `/api/world/skin/{id}.jpg`, cached as an immutable public image. Designing returns a preview, and saving and resetting are separate owner actions. Designs are limited to 20 per maker per hour.

**Devices and Mates.** Setup is one list of the World's devices; there are no separate device and Mate sections. Each card shows the device's name, what it is (its parts), where it is, its Mate ("This is Sparkles") or that it is a Shared Tool, each capability with its status and latest reading, and one row of actions: Try it, Edit (the device and its Mate's character in one form), Pause or Resume, Detach the Mate, and Remove. A paused device (`provider.paused_at`) still has its Observations recorded, but routing ignores them, its Mate is left out of the crew the Director and other Mates see, and no action may use it. Mates without a device sit in a "Waiting for a device" strip under the list, where they can be edited and given a device. Editing a device changes its name, placement, and parts (`PATCH /api/worlds/:id/devices/:deviceId`); editing a Mate changes its name and personality (`PATCH /api/worlds/:id/mates/:mateId`); both run as the user under RLS. Until a Controller reports, the owner adds parts with a searchable "Add a part" picker that shows chosen parts as removable chips.

**Device Checks.** Check now and Try it let the owner see a device work and verify it at the same time:

1. The browser posts `POST /api/worlds/:id/devices/:deviceId/checks` with the capability. Check now creates a `device_check` row. Try it creates an Action Record for the registry's short test action (for example, toggle the light, or start then stop the Roomba), with the requester's press as its one-execution approval; it runs through the same claim, ledger, hard time limit, and Safe Stop as any physical action (task 7). Try it is offered only for capabilities whose registry entry defines a test action and that the World allows; a lock has none.
2. The gateway or Controller claims the check with the same conditional update it uses for commands, runs it outside any transaction, and posts the result: an Observation (reading, picture, or state) for Check now, and the action's result plus a follow-up Observation for Try it.
3. A pass sets `provider_capability` to Available with the behavior checked, observed result, and time; a failure sets Unavailable with the reason. A Try it passes only when the follow-up Observation shows both the effect and that the action stopped (Requirement 2.8).
4. The card polls the check until it finishes, about every two seconds, and shows the reading, picture, or reason. A check no gateway claims within a minute shows "No gateway picked this up; is it running?"

**Controllers.** A Mate is one connected body: everything wired to one board is one device. Moulder is a Roomba with a Raspberry Pi, camera, and temperature sensor wired together, so it is one device and one Mate, and the Pi is its Controller, the board that puts that body on the network. A smart device with its own connection, such as a door lock, is one device with no Controller.

To set one up, the owner adds "Something I built" with a name and place, then presses Connect on its card. That creates a one-time pairing code (`controller_pairing`, valid 15 minutes, used once, only its hash stored) and shows one line to paste on the board, with the code in it. The line downloads the Animates device agent, a single Python 3 file (Raspberry Pi OS includes Python, so it runs on boards as small as a Pi Zero W), and runs it as a service. The agent exchanges the code (`POST /api/controller/pair`) for a controller token: a random secret that only the board keeps, stored as a hash in `app.controller` and tied to one `environment_gateway` Service Principal, one World, and one device. Pairing again from the card (Reconnect) replaces the old token, and removing the device revokes it.

The agent then finds what is attached, using the recognition rules it reads from the registry (`GET /api/controller/recognition`): the board model, a camera through its driver, USB devices by vendor and product ID, addresses on the I²C bus, 1-Wire sensors by family code, and a Roomba by asking on the serial port in iRobot's Open Interface. It tries each part once (a still, a reading, the battery) and posts its inventory (`POST /api/controller/inventory`, stored in `device_inventory`): each part as a registry model, or a short list of candidates when an I²C address fits more than one model, or a description when nothing matches, with each check's result. It repeats this every few minutes, which is how the card knows the board is online. Parts on plain GPIO pins, such as a DHT22, cannot be found; the owner adds them with Edit.

The card shows "Found on this device" with each part and its check. The owner chooses among candidates and presses "Looks right", which sets the device's parts to those found and records each passed check as the capability's evidence, so checked capabilities start Available and failed ones Unavailable. A later inventory that finds a different set of parts shows on the card again. A part the registry does not know links to the registry proposal form, prefilled from its description. A Controller can write only its own device's inventory; the owner's confirmation runs as the owner under RLS.

**Ways to connect.** A registry entry describes a model once, wherever it turns up. Its capabilities are the same however it is connected, so a Mate in a Roomba has the same senses and actions whether the Roomba is reached alone over Wi-Fi by the World's gateway or wired to a Pi. The entry also lists its ways to connect (`catalog.device_model.connections`): for the Roomba 960, Wi-Fi through the gateway with its local protocol, and a serial cable with the Open Interface; for a part, how a Controller recognizes it. A new model that speaks a protocol the agent already has is a registry change. A part that needs new code, such as a protocol the agent has never spoken, needs that code written once and shipped in an agent update; after that every Controller with that part can use it. Until then the registry can list the model as not proven yet.

**Channel and registry proposals.** The World page shows the Channel and each device's last report time from `app.observation`, re-read every 30 seconds while open. Signed-in makers propose Device Models through `catalog.propose_device_model`, which validates the fields and capability names and marks the row `origin = 'proposed'`. A proposed model can be used at once. The registry shows how many of a model's capabilities have passed a test on any real device, from `catalog.device_model_proof()`, which returns counts only.

### Daily Episodes

A Daily Episode turns the day's real material into a vertical short narrated by the Mates; the format and beats live in `.kiro/steering/daily-episodes.md`. It runs as a pipeline in a new `packages/episodes` package:

1. **Material.** Collect the World's Observations, media objects, readings, Channel messages, decisions, actions, outcomes, and memory changes for the local day, plus the previous episodes' summaries. Every item keeps its id, source, and capture time.
2. **Script.** One Bedrock structured-output call (the configured character model) returns an episode plan: an ordered list of shots, each with a beat, a material id, an optional speaker and line, and a suggested duration, plus a title, a one-paragraph summary for future callbacks, and post text. The application validates that every visual material id exists in the material set (or an earlier episode), that durations total 20 to 60 seconds, and that lines are short; an invalid plan is regenerated once and then fails visibly.
3. **Voices.** Amazon Polly synthesizes each line with the fixed voice set for each Mate in the World's configuration (in the cottage, Moulder `Matthew`, Scullery `Amy`, Deep Focus `Stephen`); the measured audio length sets each shot's final duration.
4. **Render.** ffmpeg composes 1080×1920 segments: real clips are trimmed, real stills get a slow push-in, and both carry a camera-and-local-time stamp; reading cards and title and end cards are drawn; captions are burned in from the script. Segments are concatenated with the voice track into an H.264/AAC MP4.
5. **Draft.** The MP4, the plan, and the post text are stored privately in S3 under the Environment prefix with an episode record (`environment_id`, local date, episode number, status `draft`/`approved`/`discarded`/`failed`, plan, media key). The World page lists episodes and lets its owner or operators watch, download, approve, regenerate, or discard; videos play through five-minute presigned links. Approved episodes appear on the public World page. Nothing posts automatically. A day with fewer than two captured stills, clips, or readings is recorded as skipped.

**Where it runs.** Rendering is too heavy for a web request, so it runs as a one-off ECS task from the same image with a different command, started once a day by EventBridge Scheduler just after the World's local midnight (`environment.time_zone`), or on demand from the World page. It runs as the world's character agent under RLS. It produces content, never advances Investigations, and a failed or skipped run only leaves a failed draft. The task role adds `polly:SynthesizeSpeech` and access to the episode prefix.

**Clips.** For episodes, the gateway captures a short clip (about 10 seconds) alongside a still for a qualifying camera event and uploads it through the normal media flow. Stills alone still make a valid episode.

**Honesty.** Footage, stills, and readings are always real captured material, and the validator rejects plans that reference anything else. Character lines carry no viewer-facing fiction labels; the internal records still separate observation from interpretation.

### Showing future potential

Judges see future potential through small proofs and clear words, not through more infrastructure. The video shows Moulder, who cannot see outside, asking Deep Focus, the deck camera, what is out there, and the answer changing what he does, and closes with about 15 seconds on more devices, external signals, and characters that move between homes. The README carries one table with three columns: Built, Designed for, and Vision. The tenant model gets one line under Designed for rather than further engineering.

New work passes one test: it must appear in the video, protect physical safety or honesty, or be needed for judge access. Anything else is deferred.

### Security and privacy

- Keep database credentials, gateway signing material, Supabase secrets, AWS keys, device credentials, private addresses, evidence, and presigned URLs out of source control and logs.
- The web service uses workload IAM for S3 and Bedrock rather than static AWS keys.
- Deploy within the existing AWS account under its own IAM deployment role and task role, with every resource named and tagged `Project=animates` and a budget alert on that tag. Do not reuse the existing administrator identity or change other workloads' resources. A separate member account can come later.
- Runtime database credentials are non-owner and cannot bypass RLS. Migration credentials are unavailable to runtime code.
- Every tenant query runs inside a verified contextual transaction; fail closed if context is absent or invalid.
- Validate JWT issuer, audience, expiry, signature, and subject. Validate gateway token issuer, audience, expiry, key ID, subject, and active principal record.
- Use CSRF protection where browser cookie handling requires it, restrictive CORS, secure headers, request-size limits, rate limits on auth and model endpoints, and ID-based media routes.
- Keep gateway/device protocols local. The gateway initiates outbound connections and accepts no public inbound device-control connection.
- Redact secrets, addresses, private installation details, and signed URLs from model context, Action Records, Case Histories, screenshots, exports, and Kiro artifacts.
- Treat model output as untrusted data and validate it before any durable effect.

## Data Models

The schema uses UUID identifiers, UTC timestamps, relational ownership/reference columns, and validated `jsonb` for compact character and Investigation aggregates. Every tenant-owned table carries `organization_id`; every Environment-scoped table also carries `environment_id`. Ownership columns are non-null, indexed, and protected by RLS and reference constraints.

### Global catalog

| Table | Key fields | Notes |
|---|---|---|
| `catalog.device_model` | `id`, manufacturer/model/name, `adapter_kind`, `capability_definitions jsonb`, `connections jsonb` (ways to connect and how a Controller recognizes the part), public notes | Global, public/read-only to runtime. Contains no tenant alias, address, credential, location, capability status, or installation detail. Runtime cannot insert/update/delete. |

### Identity and tenancy

| Table | Key fields | Notes |
|---|---|---|
| `organization` | `id`, name/status, timestamps | Tenant root. Seed one for the hackathon. |
| `app_user` | `id`, unique `auth_subject`, status | Internal mapping to verified Supabase Auth subject. No gateway or agent rows. |
| `membership` | `organization_id`, `user_id`, role, status | Exactly one role: Administrator, Operator, or Observer. Composite key prevents duplicate membership. |
| `environment` | `id`, `organization_id`, name/status, time zone, `director jsonb` (Scenario and Heartbeat), theme | A World. Exactly one owning Organization. |
| `service_principal` | `id`, `organization_id`, kind, status, token subject/key metadata | Kind is `background_agent` or `environment_gateway`; no reusable raw token stored. |
| `service_principal_environment` | `organization_id`, `service_principal_id`, `environment_id` | Explicit assigned scope. A gateway has exactly one active Environment for the hackathon. |

### Characters, providers, and permissions

| Table | Key fields | Notes |
|---|---|---|
| `mate` | `id`, `organization_id`, `environment_id`, display name, voice, `profile jsonb`, `continuity jsonb`, version, timestamps | Lives in one World. Stable IDs and profile facts; compact beliefs, goals, relationships, and selectively created Memories retain stable nested IDs/citations. Memory Decisions are Investigation records, not automatically embedded as lasting Memories. |
| `provider` | `id`, `organization_id`, `environment_id`, kind, display alias, status, version | Tenant parent with kind `installed_device` or `external_source`. Holds shared ownership only, not subtype secrets. |
| `installed_device` | `provider_id`, `organization_id`, `environment_id`, `device_model_id`, private-config reference, `trigger_settings jsonb` | Physical subtype. A device built from several parts lists the others in `installed_device_part` and has all their capabilities. `trigger_settings` holds only the owner's changes to registry defaults. Composite ownership FK to Provider and global FK to Device Model. Credentials/addresses remain in gateway private configuration or a narrowly protected secret reference, never public JSON. |
| `external_source` | `provider_id`, `organization_id`, `environment_id`, source type, private-config reference | Non-device subtype. A constraint/trigger requires matching Provider kind. No live integration is required. |
| `provider_capability` | `id`, `organization_id`, `environment_id`, `provider_id`, name, kind, status, limitations, check evidence/time | Capability kind is read, query, physical action, or future external write. Status is Available, Unavailable, or Unverified. |
| `embodiment` | `id`, `organization_id`, `environment_id`, `mate_id`, `provider_id` | A Mate's Body. Unique per Mate and per device. Replacing the Body never changes the Mate. |
| `channel_message` | `id`, `organization_id`, `environment_id`, sequence, sender (Mate, member, Director, or device/source card), named addressee Mates, wake reason (trigger, mention, member, heartbeat, director), words, cited Evidence Item and message IDs, shared media, request kind, optional Investigation ID, created time | The Channel: one ordered, immutable, attributed log per Environment. A Mate can cite only evidence its own Body captured, the World's Shared Tools and sources, or what was said or shown in the Channel. |
| `device_check` | `id`, `organization_id`, `environment_id`, `provider_id`, capability name, requested by, state (requested, claimed, passed, failed, expired), result summary, Observation ID, timestamps | A Check now request. Try it uses an Action Record instead, so physical actions keep one path. |
| `controller_pairing` | `id`, `organization_id`, `environment_id`, `provider_id`, code hash, expires, used time, resulting service principal | One-time pairing of a Controller to one device. Only the code's hash is stored. |
| `controller` | `id`, `organization_id`, `environment_id`, `provider_id`, `service_principal_id`, token hash, board, last seen, revoked time | The paired board of one device. At most one active per device; only the token's hash is stored. |
| `device_inventory` | `provider_id`, `organization_id`, `environment_id`, reported parts and check results `jsonb`, reported time, confirmed time | What a Controller found, waiting for the owner to confirm. |
| `pending_work` | `id`, `organization_id`, `environment_id`, kind (mate turn, director turn, heartbeat, wrap-up, investigation step, diary), target, payload, status, claimed time, attempts | What the worker claims with `FOR UPDATE SKIP LOCKED`. The Scenario and Heartbeat interval live in `environment.director jsonb`. |

### Evidence, investigations, and actions

| Table | Key fields | Notes |
|---|---|---|
| `media_object` | `id`, `organization_id`, `environment_id`, server-generated object key, MIME type, size/hash, capture/receive times, status | RLS-protected S3 metadata. Unique object key. Clients never choose keys or list the bucket. |
| `observation` | `id`, `organization_id`, `environment_id`, `provider_id`, provider kind, source identity, source observation ID, source-time status/time, receive time, observation type, `fact jsonb`, idempotency key | Immutable factual row. Composite FK requires Provider in same Organization/Environment. Media links use a join table with matching ownership. |
| `investigation` | `id`, `organization_id`, `environment_id`, status, question, initiating Observation, version, `payload jsonb`, started/ended times | Created with a Case History identity for every Investigation. Payload holds frozen evidence IDs, separately attributed interpretations, decisions, action summary, evolving Case History, continuity-effect IDs, one Memory Decision per participating Mate, optional resulting Memory IDs, preserved-state reasons, and unresolved questions. |
| `processing_checkpoint` | `investigation_id`, `organization_id`, `environment_id`, version, current step, pending work, completed effect IDs, retry state, outcome state, updated time | One authoritative durable checkpoint mechanism. Outcome state is Completed, Incomplete, or Waiting_For_Approval where applicable. |
| `action_record` | `id`, `organization_id`, `environment_id`, Investigation/Mate/Provider/capability IDs, action kind, approval fields, bounds hash, claim fields, command status, device response, post-observation IDs, outcome, version | One concise lifecycle row. Physical and future external actions share identity but physical policy is stricter. External writes remain deferred. |

`observation_media` and any similar join carry `organization_id` and `environment_id` so constraints and RLS can reject cross-scope links. The design does not create separate tables for every Belief, Goal, Relationship, Memory, interpretation, or decision until independent queries, unbounded growth, concurrency, or reference enforcement proves necessary.

The compact Investigation payload keeps decisions reviewable without making every decision a table:

```ts
type InvestigationPayload = {
  participantMateIds: string[];
  evidenceItemIds: string[];
  interpretations: CharacterInterpretation[];
  channelMessageIds: string[]; // Channel messages this Investigation drew on
  decisions: InvestigationDecision[];
  memoryDecisions: Array<{
    id: string;
    mateId: string;
    decision: "create_memory" | "no_memory";
    reason: string;
    caseHistoryId: string;
    factualRecordIds: string[];
    labels: Array<"fact" | "character_interpretation" | "speculation">;
    resultingMemoryId?: string;
  }>;
  continuityEffects: ContinuityEffect[];
  preservedStateReasons: PreservedStateReason[];
  caseHistory: {
    id: string;
    status: "open" | "completed" | "incomplete";
    observedOutcome?: "successful" | "failed" | "inconclusive";
    unresolvedQuestions: string[];
  };
};
```

A uniqueness rule in aggregate validation requires exactly one Memory Decision per participating Mate at conclusion and rejects decisions for non-participants. `resultingMemoryId` is required only for `create_memory` and forbidden for `no_memory`. No score or threshold field exists. Each resulting Memory is also copied into the owning Mate's `continuity.memories` with its stable ID and grounding citations. Routine and no-change Investigations keep an empty `continuityEffects` array, preserved-state reasons, and no-memory decisions while retaining the Case History.

### Action Record invariants

- An approval applies to the stored Provider, capability, parameters, stopping condition, intended result, expiry, and one execution; changing any of them clears it.
- For a capability set to Ask, rejected, absent, expired, changed, or already consumed approval cannot produce a command claim.
- One conditional update creates at most one server claim.
- One gateway command-ledger ID permits at most one local execution start.
- Command sent and device acknowledgment are factual fields, not outcome evidence.
- Successful or failed outcome cites sufficient post-action Observations; otherwise outcome is inconclusive.

### Observation and provenance invariants

- The API derives Organization and Environment from authenticated principal scope and persisted Provider ownership.
- Provider kind in the envelope must equal the persisted Provider subtype.
- `source_time_status = available` requires a source time; unavailable forbids pretending receive time is source time.
- Every Observation records receive time and source identity.
- Duplicate equivalent idempotency requests return the existing Observation; non-equivalent reuse is rejected.
- Existing factual rows are immutable; corrections are appended and linked.

### Character and Investigation invariants

- Mate identity and stable profile facts belong to the Mate's World and survive a Body being replaced.
- Model proposals can modify only allowed continuity fields and must cite existing records.
- Every Investigation creates and preserves a Case History, including routine, incomplete, and no-change Investigations.
- A terminal Investigation contains exactly one validated Memory Decision for each participating Mate. Each decision cites its Case History and applicable Factual Records, records a character-specific reason, and either creates one selectively grounded Memory or creates none.
- Memory selection is qualitative and has no numeric score or fixed threshold. Deterministic validation checks attribution, citations, labels, and shape but never forces creation.
- Investigation completion or incomplete finalization, accepted continuity effects, optional resulting Memories, per-Mate Memory Decisions, Case History, and final checkpoint commit atomically.
- Retrying an accepted effect or Memory Decision identity does not append duplicate continuity history or duplicate Memories.
- A failed transaction leaves the last committed Investigation and character state authoritative.

### RLS policy matrix

| Principal | Typical allowed operations | Explicitly denied |
|---|---|---|
| Interactive Administrator | Read tenant data; approve actions; seeded setup changes allowed by application policy | Other Organizations; unassigned Environments; bypassing exact approval bounds |
| Interactive Operator | Read/write operational records; approve physical actions | Organization setup changes; other Organizations/Environments |
| Interactive Observer | Read authorized Mission Control projections | Tenant writes and approvals |
| Background Agent | Read evidence/continuity and advance assigned Investigations; write validated interpretations/checkpoints/cases | Human approval, arbitrary setup changes, unassigned scope |
| Environment Gateway | Ingest Observations/media metadata operations, query pending work, claim approved commands, post results for assigned Environment | Character/profile edits, Human Approval, other Environments, unapproved commands |

Global Device Models have a separate read-only runtime policy/grant. Tenant policies deny access when transaction context is missing, invalid, inactive, or inconsistent.

For the hackathon, RLS enforces tenant and Environment scope, while limits on who may change approval and identity fields live in application code. Column-level enforcement is deferred.

### Traceability through the design so far

| Requirement area | Primary design location |
|---|---|
| 1, 11, 19 | Global catalog; Provider subtypes; Mate/Embodiment separation; lean External Source proof |
| 2 | Capability Registry; Provider Capability model; hardware validation |
| 3, 4 | Character Orchestrator; qualitative per-Mate reflection after each exchange; optional Memories; Mate JSON; grounded continuity |
| 5 | Gateway-driven sequence; bounded coordinator; Case History for every Investigation; minimum vertical slice |
| 6, 7 | Physical-action policy; command ledger; outcome verifier; Action Record |
| 8, 9 | Evidence service; Mission Control labels, per-Mate decisions, and information architecture |
| 10, 12 | Lean schema; one checkpoint mechanism; meaningful-continuity Release Gate; minimum path and deferred options |
| 13–15 | Vertical Slice, per-Mate decisions, meaningful continuity evidence, source/rules findings, later release validation |
| 16 | Web/API-only container service, Supabase, Bedrock, S3, portable interfaces, gateway |
| 17 | Principal mapping, forced RLS, contextual transactions, composite references |
| 18 | Outbound gateway event driver, one-step bounded API invocations, PostgreSQL checkpoints, restart/replacement recovery |

## Correctness Properties

*A property is a characteristic or behavior that should hold true across all valid executions of a system-essentially, a formal statement about what the system should do. Properties serve as the bridge between human-readable specifications and machine-verifiable correctness guarantees.*

Reflection reduced the broad requirements to eleven non-overlapping properties. UI rendering, managed-service behavior, hardware operation, deployment configuration, and submission obligations remain example, integration, supervised, or smoke tests. The selective-memory property treats `create_memory` and `no_memory` as equally valid schema-validated outcomes; it does not impose a score, threshold, or Memory-per-Mate rule.

### Property 1: Public and model-facing projections exclude private installation data

For any valid tenant aggregate and any private Provider configuration containing arbitrary credential, token, private address, physical-location, secret-reference, or presigned-URL canaries, every global Device Model, public API DTO, Mission Control view model, log-safe record, Bedrock request, Action Record projection, Case History projection, and export excludes those canaries and all private-only fields.

**Validates: Requirements 1.2, 1.4, 17.18**

### Property 2: Contextual RLS isolates principals across pooled connection reuse

For any sequence of verified Interactive User, Background Agent, and Environment Gateway principals, Organizations, authorized Environment sets, roles, and read/insert/update/delete/media operations executed through any reuse order of the same pooled PostgreSQL connections, each operation can affect or return only rows allowed by the current transaction-local principal context, and missing, invalid, inactive, stale, or prior-transaction context grants no tenant access.

**Validates: Requirements 6.8, 16.7, 17.10, 17.11, 17.12, 17.13, 17.14, 17.15, 17.20, 17.22, 17.23, 17.24**

### Property 3: Cross-scope references fail atomically

For any attempted insert, update, or relationship between tenant-owned records, if any referenced Organization differs, or any required Environment differs within the same Organization, PostgreSQL rejects the operation and every row targeted by that statement or transaction remains equal to its previously committed state.

**Validates: Requirements 17.16, 17.17, 17.21, 19.4, 19.5, 19.6**

### Property 4: Persistence and substitutions preserve identity, attribution, and continuity

For any valid catalog and tenant aggregate, persisting and reloading it, changing an Environment or Embodiment, adding a Provider capability or Mate, or replacing a conforming model/provider adapter preserves stable distinct Mate, Provider, Device Model, and Environment identities; profile facts; continuity; citations; historical Organization/Environment/Provider attribution; and Case History references except for the explicit valid change being applied.

**Validates: Requirements 1.1, 1.5, 1.6, 1.7, 1.8, 3.3, 3.5, 3.6, 10.3, 10.5, 10.8, 11.2, 11.3, 16.11, 16.12, 16.13, 16.14**

### Property 5: Provider data normalizes without conflating source identity

For any valid Installed Device or External Source draft Observation, normalization produces an Observation owned by the same Organization and Environment, referencing the unchanged producing Provider and correct provider kind, with receive time, source identity, evidence links, and either the supplied source time marked Available or no source time marked Unavailable; normalization never converts a Provider into an Observation or an External Source into an Installed Device.

**Validates: Requirements 19.1, 19.2, 19.3, 19.4, 19.7, 19.8, 19.9, 19.13**

### Property 6: Physical authorization, approval binding, and single execution are inseparable

For any proposed physical action and any combination of Mate, Provider, capability status, Permission, principal role/scope, parameters, server limits, local gateway limits, stopping condition, approval status/expiry, bounds hash, server claim state, and gateway command-ledger state, physical device I/O can begin at most once and only when every identity and bound exactly matches an Available, permitted capability within its bounds and, where set to Ask, a current one-execution approval; every other combination performs no physical device I/O and records the blocking or uncertain reason.

**Validates: Requirements 2.5, 5.5, 6.2, 6.3, 6.4, 6.5, 6.6, 6.8, 11.4, 18.7, 18.8, 18.21, 19.10, 19.11**

### Property 7: Observed outcome depends on post-action evidence

For any intended observable result, command transmission state, device response, connectivity history, and post-action Observation set, the classifier returns Successful only from sufficient matching post-action evidence, Failed only from sufficient contradictory post-action evidence, and Inconclusive when evidence is absent, stale, ambiguous, or insufficient; transmission and acknowledgment alone never produce Successful or Failed.

**Validates: Requirements 7.1, 7.2, 7.3, 7.4, 7.5, 7.7**

### Property 8: Character changes remain grounded while facts remain immutable

For any factual record set and any sequence of interpretation, Belief, Goal, or Relationship proposals, accepted character content has a known Mate, allowed disposition/path, valid cited grounding, and explicit speculation labels where claims exceed cited facts; unsupported state changes preserve prior continuity with a reason, and the original factual records remain semantically unchanged and separately projected.

**Validates: Requirements 4.1, 4.2, 4.3, 4.4, 4.5, 4.13, 4.14, 8.1, 8.2, 8.3, 8.8, 8.9**

### Property 9: Every case has complete selective per-Mate memory decisions

For any completed, incomplete, routine, or no-change Investigation and any set of participating Mates, conclusion persists exactly one Case History and exactly one separately attributed Memory Decision per participating Mate; every decision records a character-specific qualitative reason and valid Case History/Factual Record grounding, preserves applicable fact, character-interpretation, and speculation labels, creates exactly one lasting Memory only when the decision is `create_memory`, creates no Memory when the decision is `no_memory`, and leaves unrelated or unsupported continuity unchanged.

**Validates: Requirements 4.6, 4.7, 4.8, 4.9, 4.10, 4.11, 4.12, 5.7, 5.8, 10.3, 10.6, 10.7, 10.8**

### Property 10: Bounded advancement is atomic, durable, idempotent, and process-independent

For any valid Investigation and any sequence of event-triggered, duplicate, concurrent, failed, lost-response, gateway-restarted, or web service-replaced API invocations, each invocation attempts at most one checkpoint-defined step; a checkpoint version commits at most one allowed transition; dependent work begins only after its prerequisite checkpoint commits; accepted continuity-effect and Memory Decision identities appear once; the committed prefix survives failure; and every successful or reported Completed, Incomplete, or Waiting_For_Approval result equals committed PostgreSQL Investigation work state and Processing Checkpoint state without relying on a browser, resident web service worker or scheduler, uninterrupted container lifetime, or progress held only in process memory.

**Validates: Requirements 5.9, 5.10, 10.5, 10.6, 10.7, 10.8, 16.4, 16.15, 18.2, 18.3, 18.4, 18.5, 18.6, 18.9, 18.10, 18.11, 18.12, 18.13, 18.14, 18.15, 18.16, 18.17, 18.18, 18.19, 18.20, 18.22**

### Property 11: Release Gate requires meaningful continuity, not universal memory creation

For any candidate Vertical Slice evidence set, the Release Gate passes only when the physical investigation requirements are present and at least one participating Mate has a grounded meaningful continuity outcome consisting of a selectively created Memory, Belief change, Goal change, or Relationship State change; the gate does not require every participating Mate, or either specific Mate, to create a Memory.

**Validates: Requirements 12.1**

## Error Handling

Errors are reported where they become meaningful. Responses and Mission Control state must identify what failed, what committed, whether a physical command may have crossed the device boundary, and the safe next step. Logs retain technical details only after redaction.

| Failure | Required behavior | Recovery |
|---|---|---|
| Supabase JWT invalid, expired, wrong issuer/audience, or unknown subject | Return an authentication error before opening a tenant transaction. Do not trust Organization or role claims supplied by the request. | Browser refreshes or signs in again; unknown users require seeded/admin setup outside the request. |
| Supabase signing keys unavailable during refresh | Continue only with safely cached, still-valid keys according to the verifier policy; otherwise fail authentication closed. | Retry after key endpoint recovery; do not disable signature verification. |
| Gateway token invalid, expired, revoked, or wrong audience | Reject before tenant access and reveal no pending work or Provider details. | Rotate/reprovision the gateway credential through the controlled procedure. |
| Service Principal inactive or scope mismatch | RLS/context validation denies the operation. | Correct principal assignment; never accept Organization/Environment from the request as override. |
| Transaction context cannot be established | Roll back and expose no tenant repository. | Return a retriable server error; investigate authentication/context code. |
| Pooled connection carries suspected prior context | Roll back/discard the connection. `SET LOCAL` plus forced RLS still fails closed. | Replace connection and alert through redacted operational logs. |
| RLS or composite reference rejects an operation | Return not-found or forbidden/conflict semantics appropriate to avoid leaking protected record existence; preserve all targeted rows. | Caller refreshes authorized state or corrects same-scope references. |
| PostgreSQL unavailable or commit fails | Report no durable success. Gateway retains outbound item. Physical command claims remain governed by last known committed state. | Gateway backs off and retries idempotent API delivery; no physical execution without a committed claim response. |
| Duplicate Observation delivery | Return the existing Observation for equivalent content. | Gateway marks outbox item delivered. |
| Idempotency key reused for different content | Reject as conflict and record a redacted diagnostic. | Gateway allocates a new key only for a genuinely new event; do not overwrite the first fact. |
| Malformed or cross-scope Observation | Reject atomically without media/reference side effects. | Fix adapter/envelope; preserve prior spool item for diagnosis. |
| Gateway loses network before API acknowledgment | Keep outbound envelope and retry idempotently. | API deduplication resolves an unknown prior commit. |
| Web service container is replaced before a bounded invocation commits | The invocation returns no durable success; no resident worker or process-memory progress exists to lose. | A later gateway invocation reads the last committed Processing Checkpoint and retries the same effect identity. |
| Web service response is lost after commit | The committed work state and Processing Checkpoint remain authoritative even though the gateway did not receive success. | The sender repeats the request, or the worker reclaims the step; version and idempotency checks return or advance from the committed state without duplicate effects. |
| Gateway restarts | Reload the tiny outbox and command ledger, then query pending work for its assigned Environment. | Resume one checkpoint-defined invocation at a time from PostgreSQL; never infer progress from local memory. |
| Command fails local allowlist/bounds | Execute nothing and post a rejected factual command result. | Correct configuration or create a new proposal/approval; local limits cannot be overridden remotely. |
| Gateway crashes before durable execution-start marker | The server claim remains consumed; on recovery, treat command as not safely executable until reconciled. | Report uncertain/not executed as evidence supports; require a new approval for another attempt. |
| Gateway crashes after execution-start marker | Never execute the command ID again. Attempt one Safe Stop first, record its result, and mark transmission/result uncertain if no durable result exists. | Gather post-action Observation and report Inconclusive until evidence supports another outcome. If the stop is unconfirmed, tell the operator to use the device's physical controls. |
| Connectivity lost before known transmission | Record not sent when knowable. | Re-probe and require a new approved action for another attempt. |
| Connectivity lost after possible/known transmission | Record sent or unknown and keep outcome Inconclusive absent evidence. | Observe first; no automatic retry. |
| Bedrock model unavailable, times out, or rejects schema | Commit no accepted character effect. Persist bounded retry information or mark the step Incomplete after policy limit. | The worker retries the step later with the same frozen evidence/effect identity; physical commands are unaffected. |
| Bedrock output fails application schema/citation validation | Reject with no continuity/action side effect. | One bounded regeneration may occur in a later invocation; otherwise record an unavailable interpretation or mark the required step Incomplete. |
| Per-Mate Memory Decision remains invalid or unavailable after the bounded retry policy | Do not invent grounding or force a lasting Memory. Preserve existing continuity. | Persist a deterministic `no_memory` decision for that Mate with a character-specific unavailable-evaluation reason and cited Case History, then finish the honest Case History when other terminal requirements are met. |
| S3 presign authorization denied | Return no URL and do not reveal object key. | Correct Membership/Service Principal scope or metadata ownership. |
| S3 upload missing, wrong size/type/hash, or finalization failure | Keep metadata pending/failed and do not cite the object as available evidence. | Retry a newly authorized upload or retain explicit unavailable artifact state. |
| S3 object later missing | Keep RLS metadata and citation, label media unavailable, and do not rewrite historical fact text. | Restore if appropriate or accept missing status. |
| Investigation step fails | Preserve the last committed Observation, Evidence, Decision, Action Record, and checkpoint prefix. Finalize an honest incomplete Case History with the available information and one Memory Decision per participating Mate when the Investigation terminates. | Operator or gateway may resume only from an eligible committed checkpoint; no web service background work continues after the response. |
| Character/Case transaction fails | Do not present the proposed state as durable. | Reload the last committed state and retry only the non-physical transition with its effect ID. |

No error response, log, model request, or Kiro artifact may contain raw JWTs, gateway tokens, database credentials, private addresses, device credentials, object presigned URLs, or private physical-location details.

## Testing Strategy

The test plan combines example-based unit/component tests, property-based tests, PostgreSQL/RLS integration tests, adapter contract tests, managed-service bootstrap checks, supervised hardware tests, and one browserless end-to-end release scenario. Randomized tests never send commands to physical hardware or call paid external services.

### Property-based tests

The eleven properties remain the statement of correct behavior. Three are required as fast-check tests with at least 100 generated cases, retained seeds, and this comment format: Property 6 (approval binding and single execution), Property 7 (outcome from post-action evidence), and Property 3 (cross-scope references). The others are verified by the focused example and integration tests below, with generated coverage as optional hardening.

```text
Feature: dead-reckoning, Property {number}: {property title}
```

Properties 6 and 7 use in-memory generators and deterministic fakes. Property 3 runs against an isolated disposable PostgreSQL database carrying the same roles, grants, policies, and migrations as the Supabase target. No test uses the owner or service-role credential for the operation under assertion, calls a paid model, or sends a hardware command.

### Mandatory RLS and pooled-connection isolation tests

For the hackathon, this suite covers the tables and principals the Vertical Slice uses; extending it to every combination below is optional hardening. The isolation suite deliberately reuses physical pooled connections in changing orders across:

- Interactive Users with Administrator, Operator, Observer, inactive, and missing Membership states;
- Background Agent principals with assigned and unassigned Environments;
- Environment Gateway principals with their assigned and foreign Environments; and
- absent, partial, malformed, inactive, and stale transaction context.

For every principal type, generate and attempt cross-Organization and cross-Environment:

- `SELECT`, individual lookup, and list reads;
- inserts;
- updates, including ownership-column changes;
- deletes;
- Observation, Evidence, Media, Permission, Embodiment, Investigation, checkpoint, and Action Record references;
- presigned media upload/download initialization through the web service authorization layer; and
- operations immediately following commit, rollback, thrown callback, canceled statement, and reused pooled connection.

Assertions verify no protected row or existence signal leaks, denied writes leave all targeted data unchanged, same-scope allowed operations still work, and prior context never authorizes a later transaction. A direct tenant query outside `TenantTransactionRunner` must fail. Migration tests query PostgreSQL metadata to confirm runtime roles are non-owner and `NOBYPASSRLS`, tenant tables have both RLS flags required by the design, and policies include the intended command/role coverage.

These tests establish behavior for a correctly authenticated backend. They do not simulate or claim protection from a backend that has been fully compromised and can alter code or steal privileged credentials.

### Unit and component tests

Use focused examples for:

- JWT claim verification outcomes and mapping from `sub` to User/Membership;
- gateway-token issuer/audience/key/subject/revocation checks;
- canonical Action Bounds serialization and hash stability;
- each capability status and fallback branch;
- model-output schema, citation, and writable-path rejection messages;
- Moulder and Scullery seed profiles, separate per-Mate Memory Decision proposal shape, qualitative-factor prompt fixtures, valid create/no-memory branches, and the absence of numeric score/threshold fields;
- Memory Decision validation for participant attribution, character-specific reason, Case History/Factual Record citations, fact/interpretation/speculation labels, resulting Memory cardinality, and preservation of unchanged continuity;
- source-time Available/Unavailable edge cases;
- duplicate-equivalent and duplicate-conflicting idempotency keys;
- pre-send and post-send connectivity failures;
- S3 object-key generation, MIME/size policy, and unavailable-artifact projection;
- World page fact cards versus attributed Mate speech, approval fields, character cards, unavailable states, action timeline, and Case History; and
- Release Gate fixtures and Kiro usage-record schema.

UI tests assert semantic text labels, not color alone. Manual accessibility review covers keyboard flow, focus, grayscale distinction, reduced motion, and readable demo scale.

### Scene evals

What the Mates and the Director say can't be checked by examples alone, so `npm run scene:eval` plays seeded events through the real Channel worker and the real instructions against an in-memory World and grades the result. Scenes live in `apps/api/scripts/scenes/`: the cottage (a story World, from its workspace file) and a plain house-watching World, so a change that improves the story can't quietly make a watching World chatty. Each step is a device report, a member message, or a Heartbeat, and runs until it settles, followed by the wrap-up. Code checks count turns per step, speech on steps that should stay quiet, repeated lines, clock times no input gave, and asking again while an action waits. A judge model (Claude Opus 4.6) scores each step from 1 to 5 for being in character, grounded, purposeful, and fitting the World, with the lines at fault quoted. Model output varies, so decisions compare the average of several runs (`--runs 3`). It calls Bedrock and is run by hand before changing the Channel's instructions or models, not in CI. It chose the models: Claude Sonnet 4.6 for Mates and the Director; Qwen3-VL mixed up which character was which, and Haiku 4.5 as Director left a member's question unanswered.

### Adapter contract tests

Every Physical Device Adapter fake must prove:

- unsupported capabilities are absent;
- probe results include evidence and limitations;
- observations normalize into valid drafts;
- only a locally validated bounded command reaches `executeOnce`;
- timeout reports what is actually known about transmission; and
- the adapter performs no silent retry.

Every External Source Adapter fake must prove read/query output normalizes through the same Observation envelope while preserving `external_source` kind. The extensibility proof uses one configured fake/source Observation. No write method or live external integration is required.

`BedrockCharacterModel` contract tests use recorded, license-safe response fixtures for request/response translation. The coordinator also runs against a deterministic `CharacterModel` fake so domain tests do not call Bedrock.

### Managed-service bootstrap and integration tests

Before implementation depends on the baseline, verify:

- Supabase Auth token issuance/refresh and web service verification against current signing keys;
- direct or session-pooler PostgreSQL connectivity, TLS, small-pool behavior, reconnect, prepared-statement behavior, and transaction-local context;
- all migrations and seed data under the migration owner, followed by runtime-role denial checks;
- the selected Bedrock model, region, endpoint, and the exact production structured schema rather than a simplified one, plus first-use latency, token limits, and application validation;
- S3 block-public-access, IAM least privilege, server-generated keys, short URL expiry, upload finalization, download authorization, and denied bucket listing; and
- Web service deployment health and bounded request duration, with configuration/process inspection confirming that it hosts the World pages, API request handlers, and the pending-work worker, with no correctness dependency on process memory.

### Gateway and workflow integration tests

Use fake local adapters and a real test API/database to cover:

- browser closed for the entire scenario, with the web service container replaced mid-run;
- offline Observation spooling, restart, duplicate delivery, and eventual acknowledgment;
- one checkpoint-defined step per event-triggered API invocation;
- repeated and concurrent advance calls;
- Web service replacement before commit and response loss after a committed step;
- gateway restart at each checkpoint boundary and pending-work reconstruction from PostgreSQL;
- Waiting_For_Approval with repeated polling and no command;
- approval, one atomic server claim, stricter local rejection, and successful local acceptance;
- crashes before and after the command-ledger execution marker, including one Safe Stop on restart and no repeated execution;
- success, failure, and inconclusive post-action outcomes;
- completed, incomplete, routine, and no-change conclusions, each with one Case History and exactly one create/no-memory decision per participating Mate;
- create-memory and no-memory branches with different decisions for Moulder and Scullery, plus unchanged continuity when no other grounded effect is accepted;
- a release fixture with at least one meaningful Memory, Belief, Goal, or Relationship State outcome across the participating Mates, without requiring a Memory for either or both; and
- restart restoration of per-Mate Memory Decisions, selectively created Memories, other continuity, the Case History, and pending work from the last committed checkpoint.

### Supervised hardware validation

Hardware checks follow the experiment table in Architecture. Record exact equipment/firmware, network setup, bounds, manual stop access, observed repetitions, failures, command status, device response, independent observation, and limitations. Failed and mixed results remain in the Capability Manifest.

Before release, demonstrate:

- the selected Observation path across a representative disconnect and gateway restart;
- the chosen physical action staying inside displayed server and local bounds;
- no repeat execution after an uncertain response/restart;
- distinct transmission, acknowledgment, post-action Observation, and outcome; and
- a live complete Vertical Slice with one Case History, separately visible Memory Decisions for Moulder and Scullery, and at least one meaningful continuity outcome across them, followed by PostgreSQL-backed restoration.

### Security, privacy, and submission checks

- Scan tracked files, build artifacts, logs, screenshots, test fixtures, `.kiro`, exports, and video frames for secrets and private canaries.
- Verify the web service has no migration-owner, Supabase service-role, bucket-list, or broad S3 permissions at runtime.
- Test CSRF where applicable, restrictive CORS, unauthenticated routes, oversized payloads, path/key manipulation, stale approval, changed bounds, and replayed gateway tokens/command IDs.
- Review unofficial device dependency licenses and terms before adoption.
- Run a clean-clone setup and a dated audit against the live Kiroween rules, public GitHub/YouTube links, video duration, license, `.kiro` tracking, third-party disclosures, access instructions, and Kiro usage evidence.

## Major Trade-offs and Risks

| Trade-off or risk | Decision | Mitigation / decision point |
|---|---|---|
| The gateway is the hackathon event driver | Accept one always-on outbound local gateway process because it already owns local observation and device access. It persists only a tiny outbox/command ledger and invokes one checkpoint-defined API step at a time. | Pending-work query, restart tests, and visible offline status. Do not add queues, functions, orchestration, or another worker service for the release; the only scheduled starts are the nightly episode and the Heartbeat tick. |
| The web service keeps no progress in memory | Pending work, checkpoints, and idempotency live in PostgreSQL; a small worker in the web service claims one step at a time. | Device events, member messages, and the Heartbeat create pending work. Container replacement and lost responses recover from the last committed state without a browser. |
| No queue/IoT service; one scheduler | Avoid duplicate infrastructure. EventBridge Scheduler starts only the nightly episode render, which is too heavy for the web service; the worker checks Heartbeats itself. | Reconsider a queue only when delivery scale or operations evidence demands it. |
| RLS context is established by trusted backend code | Accept this standard pooled-model trust boundary. | Non-owner forced-RLS role, one transaction runner, fixed helper functions, least privilege, review, and aggressive pool-reuse tests. |
| RLS cannot protect against a fully compromised backend | State the boundary honestly. | Protect runtime/migration credentials, signing keys, deployment access, dependencies, and IAM; never place bypass credentials in runtime. |
| Session pooler/direct choice depends on deployment networking | Decide after bootstrap rather than assume transaction semantics. | Test TLS, context, prepared statements, reconnect, and pool size from the web service. |
| Compact JSON reduces schema volume but weakens field-level relational enforcement | Keep ownership and identity-critical references relational; validate JSON at boundaries. | Normalize only after measured query, growth, concurrency, or integrity need. |
| Selective Memory is qualitative | Let each Mate propose create/no-memory separately using named qualitative considerations, without a numeric score or fixed threshold. | Validate attribution, citations, labels, shape, and resulting Memory cardinality deterministically; always retain the Case History and reason. |
| Gateway local SQLite introduces a second store | Limit it to transport durability and command IDs; PostgreSQL remains authoritative. | Reconciliation APIs, explicit schemas, and no character/tenant-authoritative data locally. |
| At-most-once execution cannot always prove transmission across a crash | Prefer uncertainty over duplicate movement. | Persist claim and local execution marker before I/O; observe afterward; require fresh approval. |
| Private S3 media and PostgreSQL metadata are not one transaction | Use pending/finalized metadata state and verification. | Never cite pending objects as available; expose explicit missing state. |
| Bedrock structured output varies by model/region/schema | Treat it as an adapter optimization, not the only validator. | Bootstrap exact selection, keep application validation, and use deterministic fakes for core tests. |
| Roomba integration is unofficial | Keep it behind a narrow adapter and separate capability statuses. | Supervised exact-device checks, license review, and a disclosed fallback in which Moulder asks another Mate whose Body can act. |
| External Sources are foundational but not operational | Model subtype, capability, Permission, and example normalization only. A source is reached as an HTTP API (pushed alerts become Observations) or an MCP server (a Mate looks something up). | Defer live connectors/webhooks and all external writes until after Release Gate. |
| One web service can scale to concurrent instances | Make every endpoint stateless, idempotent, and database-coordinated. | Row locks/version checks, unique idempotency constraints, and no process-local ownership. |
| A synchronous advance can exceed a load balancer idle timeout | The first call with a new Bedrock schema can take about 90 seconds to compile. Set the load balancer idle timeout above the 120-second model timeout where Express Mode allows it. | Otherwise rely on the idempotent retry: compiled schemas are cached for 24 hours, and a repeated advance reuses the same effect identity. |
| One always-on container has a monthly cost through the judging period | Accept one small Fargate task behind one load balancer until January 29, 2027. | Use the smallest size that works and check the actual cost after the first week. |
| Multi-tenancy raises early security cost | Accept the focused cost because isolation is a foundational requirement and hard to retrofit. | Seed one Organization for the demo, keep roles small, and test principal/context matrices before feature breadth. |
| Public repository and demo may expose household information | Use aliases and redacted fixtures; private media remains private. | Secret/canary scans, short evidence retention, and screenshot/video review. |

## Requirements Traceability

| Requirement | Design coverage | Primary validation |
|---|---|---|
| 1 | Global catalog, Provider/Mate separation, private configuration, historical attribution | Properties 1 and 4; schema examples |
| 2 | Capability Registry, exact-device checks, visible fallback/status | Property 6; component and supervised hardware tests |
| 3 | World-owned Mate, Character Orchestrator, restoration, and selectively created Memories | Properties 4, 8, and 9; model-fake integration and UI examples |
| 4 | Grounded continuity validator, qualitative per-Mate Memory Decisions, optional Memories, cited updates, and uncertainty preservation | Properties 8 and 9; workflow integration |
| 5 | Gateway-driven sequence, bounded coordinator, Case History for every path, and minimum Vertical Slice | Properties 6, 9, and 10; browserless end-to-end test |
| 6 | Approval sheet, canonical bounds, server claim, local policy/ledger | Property 6; concurrency and gateway crash tests |
| 7 | Outcome verifier and separate command/response/Observation fields | Property 7; supervised observed outcomes |
| 8 | Immutable Observations, discriminated character content, text labels | Properties 1 and 8; component tests |
| 9 | Character-centered Mission Control views, per-Mate Memory Decisions, optional Memories, and missing-state behavior | Property 9; component tests and browser scenario |
| 10 | Lean relational/JSON model, one Action Record, per-Mate Memory Decisions, and PostgreSQL durability | Properties 4, 9, and 10; failure/restart integration |
| 11 | Portable interfaces and configured External Source proof | Properties 4-6; adapter contract/config diff review |
| 12 | Minimum path, decisions-now/deferred lists, and meaningful-continuity Release Gate | Property 11; release checklist and scope review |
| 13 | Vertical Slice sequence, visible per-Mate Memory Decisions, meaningful continuity evidence, and final evidence checks | Live run, storyboard, and video audit |
| 14 | Rules research, access/security/licensing checks | Dated live-rules and clean-clone audit |
| 15 | Kiro evidence requirements retained in release checks | Usage-record schema and claim-link review |
| 16 | Supabase, web/API-only container service, Bedrock adapter, private S3, gateway, and portable ports | Properties 1, 2, 4, and 10; managed-service bootstrap |
| 17 | Principal model, non-owner forced RLS, contextual transactions, composite references | Properties 2 and 3; mandatory pooled-connection suite |
| 18 | Gateway outbox, pending work claimed by the worker, checkpoints, recovery, and no process-memory progress | Properties 6 and 10; browserless restart/replacement tests |
| 19 | Provider parent/subtypes, shared Observation envelope, capability/action branching | Properties 3, 5, and 6; External Source example |

Implementation should begin only with regional/service bootstrap, PostgreSQL roles/RLS/context runner, gateway authentication/outbox, the exact hardware spikes needed to select one observation and action, and a replay/fake-backed bounded workflow. Broader UI polish follows once the isolation, checkpoint, and physical-action invariants are demonstrably enforceable. No optional AWS service or generalized integration layer should be added before the Vertical Slice passes its Release Gate.
