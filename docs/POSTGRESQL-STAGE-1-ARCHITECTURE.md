# PROPINET GLOBAL — PostgreSQL Stage 1 Architecture

**Status:** Stage 1 architecture and inventory; no application conversion,
configuration change, migration, or database operation is authorized here.
**Target:** Netlify static frontend, separately hosted Express API, managed
PostgreSQL in production. SQLite remains the controlled development and
regression-test database.

## 1. Existing architecture and decision

The browser application (`index.html`, `app.js`, and `styles.css`) calls the
Express API. Netlify builds only the static frontend. `server.js` imports
`src/db.js`, which opens synchronous `better-sqlite3`, creates schema, runs
SQLite migrations, bootstraps the administrator, and seeds sample listings.
It also starts an asynchronous SQLite adapter for authentication/rate limiting
and selected reads. Most feature routes continue to use the synchronous
connection.

The repository has an asynchronous database contract in
`src/database-contract.js`, a selector/factory in `src/async-database.js`, a
worker-backed SQLite adapter in `src/sqlite-async-database.js`, and a `pg`
pool adapter in `src/postgres-database.js`. The PostgreSQL adapter validates
configuration, enables certificate verification, bounds pool/timeouts,
parameterizes queries, binds transactions to a checked-out client, reports
unknown commit outcomes, and closes its pool. These are useful foundations,
not proof that PostgreSQL is production-ready.

`server.js` explicitly rejects `DATABASE_BACKEND=postgres`. The current
production path therefore is not the desired architecture. No production
PostgreSQL schema/migration runner or SQLite-to-PostgreSQL data-transfer
utility exists. `src/postgres-local-db.js` and its worker are a restricted
local/test compatibility adapter; they must not be used as the production
database layer.

### Proposed final architecture

1. **One application database instance:** startup resolves a typed,
   environment-specific configuration, constructs one asynchronous adapter,
   verifies connectivity/readiness, and injects it into auth, rate limits,
   admin/bootstrap services, business services, and route modules.
2. **One async contract:** all request-time database I/O is asynchronous and
   goes through an injected interface. Production selects PostgreSQL only;
   development and isolated regression tests may select SQLite. No route
   imports `src/db.js` or opens a second connection.
3. **Explicit dialect boundary:** SQL is authored for supported dialects or
   exposed through well-defined repositories. Do not rely on blind SQL
   rewriting. Bind all values; allowlist dynamic identifiers and sort
   expressions. Normalize booleans, timestamps, numeric IDs and error
   categories at the adapter/repository boundary.
4. **Separate schema lifecycle:** an operator invokes a dedicated migration
   command before release. API startup verifies the configured database and
   expected migration level, but never applies schema changes.
5. **Explicit bootstrap and orderly shutdown:** after database readiness,
   initialization may perform only reviewed, idempotent, transactional
   bootstrap work. Provisioning secrets/admin credentials must not be logged.
   On shutdown, stop accepting requests, drain in-flight handlers, then close
   the adapter/pool once; surface shutdown failures.
6. **Static frontend unchanged:** keep the existing Netlify build and public
   API-origin configuration. No database URL, password, provider secret, or
   CA private material may enter frontend build variables, generated assets,
   responses, or logs.

### Proposed interface and invariants

- Adapter lifecycle: `initialize()`, `isReady()`, `close()`.
- Query: `query(sql, parameters)` returns `{ rows, rowCount, command }`.
  Small helpers may provide `get`/`all`; writes needing an identifier use
  `INSERT ... RETURNING id`. Avoid making ambiguous `insertId` a requirement
  for callers.
- Errors: stable safe category/code and optional `outcomeUnknown`; never
  expose connection strings, SQL parameters, credentials, or raw provider
  responses to clients. A failed/uncertain commit is not automatically
  retried.
- Transaction: `transaction(async tx => ...)` supplies a transaction-scoped
  query interface bound to one PostgreSQL client. Every operation in the
  callback uses `tx`, not the pool. Commit on success, rollback on callback
  failure, release exactly once, and prevent use of `tx` after callback
  completion. Failed commit/rollback has explicit uncertain-outcome handling.
- The SQLite implementation must satisfy the same public behavior while
  retaining SQLite-specific locking/WAL internally. Existing SQLite tests
  remain supported.

## 2. Explicit environment and backend policy

| Runtime | Allowed database | Required behavior |
|---|---|---|
| Development | SQLite by explicit development settings; optional isolated local adapters only under their current safety guards | Local file or test database only. Never infer local-development status from `NODE_ENV` alone. |
| Automated test | Temporary SQLite for ordinary regression tests; opt-in PostgreSQL integration against a dedicated loopback CI service/database | Test configuration is separate from production configuration. Reject production/deployment markers and unsafe database names/hosts before connecting or destructive setup. |
| Production | **PostgreSQL only** | Require `NODE_ENV=production`, explicit `DATABASE_BACKEND=postgres`, valid `DATABASE_URL`, verified TLS, bounded pool settings and required secret/config validation. Missing, invalid, or ambiguous values fail before listening. No SQLite fallback. |

Keep local PostgreSQL compatibility flags separate from production
`DATABASE_URL`. Production must reject local-test flags and conflicting
configuration. Do not reuse test allowlists as a production authorization
mechanism. The static Netlify frontend receives only a validated public API
origin; the API database URL and TLS CA remain in the API host's secret store.

## 3. Verified SQLite dependency inventory

Complexity is relative conversion effort, not a test result: **M** = bounded
module, **L** = multi-route/state conversion, **XL** = broad stateful or
financial conversion. Dependencies and user-visible behavior must be
re-verified at each stage.

| Group and files | Current SQLite dependency / operation | Main dependencies and risks | Complexity |
|---|---|---|---|
| **Server and startup** — `server.js`, `src/db.js`, `src/async-database.js`, `src/async-handler.js` | Server imports sync `db`; listing reads perform expiry/featured writes; startup chooses adapters, runs DB bootstrap and starts listening; readiness/shutdown inspect SQLite worker/open state. | Inject one database before router construction; preserve API responses, async error forwarding, health/readiness semantics, request draining, and fail-before-listen behavior. Eliminate dual connections. | XL |
| **Authentication and administration** — `src/auth.js`, `src/auth-rate-limit.js`, `src/admin-bootstrap.js`, admin routes in `server.js` | Auth has an async path but retains sync fallback; rate-limit factory defaults to sync DB and does an upsert/read plus response-finish persistence; bootstrap uses sync lookups and transaction; admin/report/user/listing moderation uses sync transactions. | Unique normalized email; bcrypt-compatible hashes; token-version revocation and role reload; rate-limit atomicity; last-admin and privilege-race safety; audit/state atomicity. Async failures must be surfaced/logged safely. | L–XL |
| **Property marketplace** — listing, message, report, saved-listing routes in `server.js`; related listing publication in `src/business.js` and `src/monetization.js` | Synchronous selects/inserts/updates, `lastInsertRowid`, `.changes`, `datetime()`, and audit writes; listings include property and generic professional/vehicle/machinery offers. | Preserve frontend API contract, moderation, ownership, country-derived currency, original amounts, listing status, search/filter behavior, and transaction/audit boundaries. Keep multi-country and multi-currency values unchanged. | XL |
| **Investor operations and groups** — `src/business.js` | Sync reads/writes for opportunities, interests, orders, alerts, external publication, group membership/posts/proposals/votes. Uses `.immediate()` transactions and SQLite upserts. | Target-cap reservation and concurrent open-order limits; vote/member authorization; atomic reviews/interest uniqueness; alert behavior; amounts/currency must not use floating-point storage. | XL |
| **Cleaning and other business services** — `src/business.js`, listing routes | Sync cleaning request creation, owner/customer status transitions; generic listing records for builders, engineers, cleaners, mechanics, technicians, vehicles and machinery. | Preserve ownership/status checks, completion semantics, moderated listing behavior and notifications. Do not invent dedicated bookings/features where no schema exists. | L |
| **Billing, subscriptions and payments** — `src/monetization.js`; verifier in `src/payments.js` | Sync module-load plan/settings seeds, invoice/checkout reads and writes, subscription/campaign lifecycle, admin charges/configuration and webhook fulfillment; transaction uses `.changes`, `datetime()`, and sync transaction. `src/payments.js` itself does not query DB. | Single transaction for payment status, entitlement, receipt and audit; exact amount/currency matching; concurrent duplicate webhook idempotency; conditional state transition and unknown-commit reconciliation. Provider signature verification must precede DB writes. | XL |
| **Notifications and supporting services** — `src/notifications.js`, `currency-data.js`, `phone-data.js` | Notification module has no direct DB access; it sends external email/SMS. Currency conversions/alerts interact with business callers but do not require SQLite-specific adapter methods. | Preserve post-commit/outbox semantics or explicitly define delivery behavior so DB transaction duration does not include provider calls. No credentials in errors/logs. External calls need isolated stubs in tests. | M |
| **Schema and utilities** — `src/sqlite-migrations.js`, `src/auth-token-version-migration.js`, `src/sqlite-async-database.js`, `src/sqlite-async-worker.js`, `src/sqlite-instance-lock.js`, `src/postgres-local-db.js`, `src/postgres-local-worker.js`, `scripts/backup-sqlite.js` | SQLite pragmas, `sqlite_master`, WAL, filesystem lock files, worker operations, SQLite DDL, backup API and test-only SQL translation. | Keep these paths for SQLite development/regression and legacy export/backup. Production migrations need a separate PostgreSQL runner. The local adapter's schema conversion is not a production schema or migration mechanism. | M–XL |

There are additional dialect-sensitive patterns beyond direct method calls:
`?` placeholders; `lastInsertRowid`; `.changes`; `INSERT OR IGNORE` /
`ON CONFLICT`; integer booleans; `datetime()` and timestamp text; SQLite
constraint codes; `PRAGMA`; and DDL/introspection. All SQL in
`server.js`, `src/business.js`, `src/monetization.js`,
`src/auth-rate-limit.js`, and `src/admin-bootstrap.js` must be classified
during conversion, including reads with hidden writes.

## 4. PostgreSQL schema, migrations, and data transfer

### Schema and migration runner

- Approve a baseline from the actual application schema and supported deployed
  SQLite versions. Preserve all tables, columns, PK/FK relationships,
  uniqueness, partial indexes, CHECK constraints, delete actions and business
  invariants. The current schema draft is not approval.
- Store migrations in an ordered PostgreSQL-only directory with immutable
  filenames and recorded checksums. Maintain a migration ledger containing
  version, checksum, start/completion metadata and success state.
- Migration command must use a dedicated least-privilege migration role,
  acquire a PostgreSQL advisory lock, verify checksums, reject changed
  migrations, and apply each supported migration transactionally. For DDL
  that cannot be transactional, document resumable/repair behavior before
  authoring it.
- Migration execution is an explicit operator command. API startup checks
  connectivity and schema compatibility only; it must never migrate or
  silently repair.
- Failure leaves a clear failed version and safe retry/repair procedure.
  Never mark incomplete work applied; never drop or truncate unknown objects.
  Schema rollback is not assumed safe—use forward repair and rehearsed backup
  restore where necessary.

### SQLite-to-PostgreSQL transfer

1. Inventory source schema/version and all tables without exposing record
   contents. Use a consistent read-only SQLite snapshot that includes WAL
   state; checksum, encrypt and access-restrict it.
2. Preflight on a sanitized/authorized copy: duplicate normalized emails or
   keys, orphaned FKs, invalid statuses/flags, unclassified listings,
   malformed metadata, numeric range problems and timestamp ambiguity.
   Report discrepancies; require explicit decisions, never silently drop or
   merge records.
3. Load into a fresh isolated PostgreSQL target in dependency order, preserving
   explicit IDs, hashes, roles/token versions, timestamps, monetary values,
   original currency, statuses, audit history, references and nullable values.
   Reset sequences above imported IDs. No unreviewed dual writes.
4. Reconcile table counts, PK/unique/FK/check constraints, sequences, admin
   state, status distributions, sample classifications, monetary totals by
   type/currency/status, and representative app-visible records. Produce a
   signed/approved discrepancy report and retain a tested restore point.
5. Cut over only after repeatable staging rehearsals, maintenance-window and
   owner approval, rollback plan, and final consistent snapshot. If PostgreSQL
   accepts writes, do not roll back to stale SQLite without reconciling those
   writes.

### Backup and restore

Managed PostgreSQL backups/PITR, retention, encryption, access control,
failure-domain separation, RPO/RTO and alert ownership must be selected and
verified with the provider. Rehearse restoring into a separate isolated
database, applying/verifying migrations, and checking counts/integrity before
launch. `scripts/backup-sqlite.js` is SQLite-only and is not a PostgreSQL
backup solution.

## 5. Mandatory test and CI gates

CI must use a fresh, isolated PostgreSQL service/database, require rather than
silently skip integration tests, and reject production credentials/targets.
PostgreSQL tests must be reset/drop-safe only inside a dedicated test database
and schema. Keep the existing SQLite regression suite required.

| Area | Mandatory acceptance evidence |
|---|---|
| Adapter contract | Same query/result/ID/error/lifecycle behavior on SQLite and PostgreSQL; parameter binding; malformed arguments; dialect-sensitive queries. |
| Connection/failure | TLS verification and invalid configuration rejected before connect; readiness transitions; pool acquisition/timeout/connection failure; sanitized errors; close exactly once. |
| Transactions | All queries use the checked-out client; commit; callback rollback; rollback failure; commit outcome unknown; release exactly once; no unsafe retry. |
| Configuration | Dev/test SQLite remains usable; test PostgreSQL requires dedicated isolated target; production requires PostgreSQL URL and TLS; production rejects SQLite, missing/invalid backend, local-test flags and ambiguous combinations before listening. |
| Migrations | Empty baseline; each supported upgrade path; checksum drift refusal; advisory lock contention; transactional failure/retry; no API-startup migration; readiness rejects incompatible schema. |
| Authentication/admin | Registration including concurrent duplicate email; bcrypt compatibility; login; current role/admin reload; logout/token-version revocation; deleted account; rate-limit concurrency; bootstrap/last-admin races. |
| Marketplace/business | Create/read/search/moderate listings; preserve country/currency and original price; messages/enquiries, reports, saved listings, investor interests/orders, caps, groups, membership, voting, cleaning states and admin actions. Assert frontend-compatible payloads. |
| Finance/payments | Decimal/integer handling; invoice and entitlement transaction rollback; exact amount/currency; receipt ownership; webhook signature rejection; concurrent duplicate delivery yields one effect; unknown commit has reconciliation path. No real provider/network call. |
| Concurrency/recovery | Concurrent writes for unique constraints, order caps, voting, rate limits and campaign state; DB restart/disconnect; process restart; no partial business/audit state. |
| Data preservation | Synthetic representative SQLite fixtures from every supported schema version; all IDs, currencies, timestamps, auth state, records, constraints, totals and sequences reconciled. No production data in CI. |
| Shutdown | Stop listener, drain active handlers, close adapter/pool once; repeated signals and initialization failure; no hanging workers/sockets. |
| Release | Full suite on supported Node matrix; build/Docker CI; dependency and deployment checks; staging backup/restore, TLS/network, monitoring, rollback and browser workflows. A green local test suite alone is not launch approval. |

## 6. Staged implementation roadmap and effort

Effort is a planning estimate for one experienced engineer, excluding external
provider procurement, waiting for approvals, production-data remediation and
unplanned schema anomalies. Review the estimate after each stage. Stages below
are future work; Stage 1 authorizes none of them.

| Stage | Scope and exit gate | Estimate |
|---|---|---:|
| **1. Architecture and inventory (this stage)** | Agree interface, environment policy, migration/data safeguards, inventory, test gates and acceptance criteria. | 2–3 days |
| **2. Contract and lifecycle foundation** | Formalize adapter/error/result contract; safe config resolution; inject one instance; readiness/shutdown; retain SQLite regression path. Unit tests pass. | 4–7 days |
| **3. PostgreSQL baseline and migration runner** | Approved DDL, migration ledger/checksum, locking, explicit CLI, failure/retry tests; no API auto-migration. | 5–8 days |
| **4. Auth, rate limits and administration** | Async injection/conversion, bootstrap policy, transactional admin/audit, auth integration tests on both adapters. | 5–8 days |
| **5. Property marketplace and core API** | Listings/search/moderation, messages, reports, saved listings and server routes; preserve response compatibility/currency. | 6–10 days |
| **6. Investor and service workflows** | Opportunities/interests/orders, alerts, groups/votes, cleaning and related listing lifecycle with concurrency tests. | 6–10 days |
| **7. Billing and payment records** | Plans/settings, invoices, subscriptions, campaigns, receipts, admin finance, webhook fulfillment/idempotency and recovery tests. | 6–10 days |
| **8. Data-transfer tool and rehearsals** | Read-only SQLite preflight/export, isolated import/reconciliation, repeat restore/cutover/rollback rehearsal; operator runbooks. | 6–12 days |
| **9. Staging and launch gate** | Managed PG staging, production-like TLS/network/secrets, full CI, backup restore, monitoring, browser and rollback evidence; owner approval. | 4–8 days |

Indicative total: **44–76 engineer-days (about 9–15 weeks at five days/week)**.
The range is intentionally conservative because every route family and real
schema version must be exercised. A fresh schema-only product launch may reduce
data-transfer work but does not reduce route/transaction/testing requirements.

## 7. Risk register and safeguards

| Risk | Safeguard |
|---|---|
| Production accidentally opens SQLite or local test adapter | Fail-closed backend selection; production allowlist only PostgreSQL; test local-target guard; test no SQLite file/connection is opened in production-mode startup. |
| SQL semantics change silently | Explicit dialect/repository design; focused PostgreSQL route tests; no blind global replacement of placeholders or SQLite functions. |
| Cross-connection partial transactions | One injected adapter; transaction-scoped object bound to one client; prohibit pool calls from inside transaction callbacks. |
| Duplicate/concurrent payment fulfillment or over-reservation | Unique/check constraints, locks/conditional updates, atomic transaction and idempotency tests; no retry on unknown commit. |
| Auth or admin privilege drift | Normalized unique email, role/token-version reload, transactional bootstrap and last-admin protection; migration preserves password hashes and token versions. |
| Loss/corruption during transfer | Immutable source snapshot, checksums/encryption, preflight report, explicit IDs, reconciliation, isolated restore, operator sign-off. |
| Secret/data exposure | Backend-only secret manager, least privilege, sanitized errors/logs, no DB files/backups/environment secrets in Git or frontend. |
| Migration race or partial failure | Advisory lock, immutable checksums, explicit CLI, transactional steps, clear recovery ledger; never run from API startup. |
| Connection exhaustion or stalled shutdown | Pool budget across replicas, bounded connection/statement timeouts, in-flight drain before close, operational alerts. |
| Multi-currency regression | Preserve source amount/currency exactly, avoid floating point for money, verify totals and API payload parity. |
| Unavailable notifications or external provider | Keep I/O outside DB transactions; define retry/outbox semantics explicitly; test via local fakes only. |

## 8. Production acceptance criteria

PostgreSQL production approval requires **all** conditions below, with
reproducible evidence tied to the release candidate:

1. Production configuration explicitly selects PostgreSQL and verified TLS;
   missing/invalid settings fail before listening. No production route,
   startup helper, or bootstrap path opens SQLite or the local PostgreSQL
   compatibility adapter.
2. Every production database-dependent route/service uses the single approved
   injected asynchronous interface. No direct synchronous SQLite APIs remain
   in production request paths.
3. Development and ordinary regression tests still use SQLite successfully;
   existing API and frontend behavior, including all business workflows and
   multi-country/multi-currency support, is preserved.
4. An approved PostgreSQL baseline and every ordered migration pass empty,
   upgrade, lock, checksum-drift, failure/retry and no-auto-migration tests.
5. All supported source schemas pass an isolated SQLite-to-PostgreSQL transfer
   with zero unexplained differences in records, references, constraints,
   IDs/sequences, auth state, timestamps, currencies, payment status, audit
   history and financial totals.
6. Automated PostgreSQL integration tests are required in CI and pass on the
   release candidate with no silent skips. Auth, authorization, concurrency,
   transactional rollback, financial integrity, webhook idempotency, failure
   recovery and graceful shutdown are covered.
7. Managed PostgreSQL backup/PITR policy is configured and an isolated restore
   has been completed and verified against agreed RPO/RTO. Rollback does not
   discard accepted PostgreSQL writes.
8. TLS, private network access, least-privilege runtime/migration roles,
   secret scoping, CORS/API origin, monitoring, alerting, disk/connection
   limits and deployment rollback have been verified in staging.
9. No real payment operation or production migration is used as a test.
   Provider sandbox tests and compliance/owner approvals are separately
   evidenced before any payment enablement.
10. Release owner explicitly approves the migration window and launch after
    staging evidence review. Passing tests or this document alone is not
    production approval.

## 9. Stage 1 execution record and outstanding uncertainty

- Inspected the initial complete Git worktree status, staged/unstaged summaries,
  and all untracked paths. At inspection start: 23 tracked files modified, 36
  untracked paths, no staged changes, and no tracked deletions; the branch was
  two commits ahead of `origin/main`.
- Inspected the PostgreSQL/SQLite adapters, shared async contract and factory,
  server startup/routes, database/bootstrap/migration modules, business and
  monetization callers, auth/rate limits, CI workflow, package scripts, and
  existing PostgreSQL integration plan/caller assessment.
- Static search identified synchronous SQLite API use in the route/service and
  startup modules listed above. Counts in search output are matches, not a
  precise count of unique database operations.
- No tests were run: this deliverable is architecture documentation and Stage 1
  authorizes no application change. No database or secret value was inspected.
- No application functionality, production configuration, database, or
  unrelated worktree file was changed.
- Unknowns requiring owner/operator evidence: actual deployed SQLite schema
  versions and data quality; production data volume and acceptable downtime;
  managed PostgreSQL provider, network/TLS model, region/data-residency needs,
  backup RPO/RTO and budget; existing deployment/credential state; final
  bootstrap-account policy; and legal/compliance obligations for marketplace
  and payments.

**Stop point:** Stage 1 only. Obtain explicit approval before starting Stage 2.
