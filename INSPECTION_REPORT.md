# PROPINET GLOBAL production-readiness audit

**Historical report:** findings and test results are a snapshot of the audit,
not evidence that the current worktree or production deployment is verified.

**Audit date:** November 10, 2026
**Outcome:** Not ready for production launch. No production deployment or
publication was performed.

## What was checked

Source and configuration reviewed included [index.html](./index.html),
[app.js](./app.js), [styles.css](./styles.css), [server.js](./server.js),
[src/auth.js](./src/auth.js), [src/db.js](./src/db.js),
[src/business.js](./src/business.js), [src/monetization.js](./src/monetization.js),
[src/payments.js](./src/payments.js), [src/notifications.js](./src/notifications.js),
[src/runtime-environment.js](./src/runtime-environment.js),
[src/origins.js](./src/origins.js), migrations, tests, and deployment files.

The local test database was separate from repository data and was removed after
the HTTP checks. No live database, production credential, real payment, or
deployment service was used.

## Verification results

| Area | Result |
|---|---|
| Automated suite | 140 tests: 137 passed, 0 failed, 3 skipped, including the final run after the marketplace search fix |
| Skipped tests | PostgreSQL integration tests; no disposable local PostgreSQL test service was configured |
| Isolated HTTP/API workflow | Sale, rent, lease, country-derived currency, five provider types, admin verification, client enquiry, and cleaning acknowledgement passed against a disposable SQLite database |
| Service-provider categories | Builder, engineer, mechanic, technician creation each returned 201 |
| Database | API writes survived an app restart; `integrity_check` returned `ok`; `foreign_key_check` returned 0 violations |
| Authentication/authorization | Registration, duplicate registration, login, invalid password, `/auth/me`, unauthenticated denial, non-admin denial, and admin access checked |
| Payments | Provider readiness gates and webhook signatures tested; disabled checkout returned 503; no provider call or real charge was made |
| Netlify | Build with a configured API origin passed; missing `PUBLIC_API_BASE_URL` correctly failed |
| Docker | Image build and production-mode `/api/health` smoke test passed with dummy credentials and ephemeral storage; local database backups and environment file were excluded from the built image |
| Browser UI | Chromium checks passed at Pixel 7 phone emulation (412×915), Android-like touch tablet (800×1280), tablet (768×1024), and desktop (1440×900); no horizontal overflow or JavaScript page errors; mobile menu opened |
| Marketplace search | Browser checks passed for buy/rent/lease, NG/US/GB country filtering, builders/engineers, cleaning, mechanics, and technicians |
| Production domain/TLS | Not ready: both custom frontend domains returned certificate-name mismatch errors; diagnostic requests with verification disabled returned 404. `api.propinetglobal.com` did not resolve |
| Git | No commit, push, or deployment was made; see current `git status` for local worktree changes |

The Netlify build used `https://api.example.test` as a non-production test
origin. The live-domain checks did not use credentials or send application
data.

## Feature evidence

- Property listings can be submitted pending moderation, reviewed by an
  administrator, and retrieved from SQLite. Separate HTTP workflows covered
  sale, rent, and lease records. Country-derived prices returned NGN for
  Nigeria, USD for the US, and GBP for the UK. Browser country filters returned
  the matching listings; currency conversion remains an estimate and depends
  on the external exchange-rate service.
- Enquiries are stored and visible to the owner; a different user could not
  update the owner's enquiry.
- Investor group membership restrictions, joining, and posting worked.
- An opportunity could be submitted, reviewed, and used for a non-binding
  order request. No funds were taken.
- A cleaning listing, request, provider acknowledgement, and customer
  completion workflow worked.
- Builder, engineer, mechanic, technician, and cleaner listings were created
  and verified. An engineer received a client enquiry and a cleaner
  acknowledged a client request. Marketplace searches displayed these
  categories after the frontend correction below.
- Existing unit tests cover currency conversion, WhatsApp normalization,
  payments/webhooks, migrations, auth token invalidation, CORS, rate limits,
  trust-proxy behavior, and local PostgreSQL isolation.

These checks do not prove all UI flows or every API route works in a deployed
environment.

## Security review and correction

The dedicated read-only security review found no high-confidence, actionable
exploitable vulnerabilities in the reviewed authentication, authorization,
API, and payment code. Code checks include bcrypt password hashing,
database-backed administrator authorization, bound SQL parameters,
exact-origin production CORS requirements, and signed payment webhook
verification.

The audit separately found that the previous Docker ignore patterns did not
exclude SQLite backup files with suffixes such as `.db.backup-*`, while the
Dockerfile copies the build context into the image. This could have packaged
local database backups. `.dockerignore` now excludes the entire `data/`
directory and SQLite database suffixes; the rebuilt image was checked to
contain neither the database backup nor the test environment file. No database
contents or secret values were read or exposed.

The browser/API workflow also found that engineer (`engineer`) and technician
(`technician`) listings accepted by the API were omitted from their UI search
categories. The development and marketplace filters now include those
supported types and display human-readable labels; Chromium search tests
passed after the correction.

An actual pre-change HTTP response exposed `X-Powered-By: Express` and omitted
baseline browser security headers. This was corrected: the API now removes the
Express identification header and adds `X-Content-Type-Options`,
`X-Frame-Options`, `Referrer-Policy`, and `Permissions-Policy`. HSTS is sent
only when the API request is recognized as HTTPS; equivalent static-site
headers, including HSTS, are configured for Netlify. Regression tests and an
HTTP response check passed.

A Content Security Policy is not configured. A restrictive policy needs a
reviewed allowlist for the site's fonts, images, exchange-rate service, and
configured API origin. The local browser checks do not substitute for testing
the production origins, scripts, and external services under a CSP.

The review cannot verify production secret strength/rotation, trusted proxy
configuration, live CORS origins, database-host access controls and backups,
notification delivery, or payment-provider behavior. Live frontend HTTPS is
currently invalid and the configured API hostname has no DNS answer.

## Problems corrected

- Added baseline security response headers and removed the Express banner on
  the API.
- Added regression tests for HTTP security headers and HSTS handling.
- Corrected the deployment and quick-start guides: they now state that Netlify
  serves only the frontend, `CORS_ORIGIN` is comma-separated, PostgreSQL is
  development/test-only, payments remain disabled until verification, and
  physical device testing is still required.
- Excluded local database directories and SQLite backup files from Docker
  build context after finding that suffixed backup names were not covered by
  the prior ignore patterns.
- Included API-supported engineer and technician listing types in the
  corresponding frontend search categories.

No marketplace, investment, cleaning, payment, or database flow was replaced.

## Outstanding production blockers

1. Repair and verify frontend DNS/TLS: `propinetglobal.com` and
   `www.propinetglobal.com` currently fail certificate hostname validation and
   return 404 when checked without certificate validation. Provision DNS for
   the API; `api.propinetglobal.com` currently does not resolve.
2. Deploy/verify the frontend and API, set Netlify `PUBLIC_API_BASE_URL` to
   the actual API origin, and set API
   `CORS_ORIGIN` to the exact frontend origins (comma-separated).
3. Provision a persistent production disk for SQLite, keep a single API
   instance, and test backup and restore. PostgreSQL application startup is
   currently disabled; production scale-out requires integrated database
   callers and a tested schema/data migration.
4. Configure and verify production JWT/admin secrets and the required Resend
   email plus Twilio SMS configuration. Production startup rejects missing or
   placeholder notification settings. The dummy values used for the container
   smoke test were not used to send messages.
5. Keep payments disabled. Before enabling, complete legal/compliance review,
   configure one provider and its webhook secret, test checkout and signed
   event reconciliation in provider test mode, and verify supported currency
   and receipt behavior. No live payment was attempted.
6. Test on physical Android and iOS devices and current browsers, and complete
   accessibility, WhatsApp-link, and production-origin/CORS checks. The
   current viewport checks are Chromium emulations, not physical-device tests.
7. Review and test a production CSP and HTTPS/proxy security settings after
   the real frontend/API origins are known.
8. Re-run the suite with `REQUIRE_POSTGRES_TESTS=true` and an isolated
   disposable `propinet_test_*` PostgreSQL database if PostgreSQL parity is
   required.

## Exact next steps before launch

1. Provision the API host and persistent storage; configure DNS and TLS.
2. Set production API secrets, the unique administrator, email/SMS settings,
   `DATABASE_PATH`, trusted proxy settings (only if applicable), and exact
   CORS origins on the API host.
3. Set `PUBLIC_API_BASE_URL` in Netlify and build/deploy the static frontend.
4. Verify health, registration/login, admin moderation, listings, enquiries,
   investor tools, cleaning workflows, persistence, notifications, and
   backup/restore on the deployed services.
5. Perform physical-device, CSP, and accessibility verification.
6. Test payments only in provider test mode after compliance approval; keep
   real payments off until all verification is signed off.

Changes remain local and uncommitted. Do not treat this report or the local
Docker/API checks as a deployment approval.
