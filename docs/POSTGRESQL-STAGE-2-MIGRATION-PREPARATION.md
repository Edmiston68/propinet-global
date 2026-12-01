# PROPINET GLOBAL — Stage 2 PostgreSQL Migration Preparation

**Status:** Read-only preparation and verified static inventory. No application
code, adapter, environment, database, deployment, or external account was
changed. This document does not authorize implementation, migration, or launch.
**Target:** Netlify static frontend → separately hosted Express API → managed
PostgreSQL. SQLite remains the controlled development and regression-test
backend, not the permanent production database.

The Stage 1 architecture decision and broad acceptance gates are in
[`POSTGRESQL-STAGE-1-ARCHITECTURE.md`](./POSTGRESQL-STAGE-1-ARCHITECTURE.md).
This document adds the detailed call-site, schema and migration preparation
needed before any implementation stage.

## 1. Existing database architecture

- [`server.js`](../server.js) imports the synchronous
  [`src/db.js`](../src/db.js) database and explicitly rejects
  `DATABASE_BACKEND=postgres`. It also initializes an asynchronous database for
  authentication, rate limiting, and selected reads. Most route modules still
  use the synchronous connection.
- [`src/async-database.js`](../src/async-database.js) selects and initializes
  an adapter. Production currently requires explicit backend selection, but
  SQLite remains selectable and PostgreSQL selection is not wired through the
  application.
- [`src/database-contract.js`](../src/database-contract.js) defines an async
  query contract plus `get`, `all`, `run`, and `exec` convenience methods. It
  translates `?` placeholders for PostgreSQL and can infer insert IDs from
  `RETURNING id`. This is a starting point, not yet a sufficient application
  repository abstraction. Its lexer and result normalization need dedicated
  compatibility tests and explicit parameter-count validation before broad
  reliance.
- [`src/sqlite-async-database.js`](../src/sqlite-async-database.js) implements
  the contract using a worker, mutex, SQLite transaction commands and instance
  lock. [`src/sqlite-async-worker.js`](../src/sqlite-async-worker.js) owns
  `better-sqlite3`, WAL/FK pragmas and query execution.
- [`src/postgres-database.js`](../src/postgres-database.js) owns a `pg.Pool`,
  validates production configuration/TLS, binds transaction callbacks to a
  checked-out client, and provides readiness, sanitized error wrappers and
  pool shutdown. Its adapter tests do not establish application route parity.
- [`src/auth-database.js`](../src/auth-database.js) is an auth-focused adapter
  helper with a second placeholder formatter. It is not safe to treat as a
  universal SQL translator; its basic `?` replacement does not account for
  SQL quoting/comments.
- [`src/postgres-local-db.js`](../src/postgres-local-db.js) and
  [`src/postgres-local-worker.js`](../src/postgres-local-worker.js) provide a
  restricted synchronous local/test SQLite-schema compatibility adapter.
  They are not the `pg` production adapter and must remain isolated.
- [`src/sqlite-migrations.js`](../src/sqlite-migrations.js) applies schema
  changes at SQLite startup. [`src/auth-token-version-migration.js`](../src/auth-token-version-migration.js)
  contains a SQLite migration and a narrow helper for local PostgreSQL tests.
  Neither is a production migration runner.
- [`src/admin-bootstrap.js`](../src/admin-bootstrap.js) and plan/settings
  initialization in [`src/monetization.js`](../src/monetization.js) perform
  synchronous database work during initialization/module load.

**Architectural invariant for eventual conversion:** exactly one selected
application adapter is initialized before listening and injected into all
database-dependent services. A transaction callback must use only its supplied
transaction-bound handle. Production must fail closed on PostgreSQL
configuration/connectivity/schema incompatibility and must never open or fall
back to SQLite.

## 2. Database operation inventory and PostgreSQL mapping

This is the complete set of application modules found by static inspection to
open or receive the application database, issue database operations, or
perform database schema/lifecycle work. The operation groups below cover their
routes and helper operations. The inventory includes read routes that also
perform writes.

| Area and files | Current operations / SQLite-specific behavior | Eventual async mapping and critical invariants | Risk / effort |
|---|---|---|---|
| **Server startup and routes** — `server.js`, `src/db.js`, `src/async-database.js`, `src/async-handler.js` | Startup opens sync DB, runs schema/migrations/admin/sample seeds, initializes async SQLite and wires shared DB references. Routes: `GET /api/listings` (expiry and feature cleanup writes + list query), `GET /api/listings/:id` (already async helper), `POST /api/listings` (insert, audit, read-back); admin dashboard, report review, user deletion, listing verify/remove; messages create/list/update; reports; saved-listing toggle/list. Uses `prepare/get/all/run`, `lastInsertRowid`, `.changes`, `db.transaction`, SQLite `datetime()`, integer flags. | Construct database once; inject it before auth/router creation. Make handlers async via the established Express 4 async error mechanism. Map reads to `query/all`, single reads to `get`, inserts with dependent work to `transaction(tx => ...)` and `RETURNING id`. Keep audit with its state mutation. Make listing-expiry maintenance explicit and bounded rather than hiding unrelated writes in a public read. Preserve HTTP status/body and frontend API shape. | **XL / critical** |
| **Authentication and rate limiting** — `src/auth.js`, `src/auth-rate-limit.js`, `src/admin-bootstrap.js` | Registration/login, user reload, token revocation and auth middleware; rate limit upsert/count/cleanup and `finish`-event failure/reset; administrator bootstrap, demotion/rotation. Current auth can use async DB but has synchronous fallback; rates/bootstrap default to sync DB. Uses SQLite result codes and `bcryptjs` synchronous bootstrap hashing. | Inject same async DB. Registration must rely on unique normalized email and map PostgreSQL unique violation to existing API conflict/validation behavior (including concurrent registration). Preserve bcrypt hashes, token version, role/admin reload and logout semantics. Rate-limit increments must be atomic, correctly windowed and safe under concurrency; persistence errors from response-finish work must be logged/observed without unhandled rejections. Bootstrap must be awaited and transactional after schema check, not an implicit migration. | **XL / critical** |
| **Property and marketplace routes** — `server.js`, listing-related helpers in `src/business.js`, `src/monetization.js` | Listings cover sale/rent/lease, development, vehicle/machinery, builders/engineers/mechanics/technicians/cleaning. Queries include active-listing filters, premium-plan subqueries, `datetime()` expiry comparisons, create/moderate/read; messages, reports and saved listings. | Keep all original country codes, listing currencies, integer price units and public response properties. Parameterize values; allowlist any dynamic filter/order expressions. Preserve owner checks, external/sample rules, indexes and cascades. Use DB transactions for state plus audit; notifications happen after durable writes, not inside long DB transactions. | **XL / critical** |
| **Investor opportunities/orders/alerts** — `src/business.js` | Opportunity create/read, interest insert, order capacity sum and insert, cancel/review, investor alert preferences upsert, external opportunity/property publishing and investor notification recipient reads. Uses sync SQLite transaction, `.immediate()`, `lastInsertRowid`, `.changes`, `SQLITE_CONSTRAINT_UNIQUE`, `ON CONFLICT`. | Use a transaction and row-level serialization/conditional updates for opportunity target reservations; maintain one-open-order uniqueness with a PostgreSQL partial unique index. Keep interest uniqueness, review transition and audit atomic. Convert unique/FK errors through named constraints, never backend message matching. Monetary amounts remain exact integers/NUMERIC as product semantics require; never float. | **XL / critical** |
| **Investor groups** — `src/business.js` | Group create+owner membership; join; group/member/post/proposal reads/writes; vote upsert; proposal close and majority tally. Membership checks currently use sync helper; vote/close use `.immediate()`. | Make all helper reads async and transaction-bound. Keep membership and proposal permissions, unique membership/vote keys and vote update semantics. Serialize close-vote against concurrent votes (row lock or conditional state transition) so a late vote cannot be omitted or accepted after close. Group voting remains non-financial. | **L–XL / high** |
| **Cleaning and other business services** — `src/business.js` | Cleaning request create/list, provider acknowledge/decline and requester completion. Other professional/mechanic/vehicle/machinery records use generic listings; no separate booking tables were found. | Preserve requester/provider ownership and allowed status transitions, completion timestamp, and the distinction between service request and booking/payment. Make check-and-update atomic to prevent concurrent conflicting state changes. | **L / high** |
| **Billing, subscriptions, advertisements, payments** — `src/monetization.js`, `src/payments.js` | Module-load plan/settings seed; catalogs/account and expiry; checkout/invoice, admin configuration/charges; subscription, advertisement and campaign cancellation/review; receipts and webhook reconciliation. Payment helpers themselves perform provider initialization/signature verification, not DB operations. Webhook currently reads invoice and then runs synchronous fulfillment transaction. Uses `datetime()`, `.changes`, and DB transaction. | Move seeds to explicit awaited idempotent initialization (or migration-managed seed data with clear ownership). Use atomic transitions with `WHERE status IN (...) RETURNING`; lock/recheck referenced invoice and entitlement rows within the same transaction. Keep signature validation before DB access; exact reference/provider/amount/currency match; one receipt/entitlement/audit on concurrent duplicate delivery. Never automatically retry an unknown commit; return a retryable webhook failure and reconcile safely. External checkout/network calls must not hold a DB transaction open; persist attempt outcome explicitly. | **XL / financial critical** |
| **Notifications and supporting services** — `src/notifications.js`, `currency-data.js`, `phone-data.js` | No direct DB access in notifications/currency/phone helpers. Business modules query subscriber/preferences/listing data then perform email/SMS or external FX requests. | Keep providers outside DB transactions. Preserve after-commit behavior; if reliable retries are required, separately design an outbox with product/ops approval rather than adding hidden delivery behavior during DB conversion. No credentials in SQL errors/logs. Preserve currency as stored; exchange values remain estimates only. | **M / medium** |
| **Schema/bootstrap/migration/backup** — `src/db.js`, `src/sqlite-migrations.js`, `src/auth-token-version-migration.js`, `src/sqlite-async-database.js`, `src/sqlite-async-worker.js`, `src/sqlite-instance-lock.js`, `src/postgres-local-db.js`, `src/postgres-local-worker.js`, `scripts/backup-sqlite.js` | SQLite schema DDL, `pragma`, `sqlite_master`, WAL, filesystem sidecar lock, local schema translation, migration backfills and online backup. | Retain SQLite-only paths for controlled dev/tests and source export. Author distinct PostgreSQL migration files/runner and PostgreSQL operational backup policy. Do not copy the local SQL translator into the production path. Source SQLite extraction must be read-only and WAL-consistent. | **XL / high** |

### Mapping rules for every operation

| Existing behavior | Async PostgreSQL interface |
|---|---|
| `prepare(sql).get(...values)` | `await tx.get(sql, values)` / `await db.get(...)`, or `query` and `rows[0]`. |
| `prepare(sql).all(...values)` | `await tx.all(sql, values)` / `await db.all(...)`; preserve ordering and aliases. |
| `prepare(sql).run(...values)` | `await tx.run(sql, values)` or `query`; explicitly inspect `rowCount`. |
| `lastInsertRowid` | `INSERT ... RETURNING id`; normalize safe integer/bigint at repository boundary without precision loss. |
| `.changes` | PostgreSQL `rowCount`; check affected rows for compare-and-set state transitions. |
| `db.transaction(fn)` / `.immediate()` | `await db.transaction(async tx => { ... })`; all reads/writes in callback use `tx`. Use row locks or atomic updates for invariants formerly protected by SQLite write locking. |
| SQLite unique/constraint codes | Named PostgreSQL constraints/SQLSTATE mapped to stable domain errors. Do not return driver text or classify from fragile message substrings. |
| `datetime()` / text timestamps | Choose canonical UTC timestamp storage/serialization and update SQL explicitly. Test null, boundary, timezone, ordering and JSON compatibility. No implicit local-time assumptions. |
| SQLite `0/1` flags | Choose PostgreSQL `BOOLEAN` with explicit mapping or an intentionally documented integer compatibility type. Audit all `= 0/1`, writes, aggregates, JSON and JS truthiness before selection. |
| `ON CONFLICT` | Keep only where conflict target and semantic behavior are explicit; test `RETURNING` and row count for no-op/upsert cases. |
| `PRAGMA`, `sqlite_master`, `db.exec` schema scripts | SQLite-only setup. PostgreSQL schema introspection belongs in the explicit migration/verification tool, never a request path. |

## 3. Schema compatibility assessment

The current application schema defines **23 tables**. This list was read from
the application DDL in `src/db.js`, not inferred from a live database. No
database contents, live schema, or production connection were inspected.

| Table | Primary/unique keys and relationships | PostgreSQL compatibility points |
|---|---|---|
| `users` | `id`; unique `email` | Email is lowercased by auth code; confirm all historic rows and enforce consistent case-insensitive uniqueness. Password hashes and `auth_token_version` must be preserved. Flags are SQLite integer. |
| `listings` | `id`; `owner_id → users` `ON DELETE SET NULL` | Generic record for property/professional/equipment offers; preserve country/currency, sample/external/source attributes and `is_verified/is_featured/is_sample/is_external`. |
| `messages` | `id`; `listing_id → listings` cascade; nullable `sender_id → users` set null | Preserve historical sender name/email, status checks and enquiry ownership joins. |
| `reports` | `id`; nullable listing/reviewer FKs set null | Legacy migrations add title/status/review/resolution fields; reconcile actual versions and nullable timestamps. |
| `auth_rate_limits` | `bucket_key` PK; window index | Attempts and millisecond epoch are integers; upsert/reset must be atomic and time-window behavior equivalent. |
| `saved_listings` | `id`; unique `(user_id, listing_id)`; both FKs cascade | Toggle must be race-safe; do not rely on select-then-insert alone. |
| `investment_opportunities` | `id`; nullable owner FK set null | Amounts, statuses, source verification and external flags; no payment allocation is represented. |
| `investor_alert_preferences` | `user_id` PK/FK cascade | Integer `email_enabled`, optional amounts, delimited text location/type filters. Preserve current API semantics; schema normalization is a separate approved product change. |
| `investment_interests` | `id`; unique `(opportunity_id, user_id)`; FKs cascade | Duplicate-interest conflict maps to existing 409 behavior. |
| `investment_orders` | `id`; FKs to opportunity/user cascade, reviewer set null | Positive integer amount and status check; partial unique index allows only one submitted/approved order per opportunity/user. |
| `investor_groups` | `id`; owner FK cascade | Status and owner permissions; deleting owner cascades group, membership and group content via their FKs. Confirm that this deletion behavior is intended for data preservation. |
| `investor_group_members` | composite PK `(group_id, user_id)`; both FKs cascade | Role and join time; owner membership is separately inserted during group creation and must be atomic. |
| `investor_group_posts` | `id`; group/user FKs cascade | Preserve author and chronological ordering. |
| `investor_group_proposals` | `id`; group/author FKs cascade | Optional integer amount; no CHECK currently constrains status or amount. Review whether new constraints are compatible with existing values before adding them. |
| `investor_group_votes` | composite PK `(proposal_id, user_id)`; both FKs cascade | Vote CHECK support/oppose; upsert must serialize with proposal closing. |
| `cleaning_service_requests` | `id`; listing/requester FKs cascade | `completed_at` added by migration; status lifecycle currently enforced mostly in application code. |
| `admin_audit_log` | `id`; nullable actor FK set null | Details are JSON-encoded text in current application, not a declared JSON type. Preserve exact historical values and audit writes transactionally. |
| `monetization_plans` | `plan_key` PK | Benefits JSON text; prices integer and currency code. |
| `monetization_settings` | `setting_key` PK | Numeric setting values stored as text; current reader converts with `Number`. |
| `billing_transactions` | `id`; unique `reference`, unique nullable `receipt_number`; user FK restrict | Amount integer whole units; currency, provider/status, metadata JSON text, consent/provider/payment timestamps. Critical financial history: no rounding, currency conversion or row dropping. |
| `subscriptions` | `id`; FKs to user (restrict), plan, transaction | `auto_renew` constrained to zero; date strings; no unique constraint currently limits multiple entitlements per transaction. Preserve and test actual behavior. |
| `ad_campaigns` | `id`; FKs to user/listing/transaction (restrict on user/listing) | Advertisement type CHECK; transaction is not currently unique. Status/date indexes and feature synchronization must remain correct. |
| `promotional_campaigns` | `id`; user FK restrict; unique nullable transaction FK | Placement/status checks; campaign/payment state must be atomic and duplicate-safe. |

Current declared indexes include the rate-limit window index, reports status/
created, billing user/created and status/type, subscriptions user/status/ends,
ad listing/status/ends, promotional status/ends, and the partial unique open
investment-order index. Additional FK/query indexes should be evaluated by
query plans, not added blindly. The DDL contains 23 tables and these indexes;
the deployed DB version and whether every historical DB received all migrations
are unknown.

### Schema draft review and unresolved design choices

[`POSTGRESQL-SCHEMA-DRAFT.sql`](../POSTGRESQL-SCHEMA-DRAFT.sql) is explicitly a
non-executable draft. Its first section models the current 23 tables and its
commented section proposes extra product tables that are **not** authorized
for the baseline. Do not execute it or adopt proposed-only tables.

The draft deliberately keeps timestamps as `TEXT` and flags as `SMALLINT` to
reduce behavior changes, and whole-unit financial values as `BIGINT`. This is
a compatibility landing shape, not an endorsed final type design:

- **Timestamps:** PostgreSQL `CURRENT_TIMESTAMP` is timestamp typed; the draft
  uses `CURRENT_TIMESTAMP::text`, while app SQL relies on `datetime()` and
  string comparisons. Decide whether to retain canonical UTC text temporarily
  or use `timestamptz` plus explicit serialization. Inventory all timestamp
  values and test ordering/comparison and API output before converting.
- **Flags:** changing to native booleans is semantically preferable but
  requires converting every SQL literal/comparison/aggregate and JS mapping.
  `SMALLINT` requires CHECK constraints for every flag and explicit API
  normalization. Select one consistently; do not mix.
- **Money/amounts:** app values are whole integer units in stored currency,
  not provider minor units. `BIGINT` is exact in PostgreSQL but `node-postgres`
  can return it as a string. Define safe API conversion/range behavior and
  totals before adopting. Do not use float; do not silently change units.
- **JSON text:** `metadata`, `benefits`, and audit `details` can be malformed
  legacy text. Do not cast wholesale to `JSONB` until a preflight validates
  every value and behavior/ordering requirements are settled. A first baseline
  may retain text.
- **Email:** app normalizes new email to lowercase, but historical uniqueness
  under SQLite's current schema is not identical to PostgreSQL case-sensitive
  unique text. Preflight normalized collisions; adopt a lower-case constraint
  or equivalent only after resolving conflicts.
- **FK and delete behavior:** copy all `ON DELETE` semantics exactly initially.
  Any behavior change (especially cascading group/order data or restricting
  user deletion) needs separate product/data approval and tests.
- **Constraints:** the draft omits some potential domain CHECKs intentionally.
  Do not add a constraint that fails on legacy data without a report/remediation
  decision; do not weaken existing uniqueness/check/FK behavior.
- **Identity:** explicit IDs must be loaded with identity override supported;
  reset each sequence above the imported maximum and verify the next generated
  ID. Ensure safe ID serialization to JavaScript.
- **Index parity:** verify each listed index and partial predicate against
  application queries. Add only measured supporting indexes in a later,
  ordered migration.

## 4. Data migration, rollback, and preservation procedure

No live database was inspected or modified. The following is the required
future procedure, to be implemented and rehearsed only after explicit approval.

### Before extraction

1. Establish actual supported SQLite schema versions using repository
   migration history and an operator-run, read-only inspection of each
   authorized source. Never infer the schema from the current `src/db.js`
   alone.
2. Record source application version, DB size, table/index/FK metadata,
   SQLite integrity and foreign-key checks, `user_version`/migration state if
   adopted, WAL state, row counts, status distributions and financial totals.
   Do not include personal data or secrets in the report.
3. Use a consistent WAL-aware online backup/snapshot; checksum and encrypt it,
   restrict access, retain the original read-only, and verify a restored copy.
   Do not copy only the main `.db` file while WAL writes may exist.

### Preflight and import

1. Run preflight on an isolated authorized copy: normalized duplicate emails;
   duplicate references/receipts/compound keys; FK orphans; unknown status/
   enum/flag values; malformed JSON-like text; numeric overflow/negative
   amounts; inconsistent currency/country; missing sample/external
   classification; invalid timestamps; and values violating candidate
   PostgreSQL constraints.
2. Produce row-level discrepancy identifiers without exposing record contents.
   Require explicit owner/operator disposition for every loss, merge or repair.
   No silent row skipping, generated replacement identity, credential reset,
   money conversion, or dual-write.
3. Import into a new isolated PostgreSQL database using stable IDs and FK
   dependency order. Use bounded batches, prepared/parameterized writes,
   explicit transaction boundaries and restart checkpoints; keep source
   read-only. Decide how sequence values and failed batches recover before
   production-volume execution.
4. Preserve exact password hashes, user/admin/token-version state, listing
   types/owner/provenance/country/currency/prices, messages/reports/audit,
   investor/order/group state, invoice/provider references, receipt numbers,
   payment statuses, amounts/currency, timestamps and NULL/default semantics.
   Exclude ephemeral rate-limit buckets only with documented privacy/security
   approval; otherwise preserve them.
5. After load, reset identity sequences and validate PK/unique/check/FK
   constraints, indexes, counts per table, null/status/flag distributions,
   owner/role/admin/token state, currencies and financial sums by
   currency/type/status, subscriptions/entitlements, billing references,
   audit counts, and representative API-visible results. Compare source/target
   with machine-readable reconciliation and zero unexplained differences.

### Cutover and rollback

- Rehearse restore and repeat migration/import on staging with representative
  sanitized fixtures and production-like data volume. Record elapsed time,
  write-freeze duration, RPO/RTO, pool demand, and all discrepancies.
- Cut over only after approval, final consistent source snapshot, tested
  PostgreSQL restore, migration-version check, application smoke tests and
  named rollback authority. Keep the source backup immutable and access-limited.
- If PostgreSQL accepts writes, do not switch back to stale SQLite and discard
  those writes. Stop traffic, reconcile changes or restore PostgreSQL to a
  separately approved recovery point. Rollback may be application-only only
  when schema compatibility is proven.
- PostgreSQL backup/PITR, retention, encryption, roles, alerting and
  restoration must be provider-verified. The existing
  [`scripts/backup-sqlite.js`](../scripts/backup-sqlite.js) is not a PostgreSQL
  backup tool.

## 5. Testing, CI, deployment, and security requirements

### Required automated suites

1. **Contract parity:** run adapter tests against SQLite and real isolated
   PostgreSQL for values, rows, row counts, `RETURNING`, bigint normalization,
   boolean/date mapping, binding, SQL lexical edge cases, errors and lifecycle.
2. **PostgreSQL failure behavior:** TLS CA/hostname validation, invalid/missing
   config before pool connection, pool acquisition/timeouts, disconnect,
   readiness transitions, rollback/release, uncertain commit, sanitized
   diagnostics and close idempotency.
3. **Application integration:** every migrated route family with synthetic
   fixtures through PostgreSQL, asserting status/body compatibility, auth and
   ownership rules, notifications' recorded state, and no SQLite path.
4. **Concurrency:** simultaneous duplicate registrations; rate-limit increments
   and reset; save/interest uniqueness; capacity-bound orders; order review;
   votes vs close; admin last-account removal; subscription/campaign expiry
   vs purchase/cancel; webhook duplicate/concurrent delivery.
5. **Financial atomicity:** inject failures after each write in payment
   fulfillment, invoice/campaign setup and admin fee/config path; assert no
   partial financial/entitlement/audit state. Test exact amount/currency,
   duplicate and stale events, wrong provider/reference, receipt ownership,
   unknown commits and operator reconciliation. Provider calls are stubbed;
   no real network/payment.
6. **Migration:** empty baseline, every supported migration path, no-op repeat,
   checksum drift refusal, advisory-lock contention, transactional failure and
   retry, non-transactional recovery policy, startup refuses incompatible
   version and never applies migrations.
7. **Data preservation:** all supported legacy schema fixtures; row/constraint/
   sequence/financial reconciliation; malformed source refusal; interruption/
   restart; target restore; no source mutation.
8. **Regression/security:** all current SQLite tests, API shape parity,
   country/currency behavior, admin/auth protections, CORS/proxy/security
   headers, secrets absent from logs/errors/assets, no local adapter use in
   production.
9. **Shutdown/deployment:** listener stops, in-flight work drains, adapter
   closes exactly once after success, startup failure and repeated signals;
   no worker/socket/connection leak. CI must require PostgreSQL tests and
   report no integration suite as skipped.

### CI and production environment gates

- Keep the supported Node matrix and `npm ci`; retain the existing PostgreSQL
  CI service but make app-level PostgreSQL tests mandatory once implemented.
  CI target is a disposable dedicated test DB/schema; unset inherited `PG*`
  variables and local adapter flags; test helper refuses non-test names,
  remote hosts and production/deployment markers before destructive actions.
- Retain SQLite-only local regression tests and assert their database paths are
  temporary. No production DB/secret or user record enters CI.
- Production API config requires explicit `DATABASE_BACKEND=postgres`,
  `DATABASE_URL`, verified TLS/CA as needed, bounded pool/statement/connect
  timeouts and secret-manager provisioning. Never log the URL or include it in
  error output. Reject `DATABASE_PATH`, `LOCAL_POSTGRES_*`, conflicting SQLite
  settings and fallback. Startup verifies DB and expected migration version
  before listening but performs no migration.
- Runtime role: least privilege for application DML only; separate migration
  role for DDL. Keep DB private to the API network. Budget pool maximum across
  all API replicas and jobs below the provider connection cap.
- Netlify remains static-only. Its build variable is only the public validated
  API origin; DB URL/CA/payment/provider/admin secrets remain server-side.
  Validate exact CORS origins, HTTPS, proxy trust, API health/readiness,
  production bundle contents and deploy-preview isolation in staging.
- Before approval: monitor pool saturation, migration/schema mismatch, DB
  errors, backup/PITR status and restore results; rehearse rollback and browser
  workflows. No DNS/deployment/provider action is part of this preparation.

## 6. Dependency-ordered implementation roadmap and effort

Estimates are one experienced engineer's focused working days. They exclude
procurement/approval waiting, provider setup, production data cleanup, and
unknown legacy schema remediation. Re-estimate after each stage. Priorities:
**P0** blocks safe production use; **P1** required conversion; **P2** release/
operations.

| Order | Priority / stage | Dependencies and scope | Exit evidence | Estimate |
|---:|---|---|---|---:|
| 0 | **P0 — Stage 1/2 architecture preparation** | Inventory, interface and schema decisions, migration/data plan, tests and acceptance. Stage 1 completed; this Stage 2 document is preparation only. | Owner reviews this inventory and decides open type, legacy support and operational questions. | Stage 1–2 total 4–6 days |
| 1 | **P0 — Application DB boundary and lifecycle** | Formalize one contract and typed config; inject one instance into startup/auth/routers; remove production sync-DB import path; async middleware, readiness, drain/close; preserve SQLite dev tests. | Startup fail-closed tests, adapter parity and full SQLite regressions. | 5–9 days |
| 2 | **P0 — PostgreSQL schema baseline and migrations** | Resolve types/constraints against actual schema versions; implement versioned SQL migrations, ledger, checksums, advisory lock, explicit CLI, non-auto-startup guard and forward-repair policy. | Empty DB/upgrades/lock/drift/failure/retry tests. | 6–10 days |
| 3 | **P0 — Authentication, rate limits, admin/bootstrap** | Convert auth/admin and race-sensitive limits; normalize email/unique mapping; policy for bootstrap and deletion. | Real PG auth/admin/concurrency tests and SQLite parity. | 6–9 days |
| 4 | **P1 — Core marketplace and API** | Listings/search/moderation, reports, enquiries/messages, saved listing, audit. Preserve all API/browser fields and currencies. | Route parity and owner/admin/concurrency tests. | 7–12 days |
| 5 | **P1 — Investor, groups, cleaning/business** | Opportunities/interests/orders, target capacity, alerts, groups/votes, cleaning workflow and generic professional listings. | Transaction/concurrency and state/authorization tests. | 7–12 days |
| 6 | **P0 — Billing/payments** | Move seeding, plans/settings, invoices, checkout records, entitlements, receipts, campaign/admin billing and webhook transaction. Keep provider code behavior unchanged absent separate need. | Failure injection, exact reconciliation, duplicate/concurrent webhook tests; no provider network. | 8–13 days |
| 7 | **P0 — Data transfer and recovery** | Read-only SQLite preflight/snapshot, deterministic import, checkpoints, reconciliation, sequence setup and secure runbooks; test from supported schema fixtures. | Repeatable staging import and independent restore with zero unexplained discrepancies. | 8–15 days |
| 8 | **P0 — CI/staging launch gate** | Mandatory PostgreSQL matrix, staging private networking/TLS/secrets, backup/PITR, monitoring, restore/rollback, browser and operational rehearsal. | All acceptance criteria evidenced and owner approves cutover. | 5–10 days |

Revised detailed future implementation estimate: **52–90 engineer-days (about
10–18 weeks at five focused days/week)** for stages 1–8, excluding architecture
preparation. This refines the broader Stage 1 estimate because the operation
inventory and data-transfer/financial work now have separate estimates.
Financial and data-transfer work carry the widest uncertainty. These estimates
do not authorize or start those stages.

## 7. Critical risk register

| Risk | Safeguard and measurable control |
|---|---|
| Production accidentally uses SQLite or local compatibility DB | Fail closed before listen; test database factory selection; instrument test doubles/assertions to prove no SQLite constructor/file access in production mode. |
| Wrong baseline for deployed legacy schema | Operator-approved version inventory; fixtures per supported version; preflight refusal on unknown version. Never assume current source DDL equals live schema. |
| Silent data/financial loss | Consistent WAL snapshot, immutable checksummed backup, explicit ID import, row-by-row counts, currency/type/status totals, discrepancy signoff, isolated restore. |
| SQL dialect/type drift | Explicit SQL review and adapter tests; audit every datetime/flag/upsert/constraint; no blind `?` replacement; exact serialization tests. |
| Race corrupts order capacity/admin/vote/payment state | Unique/check constraints plus transaction-bound locking or conditional updates; concurrent PG tests; database is final invariant enforcer. |
| Cross-connection partial transactions | One selected adapter; tx-only callback usage; lint/review rule against pool access inside tx; injected fault tests. |
| Duplicate webhook or ambiguous commit | Conditional pending→paid update, unique receipt/reference, idempotent transaction, one entitlement/audit; no retry on unknown commit; reconcile provider event/DB state. |
| Credential or PII exposure | No secret/DB reads in preparation; secret manager, least privilege, sanitized errors/logs, no environment values in frontend/CI artifacts; restricted backup access. |
| Concurrent/partial migration | Operator-only command, advisory lock, immutable checksums, ledger, transactional DDL where possible, documented forward repair, startup never auto-migrates. |
| Long DB transaction waits for notification/provider | Commit before external I/O or approved outbox; bounded HTTP timeout; no provider call in transaction. |
| API compatibility break | Contract snapshots and end-to-end route response tests against both databases; preserve frontend and Netlify deployment boundary. |
| Stale rollback loses writes | Cutover freeze/reconciliation plan, immutable source restore point, PostgreSQL PITR and rehearsal; rollback authority explicit. |

## 8. Production acceptance criteria

PostgreSQL is not approved for production until all criteria have reproducible
release-candidate evidence:

1. Production requires explicit PostgreSQL backend and valid verified-TLS
   configuration; invalid/missing configuration fails before listener startup.
   No SQLite or local adapter is opened or selected in any production path.
2. All production database routes, auth, rate limits, admin/bootstrap,
   business services and billing use one injected async interface. Every
   multi-statement invariant uses the same transaction connection.
3. All 23 current tables, constraints, FKs, delete actions and required indexes
   are represented in approved versioned migrations. Every source schema
   version supported by policy is tested; startup never runs migrations.
4. SQLite local/test functionality and the existing full regression suite
   remain passing; all existing marketplace, investment, service, admin,
   payment/account and multi-country/currency behavior remains compatible.
5. Isolated PostgreSQL app-level integration/concurrency/security suites are
   required in CI, pass with zero silent skips, and demonstrate failure
   recovery, transaction rollback, payment idempotency and graceful shutdown.
6. A synthetic, isolated transfer reconciles every record/table count,
   constraint, identity sequence, ownership/auth state, timestamp, currency,
   payment/reference/receipt, audit history and financial total with zero
   unexplained differences. Production transfer requires separate approval.
7. Backup/PITR is configured and an isolated restore has passed; RPO/RTO,
   retention, encryption/access control, alert ownership and rollback procedure
   are approved.
8. Staging verifies private DB networking, TLS identity, least-privilege
   runtime and migration roles, pool budgets across replicas, API origin/CORS,
   secret isolation, monitoring and rollback. No secret is exposed in builds,
   responses or logs.
9. No real payment operation or production database operation is used for
   tests. Payment sandbox and legal/compliance approvals are separately
   evidenced before live payment activation.
10. Release owner reviews evidence and explicitly authorizes production
    migration/cutover. This report, tests or adapter presence alone are not
    approval.

## 9. Exact eventual file scope (proposal only)

No files below, other than this Stage 2 document, were changed in this task.
Final scope depends on Stage 2 review and owner decisions.

### Runtime and database conversion

- [`server.js`](../server.js): startup selection, injection, all synchronous
  route operations, readiness/shutdown and PostgreSQL fail-closed behavior.
- [`src/db.js`](../src/db.js): separate/retain SQLite-only initialization;
  remove production dependency only after staged replacement.
- [`src/async-database.js`](../src/async-database.js),
  [`src/database-contract.js`](../src/database-contract.js),
  [`src/database-errors.js`](../src/database-errors.js),
  [`src/postgres-database.js`](../src/postgres-database.js),
  [`src/sqlite-async-database.js`](../src/sqlite-async-database.js),
  [`src/sqlite-async-worker.js`](../src/sqlite-async-worker.js):
  contract/config/error/lifecycle changes as evidence requires.
- [`src/auth-database.js`](../src/auth-database.js): consolidate or replace
  auth-only formatter with the approved boundary; do not maintain two
  inconsistent placeholder translation paths.
- [`src/auth.js`](../src/auth.js), [`src/auth-rate-limit.js`](../src/auth-rate-limit.js),
  [`src/admin-bootstrap.js`](../src/admin-bootstrap.js): inject and convert
  database-dependent auth/admin behavior.
- [`src/business.js`](../src/business.js), [`src/monetization.js`](../src/monetization.js):
  inject and convert feature operations and transactions.
- [`src/async-handler.js`](../src/async-handler.js): only if required for
  async request drain/error semantics.
- [`src/sqlite-migrations.js`](../src/sqlite-migrations.js) and
  [`src/auth-token-version-migration.js`](../src/auth-token-version-migration.js):
  preserve SQLite history; separate or narrow local PostgreSQL helper usage.
- [`src/postgres-local-db.js`](../src/postgres-local-db.js) and
  [`src/postgres-local-worker.js`](../src/postgres-local-worker.js): only
  maintain local/test guards or compatibility tests; do not repurpose for
  production.
- New PostgreSQL-only `migrations/` SQL, ledger/runner modules and explicit
  CLI; new read-only transfer/preflight/import/reconciliation utilities.
  Names and schema are not yet approved.
- [`src/payments.js`](../src/payments.js) and
  [`src/notifications.js`](../src/notifications.js): no conversion is assumed
  unless tests show a required behavior change; use as integration boundaries.

### Tests, CI, and operations

- Existing and new [`test/`](../test) suites for adapter contract, PostgreSQL
  routes, auth/admin, business workflows, migration/transfer, payment
  concurrency/failure, and lifecycle. Keep all existing SQLite tests.
- [`.github/workflows/ci.yml`](../.github/workflows/ci.yml): require the
  isolated real-PostgreSQL application suite, prohibit skipped DB tests, and
  retain Node/build/Docker checks.
- [`package.json`](../package.json) and [`package-lock.json`](../package-lock.json):
  only if adding explicit migration/test commands or approved tooling; avoid
  dependencies unless justified.
- [`Dockerfile`](../Dockerfile): include approved migration/runtime artifacts
  and ensure secrets/database files remain excluded; deployment still runs
  migrations only through a separately authorized operator command.
- [`README.md`](../README.md), [`netlify.toml`](../netlify.toml), existing
  database/deployment documentation: update only where implementation changes
  operational truth. Netlify remains frontend-only; no DB credential belongs
  there.

## 9. Inspection record and remaining uncertainty

- Before inspection, complete `git status --porcelain=v2 --untracked-files=all`,
  branch status, staged/unstaged summaries were recorded. Baseline: 23
  modified tracked files, 36 pre-existing untracked paths, no staged changes
  or tracked deletions; branch `main`, two commits ahead of `origin/main`.
- Inspected actual application DDL, SQLite migration code, PostgreSQL schema
  draft, adapters/contract/factory, server route query sites, business and
  monetization operations, auth/rate limits/bootstrap, existing Stage 1
  architecture and CI. Search matches were manually interpreted; match counts
  are not counts of unique SQL statements.
- No tests were run. No DB file, DB content, credential or secret value was
  opened. No migration, connection, build, deployment or external operation
  occurred.
- Only this document was created. All existing tracked/untracked changes were
  preserved.
- Still unknown: live/deployed schema versions and migration history; record
  volumes and data quality; normalized duplicate data; provider/region/network
  and CA model; connection limits and replica count; selected timestamp/flag/
  metadata types; ID range/serialization; RPO/RTO/downtime; admin bootstrap
  policy; and product/legal decisions for existing cascading deletions and
  historical financial retention.

**Stop point:** Stage 2 preparation only. Await explicit review and
authorization before any implementation or database operation.
