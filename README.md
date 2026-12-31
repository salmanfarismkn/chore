# Chore

Chore is a worker-based chore booking backend. It accepts customer bookings, identifies available workers associated with a service, and coordinates booking assignment. The project focuses on transactional booking creation, idempotency, worker eligibility, allocation coordination, and lifecycle state.

This pnpm/Turborepo workspace also contains `apps/web` and `apps/docs`; this README documents the backend in `backend/`.

## Implemented

- Fastify REST API with Zod validation, PostgreSQL-backed application sessions, CORS, Helmet, Swagger UI, and health/readiness routes.
- PostgreSQL persistence through Drizzle ORM and committed migrations.
- Booking creation with service-price lookup and user-scoped `Idempotency-Key` handling, including concurrent duplicate requests.
- First-pass worker allocation using active worker-service links and available worker profiles; Redis offer/winner state and Socket.IO offer delivery.
- Conditional PostgreSQL assignment and booking lifecycle transition checks.
- Worker Socket.IO session verification, worker-room membership, and presence/availability updates.

These describe code paths, not production certification. Current gaps are listed under [Limitations](#limitations) and the [final release-readiness review](docs/FINAL_RELEASE_READINESS.md).

## Architecture

```mermaid
flowchart LR
    Client[Customer or worker client] -->|HTTP / Socket.IO| API[Fastify API]
    API --> Auth[PostgreSQL session verification]
    API --> Booking[Booking routes and service]
    Booking -->|booking and idempotency transaction| PG[(PostgreSQL)]
    Booking --> TEP[First-pass allocation]
    TEP -->|eligible worker/service query| PG
    TEP --> Redis[(Redis offers and winner claims)]
    Redis -->|booking:offer| Socket[Socket.IO]
    Socket --> Worker[Worker client]
    Worker -->|authenticated acceptance| API
    API -->|conditional assignment| PG
    API --> Health[/health and /ready]
```

The TypeScript state map is:

```mermaid
stateDiagram-v2
    [*] --> PENDING
    PENDING --> ALLOCATING
    PENDING --> CANCELLED
    ALLOCATING --> ASSIGNED
    ALLOCATING --> ALLOCATION_FAILED
    ALLOCATING --> CANCELLED
    ASSIGNED --> ACCEPTED
    ASSIGNED --> CANCELLED
    ACCEPTED --> EN_ROUTE
    ACCEPTED --> CANCELLED
    EN_ROUTE --> WORKING
    EN_ROUTE --> CANCELLED
    WORKING --> COMPLETED
    WORKING --> CANCELLED
```

This diagram matches the current persisted enum, including `ACCEPTED` and `ALLOCATION_FAILED`, after migrations 0009, 0010, and 0011.

## Technology and Repository

| Area                  | Technology                                    |
| --------------------- | --------------------------------------------- |
| Runtime/API           | Node.js, TypeScript, Fastify 5                |
| Validation/auth       | Zod, Auth0 OIDC, PostgreSQL-backed sessions   |
| Persistence           | PostgreSQL 16, Drizzle ORM, `postgres` client |
| Coordination/realtime | Redis 7, Socket.IO                            |
| Tests/load            | Vitest, k6                                    |
| Workspace             | pnpm 9, Turborepo                             |

```text
backend/                 Fastify API, migrations, tests, k6 scenario
infrastructure/docker/   Development and production Compose configurations
apps/web/                Web workspace app
apps/docs/               Docs workspace app
packages/                Shared UI, ESLint, and TypeScript configuration
docs/                    Release audit and validation evidence
```

## Prerequisites

- Node.js 18 or newer (the Docker image uses Node.js 22).
- Corepack and pnpm 9.0.0, as declared by the root `package.json`.
- Docker Desktop with Docker Compose for local PostgreSQL and Redis.
- k6 only if running the load scenario.

## Local Setup (PowerShell)

From the repository root:

```powershell
corepack enable
corepack prepare pnpm@9.0.0 --activate
pnpm install
Copy-Item backend/.env.example backend/.env
```

Edit `backend/.env`: replace the database URL with a valid local PostgreSQL URL and set `APP_SESSION_TTL_SECONDS` to the desired bounded session lifetime. Keep `.env` local; it is ignored by Git. The default Compose file is development-only and includes local database, Redis, and pgAdmin port mappings.

Start local PostgreSQL and Redis using the completed backend environment file:

```powershell
docker compose --env-file backend/.env -f infrastructure/docker/docker-compose.yml up -d postgres redis
```

Apply migrations and run the backend:

```powershell
Set-Location backend
pnpm db:migrate
pnpm dev
```

The API defaults to port `3000` and binds to `0.0.0.0`. `pnpm dev` runs `tsx watch src/server.ts`; `pnpm start` runs compiled `dist/server.js` and requires `pnpm build` first. The Docker entrypoint uses `src/start.ts`, which runs migrations before importing the server.

Stop the API with `Ctrl+C`. Stop the local data services without removing their named volumes:

```powershell
docker compose --env-file backend/.env -f infrastructure/docker/docker-compose.yml stop postgres redis
```

## Environment Variables

The runtime validates these values in `backend/src/config/env.ts`:

| Variable         | Required/default                | Purpose                                                                         |
| ---------------- | ------------------------------- | ------------------------------------------------------------------------------- |
| `NODE_ENV`       | `development`                   | `development`, `test`, or `production`; test-token route exists only in `test`. |
| `PORT`           | `3000`                          | HTTP listen port, integer from 1 to 65535.                                      |
| `DATABASE_URL`   | Required                        | PostgreSQL connection URL.                                                      |
| `REDIS_URL`      | `redis://localhost:6379`        | Redis URL.                                                                      |
| `APP_SESSION_TTL_SECONDS` | `3600` (300–86400) | PostgreSQL-backed application-session lifetime. |
| `CORS_ORIGIN`    | `http://localhost:5173`         | Exact comma-separated web origins allowed by HTTP CORS and Socket.IO.            |
| `TRUST_PROXY`    | `false`                          | Fastify proxy trust: `false`, `true`, hop count, or an explicit proxy address list. |
| `RATE_LIMIT_AUTH_MAX` | `10` | Maximum login/session operations per client in the configured window. |
| `RATE_LIMIT_AUTH_WINDOW_MS` | `60000` | Authentication rate-limit window in milliseconds. |
| `RATE_LIMIT_BOOKING_MAX` | `20` | Maximum booking creations per client in the configured window. |
| `RATE_LIMIT_BOOKING_WINDOW_MS` | `60000` | Booking rate-limit window in milliseconds. |
| `RATE_LIMIT_ACCEPTANCE_MAX` | `30` | Maximum allocation accept attempts per client in the configured window. |
| `RATE_LIMIT_ACCEPTANCE_WINDOW_MS` | `60000` | Allocation acceptance rate-limit window in milliseconds. |

`HOST`, `CLIENT_URL`, and `SOCKET_CORS` are not read by the current runtime. `.env.example` contains placeholders only; replace them locally.

## Production Compose configuration

Production must use [docker-compose.production.yml](infrastructure/docker/docker-compose.production.yml),
not the development Compose file:

```powershell
Copy-Item infrastructure/docker/.env.production.example infrastructure/docker/.env.production
# Edit the copied file with values supplied by the deployment secret manager.
docker compose --env-file infrastructure/docker/.env.production -f infrastructure/docker/docker-compose.production.yml config
docker compose --env-file infrastructure/docker/.env.production -f infrastructure/docker/docker-compose.production.yml up -d --build
```

Production requires `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`,
`DATABASE_URL`, `REDIS_PASSWORD`, `REDIS_URL`, Auth0 issuer/client/redirect
settings, `CORS_ORIGIN`, and `TRUST_PROXY`. Production Auth0 values must match
separate web and native Auth0 registrations. `TRUST_PROXY` must identify the
actual trusted proxy topology; forwarded TLS is accepted by Socket.IO only from
a configured trusted proxy peer/hop.

The production file keeps PostgreSQL and Redis on the internal Compose network,
does not include pgAdmin, and publishes only the backend port. The development
file remains the place for local PostgreSQL/Redis/pgAdmin port mappings.
Compose environment files are an operator convenience, not production-grade
secret management; use an external secret manager and private network policy
for deployment. The backend entrypoint still runs Drizzle migrations before
starting the server. Do not use `drizzle-kit push` for production migrations.

### Auth0 application setup

The backend expects two distinct **public** Auth0 clients: a **Single Page
Application** for browser use and a **Native** application for React Native.
Enable Authorization Code with PKCE (`S256`) for both. Do not configure or ship
a client secret, enable implicit/password grants, or request an API audience or
offline access for this login flow.

Register only the exact callback URIs actually implemented by each client.
Those values must be identical to `AUTH0_WEB_REDIRECT_URIS` and
`AUTH0_NATIVE_REDIRECT_URIS`; production web callbacks must be HTTPS, and
wildcards are rejected. The web client callback path is `/auth/callback`; its
full deployment URL must be configured explicitly as
`NEXT_PUBLIC_AUTH_CALLBACK_URL` and added exactly to both the Auth0 SPA callback
allowlist and backend `AUTH0_WEB_REDIRECT_URIS`. No React Native project is
present, so do not register a guessed native callback URL.

The current backend logout is local application-session logout
(`POST /v1/auth/logout`); it revokes the PostgreSQL session and clears the web
cookie when called with the trusted web origin and CSRF token. It does not call
Auth0's logout endpoint, so Auth0 **Allowed Logout URLs** are not used by this
implementation. Likewise, the backend does not use Auth0.js, silent
authentication, or `checkSession`; Auth0 **Allowed Web Origins** are not
required by this flow. The browser origin must instead be an exact member of
backend `CORS_ORIGIN`.

The required Auth0 settings, tenant-specific URI checklist, local-versus-real
verification status, and limitations are documented in
[PRODUCTION_AUTH_ARCHITECTURE.md](docs/PRODUCTION_AUTH_ARCHITECTURE.md).
Real tenant credentials and pre-existing test identities must be provisioned
through the local secret manager before attempting end-to-end verification;
never put them in Git or a test report.

### Web development and authentication

The Next.js client runs on port `3100` so it does not conflict with the backend's
default port `3000`:

```powershell
Copy-Item apps/web/.env.example apps/web/.env.local
# Set the three public values from the actual deployment/Auth0 configuration.
pnpm --filter web dev
pnpm --filter web test
```

Configure these values in `apps/web/.env.local`:

| Variable | Required value |
| -------- | -------------- |
| `NEXT_PUBLIC_BACKEND_ORIGIN` | Exact HTTPS backend origin only, without a path. Browser API calls are restricted to this origin. |
| `NEXT_PUBLIC_AUTH_CALLBACK_URL` | Exact HTTPS URL ending in `/auth/callback`; identical to `AUTH0_WEB_REDIRECT_URIS` and an Auth0 Allowed Callback URL. |
| `NEXT_PUBLIC_AUTH0_ISSUER` | Exact HTTPS Auth0 issuer including its trailing slash; must match backend `AUTH0_ISSUER`. |

These are public configuration values, not credentials. The frontend has no
client secret. Do not put Auth0 secrets or session credentials in this file.
The backend must separately allow the exact frontend origin in `CORS_ORIGIN`.
Use an HTTPS frontend and a same-site backend origin (or an equivalent
same-site reverse-proxy deployment) so the Secure HttpOnly session cookie is
not treated as a blocked third-party cookie. The default local Next.js HTTP
server is suitable for UI development, but real OIDC callback verification
requires the configured HTTPS callback and HTTPS API endpoints.

The root page starts the backend's existing web OIDC transaction and redirects
to its Auth0 authorization URL. Auth0 returns to `/auth/callback`, where the
client removes the callback query from browser history and posts only `state`
and the authorization code (or a generic provider-error marker) to the
backend. The backend performs code exchange and ID-token validation. The
`/app` landing page checks `GET /v1/auth/sessions/csrf` before showing an
authenticated state; this also rejects expired, revoked, or inactive sessions.
The CSRF token is kept in component memory and sent with
`POST /v1/auth/logout`. Logout success is shown only after the backend returns
successfully from local session revocation. Auth0 provider tokens and raw
application session credentials are not stored in browser storage or returned
to frontend code.

The callback page removes code/state/error query parameters from browser
history before sending the callback to the backend and does not send them to
analytics or application logs. Configure the web ingress/access-log policy to
omit query strings for `/auth/callback`; the hosting layer receives the initial
callback URL before the browser can clean its history.

Frontend tests use mocked backend responses. They do not prove live Auth0
tenant configuration, token exchange, browser cookie transport, or real
identity mapping; those remain unverified until a non-production tenant and
prepared test identities are supplied.

### A.11.3 real Auth0 verification status

**BLOCKED / NOT VERIFIED.** No Auth0 login was initiated because the required
tenant and web-client settings are absent. `backend/.env` has no values for
`AUTH0_ISSUER`, `AUTH0_CLIENT_IDS`, `AUTH0_WEB_CLIENT_ID`,
`AUTH0_NATIVE_CLIENT_ID`, `AUTH0_WEB_REDIRECT_URIS`, or
`AUTH0_NATIVE_REDIRECT_URIS`. `apps/web/.env.local` is absent; the required
`NEXT_PUBLIC_BACKEND_ORIGIN`, `NEXT_PUBLIC_AUTH_CALLBACK_URL`, and
`NEXT_PUBLIC_AUTH0_ISSUER` are unset. `TRUST_PROXY` is also absent from
`backend/.env`; `CORS_ORIGIN` is set, but its value was not displayed or
verified against a deployment origin.

The implemented callback path is `/auth/callback`; its full HTTPS URL cannot
be stated until the actual web origin is supplied. No Auth0 SPA registration
or dedicated mapped active/unlinked test identities were provided. Do not
register a guessed callback or use production customer credentials. The backend
uses local session logout; Auth0 Allowed Logout URLs are not required. The
browser origin must match backend `CORS_ORIGIN`.

## API and Authentication

With the default port, Swagger UI is at `http://localhost:3000/docs`. OpenAPI server metadata points to `http://localhost:3000`.

| Route                                                                       | Authentication and behavior                                                                            |
| --------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------ |
| `GET /health`                                                               | Liveness; does not check dependencies.                                                                 |
| `GET /ready`                                                                | PostgreSQL `SELECT 1` and Redis `PING`; returns `503` if either is unavailable.                        |
| `POST /v1/auth/oidc/transactions`, `/oidc/callback`                         | Auth0 Authorization Code + PKCE; creates a local session only for a mapped active user.                |
| `POST /v1/auth/test-token`                                                  | Test mode only. Creates a native session for an existing active local user; never expose in production. |
| `POST /v1/auth/logout`, `/sessions/revoke`                                  | Revokes the current credential or all sessions for the authenticated local user.                       |
| `POST /v1/bookings`                                                         | Customer session, matching `customerId`, and required `Idempotency-Key`; starts first allocation.       |
| `GET /v1/bookings/:id`                                                      | Authenticated booking owner, assigned worker, or admin.                                                |
| `GET /v1/bookings/customer/:customerId`                                     | Matching customer or admin.                                                                            |
| `GET /v1/bookings/worker/:workerId`                                         | Matching worker or admin.                                                                              |
| `POST /v1/bookings/:id/cancel`                                              | Authenticated; service checks customer/worker ownership and transition.                                |
| `POST /v1/bookings/:id/accept`, `/en-route`, `/start`, `/complete`          | Assigned worker session; worker profile/status is rechecked.                                          |
| `POST /v1/allocation/bookings/:bookingId/offer`                             | Admin session; body uses `userId` or `workerId`, `tier`, `ttlSeconds`.                                |
| `POST /v1/allocation/bookings/:bookingId/accept`                            | Worker session; worker identity comes from PostgreSQL-backed session state.                            |
| `/v1/users`, `/v1/workers`, `/v1/service-categories`, `/v1/worker-services` | Authenticated CRUD/catalog routes with role/ownership checks as implemented. |

OIDC login creates short-lived PostgreSQL-backed sessions; refresh-token rotation is not implemented. Web sessions use a Secure, HttpOnly cookie and CSRF token; native sessions use a bearer credential and require platform secure storage. Auth0 provider tokens are not returned. User and worker CRUD/read routes must not be exposed to untrusted clients as currently configured.

### Booking Request Example

Use an existing customer and service-category ID. The test token endpoint is available only when running with `NODE_ENV=test`:

```powershell
$token = (Invoke-RestMethod -Method Post `
  -Uri "http://localhost:3000/v1/auth/test-token" `
  -ContentType "application/json" `
  -Body '{"userId":1,"role":"customer"}').token

$headers = @{
  Authorization = "Bearer $token"
  "Idempotency-Key" = "booking-example-001"
}
$body = @{
  customerId = 1
  serviceCategoryId = 1
  scheduledAt = "2026-10-05T10:00:00.000Z"
  pickupLatitude = 23.2599
  pickupLongitude = 77.4126
} | ConvertTo-Json

Invoke-RestMethod -Method Post `
  -Uri "http://localhost:3000/v1/bookings" `
  -Headers $headers -ContentType "application/json" -Body $body
```

The request schema accepts `customerId`, `serviceCategoryId`, optional `scheduledAt`, `pickupLatitude`, and `pickupLongitude`. The service calculates `estimatedPrice` from the service base price. A new request returns `201`; a sequential replay found before creation returns the stored response with `200`. Concurrent duplicates return the same booking ID, although both race responses may be `201`.

## Booking and Allocation Behavior

Booking creation verifies the customer and service, stores the booking/idempotency response in one PostgreSQL transaction, then calls TEP. Candidate lookup requires an active worker-service link, an `available` profile, and coordinates. Ranking uses rating and completed-job count; distance is calculated but is not included in the score. Allocation generations, lease fencing, durable reconciliation, terminal cleanup, and worker-disconnect revocation are documented in the allocation reliability audit.

Configured tiers are 3 candidates/20 seconds, 5/20 seconds, then 10/30 seconds. The request path starts the first available tier; expiry and recovery workers progress or fail allocation under generation/lease fencing. Redis cleanup is retryable through the durable reconciliation marker.

Redis acceptance verifies offer identity, generation, pending status, and expiry before atomically claiming a winner. PostgreSQL assignment is conditional on `ALLOCATING` and the current generation. Assignment failure is compensated when safe; committed PostgreSQL assignment is not undone when Redis cleanup fails. Cross-store atomicity is not claimed.

## Tests and Load

Provision the isolated local integration services from the repository root:

```powershell
.\backend\scripts\start-isolated-test-services.ps1
pnpm --filter backend db:migrate:test
pnpm --filter backend db:check:test
pnpm --filter backend test
```

The script creates a unique Compose project with fresh, explicitly named
PostgreSQL and Redis volumes, localhost-only ports, and a project-scoped Docker
bridge network. Generated test credentials are kept in ignored `backend/.env.test`;
`backend/.test-environment.manifest.json` records resource IDs and endpoints
without credentials. Reuse an existing generated setup with
`.\backend\scripts\start-isolated-test-services.ps1 -UseExistingConfiguration`;
create a separate fresh project with `-StartFreshProject`. Keep the active
services available while running tests.

The test runner requires that local configuration, verifies the exact
containers, network, volumes, loopback bindings, database identity, and
complete migration history before running. It never falls back to `backend/.env`
or localhost defaults, and it does not run schema push. `db:migrate:test` uses
the forward-only migration chain with an isolated-only Drizzle config.

The A.10.1 two-replica delivery and dependency-partition regression is opt-in:

```powershell
$env:A101_MULTI_PROCESS_TEST = "1"
pnpm --filter backend exec vitest run src/realtime/socket.multi-instance.integration.test.ts
Remove-Item Env:\A101_MULTI_PROCESS_TEST
```

The A.9 Redis rate-limit integration test is enabled by the isolated test
environment. Do not point these commands at development or production services.

The k6 scenario is fixed at 10 VUs for 30 seconds. Seed valid test-mode customer/service IDs first:

```powershell
k6 run -e BASE_URL=http://localhost:3000/v1 -e CUSTOMER_ID=1 -e SERVICE_CATEGORY_ID=1 backend/tests/load/allocation.js
```

Replace IDs with existing fixtures. It posts bookings and checks response IDs; it does not test offer acceptance or expiry.

### Local Evaluation

The isolated run in [VALIDATION_REPORT.md](docs/VALIDATION_REPORT.md) completed 291 booking iterations and 292 HTTP requests in 30 seconds at a maximum of 10 VUs: 9.41 requests/s, 0% failed requests, p50 41.87 ms, and p95 60.88 ms. This small local first-allocation-path measurement is not a production benchmark or scalability claim.

## Limitations and Security

- Phone ownership verification and customer/worker onboarding are not implemented; required phone values are not proof of verification.
- Worker profiles have no separate approval state; an admin-provisioned profile is the current profile-existence signal, while suspension and operational availability are enforced.
- Session refresh is not implemented. Expired clients must reauthenticate.
- Rate limiting is process-local and is not a shared multi-replica control.
- Crash-at-boundary, Redis/PostgreSQL failover, and deployment-scale behavior remain unverified.
- Ranking does not use distance.
- Socket.IO presence and stale-disconnect handling are implemented and isolated live-tested, but production-scale reconnect behavior remains unverified.
- Compose contains development-only database/admin defaults and publishes service ports. Do not deploy it publicly without replacing credentials, restricting network access, and verifying container health.
- The validation report recorded a restarting Compose backend despite point-in-time health probes; isolated API and load results are not deployment certification.

Priorities for future work are production authentication, distributed rate limiting, deterministic crash/failover testing, deployment-safe secrets/networking, and repeatable CI/load fixtures. See [FINAL_RELEASE_READINESS.md](docs/FINAL_RELEASE_READINESS.md).
