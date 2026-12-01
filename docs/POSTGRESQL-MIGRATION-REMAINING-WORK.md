# PROPINET GLOBAL — PostgreSQL Migration Remaining Work

**Purpose:** Reconcile the Stage 1/2 preparation reports with the current
adapter, its tests, and application callers. This is a status/implementation
roadmap, not another architecture assessment.

## 1. Completed work that must not be repeated

| Requirement | Status | Evidence and boundary |
|---|---|---|
| PostgreSQL adapter foundation | **COMPLETED AND VERIFIED** | `src/postgres-database.js` has production-only URL validation, verified TLS (optional CA), bounded pool/timeouts, readiness checks, parameterized queries, checked-out-client transactions, rollback, uncertain-commit reporting, sanitized errors, release and idempotent pool shutdown. `test/postgres-database.test.js` covers these with a mock pool. Do not rebuild or duplicate this adapter. This is unit/mock verification, not a live PostgreSQL or application-route test. |
| Shared async database contract and placeholder lexer | **COMPLETED AND VERIFIED** | `src/database-contract.js` supplies `query/get/all/run/exec/transaction/close/isReady` expectations, PostgreSQL `?` translation that skips literals/comments/dollar quotes, and generated-ID/result normalization. The PostgreSQL adapter test exercises the shared methods and lexer. Do not redo this design; address only the remaining transaction-lifetime and application-use gaps below. |
| Async SQLite adapter and backend configuration foundation | **COMPLETED AND VERIFIED** | `src/sqlite-async-database.js`, `src/async-database.js`, and `test/async-database.test.js` provide and exercise the worker-backed SQLite contract, explicit environment selection, PostgreSQL configuration validation, and cleanup when initialization fails. Preserve this local/regression path. Production still must not use SQLite. |
| Initial async authentication and rate-limit support | **PARTIALLY COMPLETED** | `src/auth.js` and `src/auth-rate-limit.js` accept/invoke an injected async database, and related auth tests exist. They retain synchronous SQLite fallbacks/defaults, and application startup supplies async SQLite only. Finish this as application conversion; do not reimplement the already-present async branches. |
| Async handler tracking and server shutdown work | **PARTIALLY COMPLETED** | `src/async-handler.js` tracks handlers; `server.js` has startup cleanup, request drain and adapter close logic. It still depends on the synchronous `db` for readiness and always closes it. Adapt existing lifecycle logic when moving to one injected production adapter rather than replacing it wholesale. |
| Stage 1/2 architecture and inventory | **COMPLETED AND VERIFIED** | The two preparation documents exist and capture the target, broad SQLite call-site inventory, schema/data safeguards, test gates and launch criteria. Do not repeat their inventory or produce another assessment. This document corrects implementation status and narrows the next work. |

## 2. Current implementation status and corrections

| Requirement | Classification | Current finding |
|---|---|---|
| Production backend selection by the factory | **PARTIALLY COMPLETED** | `src/async-database.js` recognizes PostgreSQL and validates its configuration, but the server explicitly throws when `DATABASE_BACKEND=postgres`. The factory's PostgreSQL option is not a usable production application path yet. |
| One database instance injected into all application services | **NOT IMPLEMENTED** | `server.js` creates `asyncAuthDatabase` and calls `setSharedDatabase`, but `server.js`, `src/business.js`, and `src/monetization.js` still import/use `src/db.js`; business helpers and most route queries directly call synchronous SQLite. The setter does not convert those lexical `db` references. Startup still opens/closes the synchronous DB. |
| One consistent query formatter | **PARTIALLY COMPLETED** | The shared contract has a SQL-aware placeholder lexer. `src/auth-database.js` also contains a separate regex-based formatter. Keep the shared contract as the source of truth as callers migrate; remove/consolidate the duplicate only when no longer needed. |
| Transaction contract prevents use after callback completion | **COMPLETED AND VERIFIED** | The transaction-scoped query and script methods now reject after callback completion on both commit and rollback paths. `test/postgres-database.test.js` verifies retained handles cannot issue work against the released client. |
| Application routes work on PostgreSQL | **NOT IMPLEMENTED** | PostgreSQL startup is intentionally blocked. Routes in `server.js`, business services and billing continue to use SQLite prepared statements, synchronous transactions, SQLite time functions, result codes and insert IDs. |
| Authentication/admin/rate-limit application conversion | **PARTIALLY COMPLETED** | Async auth and rate-limit paths exist, but synchronous fallbacks/defaults remain; `src/admin-bootstrap.js` and admin routes remain synchronous. Production does not reach these paths with PostgreSQL. |
| PostgreSQL schema and explicit migration runner | **NOT IMPLEMENTED** | `POSTGRESQL-SCHEMA-DRAFT.sql` is a proposal, not an executable approved baseline. SQLite startup migrations remain. No PostgreSQL migration ledger, ordered immutable migrations, checksum verification, advisory lock or operator CLI was found. |
| SQLite-to-PostgreSQL transfer and reconciliation | **NOT IMPLEMENTED** | The SQLite backup utility is not a transfer tool. No importer, preflight, sequence repair or source/target financial reconciliation utility was found. |
| PostgreSQL application/route integration tests | **NOT IMPLEMENTED** | `test/postgres-database.test.js` tests a mock pool; `test/postgres-parity.test.js` concerns the local compatibility adapter, not production `pg`. No app-route integration suite using an isolated real PostgreSQL service was found. |
| CI and production operations gates | **REQUIRES VERIFICATION** | The Stage 2 report records an existing PostgreSQL CI service, but current CI was not re-executed or re-audited here. Regardless, adapter mock tests do not establish that the real PostgreSQL application suite is mandatory. Managed backup/restore, RPO/RTO, provider TLS/network, monitoring and cutover remain release gates, not adapter work. |

### Corrections to the earlier roadmaps

- The adapter, async contract, configuration factory, SQLite async adapter,
  and initial async auth/rate-limit work are present. Roadmap items saying to
  “formalize” or “build” these should be narrowed to closing their identified
  gaps and wiring them into the app.
- The server’s PostgreSQL rejection is not an accidental configuration
  omission: it explicitly prevents unsupported production startup. Do not
  remove this guard until all production callers have been converted and
  tested. PostgreSQL is not currently an application runtime option.
- The current source worktree already contains modified application/test files
  and untracked adapter/tests/documents. Preserve and integrate those changes;
  do not replace them with a clean rewrite. No staging, committing or cleanup
  is authorized by this roadmap.
- A “PostgreSQL adapter test passed” claim must be scoped to mocked pool
  behavior. It is not evidence of real PostgreSQL SQL/schema compatibility.
- Existing readiness/shutdown code is useful but not PostgreSQL-complete:
  readiness checks the legacy DB and shutdown closes it. Reuse its request
  drain and cleanup behavior while removing the dual-database dependency.

## 3. Critical blockers

These are concrete blockers to the relevant implementation/release stage, not
reasons for another broad assessment:

1. **Production application path is blocked by design.** The server throws
   before start for PostgreSQL, while routes still depend on synchronous
   SQLite. Do not enable the backend before all request-path database
   operations and lifecycle wiring are converted.
2. **Transfer scope cannot be finalized without supported source versions.**
   Actual deployed SQLite schema versions/data quality are not known. This
   blocks production transfer rehearsal/cutover, but not schema/route work
   against explicitly supported fixtures.
3. **Current worktree is not clean.** The implementation already present is
   uncommitted. Any implementation must preserve and review those changes in
   place; do not discard, overwrite, stage or commit them without authorization.

The managed PostgreSQL provider, production credentials, host, and RPO/RTO are
not blockers to local implementation stages. They are required before staging
and production operations. No production DB access is appropriate in the
remaining implementation stages described here.

## 4. Stage 1 decision record and completion

The following compatibility choices close the Stage 1 decisions for the
PostgreSQL baseline. They do not alter the SQLite schema or runtime:

- **Timestamps:** PostgreSQL stores instants as `TIMESTAMPTZ`; API serialization
  is explicit UTC ISO-8601 text. SQLite's timezone-less `CURRENT_TIMESTAMP`
  values are interpreted as UTC during transfer; invalid or ambiguous source
  values fail preflight rather than being guessed.
- **Booleans:** PostgreSQL uses native `BOOLEAN`; SQLite keeps its existing
  integer `0/1` values. Queries and row mapping must explicitly bridge the
  dialects.
- **IDs and monetary amounts:** PostgreSQL uses exact `BIGINT`; existing API
  numeric values must remain within JavaScript's safe-integer range. Transfer
  preflight rejects out-of-range IDs or amounts for explicit disposition; no
  rounding or float conversion. Amounts remain in the existing whole currency
  units with the currency code preserved. Totals use exact arithmetic.
- **JSON-shaped legacy columns:** retain as `TEXT` in the initial baseline;
  do not cast to `JSONB` during the migration. Existing parsing/validation
  behavior remains in the application, and any later type conversion requires
  a separately tested migration.

The transaction-lifetime defect is fixed in `src/postgres-database.js`.
`test/postgres-database.test.js` confirms that retained transaction query and
script handles reject after both commit and rollback without issuing another
pool-client query. Validation performed:

- `node test/postgres-database.test.js` — **17 passed, 0 failed**.
- `node test/async-database.test.js` — **46 passed, 0 failed**; includes the
  existing async SQLite contract and cleanup regressions.

No schema, migration, production configuration, or application route was
changed. Existing PostgreSQL startup remains intentionally blocked.

## 5. Remaining work in implementation order

Stages below are future implementation work. Run isolated tests as part of
their authorized implementation stages.

| Order | Remaining stage | Exact acceptance criteria |
|---:|---|---|
| 1 | **Close schema/interface decisions and transaction lifetime** | **COMPLETED.** Compatibility decisions are recorded above. Retained handles reject after commit/rollback. Adapter suite: 17 passed; async SQLite suite: 46 passed. |
| 2 | **Approve PostgreSQL schema baseline and explicit migration runner** | Baseline matches all approved current tables, keys, FKs, delete actions, checks and indexes; every migration is ordered and immutable with recorded checksum; concurrent runners serialize using a database lock; checksum drift/incompatible version fails closed; failures have documented repair/retry behavior; command is operator-only; normal API startup never applies migrations. Empty-baseline, upgrade, lock, drift and injected-failure tests pass against isolated PostgreSQL. |
| 3 | **Complete application database injection and authentication/admin conversion** | Exactly one selected DB is initialized before requests and injected into auth, rate limits, bootstrap and admin routes. Remove sync fallbacks from production use; retain SQLite explicitly for dev/regressions. Registration, login, token version, role reload, duplicate-email races, rate-limit concurrency, bootstrap and last-admin protection pass route-level tests on PostgreSQL and existing SQLite tests. Startup fails before listen for invalid config/unavailable DB; readiness and shutdown use/close the selected adapter once and drain requests. |
| 4 | **Convert core marketplace/server routes** | No synchronous SQLite query remains in server request paths. Listings, filters/search, expiry/featured maintenance, create/moderation, reports, messages/enquiries and saved listings preserve existing HTTP status/payload, ownership/admin checks, country/currency and price values. State/audit writes are atomic; parameterized SQL and route parity tests pass on both supported backends. |
| 5 | **Convert investor, group and service workflows** | Opportunities, interests, order caps/review/cancel, alert preferences, groups/membership/posts/proposals/votes and cleaning transitions are async and use transaction-scoped handles. Unique/capacity/state invariants are database-enforced and concurrency tests prove no oversubscription, duplicate effect, unauthorized transition or vote/close race. Existing nonfinancial business behavior and API responses remain unchanged. |
| 6 | **Convert billing, subscriptions, campaigns and webhook fulfillment** | All monetization operations and initialization use the selected async DB; no module-load synchronous seeding. Provider signature verification remains before mutation. Payment status, receipt, entitlement/campaign and audit are atomic and idempotent under duplicate/concurrent delivery; exact amount/currency/provider/reference is verified; injected failure and uncertain-commit tests show no false success or automatic unsafe retry. No real payment/network operation is used. |
| 7 | **Implement and rehearse data transfer/recovery** | Supported source versions are explicitly enumerated. Read-only, WAL-consistent snapshots and preflight reject unknown/bad data; import preserves IDs, hashes, roles, country/currency, timestamps, order/payment/audit history and null semantics. Reconciliation covers counts, constraints, sequences and financial totals with zero unexplained differences. Isolated restore and restart/recovery rehearsal pass; source is never modified. |
| 8 | **Require PostgreSQL CI and staging/launch evidence** | CI has a required isolated real-PostgreSQL application suite with no silent skip and safe target guards, while all SQLite regressions remain required. Staging proves TLS/private networking, least privilege, pool budget, secret isolation, monitoring, backups/PITR, restored backup, RPO/RTO and rollback. Release owner explicitly approves cutover. |

## 6. Recommendation: next actionable implementation stage

Proceed next with **Stage 2: implement the approved PostgreSQL schema baseline
and explicit migration runner**. The compatibility decisions and adapter
transaction-lifetime issue are closed for this stage. Keep the existing
PostgreSQL-startup guard in place until the application callers are converted
and tested. No production migration is authorized by this roadmap.

No database connection, migration, deployment, commit or push was performed.
Existing worktree changes remain preserved.
