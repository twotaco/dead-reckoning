# Dead Reckoning

Minimal TypeScript workspace for the Dead Reckoning vertical slice.

## Prerequisites

- Node.js 22 or newer
- npm 10 or newer
- PostgreSQL migration-owner connection string in `SUPABASE_MIGRATION_DATABASE_URL` when running migrations
- PostgreSQL runtime connection string in `SUPABASE_RUNTIME_DATABASE_URL` for application requests

## Single-run checks

```sh
npm install
npm run build
npm run type-check
npm run lint
npm test
npm run migrate
```

`npm test` invokes `vitest --run` and exits after one test pass. The deployment target is one container on Amazon ECS Express Mode in us-east-1: the Fastify web/API service plus the built Mission Control assets. `infra/aws/bootstrap.sh` creates the AWS resources and `infra/aws/deploy.sh` builds and deploys the container. Investigation progress will be driven by bounded HTTP requests and persisted checkpoints, not by a resident worker, scheduler, or browser session.

## Workspace boundaries

- `apps/api`: Fastify HTTP application
- `apps/mission-control`: React/Vite browser application
- `packages/domain`: provider-independent domain types
- `packages/application`: bounded application orchestration contracts
- `packages/postgres`: PostgreSQL access and migrations
- `packages/environment-gateway`: outbound local gateway boundary
- `packages/hardware-probes`: disposable, narrow hardware probe contracts
- `packages/test-support`: deterministic shared test constants

## License

The code is licensed under the [Apache License 2.0](LICENSE). The license does not grant rights to the Animates or Dead Reckoning names (see section 6 of the license).
