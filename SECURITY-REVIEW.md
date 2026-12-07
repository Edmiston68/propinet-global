# PROPINET GLOBAL Security Review

## Release-candidate re-verification (5 December 2026)

The specified `release/staging-2026-12-01` worktree at HEAD
`28c32c967a0d1ff62012c65188aef26db5c4bca0` was rechecked without modifying
the main worktree, committing, pushing, deploying, or accessing an external
provider account.

- The full Node 24 suite with isolated loopback PostgreSQL 17 reported 351
  passed, 0 failed and 7 skipped. The seven skips were `age`-dependent cases;
  all seven passed separately inside the freshly built release image with
  `REQUIRE_AGE_TESTS=true`. This executes all 358 distinct current tests with no
  failures across the two local verification runs.
- The Netlify frontend build passed with a synthetic API origin. `npm audit`
  reported 0 vulnerabilities.
- The Docker image built successfully with the legacy builder after the
  shared local BuildKit snapshot store failed twice before executing the
  Dockerfile. The image runs as `node`, includes `age`, `age-keygen`, SQLite and
  R2 recovery dependencies, and contains no database or environment file.
- A production-mode container smoke test returned ready status, reported all
  authentication, marketplace and enquiry features disabled, reported payment
  and investment-fee controls disabled, and returned `503` from an unsigned
  payment webhook.
- `git diff --check` and the index scan passed.
- The pending manual staging workflow test exposed an escaped-quote assertion
  defect, now corrected. The workflow verifier now actively checks the public
  payment catalog and an unsigned webhook; pre-trigger Blueprint validation
  requires one-instance SQLite and all customer-facing, payment and investment
  fee controls to remain false. Six focused staging-control tests pass.

This is local release-candidate evidence only. Exact-SHA GitHub CI for the
uncommitted worktree, protected-environment reviewer configuration, Render
hook/origin values, real off-volume access, deployed TLS, monitoring, recovery
access and RPO/RTO achievement remain external blockers. Customer traffic and
payments remain disabled.

## Release candidate verification (4 December 2026)

The local candidate passed 352 tests on each of Node 22 and 24, with no
failures or skips, using isolated PostgreSQL and `age` tools. An image build,
offline synthetic encrypted restore, and Docker-volume persistence check also
passed. The R2 test used mock storage; real off-site access, separately held
keys, independent recovery, alert delivery and monitoring remain unverified.

The pre-commit index scan flagged the CI PostgreSQL connection string in
`.github/workflows/ci.yml`. Review confirmed that its `ci-only` password and
loopback test database were already present in the passing baseline and are
used only by the disposable CI database. No other recognized artifacts or
credentials were flagged. The scanner is not a guarantee that all sensitive
data has been found.

## Release-staging security gap assessment (3 December 2026)

**Later local evidence:** The
[staging preparation record](./STAGING-RENDER-PREPARATION.md#local-encrypted-recovery-evidence)
reports that the five `age`-dependent tests listed below subsequently passed
with synthetic data and mock R2. The assessment below describes the earlier
test run, not the later result. Independent recovery, real off-volume storage,
key custody, alerts and RPO/RTO remain unverified; this evidence does not
remove the staging recovery blocker.

This addendum covers the then-uncommitted `release/staging-2026-12-01`
worktree as of 3 December, not the historical review below or a deployed revision.
That assessment permitted no production access, deployment or external service changes.
Classifications below state the conditions under which a release is blocked;
they do not authorize any release action. No critical blocker was confirmed
in the bounded source review; this is not a penetration test.

| Finding | Classification | Evidence, risk and required disposition |
| --- | --- | --- |
| Legacy bcrypt prefix collisions | Production blocker | Legacy bcrypt verification deliberately preserves the first 72 UTF-8 bytes, including a partial multibyte character. Anyone knowing the effective prefix can authenticate and change the password; the original suffix cannot be recovered or verified. The current tests demonstrate this, including an administrator account. Before exposing affected real accounts, establish an owner-approved risk and verified-email reset plan without silently migrating credentials; prioritize administrators and suspected compromise. Synthetic-only SQLite staging does not require customer data. |
| Default administrator exception | Production blocker | Startup automatically rotates the known development-default password, or demotes and locks that default administrator when a different administrator is configured. The updated safeguard recognizes bcrypt and scrypt hashes and increments the token version; unchanged legitimate administrator hashes are preserved. This intentional exception conflicts with a literal no-automatic-password-change policy and needs explicit owner/security approval or a separately reviewed policy-compatible design before production use. Avoid carrying default credentials into staging. |
| Optional, bypassable Git hook | Staging blocker | The installer is opt-in and refuses to overwrite an existing hook; `--no-verify` or a different hook configuration can bypass it. The checked-in CI workflow runs tests but does not invoke the index scanner on the release index. Before any release commit or promotion, require an independently enforced artifact check or an explicitly controlled, recorded index scan and review; CI after a push cannot prevent data entering that push or Git history. Do not rely on `.gitignore` alone. |
| Renamed or disguised backup artifacts | Acceptable documented limitation | The scanner checks index blobs for SQLite, WAL and rollback-journal signatures, known names and associated sidecars, including custom directories and recognized partials. It cannot reliably identify encrypted/compressed or headerless/truncated copies with arbitrary names, standalone renamed SHM files, unindexed working files or historical blobs. Keep backups outside repositories, inventory custom paths and review changes independently; a clean scan is not proof of absence. Existing tests do not establish an unchanged, previously committed backup fixture. |
| Encrypted recovery evidence | Staging blocker | Five current local tests requiring `age` and `age-keygen` were skipped; the remaining synthetic backup tests do not verify real encryption, transfer and recovery on this worktree. Before relying on persistent staging recovery, run the five on isolated synthetic data with those tools and record an end-to-end encrypted backup, checksum, download, restore and recovery rehearsal. Actual off-volume storage, key custody, access after shutdown and alerts remain operationally unverified. Earlier image-rehearsal records are historical evidence, not proof for these uncommitted changes. |
| PostgreSQL integration evidence | Acceptable documented limitation | Four current local tests were skipped without an isolated loopback PostgreSQL database. PostgreSQL is excluded from this SQLite staging phase and production application startup currently rejects it. A future PostgreSQL-enabled release is blocked until the tests run against an isolated disposable database and the applicable schema and application integration are verified; the CI workflow specifies a PostgreSQL service, but no current CI result for these uncommitted changes was inspected. |
| Reset delivery and rate limits | Production blocker | Reset tokens use 32 random bytes, SHA-256 token hashes, a 30-minute expiry and a token-version-guarded update; reset, change and logout invalidate sessions. The request response is generic and request/confirmation limits are IP-based or account-and-IP-based, not a distributed account-wide limit. Delivery is injected and the local API test mocks the provider. Before enabling reset for real users, verify the trusted public origin, controlled provider delivery, monitoring and rate-limit/proxy topology under separate authorization; a generic response does not prove delivery. |
| Backup integrity and recovery | Staging blocker | SQLite online snapshots include WAL data, run integrity and foreign-key checks and have checksums; restore refuses an existing target and sidecars. Checksums only detect changes when the expected digest is independently protected and compared; they do not prove authenticity, off-volume availability, or recoverability. Before relying on persistent staging data, verify encrypted off-volume copies, key custody, recovery access, restore and alerts on synthetic data under separate authorization. |

### Current local test evidence

The immediately preceding local `npm test` run, with inherited service
credentials removed, reported **336 passed, 0 failed, 9 skipped** (345 total).
JavaScript syntax checks and `git diff --check` passed. The index scanner
reported no recognized artifacts in the staging Git index; it did not inspect
unindexed files or history. No test or external provider was contacted during
this documentation assessment.

The nine skipped tests are:

1. PostgreSQL token-version schema migration.
2. PostgreSQL schema initialization and circular foreign keys on reopen.
3. Local PostgreSQL API parity.
4. PostgreSQL password reset, concurrent single use and session revocation.
5. Real `age` export and decryption of a verified SQLite backup.
6. Scheduled encrypted backup, decryption and checksum-verified restore.
7. Encrypted transfer and readback with failure preservation.
8. Rehearsal rejection of an incompatible restored application schema.
9. R2-adapter backup job readback and failed-upload preservation with `age`.

The R2 adapter tests use synthetic/mock storage; even a passing local test is
not proof of access to or durability of a real remote destination. Running
the PostgreSQL tests requires an explicitly isolated loopback test database;
do not use production or customer data. This assessment did not install tools,
create databases, or access provider accounts.

**Historical report:** findings and test results are a snapshot of the review,
not evidence that the current worktree or production deployment is verified.

**Review date:** 2026-11-10
**Scope:** Current repository source and local synthetic-data test environment. No production service, Netlify account, external provider, customer record, or live payment was accessed.

## Executive summary

No confirmed **HIGH** or **CRITICAL** vulnerability was found in the repository-verifiable application behavior reviewed. A **MEDIUM** session-management defect was confirmed and corrected: before the correction, the logout control only removed the token from the current browser session, leaving the server-issued bearer token usable until expiration. Logout now invalidates the account's active token version on the server.

This review does **not** establish production readiness. PostgreSQL integration tests were skipped without a dedicated isolated loopback database; payment verification was tested only with local synthetic HMAC fixtures; current registry dependency advisories and live Netlify settings were not checked; and a full Netlify build was intentionally not run because its script removes the existing ignored `dist` directory.

## Findings

| ID | Severity | Status | Affected component | Evidence and impact |
|---|---|---|---|---|
| AUTH-01 | MEDIUM | **Corrected** | Browser logout and JWT revocation | Before correction, the logout action only cleared browser-side session storage; an already copied bearer token remained accepted until its seven-day expiry. This could preserve unauthorized access after a user believed they had logged out. The API now increments the authenticated user's `auth_token_version` in [server.js](./server.js#L149-L156), which is checked on every authenticated request in [src/auth.js](./src/auth.js#L114-L160). The UI requests server invalidation and explicitly warns if that request fails in [app.js](./app.js#L1763-L1778). Isolated HTTP regression tests verify rejection of unauthenticated logout, invalidation of the current and parallel tokens, and successful login afterward in [test/business.test.js](./test/business.test.js#L792-L812). |

No other confirmed HIGH or CRITICAL vulnerability was identified in the source areas reviewed. “No confirmed finding” is not equivalent to proof that no vulnerability exists.

## Review evidence by area

### Authentication and account security

- Registration validates required fields, email format, password type/minimum length, and a fixed allowed-role set. The registration handler accepts only the destructured name/email/password/role inputs and does not derive administrator privileges from request fields; the integration test submits both `isAdmin: true` and `is_admin: 1` and asserts the resulting account is not an administrator. See [src/auth.js](./src/auth.js#L53-L87) and [test/business.test.js](./test/business.test.js#L125-L138).
- Passwords are hashed and verified with bcrypt cost 12; API user serialization excludes password hashes. See [src/auth.js](./src/auth.js#L27-L39).
- JWTs expire after seven days. Authentication verifies the signature, reloads the account, compares the token version with the database, and sources current role/admin state from that database row rather than trusting privilege claims in the token. See [src/auth.js](./src/auth.js#L4-L6), [src/auth.js](./src/auth.js#L41-L51), and [src/auth.js](./src/auth.js#L114-L160).
- Production JWT and administrator bootstrap inputs are validated in [src/runtime-environment.js](./src/runtime-environment.js#L117-L171). Startup refuses an administrator email already owned by a non-admin; the production bootstrap rotates reused default administrator credentials. See [src/admin-bootstrap.js](./src/admin-bootstrap.js#L7-L61).
- Registration, login, and failed account/IP login attempts have database-backed rate limits. See [src/auth-rate-limit.js](./src/auth-rate-limit.js#L1-L77). Express proxy trust is configurable and bounded/validated in [src/runtime-environment.js](./src/runtime-environment.js#L29-L83); production must set it to match the actual trusted proxy topology or client-IP rate limiting may not reflect the original client.
- The browser stores bearer tokens in `sessionStorage`, not an HttpOnly cookie. This is compatible with the current bearer-token API but means any future same-origin script-injection defect could expose the token. The reviewed listing and dialog HTML templates use HTML escaping for dynamic values; avoid treating this as a substitute for continued XSS review.

### Administrator authorization

- All **16** administrator routes inventoried across [server.js](./server.js#L273-L428), [src/business.js](./src/business.js#L358-L627), and [src/monetization.js](./src/monetization.js#L477-L764) use both `requireAuth` and `requireAdmin`.
- A real local HTTP test starts the API with an isolated temporary SQLite database, registers ordinary synthetic users, then calls every inventoried admin route using an ordinary user's bearer token. Each returned **403** with `Admin access required.`; no admin action was reached. It also tests registration with client-supplied admin flags. See [test/business.test.js](./test/business.test.js#L756-L782).
- Administrator bootstrap behavior has dedicated tests for non-admin promotion refusal, preserving legitimate admins, and production handling of the reused default account. See [test/admin-bootstrap.test.js](./test/admin-bootstrap.test.js) and [test/admin-bootstrap-unit.test.js](./test/admin-bootstrap-unit.test.js).

### Payment security

- Checkout requires explicit user consent, enabled/configured provider state, and an authenticated owner. Invoice checkout queries by both transaction ID and authenticated `user_id`; featured-ad checkout queries by listing ID and authenticated `owner_id`. The amount and currency are derived from server-side plan/settings data rather than accepted from a client-supplied amount. See [src/monetization.js](./src/monetization.js#L300-L395).
- Payment activation is disabled unless provider credentials, webhook configuration, explicit verification/compliance flags, and a valid site URL are configured. See [src/payments.js](./src/payments.js#L26-L65).
- Webhook validation uses the raw request body, provider HMAC signatures, constant-time hexadecimal comparison, and a Stripe timestamp tolerance. See [server.js](./server.js#L42-L49) and [src/payments.js](./src/payments.js#L144-L194).
- The webhook handler matches reference, configured provider, amount, and currency before applying payment. The state transition is transactionally limited to pending/due records; already-paid transactions return without reapplying entitlements. See [src/monetization.js](./src/monetization.js#L131-L196) and [src/monetization.js](./src/monetization.js#L441-L474).
- Unit tests use synthetic signed Paystack/Stripe payloads and invalid signatures. Monetization HTTP tests run with payments disabled and assert checkout returns **503**, without creating a checkout URL or activating paid campaigns. **No live checkout, provider verification API request, real payment, or end-to-end webhook delivery was performed.** Duplicate-webhook entitlement idempotency is supported by the source-level transaction/state guard but was not exercised through a full HTTP webhook replay test.
- NGN is retained for domestic plans and Paystack checkout; Stripe test coverage includes an international USD payload. No currency or contact feature was removed.

### API, database, and data handling

- Sensitive routes require authentication; user-scoped message, transaction, subscription, invoice, and service-request queries bind the authenticated owner/member ID. Admin endpoints are separately guarded as described above.
- A source search for SQL statements dynamically interpolating values found no application-route matches; user-derived query values observed in the reviewed route code are bound parameters. The listing type filter builds an optional predicate and binds its value. This is source review, not a penetration test or exhaustive formal query audit.
- JSON request bodies are capped at 2 MiB and malformed/oversized body errors receive client errors. Generic 500 responses avoid returning stack traces or database errors to clients; server logs may contain internal errors and should remain access-controlled. See [server.js](./server.js#L40-L51) and [server.js](./server.js#L647-L660).
- No file-upload handler or upload dependency was found in the reviewed server/routes. Static files are served from fixed repository paths.
- SQLite persistence and migrations use foreign-key constraints and transaction wrappers. PostgreSQL integration behavior remains unverified because no isolated PostgreSQL test database was configured.

### Deployment, secrets, and dependencies

- [netlify.toml](./netlify.toml#L1-L15) builds and publishes a static frontend from `dist` and declares `nosniff`, frame, referrer, permissions, and HSTS headers. It defines no Netlify Functions, redirects, rewrites, deploy-preview policy, branch protection, environment-variable scope, or production/preview separation. Those settings are outside this repository and were not inspected.
- [scripts/build-netlify.js](./scripts/build-netlify.js#L63-L119) requires a public HTTPS API origin on Netlify builds and rejects loopback origins. It writes that public origin into frontend configuration; it does not copy backend credentials. The current Netlify config only builds the static site, so a separately deployed Express API and correct API origin are deployment prerequisites.
- API security headers and CORS are applied in [src/security-headers.js](./src/security-headers.js) and [src/origins.js](./src/origins.js). Production CORS requires explicit HTTPS origins. API HSTS depends on Express recognizing a secure request; production reverse-proxy trust must be configured correctly. Live HTTPS redirect behavior and deployed headers were not tested.
- `.gitignore` excludes `.env*` except `.env.example` and local database files. Git tracks only `.env.example` among environment files. A bounded secret-format pattern scan over available Git history and current tracked frontend/application files returned no candidate filenames. This heuristic is **not** a comprehensive secret scanner and cannot rule out every credential format or secret in external branches/remotes.
- An ignored local environment file exists in the worktree and was not opened or validated. Do not copy it into deployments; verify its values and rotation status locally without disclosing them.
- `npm audit --offline --json` reported zero advisories using cached metadata for 139 dependencies. This is **not a current registry advisory scan**. `npm ls --depth=0` resolved the local direct dependency tree. No dependency manifest or lockfile change was made for this review.

## Corrections completed

1. Added authenticated `POST /api/auth/logout`, incrementing the account's `auth_token_version` so every existing token for that account fails subsequent authorization checks.
2. Updated the frontend logout action to request server-side invalidation before clearing local state; on request failure it still clears this browser's session but reports that server-side invalidation failed.
3. Added isolated HTTP regression assertions for ordinary-user access to all 16 administrator endpoints, attempted client-side admin privilege assignment, missing-auth logout, revocation of multiple active tokens, and successful reauthentication.

No production data, deployment setting, payment configuration, or existing `dist` output was changed. No commit or push was made.

## Tests and checks

Commands were run locally on 2026-11-10 using Node.js v24.22.2 and `better-sqlite3` ABI 137. Integration tests bind only to loopback and use synthetic accounts and temporary SQLite databases.

| Command/check | Result |
|---|---|
| `npm test` | **Passed: 137; failed: 0; skipped: 3 (140 total).** Native ABI pretest passed on Node v24.22.2 / ABI 137. |
| `node test/business.test.js` | Passed: 1 test, 0 failures. Includes registration privilege attempts, all 16 admin routes returning 403 for an ordinary user, and logout invalidation of current and parallel tokens. |
| `node test/auth-token-version.test.js` | Passed: 5; skipped: 1 PostgreSQL migration test, requiring `TEST_POSTGRES_URL` and `TEST_POSTGRES_DATABASE` for an isolated loopback test database. |
| `node test/admin-bootstrap.test.js` | Passed: 2; failed: 0. |
| `node test/admin-bootstrap-unit.test.js` | Passed: 5; failed: 0. |
| `node test/payments.test.js` | Passed: 3; failed: 0. Synthetic HMAC fixtures only; no provider request. |
| `node test/monetization.test.js` | Passed: 2; failed: 0. Payment checkout remains disabled in this isolated test. |
| `npm audit --offline --json` | Exit 0; reported 0 advisories from cached metadata. Current registry status remains untested. |
| `npm ls --depth=0` | Exit 0; direct installed dependencies resolved. |
| Secret-pattern scans | No matching candidate filenames in Git history or tracked frontend/application files; heuristic only. |
| Netlify build | Not run. `scripts/build-netlify.js` removes `dist` before writing; an ignored `dist` directory already existed and was preserved. The automated build tests use temporary directories. |
| PostgreSQL integration | Skipped: no isolated loopback database was configured. |
| Live Netlify / HTTP deployment checks | Not run: no deployment or external account access was authorized/performed. |
| Provider checkout/webhook verification | Not run against a provider. No real payment was initiated. |

The three skipped tests are PostgreSQL integration cases:

1. Repeated token-version schema migration.
2. PostgreSQL schema initialization and circular foreign keys on reopen.
3. API parity on the PostgreSQL backend.

Each requires `TEST_POSTGRES_URL` and `TEST_POSTGRES_DATABASE` pointing to an isolated loopback test database. No PostgreSQL test failed; these cases did not execute.

## Remaining risks and production blockers

- PostgreSQL integration tests and PostgreSQL runtime behavior remain unverified.
- Payment provider configuration, sandbox verification, webhook delivery/retry behavior, and duplicate-delivery handling need an authorized provider sandbox test before enabling payments.
- Run dependency advisory scanning against current registry data through an approved network-enabled environment.
- Verify Netlify production and preview environment scopes, deploy permissions/branch protections, HTTPS and redirect settings, deployed headers, API origin, and backend availability in an authorized non-production deployment.
- Configure and verify Express proxy trust for the actual hosting topology; confirm API HSTS is emitted through the TLS-terminating proxy.
- Confirm production secret provisioning/rotation, database access control and encryption, backups/restore, monitoring, and rollback procedures operationally.
- The ignored local environment file was not inspected; ensure only synthetic or rotated values are present before any release workflow uses it.

## Verdict

**NOT PRODUCTION READY based on the evidence available.** The repository's local SQLite suite and targeted security tests pass, and no confirmed HIGH or CRITICAL vulnerability remains in the reviewed source. Production readiness still requires PostgreSQL integration evidence where applicable, a current dependency scan, provider sandbox verification, and authorized Netlify/backend deployment-control and HTTPS checks.
