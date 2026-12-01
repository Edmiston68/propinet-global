# PROPINET GLOBAL PostgreSQL integration plan

**PostgreSQL planning document; not a deployment runbook.** Some inventories
describe the stage when they were written and may not reflect subsequent work.
For current deployment requirements, use
[PRODUCTION-DEPLOYMENT-GUIDE.md](./PRODUCTION-DEPLOYMENT-GUIDE.md).

**Current stage:** asynchronous database foundation exists, but application
integration is not complete. This is a staged implementation and migration
plan only. It is not an executable migration, and no production database was
connected to, modified, or migrated.

## A. Current database architecture

- [src/db.js](./src/db.js) remains the application database entry point. It
  opens synchronous `better-sqlite3` by default, creates the schema, applies
  SQLite migrations, bootstraps the administrator, seeds sample listings, and
  exports the synchronous database object. When explicitly configured for
  local test use, it builds the schema through the restricted synchronous
  adapter.
- [src/postgres-database.js](./src/postgres-database.js) is the async
  PostgreSQL pool adapter: configuration validation, TLS, parameterized
  queries, client-bound transactions, readiness, generic errors, and pool
  shutdown. It verifies connectivity only; it does not create application
  tables or run migrations.
- [src/async-database.js](./src/async-database.js) selects and initializes an
  async adapter. `server.js` uses it for the async SQLite connection shared by
  authentication, rate limiting, and the public single-listing detail route
  for SQLite operation, including the current production SQLite path. Most
  other application routes still use synchronous SQLite.
- [src/sqlite-async-database.js](./src/sqlite-async-database.js) runs SQLite
  operations in a worker thread and serializes access/transactions. It uses
  SQLite syntax and is not a synchronous API shim or PostgreSQL SQL
  translator.
- [src/postgres-local-db.js](./src/postgres-local-db.js) and
  [src/postgres-local-worker.js](./src/postgres-local-worker.js) remain the
  explicitly local/test-only synchronous compatibility adapter. Its
  loopback and `propinet_test_*` safeguards must not be weakened or reused for
  production.
- `better-sqlite3`, `pg`, and `pg-connection-string` already exist in
  `package.json`; no dependency addition is required for the planned adapter
  integration.

PostgreSQL remains unavailable to application startup: `server.js` rejects
`DATABASE_BACKEND=postgres` until the remaining database callers are
integrated. The factory validates PostgreSQL configuration and the adapter
verifies connectivity when called, but neither makes PostgreSQL a supported
application backend.

## B. Remaining synchronous SQLite dependencies

### Direct database consumers

| Component | Current database-dependent behavior | Async refactoring needed |
|---|---|---|
| [server.js](./server.js) | Health route; auth register/login/me/logout; listing list/detail/create; admin dashboard, report moderation, user removal, listing verify/remove; messages, reports, saved listings. | Convert route handlers and auth middleware to async; await database reads/writes; use returned IDs/row counts; preserve HTTP responses and audit atomicity. Listing reads currently perform expiry/featured maintenance writes. |
| [src/auth.js](./src/auth.js) | User registration, login and reload; `requireAuth` rechecks current role/admin/token version on every protected request. | Async reads/inserts and Express 4 async middleware error forwarding. Keep current JWT invalidation semantics; no server-side session table exists. |
| [src/auth-rate-limit.js](./src/auth-rate-limit.js) | Synchronous auth-rate writes/counts/cleanup, including response `finish` callbacks. | Atomic async upsert and count; define awaited handling for finish-time updates, error reporting, expiration cleanup, and rate-limit behavior under concurrency. |
| [src/business.js](./src/business.js) | Opportunities, interests/orders, review, investor alerts, external listing/opportunity publication, investor groups/posts/proposals/votes, cleaning requests. | Convert all routes and helper reads; preserve ownership and state checks; use transactions/constraints for target reservations, order uniqueness, and voting. |
| [src/monetization.js](./src/monetization.js) | Plan/settings seeds and reads; checkout/invoices, subscriptions, receipts, campaign lifecycle, admin charges/configuration, revenue reports, webhook fulfillment. | Move module-load seeding to awaited initialization; convert handlers; keep payment transition, entitlement, and audit updates atomic and idempotent. |
| [src/admin-bootstrap.js](./src/admin-bootstrap.js) | Synchronous lookup/hash/bootstrap and transactional admin changes called by startup. | Convert to explicit awaited bootstrap after schema is ready; preserve fail-closed administrator policy. |
| [src/db.js](./src/db.js) | SQLite file setup, WAL/FK pragmas, schema transaction, migration, admin and sample seeds, local schema extraction/close. | Separate backend-specific initialization; never run production schema migrations implicitly; retain SQLite and local test paths. |
| [src/sqlite-migrations.js](./src/sqlite-migrations.js) | SQLite pragmas, introspection, ALTERs, backfills, indexes, synchronous transaction. | Keep SQLite migrations for SQLite. Create a separate versioned PostgreSQL migration runner; do not try to reuse SQLite DDL migrations. |
| [src/auth-token-version-migration.js](./src/auth-token-version-migration.js) | SQLite introspection plus a narrow PostgreSQL ALTER helper used by tests. | Fold auth column into PostgreSQL baseline/ordered migration; leave SQLite helper intact. |

`src/payments.js` does not directly query the database; its provider
initialization and webhook signature behavior is called by
`src/monetization.js`. `app.js` is the browser client and must remain
unchanged. No frontend or `dist` modifications are part of database
integration.

### SQLite-specific API the callers currently depend on

Synchronous `.prepare().get/all/run()`, question-mark bind markers,
`lastInsertRowid`, `.changes`, `db.transaction()` closures and `.immediate()`,
`db.exec()`, `db.pragma()`, `sqlite_master`, SQLite `datetime()`, integer
booleans, SQLite constraint error codes, module-load work, and SQLite
timestamp defaults are all current compatibility dependencies. The async
contract must use awaited `query(sql, parameters)`, `rows`, `rowCount`,
`INSERT ... RETURNING`, and explicit `transaction(async tx => ...)`. SQL
placeholder/dialect conversion must be deliberate per backend; renaming
methods is not sufficient.

### Stage 3B Step 5 initial conversion

The read-only `GET /api/listings/:id` handler now uses the shared database
helper and async SQLite contract. This first slice has no transaction or
write side effects. Listing collection/creation, administration, messages,
reports, saved listings, and the business/monetization listing callers remain
on their existing synchronous paths; the PostgreSQL startup guard remains in
place.

## C. Refactoring sequence and invariants

1. Define and test one async contract for SQLite and PostgreSQL; document
   placeholder dialect and result mapping. Do not silently rewrite SQL strings
   or expose synchronous database operations to request handlers.
2. Separate connection initialization, schema migration, data seeding, and
   request serving. Require database readiness before the server listens.
   `GET /api/health` currently checks only process health; decide whether it
   remains liveness and add a separate readiness check.
3. Convert auth, authorization, token-version checks, and rate limiting first.
   Preserve role reload, token revocation, unique-email handling, and rate
   limit bounds; ensure async middleware forwards failures through
   `asyncHandler`.
4. Convert listings, admin, messages, reports, and saved listings. Keep audit
   rows in the same transaction as the state change they describe.
5. Convert investor, group, and cleaning workflows. Use PostgreSQL row locks
   or conditional writes to prevent target over-reservation, duplicate open
   orders, conflicting review/vote transitions, and permission races.
6. Convert monetization and payment fulfillment last. Keep webhook processing
   idempotent under duplicate/concurrent delivery. Treat uncertain commits as
   unknown and do not retry writes automatically.
7. Convert bootstrap/seed operations to explicit awaited, idempotent actions.
   Ensure admin creation and sample data remain consistent with intended
   deployment policy.
8. Add bounded graceful shutdown: stop accepting requests, drain in-flight
   work, then await adapter `close()`. Preserve generic client errors and
   sanitized operational logs.
9. Run the full SQLite regression suite at every slice; keep local PostgreSQL
   adapter environment restrictions unchanged. Do not switch production
   selection until a separately approved release.

### Product/data boundary

- **Authentication/sessions:** JWTs are stateless; `users.auth_token_version`
  is checked against the database for protected routes. There is no session
  table to migrate.
- **Properties/transactions:** property records use generic listing types such
  as sale/rent/lease. Enquiry and saved-listing tables exist; there is no
  property closing, lease execution, escrow, or rent-collection record.
- **Investments:** opportunities, interests, and orders exist. Orders are
  non-binding; there are no funded contributions, allocations, units, or
  payouts.
- **Cleaning/mechanics/services:** cleaning requests exist. Mechanics,
  builders, engineers, technicians, cleaners, vehicles, and machinery use
  roles or generic listing types, not provider-profile or generalized booking
  tables. Do not fabricate these records during migration.
- **Payments:** billing transactions, subscriptions, ad campaigns, and
  promotional campaigns exist. Preserve references, provider IDs, statuses,
  amounts and metadata. No real payment action is authorized by this plan.
- **Notification/activity:** email/SMS delivery exists, but there is no
  persisted notification inbox or general user activity table. Only
  `admin_audit_log` is present.

## D. PostgreSQL migration artifacts required

Keep PostgreSQL migrations distinct from SQLite migrations. Before
implementation, establish an ordered, immutable naming/checksum convention.
Suggested initial files:

1. `migrations/postgres/0001_schema_baseline.sql` — current 23-table
   application schema, exact keys, unique/check constraints, foreign-key
   delete rules and indexes.
2. `migrations/postgres/0002_auth_token_version.sql` — only if the final
   baseline intentionally represents an older deployed schema without the
   existing auth column; do not duplicate it in the baseline and migration
   path.
3. `migrations/postgres/0003_query_supporting_indexes.sql` — only indexes
   approved after query-plan review; may be merged into baseline for new
   databases.
4. `migrations/postgres/README.md` — operator invocation, locking, backup,
   checksum/version ledger, failure/repair, permissions, and restore rules.
5. A separately invoked migration runner and a migration ledger table managed
   by that runner. Runner must take an advisory lock, apply each migration
   transactionally when PostgreSQL supports it, record immutable checksums,
   refuse changed/applied migrations, and never run automatically on API
   startup.

These are required future artifacts, not created or run as part of this
preparation. Review [POSTGRESQL-SCHEMA-DRAFT.sql](./POSTGRESQL-SCHEMA-DRAFT.sql)
against each actual deployed SQLite version before converting it into a
baseline. Do not include proposed-only schema sections without product
authorization.

## E. Data-preserving SQLite migration process

1. **Inventory:** determine exact SQLite schema/version from `sqlite_master`,
   `PRAGMA table_info`, indexes, FK lists, `user_version` if used, and migration
   history. Record source app version, database size, WAL state, integrity
   check, and row counts. Do not assume every deployment has the current
   schema.
2. **Back up:** quiesce writes or use a specifically tested consistent
   snapshot. Use SQLite online backup or an equivalent WAL-aware procedure;
   checksum and encrypt the backup, restrict access, and restore a copy before
   testing.
3. **Preflight:** validate a sanitized/authorized copy against the PostgreSQL
   mapping. Detect exact and normalized email collisions, duplicate unique
   keys, orphaned FKs, invalid flag values, unsupported statuses, missing
   listing provenance, malformed JSON text, and out-of-range numeric values.
   Produce a report and require operator decisions; never merge/drop/repair
   ambiguous account/property/payment data automatically.
4. **Map/import:** use stable explicit IDs and dependency order across all 23
   tables. Preserve all original monetary values and units, currency, statuses,
   timestamps, nullable values, auth versions, audit history, and provider
   references. Preserve FK delete semantics, unique and partial indexes,
   checks, and set each PostgreSQL identity sequence above the imported
   maximum. Keep SQLite source read-only and use no unreviewed dual writes.
5. **Verify:** compare row counts per table; PK/unique constraints; every FK
   and orphan count; indexes/checks; sequence next values; role/admin/token
   state; status and flag distributions; timestamps; exact financial totals
   by type/currency/status; billing/provider references; and representative
   application-visible records. Save machine-readable source/target difference
   output, resolve every discrepancy, then test API reads/writes on the
   isolated target.
6. **Cutover:** only after repeatable staging rehearsals, signed
   reconciliation, tested restore, approved maintenance window, and owner
   authorization. Capture a final consistent SQLite backup; switch through a
   reviewed release/config process. No production migration is part of this
   stage.
7. **Rollback:** preserve the quiesced original and verified backup in
   read-only retention. If PostgreSQL accepts writes, stop traffic and
   explicitly reconcile them before any SQLite rollback; never revert to a
   stale copy and discard accepted changes. Restore tests go to a new isolated
   target, never over production.

## F. Isolated PostgreSQL integration test plan

Use a dedicated PostgreSQL database and schema with names matching the
existing `propinet_test_*` isolation policy and a loopback-only target. Test
configuration must reject production/deployment markers, remote hosts, and
non-test names before connecting. Never reset/drop a database based only on a
caller-supplied URL. PostgreSQL tests should be explicitly opt-in locally and
required in CI with a controlled isolated service; report skipped tests
explicitly.

- Adapter: connect/readiness, bound query parameters, TLS validation settings,
  shared `DatabaseError`, transaction commit/rollback, connection loss,
  uncertain commit, no retry, release, shutdown.
- Schema runner: baseline on empty DB, ordered upgrades from supported SQLite
  schema copies, lock contention, checksum drift refusal, retry after
  transactional failure, no implicit startup migration.
- Auth: registration/login, duplicate and concurrent email registration,
  token-version logout, role/admin reload and deleted account behavior.
- Listing/API: create/list/detail/moderate/search/filter/save/enquiry/report
  and ownership/admin paths.
- Investors/groups: interest uniqueness, target-boundary and concurrent
  orders, review/cancel transitions, membership/voting permissions and
  concurrent group operations.
- Services: cleaning request ownership/status lifecycle; do not assert
  unsupported mechanics/provider booking flows.
- Payments: synthetic signed webhook only, atomic invoice/entitlement/audit,
  duplicate/concurrent idempotency, exact amount/currency and receipt ownership;
  no provider network call or real credential.
- Failure/concurrency: pool exhaustion, timeouts, disconnect during read/write,
  transaction rollback, last-admin race, rate-limit race, and restart/recovery.
- SQLite regression: all current tests remain required; local adapter tests
  retain their safety assertions and do not establish production adapter
  integration.

Current PostgreSQL tests are local schema/parity/security tests plus Stage 1
mock tests. They do not prove application use of the async adapters or
production-provider connectivity. The three existing integration skips
requiring `TEST_POSTGRES_URL` and `TEST_POSTGRES_DATABASE` are not passing
PostgreSQL evidence.

## G. Security and operational requirements

- Keep `DATABASE_URL` and optional CA material only in backend secret storage;
  exclude them from frontend variables, static bundles, responses, and logs.
- Keep TLS certificate verification enabled. Confirm the provider's actual
  chain and hostname work with Node trust roots or a supplied valid CA; do not
  weaken verification to accommodate an incompatible endpoint.
- Use a private database route and least-privilege app/migration roles.
  Separate migration credentials from runtime credentials.
- Use query parameters for values. Identifiers/order-by fragments must be
  allowlisted; parameter binding does not quote identifiers.
- Preserve generic public errors, sanitized log messages, bounded timeouts,
  pool sizing per total replicas, and explicit handling for uncertain writes.
- Keep health/liveness separate from database readiness. On shutdown, stop
  accepting requests and drain in-flight requests before closing the pool.
- Back up and restore in a separate failure domain; define RPO/RTO, retention,
  alert owner, and restore cadence. A migration is not authorized by successful
  test results.

## Current status and blockers

- Existing feature routes still use synchronous SQLite `src/db.js`. Startup
  additionally initializes an async SQLite connection shared by authentication
  and auth-rate-limit services in local development or when SQLite is explicitly
  selected. PostgreSQL startup remains rejected, and feature callers have not
  been converted.
- No PostgreSQL baseline/runner or SQLite data export/import utility exists.
- No Stage 3 integration test has exercised application routes through the
  Stage 1 async pool adapter against a real isolated PostgreSQL database.
- Auth/business/monetization/payment conversions, concurrent invariant
  protection, lifecycle wiring, provider TLS verification, migration and
  restore rehearsal, CI enforcement, and operator approval remain blockers.
- SQLite and its existing regression tests must remain supported.

**Stop point:** this plan does not authorize or perform a live migration,
production configuration change, deployment, DNS change, credential change,
or commit.
