# PROPINET GLOBAL Production-Readiness Report

## Controlled-launch addendum — 2026-12-01

**Current repository verdict:** the implementation is ready for a controlled,
payments-disabled, single-instance SQLite staging candidate, but not for an
unverified public launch. Netlify, API hosting, DNS/TLS, provider credentials,
off-volume backups, monitoring, owner content/legal approvals and deployed
end-to-end verification still require authorization and external configuration.

### Launch mode now implemented

| Component | Implemented launch mode |
|---|---|
| Frontend | Netlify static build |
| API | Separate Express API |
| Database | SQLite, one API process, durable volume required |
| Payments | Disabled; disabled webhooks are rejected before processing |
| Authentication | Production default off until `AUTHENTICATION_ENABLED=true` |
| Marketplace | Production default off until `MARKETPLACE_ENABLED=true` |
| Enquiries | Production default off until `ENQUIRIES_ENABLED=true` |
| Investor groups | Discussion/voting only; explicitly non-binding |
| PostgreSQL | Guarded and deferred |

### Verification performed for this addendum

- Complete SQLite-enabled local suite: **285 passed, 0 failed, 4 skipped**.
  The four skips are isolated opt-in PostgreSQL integration cases; previously
  completed PostgreSQL verification is not repeated and does not establish
  production application support.
- Production frontend build passed in an isolated copy.
- Docker image build passed and the image contains the launch-feature,
  security-header, backup and restore modules.
- Local container smoke test with synthetic credentials confirmed `/api/ready`
  returns 200, `/api/launch-config` reports all controlled gates disabled,
  marketplace returns 503 while disabled, and payment webhooks return 503
  without changing billing state.
- Backup and restore tests passed for live WAL snapshots, integrity and FK
  verification, mode `0600`, checksum output, corruption rejection and
  overwrite refusal.
- Current `npm audit` result: **0 vulnerabilities**.
- `git diff --check` and the SQLite/credential index scan passed.

### Remaining external release gates

1. Review and authorize the complete pending release changes.
2. Provision isolated staging and production API services and durable encrypted
   SQLite storage; prove one-instance operation and restart persistence.
3. Configure DNS, TLS, exact CORS origins, trusted proxy topology and
   environment secrets without exposing their values.
4. Configure automated encrypted off-volume/off-platform backups, retention,
   failure alerts and a deployed restore/rollback rehearsal.
5. Verify Netlify/API domains, CSP behavior, controlled recipient notifications,
   physical-device accessibility and all feature flows in staging.
6. Enable authentication, marketplace and enquiries independently only after
   the corresponding deployed smoke evidence is recorded.
7. Keep payments disabled. PostgreSQL remains a separately authorized migration.
8. Obtain owner release and rollback approval.

No commit, push, deployment, production connection or live payment was performed.

---

**Historical report follows:** findings and test results below are a prior
snapshot, not current deployment evidence.

**Review date:** 2026-11-10
**Repository:** `/workspaces/propinet-global`
**Verdict:** **NOT PRODUCTION READY based on currently verified evidence.**

## Summary

- All three previously skipped PostgreSQL integration tests were run against a newly created PostgreSQL 17 container and passed.
- The final full test suite, with PostgreSQL integration required, passed **141 tests, 0 failures, 0 skips**.
- A new isolated HTTP payment-webhook regression test verified signature enforcement, invoice-amount matching, paid status, receipt gating, and duplicate-delivery idempotency.
- A fresh online `npm audit --json` reported **0 vulnerabilities** across 139 dependencies.
- No production database, Netlify account, external payment provider, or real payment was accessed.
- The existing ignored `dist` directory was preserved. No Netlify build/deploy, commit, or push was performed.
- No confirmed HIGH or CRITICAL vulnerability was found in the repository-verifiable areas reviewed in this task. No production-readiness conclusion can be based on local tests alone.

## PostgreSQL integration environment and results

The skipped tests require `TEST_POSTGRES_URL` and `TEST_POSTGRES_DATABASE`; their helper also refuses non-loopback hosts and database/schema names outside its `propinet_test_*` allowlist.

I verified the local Docker daemon and reused the locally cached `postgres:17-alpine` image. I created a disposable PostgreSQL container named `propinet-audit-postgres-20261110`, configured `POSTGRES_DB=propinet_test_audit`, with host port `127.0.0.1:55439` mapped to container port 5432 and trust authentication restricted to that loopback-only mapping. No host database or production data was used.

The tests were required with:

```sh
TEST_POSTGRES_URL=postgresql://postgres@127.0.0.1:55439/propinet_test_audit \
TEST_POSTGRES_DATABASE=propinet_test_audit \
REQUIRE_POSTGRES_TESTS=true \
npm test
```

| Test group | Result |
|---|---:|
| `test/auth-token-version.test.js` | 6 passed, 0 failed, 0 skipped. The PostgreSQL migration test exercised both existing and new schemas and repeated migrations. |
| `test/postgres-parity.test.js` | 3 passed, 0 failed, 0 skipped. Circular foreign keys/schema reopen and application API parity ran against the isolated PostgreSQL service. |
| PostgreSQL-enabled full `npm test` | **141 passed, 0 failed, 0 skipped.** |

The test-owned random schemas are dropped by test cleanup. The disposable container is stopped after the final run; no persistent test database is retained.

## Authentication and authorization evidence

- Registration uses a fixed role allowlist and ignores client-supplied administrator flags. The existing HTTP integration test submits `isAdmin: true` and `is_admin: 1` and verifies the returned account is non-admin.
- Password hashes use bcrypt cost 12. JWTs have seven-day expiry, are verified server-side, and current role/admin state is reloaded from the database.
- Logout increments `auth_token_version`; the existing HTTP test verifies unauthenticated logout is rejected, the current and parallel tokens are invalidated, and a fresh login works.
- All 16 inventoried administrator endpoints are called using an ordinary user's token in the isolated API test; each returns 403 with the administrator-only response.
- Production administrator bootstrap refuses to elevate an existing non-admin account and has dedicated bootstrap tests.
- Registration/login throttling is covered by the full suite.

These are local implementation and integration results, not evidence from a deployed instance.

## Payment implementation and verification

**No real payment or payment-provider API request was made.** The new `test/payment-webhook.test.js` runs the application on loopback with an isolated temporary SQLite database, synthetic provider/webhook secrets, and a manually seeded synthetic pending invoice. It exercises only the inbound webhook route.

Observed HTTP outcomes and database assertions:

1. A receipt request for the pending invoice returned **409**.
2. A webhook with an invalid signature returned **400**; invoice remained `pending`; no subscription was created.
3. A correctly signed event with the wrong amount returned **400**; invoice remained `pending`; no subscription was created.
4. A correctly signed event with matching reference, amount, and currency returned **200**; invoice transitioned to `paid`, provider reference and receipt were recorded, and exactly one subscription and payment audit row were created.
5. Replaying the same signed event returned **200** and left entitlement/audit counts at one.
6. After payment confirmation, the account owner's receipt request returned **200** with the expected synthetic NGN amount.

Source review found server-derived pricing, owner-scoped invoice checkout, exact amount/currency matching, HMAC verification over the raw body, constant-time signature comparison, Stripe timestamp validation, and a transactional conditional paid-state transition. Stripe/Paystack test HMAC unit tests also passed. Provider credentials and test/live account modes have not been independently checked with a provider sandbox.

## Dependency audit and secret handling

- `npm audit --json` completed online on 2026-11-10 with exit code 0; it reported **0 vulnerabilities** (139 dependencies: 0 info/low/moderate/high/critical). This reflects the registry advisory data available to npm at audit time, not a guarantee against future advisories.
- A check of tracked environment/config filenames found only `.env.example`. The tracked application/frontend files and available Git history were scanned for common credential formats; no candidate matches were found. This pattern scan is heuristic and cannot prove that all possible secrets are absent.
- Local ignored environment files were not opened or copied. Verify any local/deployment-specific values privately before release. Store runtime secrets only in the backend host's secret manager, never in Netlify frontend build variables or static frontend assets.

## Netlify and backend deployment architecture

[netlify.toml](./netlify.toml) configures a static build (`npm run build`) and publishes `dist/`; it declares `nosniff`, frame, referrer, permissions, and HSTS headers. It does not configure an Express API runtime, Netlify Functions, redirects/rewrites, preview isolation, branch protections, environment-variable scopes, domain verification, or certificate state. No Netlify account or deployed site was accessed.

The application backend must be hosted separately from the Netlify static frontend. The frontend build requires the **public, non-secret** `PUBLIC_API_BASE_URL` as an HTTPS origin with no path, query, fragment, or credentials. The Express backend must allow the exact deployed frontend origins via `CORS_ORIGIN`.

The existing `src/postgres-local-db.js` adapter is guarded for explicit local development/testing and loopback-only connections. A separate async PostgreSQL adapter exists, but application startup rejects `DATABASE_BACKEND=postgres` and feature routes still use synchronous SQLite. Local development or explicitly selected SQLite startup also creates a shared async SQLite connection for authentication and rate limiting. Current production database startup still uses SQLite. Therefore, a production SQLite deployment requires durable storage and a single API instance unless the storage/architecture is changed and separately verified. The Dockerfile provides a `/app/data` volume and runs as the non-root `node` user; actual host persistence and backup/restore remain operational checks.

### Environment variables and dependencies

**Netlify build context**

- `PUBLIC_API_BASE_URL=https://<public-api-origin>` — required public origin for Netlify builds; not a secret.
- Netlify's configured Node version is `24.22.2`.
- Netlify builds and publishes the frontend only; it does not satisfy backend or database hosting requirements.

**Separate API host**

- Required for production startup: `JWT_SECRET` (unique, at least 32 characters and not a placeholder/default), `ADMIN_EMAIL`, `ADMIN_PASSWORD` (12–72 UTF-8 bytes and not a placeholder/default), and notification provider configuration.
- Production notification startup requires `RESEND_API_KEY`, `EMAIL_FROM`, `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER`.
- Set exact HTTPS `CORS_ORIGIN` frontend origins. Add `TRUST_PROXY` only to match the verified reverse-proxy topology.
- `PORT` defaults to 3000; `DATABASE_PATH` defaults to repository-local `data/propinet.db`. Set the latter to the host's durable volume path, e.g. `/app/data/propinet.db`.
- `PUBLIC_SITE_URL` must be a valid HTTPS origin to enable payments.
- Keep `PAYMENTS_ENABLED=false` until provider configuration, compliance approval, and sandbox verification are complete. To enable Paystack, configure `BILLING_PROVIDER=paystack`, `PAYSTACK_SECRET_KEY`, optional separate `PAYSTACK_WEBHOOK_SECRET` (otherwise the Paystack secret is used for signatures), and the explicit `PAYMENTS_COMPLIANCE_APPROVED=true` and `PAYMENTS_VERIFICATION_TESTED=true` gates. For Stripe, configure `BILLING_PROVIDER=stripe`, `STRIPE_SECRET_KEY`, and `STRIPE_WEBHOOK_SECRET`, plus the same explicit gates. Configure `INVESTMENT_FEES_COMPLIANCE_APPROVED=true` only after a separate compliance decision.
- `LOCAL_POSTGRES_ENABLED`, `LOCAL_POSTGRES_URL`, `LOCAL_POSTGRES_DATABASE`, and `LOCAL_POSTGRES_SCHEMA` are for the isolated local integration harness only; do not set these on a production host.

Exact provider credentials, admin credentials, and runtime secrets must be provisioned privately by the operator. They are intentionally not included in this report.

## Checks performed

| Command/check | Result |
|---|---|
| PostgreSQL-enabled `npm test` (command above) | 141 passed, 0 failed, 0 skipped; native ABI pretest passed on Node v24.22.2 / ABI 137. |
| `node test/auth-token-version.test.js` with isolated DB | 6 passed, 0 failed, 0 skipped. |
| `node test/postgres-parity.test.js` with isolated DB | 3 passed, 0 failed, 0 skipped. |
| `node test/payment-webhook.test.js` | 1 passed, 0 failed, 0 skipped; local HTTP only. |
| `node test/payments.test.js` | 3 passed; synthetic HMAC fixtures only. |
| `node test/monetization.test.js` | 2 passed; checkout disabled in the integration fixture; no provider call. |
| `npm audit --json` | Online; 0 vulnerabilities reported, exit 0. |
| `for file in $(git ls-files '*.js'); do node --check "$file" || exit $?; done` | Passed for all tracked JavaScript files. |
| `git diff --check` | Passed. |
| Existing `dist` check | Directory existed and was preserved; no build was run because `scripts/build-netlify.js` removes its output before writing. |
| Netlify/deployed HTTP checks | Not performed; no site/account access or deployment authorized. |

## Corrections and changes

- No application security defect was newly confirmed in this verification, so no production application logic was changed.
- Added [test/payment-webhook.test.js](./test/payment-webhook.test.js) to exercise actual local HTTP webhook rejection, amount matching, paid transition, receipt gating, and duplicate-delivery behavior without a provider request.
- Created this report. Existing user modifications were preserved. No dependencies were installed or changed, and there was no commit or push.

## Outstanding production blockers and required steps

1. Provision a separate supported Node/Docker service for `server.js`; Netlify is only the static frontend host.
2. Provision exact frontend/API DNS names, TLS certificates and HTTPS behavior. Verify both live frontend and `/api/health` over HTTPS in an authorized staging deployment.
3. Configure `PUBLIC_API_BASE_URL` for the Netlify frontend and exact `CORS_ORIGIN` for the API. Verify production versus deploy-preview origins and scopes in Netlify settings; do not put backend secrets in Netlify frontend variables.
4. Privately provision and validate production JWT/admin/notification secrets. Confirm they are not placeholders and rotate any credentials that may have been used in local environments.
5. Configure durable SQLite storage at `DATABASE_PATH`, run one API replica, and exercise backup/restore and rollback procedures in staging. For PostgreSQL, first wire and test the Stage 1 adapter, implement application-wide async database access and migrations, then complete isolated integration and restore rehearsals.
6. Verify reverse-proxy trust settings and confirm API HSTS/security headers at the deployed TLS termination layer.
7. If payments are needed, configure provider test-mode credentials and webhook endpoints in a sandbox, verify signature/retry behavior with provider test events, complete compliance approvals, then require an explicit release approval before changing `PAYMENTS_ENABLED`.
8. Configure monitoring/alerting and review access to API logs, backups, and administrator accounts. Run an online dependency audit again immediately before deployment.
9. Exercise registration, login/logout, admin denial, property/service flows, notifications to controlled test recipients, persistence, and provider sandbox flows against staging with synthetic data.
10. Review Netlify deploy permissions, branch protections, deploy previews, headers, redirects, variables, and rollback controls in the account. These controls are not observable from this repository's `netlify.toml`.

## Final verdict

**NOT PRODUCTION READY.** Repository-level PostgreSQL, SQLite HTTP, auth/admin, payment-webhook, syntax, and dependency checks passed. Production hosting, durable storage, domain/TLS, Netlify controls, provider sandbox verification, operational backups/monitoring, and production secret provisioning remain independently unverified.
