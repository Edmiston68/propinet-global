# Stage 3B — Step 3: Remaining Application Database Callers

**Historical Step 3 assessment and planning snapshot.** Caller inventories and
startup descriptions reflect that step and may have changed since. See
[PRODUCTION-DATABASE-GUIDE.md](../PRODUCTION-DATABASE-GUIDE.md) for current
database constraints.

**Assessment only.** No application module was converted and no database was
opened, migrated, or modified for this document. The PostgreSQL adapter remains
unwired for production. Existing modified and untracked work was preserved.

## 1. Current state and scope

The application still has a synchronous `better-sqlite3` database entry point
at [`src/db.js`](../src/db.js). The async contract is defined by
[`src/async-database.js`](../src/async-database.js) and implemented for SQLite
by [`src/sqlite-async-database.js`](../src/sqlite-async-database.js), and for
PostgreSQL by [`src/postgres-database.js`](../src/postgres-database.js).
Both adapters expose asynchronous initialization, `query(sql, parameters)`,
`transaction(callback)`, readiness, and `close()`. Query results provide
`rows`, `rowCount`, and `command`; PostgreSQL uses `$1...` bindings while
SQLite uses `?`.

Authentication services now accept an injected database in
[`src/auth.js`](../src/auth.js), and async rate limiting does the same in
[`src/auth-rate-limit.js`](../src/auth-rate-limit.js). `server.js` creates
those services against the async SQLite adapter only for explicitly selected
SQLite or default local-development startup. The server still imports
[`src/db.js`](../src/db.js) synchronously, and remaining feature routes use
that separate synchronous object. In a non-development environment with no
explicit `DATABASE_BACKEND=sqlite`, the current auth services also retain the
synchronous default database. `DATABASE_BACKEND=postgres` is explicitly
rejected by startup until the other database-dependent callers are converted.

This is not a PostgreSQL-ready or uniform async application. In particular,
the async auth connection and synchronous feature connection can concurrently
open the same SQLite file. The SQLite async adapter serializes only its own
worker operations; it does not coordinate transactions with the independent
`better-sqlite3` connection.

## 2. Complete inventory of remaining synchronous callers

The table identifies runtime callers, functionality, and the conversion
surface. Authentication is included where it retains a synchronous fallback;
it must not be reworked in this assessment.

| File | Current synchronous caller / behavior | Functions, routes, or operations | Async mapping |
|---|---|---|---|
| [`server.js`](../server.js) | Direct `require('./src/db')`; synchronous `.prepare().get/all/run()` throughout non-auth routes. | Listings: `GET /api/listings`, `GET /api/listings/:id`, `POST /api/listings`; reads also expire campaigns and clear featured flags. Admin: dashboard, report review, user removal, listing verify/remove. Messages: create/list/update. Reports: create. Saved listings: create/list. | Inject one application database into a router/service factory; await every query and make affected Express 4 handlers async/error-forwarding. Use `RETURNING` for inserted IDs. Preserve response bodies/statuses, authorization, notifications, and mutation/audit atomicity. |
| [`src/business.js`](../src/business.js) | Direct synchronous DB import; all feature handlers and helper reads are synchronous. | Investment opportunities, interests, orders, order cancellation/review, investor alerts, external investment/property publication; investor groups, membership, posts, proposals, votes/close; cleaning request create/list/status updates. `isMember` is a synchronous DB helper. | Inject the same selected async DB into router construction. Convert helpers and all route handlers to async; make permission/state checks and writes atomic where required. |
| [`src/monetization.js`](../src/monetization.js) | Direct synchronous DB import; module-level prepared statements and seeding; sync router handlers and transaction helper. | Plan/settings seeds; catalog, ads, account, checkout, subscription cancellation, receipts; webhook fulfillment; admin monetization/config/charges/campaign and subscription actions/reports. `applySuccessfulPayment` is a synchronous transaction. | Move module-load database writes to awaited initialization. Inject database and transaction service. Convert every handler/helper. Keep payment state, invoice, entitlement, receipt, and audit updates atomic and idempotent. |
| [`src/db.js`](../src/db.js) | Creates and exports `better-sqlite3`; synchronous schema DDL, migrations, admin/sample seeding, and local schema extraction. | `pragma('journal_mode = WAL')`, `pragma('foreign_keys = ON')`, schema `exec` and transaction, `seedSampleListings`, `initializeAdminUser`, `sqlite_master` read, local adapter handoff. | Retain as SQLite-specific compatibility implementation. Separate awaited connection/bootstrap from request startup. Do not route PostgreSQL through this module or run production migrations implicitly. |
| [`src/admin-bootstrap.js`](../src/admin-bootstrap.js) | Sync account reads, bcrypt sync hash/compare, and transactional privilege/password updates. | `initializeAdminUser`; default admin check, configured admin resolution/update, and demotion/update path. Called while `src/db.js` initializes. | Convert to explicit awaited bootstrap after schema readiness; use async password operations and a single DB transaction. Define production bootstrap policy and keep secrets out of logs. |
| [`src/sqlite-migrations.js`](../src/sqlite-migrations.js) | SQLite-specific schema inspection, DDL and data backfills in a synchronous transaction. | `pragma(table_info)`, `exec(ALTER/CREATE INDEX)`, row reads/backfills, legacy-listing classification and migration transaction. | Keep exclusively for SQLite. PostgreSQL needs separate ordered/versioned migrations, not an async rewrite of this SQLite migration file. |
| [`src/auth-token-version-migration.js`](../src/auth-token-version-migration.js) | SQLite helper performs `pragma`/`exec`; a separate narrow PostgreSQL helper uses the restricted local adapter. | Auth token-version column migration. | Preserve SQLite helper. Implement the column in the approved PostgreSQL baseline/migration history; do not treat the local helper as a production runner. |
| [`src/auth.js`](../src/auth.js) | Async mode uses awaited adapter calls, but factory default still imports sync `src/db.js`; default registration branch uses `.prepare().run()`, `.get()`, and `lastInsertRowid`. | Default/fallback registration, `getUserById`, and auth initialization when no async adapter is injected. | Already has async injection; startup must consistently inject the intended backend before serving. Keep current validation, password hashing, authorization reload, token-version enforcement, and error forwarding. |
| [`src/auth-rate-limit.js`](../src/auth-rate-limit.js) | Async injected mode is available, but factory defaults to sync DB; SQL uses a dialect-specific upsert. Finish callbacks persist failure/reset state after the response. | IP and account/IP buckets, periodic cleanup, request-finish increment/reset. | Inject the same application DB. Preserve atomic increments and limit semantics. Define observable handling of async finish-callback write failures and concurrency behavior. |
| [`src/postgres-local-db.js`](../src/postgres-local-db.js), [`src/postgres-local-worker.js`](../src/postgres-local-worker.js) | Intentionally synchronous compatibility facade and worker, including custom SQL/schema translation and transaction behavior. | Local-only schema parity/security test environment. | **Do not convert or reuse as the production adapter.** Preserve loopback, test-name, and environment guards. |

`src/payments.js` does not directly import or query the database; its provider
and signature functions are called by `src/monetization.js`. It will require
integration tests with monetization/webhook conversion but is not itself a
database caller. `src/notifications.js` sends notifications and does not
directly query the database. `app.js`, static assets, and `dist` are not
database callers and are out of scope.

### Requested functional grouping

| Functionality | Modules with synchronous database work | Notes |
|---|---|---|
| Properties and listings | `server.js`, `src/business.js`, `src/monetization.js` | Generic `listings` rows cover property and professional/business offers. Listing operations also touch plans, subscriptions, ad campaigns, users, and audit records. |
| Users and profiles | `server.js`, `src/admin-bootstrap.js`; auth fallback in `src/auth.js` | User lookup/removal/admin bootstrap; JWT authorization reload is already async only when an async instance is injected. No separate profile repository/module was found. |
| Investments | `src/business.js`, `server.js` admin dashboard, `src/monetization.js` for related charges/entitlements | Existing opportunities, interests, and non-binding orders; no funded contribution/allocation subsystem. |
| Cleaning services | `src/business.js`, `src/monetization.js` | Cleaning requests and request status; paid promotion/entitlement paths can also refer to cleaning listings/plans. |
| Mechanics and equipment | `server.js`, `src/business.js`, `src/monetization.js` | No dedicated mechanic, vehicle, machinery, or equipment booking database module/table was found. These actors/offers use user roles and generic listings; do not invent conversion scope for nonexistent tables. |
| Investor groups | `src/business.js` | Groups, members, posts, proposals, and votes, all tied to users and transactional permission/state checks. |
| Payments and billing | `src/monetization.js` | Billing transactions, subscriptions, ads/campaigns and synthetic webhook fulfillment. `src/payments.js` has no DB access of its own. |
| Administration | `server.js`, `src/business.js`, `src/monetization.js`, `src/admin-bootstrap.js` | Dashboard/moderation/user privilege, investment review, groups, monetization settings/charges, and audit log. |
| Other application services | `src/db.js`, `src/sqlite-migrations.js`, `src/auth-token-version-migration.js`, `src/auth-rate-limit.js` | Startup, SQLite evolution, auth throttling and test-only compatibility layer. |

## 3. Synchronous operations and SQL compatibility risks

Existing consumers rely on more than method names:

- `prepare().get/all/run()`, question-mark bind markers, `lastInsertRowid`,
  `.changes`, and positional synchronous return values must become awaited
  `query(sql, parameters)` results. Use `rows[0]`, `rows`, `rowCount`, and
  explicit `RETURNING` for generated IDs; do not infer inserted IDs from
  sequence state.
- `db.transaction(callback)` and `db.transaction(callback).immediate()`
  must become `transaction(async tx => ...)`. The whole state check and its
  writes must use the provided transaction query object, not the pool.
- `db.exec()`/`pragma()`/`sqlite_master` are setup and migration interfaces,
  not request-level async operations. Keep SQLite pragmas and introspection
  SQLite-only. Implement PostgreSQL initialization/migrations separately.
- `datetime(column)` appears in listings, subscriptions, campaign expiry, and
  monetization queries. Define equivalent timestamp types and comparisons in
  PostgreSQL and test null/time-zone/boundary behavior.
- SQLite integer booleans (`0/1`), date/text behavior, `CURRENT_TIMESTAMP`,
  partial indexes, constraints and error codes differ from PostgreSQL
  booleans, timestamps, identity columns and SQLSTATE errors. Normalize values
  at a defined repository boundary; don't rely on truthiness or a SQLite
  error-message match.
- `ON CONFLICT` is supported by both engines but semantics and `RETURNING`
  results differ. `src/auth-rate-limit.js` uses `excluded` in its upsert; its
  window-reset arithmetic and return/count semantics need parity tests.
- Preserve unique email, listing ownership, saved-listing uniqueness,
  opportunity/order uniqueness, billing reference/receipt uniqueness,
  investor group membership/vote keys, CHECK constraints, FK delete actions,
  and relevant indexes when the PostgreSQL schema is built.
- Untrusted filter/sort identifiers cannot be value-bound. Keep dynamic
  columns/order directions allowlisted; bind all data values. Existing
  [`src/auth-database.js`](../src/auth-database.js) is an auth helper, not yet
  a general safe SQL dialect/query abstraction; its `?` replacement should
  not be assumed safe for arbitrary SQL text.

## 4. Dependencies and safe conversion order

1. **Resolve startup/database ownership first.** Stop importing and
   synchronously initializing `src/db.js` as the request database in the
   eventual async runtime. Preserve it for SQLite compatibility and existing
   local/testing workflows. Define one selected DB instance, one readiness
   gate, and explicit initialization/close ownership. Avoid simultaneous
   independent connections writing one SQLite file during normal serving.
2. **Stabilize the shared async contract.** Specify dialect selection,
   placeholder rules, result/boolean/timestamp normalization, generated IDs,
   error classification and transaction callback rules. Add parity tests for
   both adapters; don't spread auth-only SQL rewriting to business modules.
3. **Convert server listings and account/admin/message routes.** These own
   generic listing CRUD, saved relations, messages, reports, user removal,
   listing moderation, and the admin dashboard. Coordinate user/account
   writes and audit rows within a transaction. Keep current auth factory
   injection unchanged except wiring it to the unified application DB.
4. **Convert `src/business.js`.** Convert investor workflows before dependent
   service routes if practical. Use conditional writes/locks to enforce
   opportunity target limits and open-order uniqueness under concurrent
   requests. Make order review/cancel, group membership/voting, and cleaning
   status changes atomic with ownership checks.
5. **Convert `src/monetization.js` and webhook fulfillment.** Preserve
   transaction idempotency, billing references, amounts/currency, receipts,
   entitlement updates, and audit history. Use a single transaction for
   ledger/entitlement state transitions, and do not retry an uncertain commit.
   Keep payment provider credentials/configuration untouched.
6. **Convert/bootstrap startup and schema lifecycle.** Move seeds and admin
   bootstrap out of module-load side effects into explicit awaited,
   idempotent startup tasks after the selected DB/schema is ready. SQLite
   migrations remain SQLite-only; PostgreSQL migrations run as a separate,
   explicitly invoked operator action, never automatically on application
   startup.
7. **Operational hardening and cutover qualification.** Add separate
   liveness/readiness semantics, graceful drain/close, sanitized operational
   logs, CI with isolated PostgreSQL, migration rehearsal/restore evidence,
   and release approval before selecting PostgreSQL for production.

Dependencies to respect: authentication middleware and every protected route
must share the same user database; listings connect users, plans, subscriptions
and ads; investments connect opportunities, users and audit records; monetization
connects billing transactions to subscriptions/campaigns/listings; all audit
records depend on users and the state transition they describe. Converting
these modules independently while they still use different database instances
risks missing users, inconsistent permissions, orphaned records, and partial
transactions.

## 5. Existing tests and required additions

Relevant tests already present:

| Existing test | Coverage / expected update |
|---|---|
| [`test/auth-async.test.js`](../test/auth-async.test.js), [`test/server-auth-integration.test.js`](../test/server-auth-integration.test.js), [`test/auth-token-version.test.js`](../test/auth-token-version.test.js), [`test/trust-proxy.test.js`](../test/trust-proxy.test.js) | Auth service, async route, rate-limit, token-version and middleware regressions; update when startup ownership/configuration changes. |
| [`test/business.test.js`](../test/business.test.js), [`test/postgres-parity.test.js`](../test/postgres-parity.test.js) | Business routes and existing restricted local PostgreSQL parity; extend with async adapter execution and concurrency cases. |
| [`test/monetization.test.js`](../test/monetization.test.js), [`test/payment-webhook.test.js`](../test/payment-webhook.test.js), [`test/payments.test.js`](../test/payments.test.js) | Plans/billing, webhook fulfillment, and provider-independent payments; synthetic-only integration and idempotency tests required. |
| [`test/admin-bootstrap.test.js`](../test/admin-bootstrap.test.js), [`test/admin-bootstrap-unit.test.js`](../test/admin-bootstrap-unit.test.js) | Bootstrap behavior; update for async initialization and no module-load writes. |
| [`test/sqlite-migrations.test.js`](../test/sqlite-migrations.test.js), [`test/postgres-local-security.test.js`](../test/postgres-local-security.test.js) | SQLite migrations/startup and local PostgreSQL restrictions; keep safeguards and SQLite regression coverage. |
| [`test/async-database.test.js`](../test/async-database.test.js), [`test/postgres-database.test.js`](../test/postgres-database.test.js) | Adapter and mock-based query/transaction behavior; these do not substitute for route-level real PostgreSQL integration. |

Add/extend tests for:

- Every converted route's status/body, ownership checks, role/admin updates,
  query binding, and database failure behavior.
- PostgreSQL schema baseline and ordered migration upgrades on a disposable
  isolated test DB; no implicit migrations at startup.
- Constraint/FK/unique preservation and deletion behavior, generated IDs,
  `rowCount`, booleans, timestamp boundaries, and all dynamic sort/filter
  allowlists.
- Transaction rollback for each multi-table write (admin audit, report/user
  moderation, investment order/review, group vote/close, payment fulfillment).
- Race/concurrency cases: unique email registration, auth rate increments,
  opportunity target caps and duplicate open orders, group votes/membership,
  last-admin protection, duplicate webhook delivery, and competing cancels.
- SQLite regression against the current file-backed and in-memory adapter
  paths. PostgreSQL evidence must come from the Stage 1 pool adapter and the
  actual converted app routes against a dedicated isolated PostgreSQL DB,
  not only SQL mocks or `postgres-local-db.js`.

PostgreSQL tests must be opt-in locally and mandatory in a controlled CI job
before cutover. Enforce existing loopback/test-database safeguards for any
local compatibility tests; never drop/reset an unknown or production DB.

## 6. Transaction, consistency, and error requirements

- Every transaction must use one transaction-scoped client/query object for
  all reads and writes in its unit of work. Roll back failed callbacks,
  release clients, preserve the original error, and mark uncertain commit
  outcomes without automatic write retries.
- Move checks that protect a later write into the transaction. Prefer
  database constraints, conditional updates, and appropriate row locks to
  non-atomic read-then-write checks.
- Keep audit log inserts in the transaction with the mutation they describe.
  Keep payment ledger, receipt, and entitlement effects atomic and
  idempotent.
- Define which failures are public validation/auth errors and which are
  generic server errors. Do not return SQL, connection strings, passwords,
  provider payloads, or database error messages to clients; log only sanitized
  codes/context through the established logger.
- Define startup failure behavior (do not listen when selected DB
  initialization/readiness fails) and shutdown order (stop accepting requests,
  drain in-flight work, close DB once).
- Preserve `ON DELETE` semantics and check all FKs; do not silently orphan or
  cascade-delete account, billing, investment, or audit data.

## 7. Estimated implementation stages

Estimate is relative engineering effort, not a deployment schedule:

| Stage | Scope | Relative effort |
|---|---|---|
| 3B-4 | Unified async startup/connection ownership and shared query/result contract; SQLite-compatible route test harness. | Medium |
| 3B-5 | Server listings, messages, reports, saved listings, admin dashboard/moderation. | Large |
| 3B-6 | Investor opportunities/orders/alerts/groups and cleaning requests. | Large |
| 3B-7 | Monetization, billing, and synthetic webhook fulfillment. | Large / highest risk |
| 3B-8 | Explicit awaited bootstrap/seeding, separate PostgreSQL migrations and CI integration suite. | Large |
| 3B-9 | Staging rehearsal, backup/restore and reconciliation proof, operational readiness review. | Medium to large |

Each feature slice must pass its focused SQLite tests and the complete suite;
PostgreSQL integration evidence is required before that slice is considered
portable. Do not enable production PostgreSQL selection as part of these
implementation slices without a separate approval.

## 8. Production PostgreSQL exit criteria

PostgreSQL must remain disabled for application production until all of these
conditions are met:

1. Every runtime database caller listed above uses the single injected async
   database instance; no request route, auth fallback, module-load seed, or
   admin bootstrap depends on synchronous SQLite operations.
2. The current supported SQLite schema and production data shape are mapped
   to reviewed, immutable, versioned PostgreSQL migrations with checksum and
   version tracking. PostgreSQL migrations are operator-invoked and not part
   of API startup.
3. PostgreSQL behavior is proven with integration tests against an isolated
   database using the actual Stage 1 pool and converted application routes.
   Required tests pass in CI; tests skipped due missing DB configuration are
   not evidence.
4. All existing SQLite tests pass, and converted route behavior, constraints,
   transaction boundaries, auth/session invalidation, concurrency and
   payment/webhook idempotency are verified on both engines where supported.
5. SQLite-to-PostgreSQL migration has a rehearsed, checksummed backup,
   explicit duplicate/orphan handling, complete data/reconciliation reports,
   sequence validation, tested restore, approved cutover and write-aware
   rollback procedure. No live migration is implicit or automatic.
6. Startup readiness, connection failure behavior, TLS verification,
   least-privilege roles, secret/log hygiene, graceful shutdown, monitoring,
   backup retention, and recovery objectives have been validated in staging.
7. Product owners approve any unsupported/proposed data model changes, and
   deployment/production switching receives separate authorization.

## 9. Inspection record and next task

Inspected the current Git status before writing; the tree contained pre-existing
modified/untracked files, which were not changed or removed. Inspected
[`server.js`](../server.js), the auth modules and async adapters, database
initialization/migration/bootstrap modules, business and monetization routers,
payment/notification modules, Stage 2/Stage 3 integration documentation,
`package.json`, and the existing authentication, business, monetization,
webhook, bootstrap, SQLite migration, adapter, and PostgreSQL local-security/
parity tests.

**Recommended next implementation task:** complete Stage 3B-4 by agreeing on
the shared async SQL/result contract and refactoring startup so the application
owns one injected database instance. Keep PostgreSQL selection fail-closed
until all feature callers have been converted and isolated PostgreSQL tests
are passing.

## 10. Exact caller counts (static count of call sites, verified by grep)

| File | `.prepare()` | `.exec()` | `.transaction()` | `.pragma()` | `.get/.all/.run()` | Notes |
|---|---|---|---|---|---|---|
| `server.js` | 41 | 0 | 2 | 0 | 55 | 14 route handlers; 4 `lastInsertRowid`, 6 `datetime(`, 11 `CURRENT_TIMESTAMP` |
| `src/business.js` | 50 | 0 | 5 (4 `.immediate()`) | 0 | 59 | `isMember`, alert helpers and 24 route handlers; 9 `lastInsertRowid`, 3 `.changes` |
| `src/monetization.js` | 66 | 0 | 3 | 0 | 73 | Module-load `insertPlan`/`insertSetting`, `allPlans`, `allSettings`, `makeTransaction`, `applySuccessfulPayment` (transaction), 25 handlers; 7 `datetime(`, 3 `lastInsertRowid` |
| `src/db.js` | 3 | 1 | 1 | 2 | 3 | WAL and foreign-key pragmas, schema DDL, sample seeding |
| `src/admin-bootstrap.js` | 5 | 0 | 1 | 0 | 5 | `initializeAdminUser` |
| `src/sqlite-migrations.js` | 1 | 19 | 1 | 1 | 1 | SQLite-only DDL/backfill |
| `src/auth-token-version-migration.js` | 1 | 1 | 0 | 1 | 1 | SQLite-only |
| `src/auth.js` | 2 | 0 | 1 | 0 | 9 | Sync default/fallback paths (async injected path already exists) |
| `src/auth-rate-limit.js` | 0 | 0 | 0 | 0 | 5 | Sync fallback via default DB; async path exists |
| **Total** | **169** | **21** | **15** | **7** | **211** | **~212 call sites in 9 files; 3 feature modules hold ~190 of them** |

Excluded as intentional: `src/postgres-local-db.js`, `src/postgres-local-worker.js`
(sync test compatibility layer), `src/sqlite-async-*.js` (the async adapter's
own SQLite worker), and `src/postgres-database.js` (already async).

Modules requiring conversion: `server.js`, `src/business.js`,
`src/monetization.js`, `src/admin-bootstrap.js`, startup in `src/db.js`, and the
default-DB fallback in `src/auth.js` / `src/auth-rate-limit.js`. SQLite-only
(retain, do not convert): `src/sqlite-migrations.js`,
`src/auth-token-version-migration.js`.

### Route-level inventory (handler start line : prepare/transaction calls)

`server.js`: `GET /api/listings` (170:4), `GET /api/listings/:id` (211:1),
`POST /api/listings` (231:3), `GET /api/admin/dashboard` (285:6),
`POST /api/admin/reports/:id/review` (334:5), `DELETE /api/admin/users/:id`
(385:5), `POST /api/admin/listings/:id/verify` (416:3), `.../remove` (440:3),
`POST /api/messages` (461:3), `GET /api/messages` (507:1),
`PATCH /api/messages/:id` (538:2), `POST /api/reports` (570:2),
`POST /api/saved-listings/:listingId` (616:4), `GET /api/saved-listings` (636:1).

`src/business.js`: `isMember` (23), `sendOpportunityAlerts` (89),
`sendPropertyAlerts` (121), investment opportunities list/create/interest/orders
(171, 180, 219, 242:6), orders list/cancel/admin review (327, 339, 358:4),
admin verify (471:3), admin external opportunity/property publication
(498, 549), investor alerts get/put (411, 432), investor groups
list/create/get/join (629, 644, 682, 667), posts/proposals/vote/close
(711, 722, 738:3, 767:4), cleaning requests list/create/patch (835, 805, 848:3).

`src/monetization.js`: module-load seeding (56, 72), `allPlans`/`allSettings`
(78, 84), `makeTransaction` (119), `applySuccessfulPayment` (131:10),
advertisements (212), campaigns (222), account (255:5), checkout (300:10),
subscription cancel (397), receipt (414), webhook (441), admin monetization
(477:7), config (545:4), charges (587:4), campaign review/cancel (666, 708),
advertisement cancel (733), admin subscription cancel (748).

## 11. Additional risk register

### Authentication and session compatibility
- JWT validation reloads the user and compares `token_version`; every
  protected route (`requireAuth`, `requireAdmin`) must resolve users from the
  same database the routes mutate, otherwise a role change/removal made via a
  different connection is not seen.
- The async auth connection and sync `src/db.js` connection can both open the
  SQLite file (WAL). Cross-connection transactions are not coordinated.
- Async rate-limit writes happen in response-finish callbacks; failures are
  not visible to the client and need defined logging, not unhandled rejections.
- `token_version` column must exist in the PostgreSQL baseline; the local
  helper is not a production migration.
- Password hashing must stay bcrypt-compatible; existing hashes migrate
  unchanged. Admin bootstrap must not log secrets or reset passwords implicitly.
- Email uniqueness: SQLite `COLLATE NOCASE`/lowercasing behavior must be
  reproduced (lowercase normalization or `citext`/lower() unique index).

### Payment and financial transaction risks
- `applySuccessfulPayment` is one synchronous transaction covering transaction
  status, subscription/campaign/listing entitlement and audit; async version
  must keep it a single `transaction()` with a conditional status update
  (`WHERE status='pending'`) so duplicate webhooks are idempotent.
- Amounts are integer minor/whole units; PostgreSQL columns must be integer or
  `numeric`, never float. `pg` returns `bigint`/`numeric` as strings; normalize.
- Billing reference and receipt uniqueness must be DB constraints.
- Currency (multi-currency, default NGN) must be stored per transaction; no
  implicit conversion in the conversion work.
- Webhook signature verification (`src/payments.js`) must remain before any
  DB work; no provider credentials are touched by this migration.
- Never retry a write after an uncertain commit; reconcile instead.
- `datetime()` comparisons for subscription/campaign expiry need timestamptz
  semantics and UTC boundary tests.

### Other
- Handlers are synchronous Express 4 functions; making them async without
  `asyncHandler` produces unhandled rejections and hung requests.
- Module-load seeding in `src/monetization.js` and `src/db.js` runs on `require`;
  async conversion must move this to an awaited startup step, or tests that
  `require` modules will race.
- `lastInsertRowid` -> `RETURNING id`; `.changes` -> `rowCount`.
- `.immediate()` transactions (5 sites incl. order caps and group votes) imply
  write locks; PostgreSQL needs `SELECT ... FOR UPDATE` or conditional updates.
- SQLite integer booleans and `CURRENT_TIMESTAMP` text vs PostgreSQL boolean
  and timestamptz change JSON output shape; the frontend must see no change.

## 12. Data preservation and migration considerations

- Take a checksummed backup of the SQLite file (including WAL) before any
  rehearsal; never run against the original in place.
- Migrate tables in FK order: users, listings, plans/settings, subscriptions,
  billing transactions, campaigns, investment opportunities/orders/interests,
  investor groups/members/posts/proposals/votes, messages, reports, saved
  listings, cleaning requests, audit log, rate-limit buckets (may be discarded).
- Preserve primary key values and reset identity sequences to `max(id)+1`.
- Report and resolve duplicates (emails, saved listings), orphans, and invalid
  enum/CHECK values before load; no silent row dropping.
- Reconcile row counts, sums of payment amounts by currency, and per-user
  entitlements between source and target; keep a tested restore path.
- Convert booleans (0/1), JSON-in-text metadata (`parseMetadata`), and
  timestamps (UTC) explicitly; keep multi-country/currency codes unchanged.
- Keep SQLite as the default for local development and the existing suite.

## 13. Existing test status (executed for this assessment)

`npm test` (syntax checks plus every `test/*.test.js`) was run read-only on
the current working tree and passed. No database was reset or migrated. The
tests use temporary/local SQLite and the restricted loopback PostgreSQL
compatibility layer only.

## 14. Remaining blockers

1. No single selected async DB instance; `server.js` imports sync `src/db.js`.
2. ~190 sync call sites in `server.js`, `src/business.js`, `src/monetization.js`.
3. No versioned production PostgreSQL migrations (only `POSTGRESQL-SCHEMA-DRAFT.sql`).
4. No isolated real-PostgreSQL integration test job.
5. Production hosting, credentials, TLS and backup policy not yet defined.
