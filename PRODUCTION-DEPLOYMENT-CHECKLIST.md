# PROPINET GLOBAL production deployment checklist

**Do not launch until every required gate is completed and evidenced.** This
checklist is a preparation artifact; no production provider, domain, database,
or payment configuration was accessed or changed.
Use it alongside the primary
[production deployment guide](./PRODUCTION-DEPLOYMENT-GUIDE.md).

## Non-negotiable blockers

- [ ] Approve the controlled launch: Netlify frontend, one Express API
  instance, durable SQLite, payments disabled and PostgreSQL deferred.
- [ ] Keep `AUTHENTICATION_ENABLED=false`, `MARKETPLACE_ENABLED=false` and
  `ENQUIRIES_ENABLED=false` during initial production verification. Enable
  each feature independently only after its deployed smoke tests pass.
- [ ] Decide on PostgreSQL only after the production adapter, versioned schema
  migrations, SQLite data-migration utility, and production-target tests exist
  and pass. `DATABASE_URL` alone does not make the current application
  PostgreSQL-ready; startup currently rejects `DATABASE_BACKEND=postgres`.
- [ ] For the approved SQLite launch, use durable
  persistent storage, exactly one API instance, WAL-consistent backups, and a
  demonstrated isolated restore. Record the single-instance and scaling risk.
- [ ] Record explicit owner go-live approval. Documentation completion is not
  deployment approval.

## 1. Architecture and ownership

- [ ] Owner approves provider, region, budget, data residency, domain, and
  operational contacts.
- [ ] Recheck current official Netlify, Render, Supabase/Neon (if considered),
  and domain prices and approve a workload-based budget. The documented
  entry-tier prices are not a production capacity recommendation or a
  complete operating-cost estimate.
- [ ] Choose a paid API host with durable single-instance storage for the
  controlled SQLite launch. Record managed PostgreSQL as the subsequent
  architecture, not as a requirement for this release.
- [ ] Resolve the production database blocker: production currently uses
  SQLite; an async PostgreSQL adapter exists, but application startup rejects
  PostgreSQL and schema/data migration support is incomplete. Integrate and
  independently test the production backend and data migration, or obtain
  explicit approval for the single-instance SQLite interim design.
- [ ] Use [PRODUCTION-DATABASE-MIGRATION.md](./PRODUCTION-DATABASE-MIGRATION.md)
  for migration implementation and rehearsal requirements; the document is
  not an executable migration utility.
- [ ] Establish staging services that are isolated from production credentials,
  databases, payment settings, and user records.
- [ ] Define availability, backup, recovery-point, and recovery-time goals.

## 2. Backend and database

- [ ] Deploy the Express API on a paid, always-on service using supported Node
  `24.22.2` or later Node 24 patch, or the supported Node 22 line.
- [ ] Verify `GET /api/ready` and `GET /api/health` on the deployed API over
  HTTPS. Configure the host health check to `/api/ready` and retain
  `/api/health` only for process liveness.
- [ ] Add independent API and database monitoring: `/api/health` only returns
  a process-level response and does not prove DB readiness, migrations,
  backups, or notifications.
- [ ] Configure production-only secrets in the API host secret manager. Confirm
  `NODE_ENV=production`; validate required administrator, JWT, notification,
  and database configuration without exposing values.
- [ ] If PostgreSQL: verify private connectivity, TLS transport and the
  selected provider's supported server-identity verification/trust model,
  least-privilege DB role, connection caps/timeouts, migration behavior,
  backups, restore, and rollback.
- [ ] If approved SQLite interim: mount durable storage at `/app/data`, set
  `DATABASE_BACKEND=sqlite` and `DATABASE_PATH=/app/data/propinet.db`, use a
  single API instance, and verify SQLite-consistent backup and isolated restore.
- [ ] Confirm no `LOCAL_POSTGRES_*` test values or test databases are present
  in deployed environments.
- [ ] Configure monitoring/alerts for process health, API errors, DB
  availability, disk/connection capacity, failed migrations, and backup
  failures.

## 3. Netlify frontend and domains

- [ ] Keep Netlify responsible only for static frontend build/publish unless a
  separately reviewed backend architecture is approved.
- [ ] Set Netlify `PUBLIC_API_BASE_URL` to the public API HTTPS origin, without
  `/api`, path, query, fragment, or credentials.
- [ ] Confirm no backend secret is in Netlify build variables, generated
  frontend assets, source maps, browser responses, or build logs.
- [ ] Configure production `CORS_ORIGIN` to exact approved HTTPS origins only.
  Preview origins must be explicitly approved and must not receive production
  credentials.
- [ ] Owner configures DNS for `propinetglobal.com`, `www.propinetglobal.com`,
  and `api.propinetglobal.com`. Verify records and certificate state in the
  provider dashboards; this repository cannot verify or change DNS.
- [ ] Preserve existing mail and unrelated DNS records; apply only
  provider-generated records after explicit owner approval.
- [ ] Verify HTTPS certificate coverage, renewal, and HTTP-to-HTTPS behavior
  for every public hostname. Inspect both Netlify static headers and API
  response headers.
- [ ] Protect the production branch with required review and CI checks.
  Restrict deploy permissions and ensure preview builds cannot access
  production secrets/data.

## 4. Authentication, API, and browser behavior

- [ ] Run the complete automated test suite against the release candidate and
  a production-compatible isolated database.
- [ ] Test registration, login, logout/token revocation, unauthorized
  access, all administrator endpoints, and admin bootstrap using synthetic
  accounts.
- [ ] Test supported listing, country/currency, buying/selling/renting/leasing,
  WhatsApp contact, builder/cleaner/mechanic, and investor workflows.
- [ ] Test allowed and disallowed CORS origins, preflight, rate limits, proxy
  client IP behavior, forwarded HTTPS behavior, and security headers through
  the real provider edge.
- [ ] Test current Android, iOS, tablet, and desktop browsers plus network
  interruptions and API errors.
- [ ] Confirm the existing frontend bearer token is stored in
  `sessionStorage`; do not claim HTTP-only cookie protections. Include the
  storage/XSS implications in the accepted threat model.
- [ ] Confirm API responses, logs, monitoring, and errors do not reveal
  credentials, tokens, private personal data, or sensitive provider responses.

## 5. Notifications and payments

- [ ] Confirm production email/SMS provider accounts, sender verification,
  recipient controls, opt-out and support processes. Test only with authorized
  synthetic recipients in staging.
- [ ] Keep `PAYMENTS_ENABLED=false` in all unverified environments.
- [ ] In provider sandbox only, verify checkout initialization, server-derived
  amount/currency, ownership checks, signed webhook verification, mismatched
  amount rejection, duplicate delivery idempotency, transaction status,
  receipts/entitlements, refund/reconciliation, and monitoring.
- [ ] Verify NGN and supported international currency behavior without
  altering production provider credentials or initiating a live payment.
- [ ] Obtain documented payment-compliance and operational approvals before
  setting `PAYMENTS_COMPLIANCE_APPROVED` or
  `PAYMENTS_VERIFICATION_TESTED` to `true`.
- [ ] Obtain separate owner approval before any production payment enablement.

## 6. Release and rollback

- [ ] Preserve the current production database and backups. No destructive
  migrations or user-data deletions.
- [ ] Build/test the exact reviewed commit in CI. The repository's build script
  removes and recreates `dist` and rejects alternate output directories; do not
  run it in a worktree where the existing `dist` must be preserved. Use CI or
  a clean, isolated checkout instead.
- [ ] Record deployment version, migration version, approvals, test results,
  and rollback owner.
- [ ] Verify rollback of both application and database schema/data in staging.
- [ ] Deploy only after explicit owner approval. Verify health, browser
  workflows, persistence, headers, notification delivery, and monitoring after
  release.
- [ ] Keep a named operator on call and a documented incident/rollback
  procedure for the initial production period.

## Evidence required for a production-ready verdict

Retain redacted, reproducible evidence for actual deployed HTTPS requests,
provider TLS/domain state, database choice and recovery test, CI/test results,
dependency audit date, access controls, secret scopes, sandbox payment tests,
monitoring, and rollback rehearsal. Local tests and a successful build are not
evidence that these deployment controls work in the live environment.
