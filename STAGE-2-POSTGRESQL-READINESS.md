# PROPINET GLOBAL Stage 2 PostgreSQL readiness assessment

**Historical Stage 2 assessment and planning snapshot.** Descriptions of
current callers and implementation status reflect that stage, not necessarily
the current worktree. See
[PRODUCTION-DATABASE-GUIDE.md](./PRODUCTION-DATABASE-GUIDE.md) for current
database constraints.

**Status:** assessment and design only. No application runtime code was changed,
no database was connected or migrated, and the PostgreSQL adapter remains
unwired. This document and `POSTGRESQL-SCHEMA-DRAFT.sql` are planning artifacts,
not an implementation or executable migration.

## Executive summary

The application currently uses synchronous `better-sqlite3` throughout its
Express handlers and service modules. The existing async PostgreSQL adapter
(`src/postgres-database.js`) supplies a pool, parameterized query interface,
transactions, readiness, and shutdown, but does not implement the synchronous
SQLite API used by callers. `src/db.js` still selects SQLite (or the explicitly
restricted local PostgreSQL parity harness); production startup does not select
the new adapter.

Stage 2 therefore establishes the scope for a later refactor; it does not make
the application PostgreSQL-compatible. The most important correctness risks
are preserving transaction boundaries and conditional state transitions under
concurrency, translating SQLite SQL and result conventions, preserving the
authentication token-version check, and maintaining SQLite regression
coverage.

## Files and areas inspected

- Runtime/API entry points: `server.js`, `app.js`, `src/async-handler.js`.
- Database and startup: `src/db.js`, `src/sqlite-migrations.js`,
  `src/auth-token-version-migration.js`, `src/admin-bootstrap.js`,
  `src/postgres-database.js`, `src/postgres-local-db.js`, and
  `src/postgres-local-worker.js`.
- Database callers: `src/auth.js`, `src/auth-rate-limit.js`,
  `src/business.js`, and `src/monetization.js`.
- Related integrations/configuration: `src/payments.js`,
  `src/notifications.js`, `src/runtime-environment.js`, and `package.json`.
- Existing tests: `test/*.test.js`, especially
  `test/business.test.js`, `test/monetization.test.js`,
  `test/payment-webhook.test.js`, `test/auth-token-version.test.js`,
  `test/sqlite-migrations.test.js`, `test/postgres-parity.test.js`,
  `test/postgres-local-security.test.js`, and
  `test/postgres-database.test.js`.

No separate provider directory, property-sale closing, lease execution,
vehicle/machinery booking, investor contribution allocation, notification
inbox, or general user activity implementation was found in the inspected
database schema/routes. Those are not represented as existing functionality
below.

## Current database callers and operations

### SQLite and adapter entry points

| File | Current responsibility and synchronous behavior |
|---|---|
| `src/db.js` | Opens `better-sqlite3`; creates the current schema in a transaction; configures WAL and foreign keys; invokes schema migrations; bootstraps the administrator; seeds sample listings; seeds and exports a translated schema for the local PostgreSQL test adapter. Uses `pragma`, `exec`, `prepare/get/all/run`, `lastInsertRowid`, and `close`. |
| `src/sqlite-migrations.js` | Uses `pragma(table_info)`, reads existing rows, alters tables, backfills columns, adds the reports index, and runs all migration work in a synchronous SQLite transaction. |
| `src/auth-token-version-migration.js` | Uses SQLite schema inspection and `exec` for SQLite; has a narrow `ALTER TABLE` PostgreSQL helper for the local test adapter. It is not a production migration runner. |
| `src/postgres-local-db.js`, `src/postgres-local-worker.js` | Synchronous compatibility/test layer built on a worker and a deliberately restricted local connection. It translates a subset of SQLite SQL/schema and implements its own synchronous transaction interface. It is not the Stage 1 pool adapter and must retain its remote/production safeguards. |
| `src/admin-bootstrap.js` | Synchronously reads/creates/updates the configured admin account in a transaction; compares and hashes bootstrap credentials synchronously. Called during current DB module initialization. |

`pg` and `pg-connection-string` already exist in `package.json`; Stage 2
requires no new dependency for this assessment. The runtime package also
contains `better-sqlite3`; SQLite must remain available for local development
and its existing tests.

### Database-dependent API endpoints

The main routes are declared in `server.js`. The routers in
`src/business.js` and `src/monetization.js` are mounted under `/api`.

| Routes | Database behavior and dependencies |
|---|---|
| `GET /api/health` | Currently returns static process health and does not check the database. A future readiness check must be separate or clearly define whether this endpoint becomes database-dependent. |
| `POST /api/auth/register`, `POST /api/auth/login` | Read/write `users`; bcrypt is already asynchronous, while database calls are synchronous. Registration duplicate checking must be made race-safe with the email unique constraint. Both use persistent auth rate-limit state. |
| `GET /api/auth/me`, every `requireAuth` route, `POST /api/auth/logout` | `requireAuth` synchronously reloads the account's role/admin flag and `auth_token_version` for every protected request. Logout increments that version. This is a database-backed, stateless-JWT session invalidation mechanism; there is no session table. |
| `GET /api/listings`, `GET /api/listings/:id`, `POST /api/listings` | Read listings, users, subscriptions, and monetization plans; listing reads also synchronously expire ad campaigns and clear featured flags. Creation inserts a pending listing and audit row, reads it back, then sends a notification. |
| `GET /api/admin/dashboard`; report review; user delete; listing verify/remove | Reads and writes users, listings, messages, reports, opportunities, orders, and audit records. Report review and user removal use transactions. |
| `POST/GET/PATCH /api/messages`; `POST /api/reports`; `POST/GET /api/saved-listings` | Writes/reads messages, listings, users, reports, and saved-listing relations. Enquiry and report creation also call notification services. |
| Investment opportunity, interest, and order routes | Reads/writes opportunities, users, interests, orders, and audit log; sends user notifications after selected commits. Order submission reserves against a target amount and uses an immediate SQLite transaction to serialize that check and insert. |
| Investor alerts and external listing/opportunity administration | Reads/writes alert preferences, users, listings, opportunities, and audit rows; publication may query external FX data and send email. |
| Investor-group routes | Reads/writes groups, memberships, posts, proposals, votes, and users. Group creation and vote/close paths have explicit SQLite transactions; membership checks are separate synchronous reads. |
| Cleaning request routes | Reads/writes cleaning listings, users, and `cleaning_service_requests`. The existing flow represents a request and acknowledgment/completion, not a confirmed booking or payment. |
| `/api/monetization/*`, `/api/admin/monetization/*` | Reads/writes plans, settings, users, listings, billing transactions, subscriptions, ad/promotional campaigns, cleaning requests, and audit records. Includes checkout setup, receipt access, cancellation, admin configuration, charges, and revenue reports. |
| `POST /api/monetization/webhooks/:provider` | Verifies provider signatures and changes billing state. Payment fulfillment transactionally updates a billing transaction and creates/updates subscription/campaign entitlements plus an audit row. It must remain idempotent under repeated or concurrent webhook delivery. |

### Synchronous database idioms requiring conversion

Across `server.js`, `src/auth.js`, `src/auth-rate-limit.js`,
`src/admin-bootstrap.js`, `src/business.js`, and `src/monetization.js`:

- Prepared statements with synchronous `.get()`, `.all()`, and `.run()`;
  `better-sqlite3` bind markers (`?`); and result fields `lastInsertRowid` and
  `.changes`.
- Synchronous `db.transaction(callback)` factories, including
  `.immediate()` in concurrency-sensitive investment order, review, vote, and
  proposal-closing paths.
- SQLite schema/runtime operations: `pragma`, `db.exec`, `sqlite_master`,
  `datetime(...)`, SQLite `excluded`/upsert behavior, integer-backed flags,
  SQLite constraint error codes, and JS/SQLite timestamp formatting.
- Module-load/startup writes: monetization plan/settings seeds, application
  schema initialization/migrations, admin bootstrap, and sample listing seeds.
- Response-finish rate-limit callback writes in `src/auth-rate-limit.js`.
  Async database failures cannot be left as unobserved callback rejections.

The local PostgreSQL compatibility layer intentionally preserves a synchronous
interface and translates a limited subset of SQL. It is not evidence that these
application call sites use the Stage 1 asynchronous adapter.

## Asynchronous refactoring plan (not performed)

1. **Define an explicit asynchronous database contract.** Select the adapter
   outside feature modules; define `query(text, values)`, result rows and
   `rowCount`, generated-ID retrieval with `RETURNING`, transaction callback
   semantics, initialization/readiness, and shutdown. Retain the SQLite
   implementation behind an intentionally compatible async interface or
   separately selected adapter; do not expose a sync facade for remote I/O.
2. **Convert startup dependencies in order.** Initialize the selected
   connection; run an explicit, versioned schema migration command (not
   implicit production startup); seed plans/settings/admin/sample records
   through async idempotent functions; only then accept requests. Define
   production admin bootstrap policy separately from current local/default
   behavior.
3. **Convert auth and rate limiting.** Make user lookup/registration/login
   functions async. Make `requireAuth` an async Express middleware with
   explicit error forwarding. Keep current account/role/token-version reload
   semantics. Make rate-limit increments atomic with `INSERT ... ON CONFLICT`
   and `RETURNING`, and handle cleanup/response-finish writes through an
   awaited request lifecycle or an explicitly managed queue with observable
   failures.
4. **Convert route and service reads/writes.** Update every listed route and
   service, including `GET /api/listings` maintenance writes and admin
   endpoints. Wrap async route handlers/middleware with the established
   `asyncHandler` pattern and preserve existing HTTP status/error behavior.
5. **Replace transaction factories with awaited transactions.** Use one
   checked-out client per transaction. Keep all reads that determine a
   state transition and all writes/audit/entitlement changes in the same
   transaction. Never retry a write when commit outcome is uncertain.
6. **Resolve concurrency explicitly.** Preserve target-capacity reservations
   for investment orders with a row lock/conditional update or serializable
   strategy; preserve one-open-order uniqueness; lock or conditionally update
   review/vote/payment state transitions; protect last-admin deletion from
   concurrent changes; and preserve webhook idempotency. Validate behavior
   under real concurrent PostgreSQL requests.
7. **Translate SQL and result semantics.** Convert positional placeholders to
   `$n`; use `RETURNING`; map result `rowCount`; audit every `datetime()`,
   boolean literal, concatenation, conflict clause, aggregate, ordering, and
   timestamp expression. Preserve exact currency amount units and JSON
   metadata. Map PostgreSQL integer/boolean/timestamp results to the existing
   API JSON shapes deliberately.
8. **Add controlled close and error paths.** Handle startup connection failure
   without listening, expose a database-aware readiness signal, and gracefully
   stop accepting requests before awaiting pool shutdown on process signals.
   Keep public errors generic and logs credential-free.
9. **Refactor in reviewable slices** while SQLite remains the default and its
   tests remain mandatory. Do not change runtime wiring until a separate
   implementation authorization and rollout plan.

## PostgreSQL schema proposal

`POSTGRESQL-SCHEMA-DRAFT.sql` contains a PostgreSQL-oriented draft of all 23
currently implemented SQLite tables, their current foreign-key delete actions,
unique/check constraints, and indexes. Its purpose is to make the mapping
reviewable, not to serve as a migration. The draft uses identity columns,
integer-compatible flag representations, whole-unit integer amounts, and
text timestamps/JSON landing values where automatic semantic conversion could
lose information. A production schema may later normalize timestamps, JSON,
booleans, and currency precision only after auditing all readers/writers and
agreeing on conversion rules.

| Existing SQLite table | PostgreSQL mapping / relationship |
|---|---|
| `users` | Account identity, unique email, role/admin flags, password hash, auth token version. Parent of user-owned data. |
| `listings` | Existing property/service/vehicle/machinery listing record. `owner_id` references `users` with `SET NULL`; `type` remains the current discriminator. |
| `messages` | Listing enquiry; listing cascades, sender is nullable on user deletion. |
| `reports` | Moderation/report history; listing and reviewer are nullable references. |
| `auth_rate_limits` | Hashed rate-limit bucket state with epoch-millisecond window value. |
| `saved_listings` | User/listing join with unique pair and cascade deletes. |
| `investment_opportunities` | Existing reviewed opportunity, including external-source data; nullable owner. |
| `investor_alert_preferences` | One row per user; cascades with user. |
| `investment_interests` | User/opportunity interest, unique pair; cascades with either parent. |
| `investment_orders` | Non-binding order requests and moderation state, not funded contributions; partial unique index allows one submitted/approved order per user/opportunity. |
| `investor_groups` | Group and owner; owner deletion cascades. |
| `investor_group_members` | Membership join with composite primary key. |
| `investor_group_posts` | Group discussion posts. |
| `investor_group_proposals` | Group proposals and vote status; no money allocation is represented. |
| `investor_group_votes` | One vote per proposal/user with support/oppose check. |
| `cleaning_service_requests` | Current cleaning-only request flow, linked to a listing and requester. |
| `admin_audit_log` | Existing admin/system action log; actor is nullable. Not a general user activity feed. |
| `monetization_plans` | Plan catalogue keyed by text `plan_key`. |
| `monetization_settings` | Key/value settings. |
| `billing_transactions` | Payment/invoice records keyed by unique reference; provider fields, metadata, consent, receipt, and status. |
| `subscriptions` | Subscription entitlement tied to user, plan, and billing transaction. |
| `ad_campaigns` | Paid listing promotion linked to user/listing/transaction. |
| `promotional_campaigns` | Promotional creative/review and payment link. |

### Requested domains and support boundary

- Buying, selling, renting, and leasing are currently represented only by
  listing types, enquiry messages, and (where configured) billing commission
  invoices. There is no purchase/sale/lease contract, escrow, closing, rent
  collection, or property-transfer table.
- Property investment opportunities, interests, and `investment_orders` exist.
  Orders are explicitly non-binding and no investor capital contributions,
  allocations, ownership units, or payouts are recorded.
- Investor groups, membership, posts, proposals, and votes exist. Proposals and
  votes represent group preference, not an executed contribution.
- Cleaning requests exist. Builders, engineers, technicians, mechanics,
  cleaners, vehicles, and machinery are represented through current user roles
  and/or generic listing `type` values; the schema has no provider profile,
  credential/qualification registry, service marketplace booking, or
  vehicle/machinery reservation record.
- Outbound email/SMS integration exists, but no persisted notification inbox
  or general user activity stream exists. `admin_audit_log` is the current
  administrative audit record.

The SQL draft labels optional additive concepts for provider profiles,
generalized service bookings, persisted notifications, and user activity as
**proposed-only**. They are excluded from the current 23-table baseline and
must not be treated as approved features or migration requirements without
separate product authorization.

## SQLite-to-PostgreSQL migration plan

1. **Inventory and freeze the source shape.** Record app release, current
   migration version, table/index/constraint DDL, row counts, database size,
   SQLite integrity check, and WAL mode. Include migrations already represented
   by `src/sqlite-migrations.js` and auth-token-version migration. Inspect
   representative old schemas; do not infer missing `is_sample` provenance.
2. **Approve a versioned target schema.** Review the draft against the real
   deployed schema and every query. Add a migration ledger with ordered
   immutable migration identifiers/checksums. Apply migrations only through a
   separate, operator-invoked process; never run production schema migrations
   automatically at API startup.
3. **Back up and rehearse.** Stop or quiesce writes; create a SQLite-consistent
   online backup that accounts for WAL; checksum and restrict/encrypt it.
   Restore it to an isolated copy and test the complete migration against
   synthetic or specifically authorized sanitized data. Keep PostgreSQL test
   databases isolated and never use production URLs in tests.
4. **Map conservatively.** Copy all 23 current tables in dependency order.
   Preserve primary keys and nullability; retain exact strings, statuses,
   country/currency values, prices, timestamps, JSON metadata, audit data, and
   provider references. Preserve `ON DELETE` behavior, unique pairs, partial
   unique indexes, checks, and defaults. Set identity sequences above the
   imported maximum IDs. Detect collisions on both the current exact email
   uniqueness rule and the normalized `lower(trim(email))` values used by
   application registration/login. Report collisions for authorized
   resolution; never merge or drop accounts automatically. Do not invent
   records for proposed tables.
5. **Validate before writes are enabled.** Compare per-table row counts;
   check PK uniqueness, every FK, unique indexes, orphan counts, null/default
   distributions, statuses and integer flags, sequence positions, timestamp
   samples, and exact currency/amount values. Produce a machine-readable
   difference report and require investigation/approval of every discrepancy.
6. **Cut over only after rehearsal and authorization.** Enter an approved
   maintenance window, stop SQLite writes (no unreviewed dual-write), take and
   verify a final WAL-consistent backup, import, run integrity checks and
   authenticated end-to-end smoke tests, then obtain operator/owner sign-off
   before changing configuration in a separately approved release.
7. **Rollback without data loss.** Retain the quiesced source and immutable
   backup read-only for a declared rollback period. If PostgreSQL accepts
   writes, stop traffic and reconcile those writes before switching back; do
   not point the application at a stale SQLite snapshot and silently lose
   accepted changes. Restore into a new isolated target first, never test
   restore by overwriting production.
8. **Recover and retain evidence.** Define RPO/RTO, backup/PITR retention,
   separate failure-domain encrypted exports, named responders, alerts, and
   restore rehearsal cadence. Keep migration checksums, reconciliation
   reports, approvals, and restore evidence under the retention policy.

## Integration and regression test plan

Run unit tests with mocks for SQL construction/error mapping; use a dedicated,
isolated PostgreSQL database for adapter and feature integration tests. Tests
must fail closed if configured with a non-loopback or non-test database name,
must not drop/reset any unverified database, and must never use production
credentials. Keep existing SQLite tests as the behavior baseline.

| Test group | Required evidence |
|---|---|
| Connectivity / lifecycle | Valid and invalid config; missing production URL; TLS verification; pool cap/timeouts; startup failure; readiness; idle connection error; graceful shutdown; credentials absent from errors/logs. |
| Registration / login / auth | Unique registration; duplicate/racing email registration; password verification; role allowlist; JWT creation; protected route authorization; current role reload; logout token-version invalidation; deleted/changed account behavior. |
| Listings | Create pending property/service listing; verify/moderate; active listing get/list; type/country/currency filters; search/filter/order behavior; samples/external listing handling; ownership and admin access. |
| Search/filtering | Type, status, location, price/currency, premium-plan ordering, saved listings, and representative empty/null result cases. Confirm generated SQL plans and ordering are equivalent where behavior matters. |
| Investments and groups | Opportunities/interests, duplicate interest, non-binding orders, target-capacity boundary and concurrent reservations, cancellation/review, alerts, group membership, posts/proposals/votes, concurrent updates, and permissions. |
| Cleaning and service | Cleaning request creation/list/status lifecycle, provider/customer ownership, completed timestamp, duplicate/concurrent state transition. Explicitly do not assert unsupported generalized bookings. |
| Billing and transaction integrity | Atomic billing state update plus subscription/ad/campaign entitlement and audit; repeated/concurrent signed webhook idempotency; rollback at every write boundary; receipt ownership; exact amount/currency preservation. No live provider calls. |
| Administration | Report state machine, listing moderation, user removal and last-admin protection under concurrency, admin audit row atomicity, plan/settings update and charge validation. |
| Migration integrity | Empty and populated baseline; every current SQLite schema version; rerun/version ledger behavior; partial failure recovery; row counts/checksums; unique/FK/index preservation; IDs/sequences; timestamp/currency/metadata fidelity; explicit duplicate report. |
| Concurrency | Parallel registration, rate limits, target reservations, order review/cancel, group voting, last-admin deletion, checkouts, and webhook duplicates. Assert invariant outcomes, not merely HTTP status. |
| Failure recovery | Unavailable DB startup/readiness; mid-query disconnect; pool exhaustion/timeouts; transaction rollback; uncertain commit (no retry); reconnect/restore behavior; bounded generic API errors without credential disclosure. |
| SQLite regression | Existing `npm test`, migration/auth/business/monetization/payment tests and local PostgreSQL security tests. Do not replace or weaken local allowlists. |

Current suite provides SQLite migrations, business, auth, monetization/payment,
local PostgreSQL schema-parity/security, and Stage 1 adapter mock coverage.
`test/postgres-parity.test.js` is local harness parity, not production
adapter/application integration coverage. The PostgreSQL cases in
`test/auth-token-version.test.js` and `test/postgres-parity.test.js` skip unless
an isolated database is explicitly configured. No Stage 2 PostgreSQL
application integration test has been added or run.

## Preparation verification performed

- `npm test`: **152 passed, 0 failed, 3 skipped**. The three skips require
  `TEST_POSTGRES_URL` and `TEST_POSTGRES_DATABASE` for an explicitly isolated
  loopback `propinet_test_*` database; no such integration database was
  configured for this assessment.
- SQLite regression, local PostgreSQL security, business,
  authentication, monetization/payment, and Stage 1 mock adapter suites ran as
  part of that command. The native SQLite ABI pretest passed.
- `node --check src/postgres-database.js`, `git diff --check`, and a trailing
  whitespace scan of the new/updated documentation artifacts passed.
- No PostgreSQL endpoint was contacted, no migration/schema SQL was executed,
  and no existing database was reset, deleted, or modified.

## Risks, open decisions, and Stage 3 recommendation

- **SQL dialect/result incompatibility:** synchronous SQLite values and errors
  differ from `pg` rows, `rowCount`, generated IDs, booleans, timestamps, and
  PostgreSQL error codes.
- **Concurrency:** SQLite immediate transactions serialize important checks;
  PostgreSQL requires explicit locking/constraints and concurrent tests.
- **Auth and rate limiting:** every authenticated request performs a DB read;
  outages affect all protected APIs. Rate-limit writes occur in middleware and
  response-finish callbacks.
- **Migration semantics:** SQLite timestamps and currency-unit conventions
  need explicit source-informed decisions. `TEXT` metadata may contain valid or
  malformed JSON and should not be blindly cast to `JSONB`.
- **Schema scope:** generic listings do not imply a booking, property closing,
  funding, service provider verification, or notification inbox feature.
- **Pool sizing:** `DATABASE_POOL_MAX` must be budgeted across all service
  replicas and migration/test processes against the chosen provider cap.
- **Readiness/availability:** current health endpoint is process-only and no
  production adapter lifecycle wiring or shutdown hooks exist.
- **Test gaps:** no production-adapter Postgres integration suite; no
  concurrency coverage of the documented workflows; skipped Postgres tests
  are not evidence of passing integrations.

**Recommended Stage 3:** after approval, implement the asynchronous database
interface and schema/migration runner behind explicit configuration while
keeping SQLite selectable and the current application behavior as a tested
baseline. Start with adapter contract tests and auth/readiness lifecycle,
then convert one bounded feature slice at a time. Do not enable a production
PostgreSQL cutover until full API coverage, real isolated PostgreSQL tests,
data migration rehearsal, TLS verification, backup/restore, and operator
approval are complete.
