# PROPINET GLOBAL production database and SQLite migration

**Status: PostgreSQL planning only; no production PostgreSQL migration is currently supported.**
Feature routes still use synchronous SQLite. Startup also creates an async
SQLite connection shared by authentication and auth-rate-limit services in
local development or when SQLite is explicitly selected. PostgreSQL
application startup remains rejected until all callers are integrated. This
remains a requirements and rehearsal plan, not an executable migration
runbook. Do not set `DATABASE_URL` for an application cutover, run the local
PostgreSQL adapter against a remote database, or copy production records until
the implementation gates below are complete and the owner authorizes a
migration window.

The Stage 2 caller audit, asynchronous refactoring plan, schema mapping,
migration strategy, and integration test plan are documented in
[STAGE-2-POSTGRESQL-READINESS.md](./STAGE-2-POSTGRESQL-READINESS.md). The
proposed PostgreSQL DDL is in
[POSTGRESQL-SCHEMA-DRAFT.sql](./POSTGRESQL-SCHEMA-DRAFT.sql); it is planning
material only and must not be executed.

The Stage 3A adapter status, remaining synchronous application dependencies,
future PostgreSQL migration artifact layout, staged data migration and isolated
test requirements are documented in
[POSTGRESQL-INTEGRATION-PLAN.md](./POSTGRESQL-INTEGRATION-PLAN.md).

## Current database behavior

- `src/db.js` imports `better-sqlite3`, opens a SQLite file at
  `DATABASE_PATH`, enables WAL and foreign keys,
  initializes the schema, and applies SQLite migrations.
- Production application startup requires explicit `DATABASE_BACKEND=sqlite`
  and a persistent `DATABASE_PATH`.
- `better-sqlite3` is a runtime dependency in `package.json`; SQLite is the
  production runtime today.
- `src/postgres-local-db.js` uses `pg`, but deliberately rejects non-development
  environments, non-loopback hosts, and database/schema names outside the
  isolated `propinet_test_*` naming allowlist. It is a local development/test
  adapter, not a production database adapter.
- `src/postgres-database.js` is an asynchronous PostgreSQL adapter for
  connection pooling, TLS, parameterized queries, transactions, readiness,
  the shared query contract, and shutdown. `server.js` currently rejects
  `DATABASE_BACKEND=postgres`; the adapter has no application schema
  initializer and does not apply migrations.
- `src/postgres-local-db.js` translates portions of SQLite DDL for local parity
  tests. It is not a production schema migration framework or SQLite data
  export/import tool. `src/auth-token-version-migration.js` covers a narrow
  auth column migration, not the application schema or production database
  lifecycle.
- There is no application production `DATABASE_URL` switch, complete
  PostgreSQL baseline and forward-migration history, or SQLite-to-PostgreSQL
  migration tool.
  **Setting `DATABASE_URL` alone does not make the application PostgreSQL-ready.**
- Existing PostgreSQL integration tests use an isolated loopback
  `propinet_test_*` database/schema and do not establish remote TLS, pooling,
  managed-provider operations, migration behavior, or recovery readiness.
  Stage 1 adapter tests use mocks and do not prove compatibility with a
  provider's real TLS endpoint or network failure behavior.
- The legacy API parity test exercises only the development-only local
  adapter with no explicit `DATABASE_BACKEND` or `DATABASE_URL` in the
  application process. It is not a test of the production PostgreSQL
  backend or approval to replace the staging SQLite configuration.

## PostgreSQL is a go-live blocker

Do not use a managed PostgreSQL URL with the current runtime. Before a
PostgreSQL production deployment, implementation work (not part of this
documentation task) must:

1. Integrate the Stage 1 adapter through an explicit, fail-closed production
   database selection mechanism. Decide how SQLite remains supported for
   development/tests and how production refuses unsupported or ambiguous
   database configuration.
2. Replace or adapt all database access paths consistently, including
   synchronous SQLite-specific `.prepare()`, `.transaction()`, `.pragma()`,
   `db.exec()` and query return-value expectations across `server.js`,
   `src/auth.js`, `src/business.js`, `src/monetization.js`, `src/payments.js`,
   startup bootstrap and tests. A partial adapter is not sufficient.
3. Create a versioned PostgreSQL schema baseline and ordered forward
   migrations for all application tables, constraints, indexes, defaults and
   foreign keys. Define how initialization and migrations are serialized,
   audited, retried safely, and rolled back or repaired.
4. Reconcile type/behavior differences: integer generated IDs and sequences,
   integer-backed boolean flags, numeric currency amounts and units, SQLite
   text timestamps/defaults/date functions, partial indexes, `CHECK`
   constraints, transaction boundaries, uniqueness, ordering, and foreign-key
   actions.
5. Add isolated PostgreSQL integration coverage for every API/business flow,
   auth/admin behavior, concurrent writes, rate limiting, payments/webhooks,
   schema upgrades from representative existing versions, restarts, connection
   loss, and failure recovery. Require rather than silently skip tests in CI.
6. Verify managed database TLS behavior and certificate verification,
   private/public access controls, least-privilege credentials, connection
   pool sizing/timeouts, startup readiness, and migration observability.
7. Implement and test a separate SQLite data migration utility with explicit
   dry-run/reporting, stable ID preservation, safe retry behavior, validation,
   and operator-approved cutover. It must not be a blind table dump.

The Stage 1 adapter always enables TLS certificate verification and accepts an
optional validated `DATABASE_SSL_CA` bundle. Select only a provider/connection
route whose certificate chain and hostname can be validated with that
configuration. In particular, verify provider-specific claims that an
internal endpoint uses self-signed TLS or does not support certificate
verification; do not disable verification to make an incompatible route work.

## Data inventory and mapping review

The present SQLite schema contains 23 tables. At minimum inventory and verify
these groups against the actual SQLite schema and production data:

| Group | Tables |
|---|---|
| Identity and abuse controls | `users`, `auth_rate_limits` |
| Listings and enquiries | `listings`, `messages`, `reports`, `saved_listings` |
| Investor workflows | `investment_opportunities`, `investor_alert_preferences`, `investment_interests`, `investment_orders`, `investor_groups`, `investor_group_members`, `investor_group_posts`, `investor_group_proposals`, `investor_group_votes` |
| Services and audit | `cleaning_service_requests`, `admin_audit_log` |
| Plans, billing, and promotion | `monetization_plans`, `monetization_settings`, `billing_transactions`, `subscriptions`, `ad_campaigns`, `promotional_campaigns` |

`src/db.js`, `src/sqlite-migrations.js`, and
`src/auth-token-version-migration.js` are authoritative for current schema and
migration behavior. Before mapping, inspect all writers/readers and settle:

- Currency amounts: retain their exact numeric value and existing unit. Do not
  assume all columns use the same major/minor unit; review every checkout,
  provider, invoice, and display path.
- IDs and references: preserve primary keys, foreign keys, owner IDs, provider
  references, and audit history. Advance PostgreSQL sequences beyond imported
  IDs before allowing new writes.
- Timestamps: preserve source values/semantics and timezone interpretation.
  Do not convert naive SQLite timestamps into a timezone without an explicit
  decision.
- Booleans/statuses: map integer flags and constrained status text without
  changing historical meanings.
- `listings.is_sample` and listing provenance: do not infer sample/classification
  from missing owners or other incomplete data. Resolve ambiguous rows with
  authorized evidence and record operator decisions.
- Unique/partial indexes, null semantics, check constraints, foreign-key
  delete behavior, and cross-table invariants.
- SQLite WAL state: capture the source consistently; never copy only the main
  `.db` file while writes are active.

## Future migration runbook (not executable until implementation exists)

### A. Authorize and prepare

1. Name the owner, database operator, application operator, incident contact,
   and migration approver. Define a maintenance window, RPO/RTO, allowed
   downtime, user communications, and a stop/rollback decision point.
2. Pin the source application version and target PostgreSQL version/region.
   Record schema/migration versions, database size, table row counts, storage
   needs, access model, TLS configuration, and all provider costs.
3. Implement and review the PostgreSQL adapter, migration set, exporter/importer,
   reconciliation checks, and recovery procedures. Keep migration tooling out
   of production until it has passed independent review.
4. Provision a disposable isolated PostgreSQL database and synthetic/authorized
   sanitized SQLite copy. Verify migrations and importer from an empty target,
   a rerun/partial-failure case, and representative older SQLite schema
   versions. Never use a production URL in a test.
5. Complete multiple staging rehearsals, including realistic data volume,
   import time, application smoke tests, restore, rollback, and reconciliation.
   A successful test-adapter parity run is not a rehearsal.

### B. Take and verify the source backup

1. Announce and enter the approved maintenance window. Stop writes or use a
   separately designed and tested consistent snapshot/catch-up strategy.
2. Create a SQLite-consistent backup using SQLite's online backup facility or
   an equivalent tested provider snapshot that correctly handles WAL and
   shared-memory state.
3. Store the encrypted backup separately from the live volume with restricted
   access. Record checksum, timestamp, source version, schema version, and
   operator. Test restoration to an isolated instance before migration.
4. Do not proceed if backup verification, source integrity, available target
   capacity, or rollback ownership is uncertain.

### C. Migrate and reconcile

1. Apply the reviewed PostgreSQL baseline and forward migrations to an empty
   target using a least-privilege migration role. Capture migration output and
   target schema/version.
2. Import in dependency-aware order with the implemented utility. Preserve
   IDs, values, statuses, timestamps, relationships, and audit/payment
   references. Do not dual-write unless a separate consistency system has been
   designed and tested.
3. Validate source/target row counts for all 23 tables, checksums or approved
   field-level comparisons, unique constraints, foreign-key integrity,
   sequence positions, status/boolean distributions, timestamp ranges, listing
   provenance, and representative NGN/USD/GBP/EUR amounts. Independently
   investigate every difference; never silently discard records.
4. Run production-adapter tests and staging smoke tests against the target,
   including authentication, authorization, write/read flows, notifications,
   payment-disabled behavior, and restart/reconnection. Do not perform live
   payments.
5. Obtain explicit owner/operator sign-off on reconciliation and continue/stop
   decision. Only then change the application database configuration through
   the reviewed release process.

### D. Cut over, monitor, or roll back

1. Release writes only after the target is active and final health, data,
   authorization, and persistence checks pass. Monitor API errors, DB
   connection pool, latency, row/write outcomes, and backup status.
2. Preserve the source database and verified backup in a protected,
   read-only/quiesced state for the approved rollback period. Do not delete,
   overwrite, or repurpose the source during cutover.
3. If rollback is needed, stop writes and follow the rehearsed, owner-approved
   sequence. Decide explicitly how writes accepted after cutover are
   reconciled; do not simply switch back to a stale SQLite copy and lose them.
4. After the approved observation period, archive or retire source data under
   the approved retention and privacy policy. Keep migration evidence and
   backups only as long as policy permits.

## Backups and restoration after go-live

Before any database is treated as production-ready, define RPO/RTO, backup
frequency, retention, encryption, key ownership, access logging, off-site or
separate-failure-domain copies, restore compatibility, and alert escalation.
Managed backups/PITR do not replace an independent restore rehearsal.

- PostgreSQL: verify selected plan's backup/PITR retention, restore target
  behavior, access/network requirements, and point-in-time granularity. Perform
  a scheduled logical export where appropriate. Restore to a new isolated
  instance, verify schema and application invariants, then document cutback;
  never test by overwriting production.
- SQLite interim: use the SQLite online backup API or an explicitly verified
  WAL-consistent snapshot. A persistent volume is not a backup. Encrypt copies,
  retain more than one generation outside the volume's failure domain, and
  test a restore to an isolated service.
- Alert on failed/missed backups, storage limits, restore failures, migration
  errors, database unavailability, and connection exhaustion. Name an operator
  who receives and acts on alerts.

## Interim SQLite option

If PostgreSQL is not implemented, the owner may separately approve a
short-term SQLite launch only after validating all of the following:

- API `DATABASE_BACKEND=sqlite` is set and `DATABASE_PATH=/app/data/propinet.db`
  points to a durable, encrypted persistent disk; persistence across restarts,
  deploys and host replacement is demonstrated.
- Exactly one API instance accesses the database. Do not share the SQLite file
  across multiple application instances or use an ephemeral container disk.
- Backups include SQLite WAL state consistently and a restore to an isolated
  service has been rehearsed.
- Disk/database growth, write contention, rate limits, availability limits,
  restart recovery, monitoring, and an exit/migration plan are accepted.

This is a constrained interim architecture, not PostgreSQL readiness and not
a substitute for the implementation gates above.
