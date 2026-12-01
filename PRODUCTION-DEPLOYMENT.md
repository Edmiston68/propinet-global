# PROPINET GLOBAL production deployment

**Status: CONTROLLED SQLITE STAGING CANDIDATE; NOT PUBLICLY RELEASED.** This
document describes a proposed deployment; no provider accounts, DNS, production data, secrets,
payment accounts, or deployed services were changed or verified. Do not deploy
or enable live payments until the blockers and checklist below are resolved
and the owner approves.

This is a supplementary readiness and architecture summary; the primary
procedure is [PRODUCTION-DEPLOYMENT-GUIDE.md](./PRODUCTION-DEPLOYMENT-GUIDE.md).

## Readiness summary

| Area | Verified implementation | Still required before go-live |
|---|---|---|
| Frontend | `netlify.toml` builds and publishes the static frontend from `dist/`; the build requires a public API origin for Netlify. Static headers are configured. | Connect the Netlify site, set `PUBLIC_API_BASE_URL`, configure custom domains and verify HTTPS, deployed assets, and browser-to-API behavior. |
| API | Express API is in `server.js`; `GET /api/health` exists; CORS requires explicit production origins; security headers, JWT authentication, bcrypt password hashing, authorization middleware, and authentication rate limits exist. | Provision and harden a separate API service, verify proxy trust, API security and health checks through the provider edge, add production monitoring and alerts. |
| Database | SQLite is the actual runtime database. Schema initialization, migrations, online backup and overwrite-safe restore exist. The Docker image provides `/app/data` as its database volume. | Use exactly one API instance and complete provider-side durable storage, scheduled encrypted off-volume backups, restore rehearsal and rollback evidence. PostgreSQL is deferred. |
| Payments | Paystack/Stripe paths have configuration gates and signed-webhook handling in the code. | Keep payments disabled. Provider ownership, sandbox flows, webhook delivery, reconciliation, compliance, and monitoring are not verified. Do not add live keys or configure real payments as part of this preparation. |
| Operations | Repository CI and local tests are documented in the existing readiness report. | Verify a release candidate in isolated staging and demonstrate backups, restoration, rollback, access controls, and monitoring in the selected providers. |

### Hard production blockers

1. **PostgreSQL is not a supported production backend.** `src/db.js` imports
   `better-sqlite3` and opens SQLite. The PostgreSQL adapter in
   `src/postgres-local-db.js` requires an explicit local development runtime,
   loopback connection, and isolated `propinet_test_*` names. A separate async
   PostgreSQL adapter exists, but application startup rejects
   `DATABASE_BACKEND=postgres`; complete schema/migration history and an
   SQLite-to-PostgreSQL data migration tool are also missing. `DATABASE_URL`
   alone does not select PostgreSQL. Do not configure production to bypass
   these safeguards.
2. The SQLite runtime needs durable storage and **one API process per database
   file**. Startup resolves symbolic links and acquires exclusive locks both
   beside the canonical database path and in the private
   `os.tmpdir()/propinet-global-sqlite-locks-<uid>` directory, keyed by filesystem
   device and inode. This also prevents hardlink aliases from acquiring
   independent locks. A dangling database symlink is rejected. All API
   processes that could access the same file must run as the same service user
   and share the same runtime temp directory and filesystem namespace on a
   filesystem with stable device and inode identities; do not share the SQLite
   file across containers or hosts with isolated temp directories. Clean
   shutdown removes both locks. After an unclean termination, verify that no
   API process is using the database before manually removing
   `<realpath(DATABASE_PATH)>.instance-lock` and the matching
   `<device>-<inode>.instance-lock`
   file from the private runtime lock directory. Never automate stale-lock
   removal. An ephemeral filesystem also loses data.
3. There is no verified staging or production deployment, custom-domain/DNS
   state, TLS certificate state, backup/restore test, rollback rehearsal, or
   production monitoring evidence.
4. Production startup requires real administrator, email, and SMS
   configuration. These values have not been provisioned or provider-verified.
5. Authentication uses a JWT held in browser `sessionStorage`, not an
   HTTP-only cookie. This increases the impact of successful script injection;
   include the risk in the accepted threat model and maintain strict XSS
   prevention and patching practices.
6. `/api/health` returns process-level JSON and does not check database
   readiness, migrations, notifications, or payment-provider state. It is not
   sufficient as the only production monitor.

## Proposed architecture and hosting comparison

### Controlled launch and subsequent destination

- **Static frontend:** Netlify builds the repository's static site and
  publishes `dist/`.
- **API:** A paid, always-on Render Node.js Web Service or Docker Web Service
  runs the Express API separately. A likely API hostname is
  `api.propinetglobal.com`.
- **Controlled first-launch database:** One-instance SQLite on the API's
  encrypted durable disk.
- **Subsequent database:** Managed PostgreSQL in the API's region, reachable privately
  where supported. The production database adapter must use the selected
  provider's documented TLS mode and verify certificates as supported; do not
  assume Render's internal self-signed TLS permits CA/hostname validation.
- **Domains:** `propinetglobal.com` and `www.propinetglobal.com` point to the
  Netlify site; `api.propinetglobal.com` points to the API service. The owner
  must inspect the existing DNS zone and apply provider-generated records only
  after approval. Preserve email and other unrelated records.

The first controlled launch is SQLite-only. The subsequent PostgreSQL
architecture is **not deployable yet** because the production
adapter is not wired into the application and migration tooling is absent.
The owner must expressly accept SQLite's single-instance and
recovery constraints, and the selected API host's persistent storage,
performance, and backup behavior are verified first.

### Provider cost comparison

Official pricing pages were checked on **2026-11-10**. Prices are published
entry points, not a workload estimate or approval to purchase. Recheck the
provider's live pricing, usage rules, region, and configuration before
committing. Prices exclude taxes, overages, and third-party charges.

| Option | Current published pricing | Free-tier / production considerations |
|---|---|---|
| Netlify static frontend | Free: **US$0/month**, 300 credits; Personal: **US$9/month**, 1,000 credits; Pro: **US$20/month**, 3,000 credits. | Free includes custom domains with SSL but has a monthly credit budget; builds, bandwidth, and requests consume credits. Pick a plan for expected traffic, team controls, and deployment governance. |
| Render API | Starter Web Service: **US$7/month**, 512 MB RAM / 0.5 CPU. | Use a paid always-on service for the API; the free web service is not an always-on production substitute. The Starter size is not a capacity recommendation. |
| Render PostgreSQL | Basic-256mb: **US$6/month** for compute; storage is billed separately. | Free PostgreSQL is temporary and limited; do not use it for production persistence. Paid Render Postgres supports point-in-time recovery and logical exports, but confirm retention, recovery limits, storage price, and plan before relying on them. |
| Supabase PostgreSQL alternative | Free: **US$0**, 500 MB database, up to 2 active projects; Pro starts at **US$25/month** and includes one Micro compute instance via its compute credit. | Free projects may pause after a week of inactivity. Pro projects do not pause, but additional project compute, storage/usage, and recovery features may add costs. It is not wired to this application. |
| Neon PostgreSQL alternative | Free: **US$0**, 100 CU-hours/project and 1 GB/project; Launch is usage-based, including **US$0.106/CU-hour** and **US$0.35/GB-month** storage. | Free/Launch can scale to zero after inactivity; this may add resume latency. Paid spend varies with compute, storage, backups, and traffic. It is not wired to this application. |

The Render paid API plus Basic-256mb database is a **US$13/month compute
floor, before PostgreSQL storage, a SQLite persistent disk if that interim
option is chosen, a selected Netlify plan, usage, taxes, and messaging. It is
not a safe capacity recommendation. Netlify Free plus that Render pair would
begin at roughly US$13/month before those exclusions; Netlify Pro would begin
at roughly US$33/month. A Supabase Pro database with Render Starter API begins
at roughly US$32/month before usage. Neon costs are usage-dependent, so a
fixed total is not defensible without workload assumptions. Domain renewal,
Resend, Twilio, payment-provider fees, support, and operational staffing are
additional or unknown.

Official pricing and product references, checked 2026-11-10:
[Netlify pricing](https://www.netlify.com/pricing/),
[Render pricing](https://render.com/pricing),
[Render PostgreSQL](https://render.com/docs/postgresql),
[Render web services](https://render.com/docs/web-services),
[Supabase pricing](https://supabase.com/pricing), and
[Neon pricing](https://neon.com/pricing).

## Frontend: Netlify and domain setup

`netlify.toml` sets `npm run build`, publishes `dist/`, and defines static
security headers. The build script creates `api-config.js` with
`PUBLIC_API_BASE_URL`; for Netlify that must be a public HTTPS origin such as
`https://api.propinetglobal.com`, with no `/api` path, credentials, query, or
fragment. This is intentionally public and is not a secret. The Netlify
frontend does not host the Express routes or database.

1. Create/connect the Netlify site to the approved repository and protected
   production branch. Retain the checked-in build and publish settings.
2. Set `PUBLIC_API_BASE_URL` for the production build only. Do not put database,
   administrator, JWT, email/SMS, or payment credentials in Netlify frontend
   variables or static assets. Keep production credentials out of deploy
   previews.
3. Add `propinetglobal.com` and `www.propinetglobal.com` in Netlify's domain
   settings. Apply only the exact DNS records Netlify provides, after owner
   approval. Preserve existing MX, SPF, DKIM, DMARC, and unrelated DNS records.
4. Verify Netlify's domain ownership, certificate coverage/issuance/renewal,
   HTTPS redirect behavior, and response headers for both hostnames.
5. Test the built site in a browser and confirm API requests go to the
   configured HTTPS API origin, with no secrets exposed in build output,
   browser storage beyond the application's existing auth token, or logs.

## Backend: Render API service

Deploy `server.js` as a separate Render Web Service. The repository has a
Dockerfile using Node `24.22.2`; it installs production dependencies, runs as
the non-root `node` user, declares `/app/data` as a volume, and includes a
process health check. Render may use that Dockerfile or a native Node
environment; either way use a supported Node version and set the service start
command to `npm start` if not using the Dockerfile. The platform supplies
`PORT`.

1. Provision an isolated staging service first, then a production service with
   restricted operator access and a protected deploy branch.
2. Set the required production variables from
   [PRODUCTION-ENVIRONMENT-VARIABLES.md](./PRODUCTION-ENVIRONMENT-VARIABLES.md)
   in Render's secret/environment settings. Keep staging and production
   credentials and data separate.
3. Add `api.propinetglobal.com` as the API custom domain and apply only
   Render-generated DNS records after approval. Verify TLS issuance, renewal,
   and HTTP-to-HTTPS behavior.
4. Set API `CORS_ORIGIN` to the exact HTTPS frontend origins, for example
   `https://propinetglobal.com,https://www.propinetglobal.com`. CORS does not
   authenticate API requests or replace authorization.
5. Set `TRUST_PROXY` only after verifying the actual Render proxy topology and
   supported value; test client-IP rate limits, HTTPS detection, and security
   headers from the deployed edge.
6. Set the provider health check to `GET /api/ready`; use `/api/health` only
  for process liveness. Add independent
   monitoring for database reachability, API error rates, disk/connection
   capacity, backup completion, and notification/payment failures.
7. Test startup failures, login/authorization, CORS allow/deny and preflight,
   rate limits, persistence after restart, and HTTPS from an authorized
   staging deployment before release.

## HTTPS, security, and operations

- Use HTTPS for the frontend, API, and all browser-to-API requests. Verify
  certificates and redirects with provider dashboards and live requests after
  deployment; repository configuration alone does not prove TLS is active.
- API security headers are added in `src/security-headers.js`; HSTS is sent
  only when Express considers the request secure. Configure and test proxy
  trust correctly. Netlify static headers are separate and do not protect API
  responses.
- Use exact CORS origins, production-only secrets, provider MFA and least
  privilege, encrypted backups, log redaction, dependency update/audit
  procedures, and alert ownership. Define on-call, incident response, and
  credential rotation procedures.
- The code uses bcrypt password hashing, signed expiring JWTs, current
  database role/admin checks, authorization middleware, and auth throttling.
  Test every protected admin route with a non-admin account and test token
  invalidation. The frontend stores its bearer token in `sessionStorage`, which
  remains accessible to same-origin JavaScript; treat XSS prevention as a
  material security requirement.
- Production startup currently validates administrator details and both email
  and SMS configuration. Confirm sender/domain verification, SMS jurisdiction
  and recipient controls, opt-out/support handling, and charges before sending
  production notifications.
- Keep `PAYMENTS_ENABLED=false`. Do not provision live credentials, enable real
  payments, or treat local tests as provider verification. Use isolated
  sandbox credentials and test signatures, amount/currency matching,
  duplicate delivery, reconciliation, refund/chargeback handling, and alerts
  only after separate owner and compliance approval.
- Do not use the single JSON `/api/health` response as proof that the database,
  migration, backups, notifications, or checkout are ready.

## Required deployment order

1. Resolve the decision gate in
   [PRODUCTION-DATABASE-MIGRATION.md](./PRODUCTION-DATABASE-MIGRATION.md):
   production PostgreSQL implementation and verified migration, or a formally
   approved single-instance SQLite interim deployment.
2. Record ownership, regions/data-residency decision, expected workload,
   budget, availability target, RPO/RTO, incident contacts, and rollback owner.
3. Establish isolated staging services and secret scopes; do not copy live
   user data or live payment credentials into staging.
4. Configure API and database, durable persistence, access controls, TLS,
   health and monitoring; rehearse restart, backup, restore, and rollback.
5. Configure the Netlify API origin, frontend/API domains, DNS and HTTPS only
   after owner approval. Do not change DNS as part of this documentation.
6. Run the exact release candidate tests and security/dependency review in CI
   or an isolated clean checkout. The build script deletes/recreates `dist`;
   preserve the existing `dist` and do not build in a worktree where it must
   remain untouched.
7. Complete every applicable item in
   [PRODUCTION-DEPLOYMENT-CHECKLIST.md](./PRODUCTION-DEPLOYMENT-CHECKLIST.md).
   Obtain explicit go-live approval before deploying anything.

## Evidence and verdict

The existing readiness report records successful local tests, including
PostgreSQL integration tests against an isolated test service. Those results
do not establish production PostgreSQL support, a live deployment, or
provider/domain configuration. Re-run release tests in the final controlled
environment and retain redacted evidence for deployed HTTPS requests,
database choice and version, data reconciliation, restore/rollback rehearsal,
monitoring, secret scopes, and approvals.

**Verdict: NOT PRODUCTION READY.** The SQLite runtime dependency and production
PostgreSQL adapter/migration gaps are outstanding blockers. Deployment should
wait until those, persistence/recovery, production configuration, security
validation, and operational evidence are complete.
