# PROPINET GLOBAL production database guide

## Current supported state

Production startup requires `DATABASE_BACKEND=sqlite` and an explicit
`DATABASE_PATH`. [`src/db.js`](./src/db.js) opens that SQLite database and
applies schema initialization and migrations. The container declares
`/app/data` as a volume.
[`src/postgres-local-db.js`](./src/postgres-local-db.js) is a local development
and test adapter: it requires an explicitly enabled development environment,
a loopback host, and isolated `propinet_test_*` database and schema names.

Stage 1 provides an asynchronous PostgreSQL adapter in
[`src/postgres-database.js`](./src/postgres-database.js). Stage 3A adds an
async factory in [`src/async-database.js`](./src/async-database.js) and a
worker-backed SQLite adapter in
[`src/sqlite-async-database.js`](./src/sqlite-async-database.js). These
interfaces are not replacements for the synchronous `src/db.js`: the server
uses the async SQLite connection for authentication, rate limiting, and some
feature reads in local development or when SQLite is explicitly selected.
Other feature operations still use a separate synchronous SQLite connection.
PostgreSQL startup remains
rejected until all application database callers are integrated. Setting
`DATABASE_URL` alone does not switch the runtime to PostgreSQL. The async
factory requires explicit `DATABASE_BACKEND=postgres` plus `DATABASE_URL` in
production, or explicit `DATABASE_BACKEND=sqlite` plus a persistent
`DATABASE_PATH` for production SQLite. It defaults to SQLite only outside
production. Do not bypass the local adapter safeguards or deploy assuming
these interfaces are a complete application database integration.

The synchronous and asynchronous SQLite adapters enforce one process per
database. Connections in the same process share ownership of the lock and
retain it until the last connection closes. They resolve valid database
symlinks to their target, reject dangling symlinks, and create an exclusive
lock keyed by the database file's filesystem device and inode, in addition
to the canonical-path lock sidecar. Processes sharing
the database must run as the same service user and share Node's
`os.tmpdir()/propinet-global-sqlite-locks-<uid>`, filesystem namespace, and a
filesystem with stable device/inode identities. A shared database across
containers or hosts with isolated temporary directories is unsupported. Clean
shutdown releases both locks. A stale lock after an unclean shutdown must only
be removed manually after verifying that no process is using the database.
The database itself is at `realpath(DATABASE_PATH)`; do not delete it. Remove
only its sidecar at `realpath(DATABASE_PATH) + ".instance-lock"` and the
matching device/inode lock. Never automatically delete stale locks.

The async factory's production selection rules do not make PostgreSQL
available to current application startup:

| Environment | Selection behavior |
|---|---|
| Development/test | `DATABASE_BACKEND` may be omitted and SQLite is selected; optional `DATABASE_PATH` selects the SQLite file. |
| Production SQLite | Explicit `DATABASE_BACKEND=sqlite` and persistent `DATABASE_PATH` are required; `:memory:` is rejected. |
| Production PostgreSQL | Explicit `DATABASE_BACKEND=postgres` and valid `DATABASE_URL` are required; the Stage 1 adapter also validates TLS and its pool settings. |
| Production without explicit selection | Rejected by the new factory. |

This factory is not yet a replacement for the existing synchronous
`src/db.js`, and it does not initialize application tables, bootstrap users,
seed plans/listings, or run migrations.

The runtime dependency `better-sqlite3` remains in `package.json`, and
`src/db.js` directly creates a SQLite database. The existing
`src/postgres-local-db.js` remains restricted to local/test use; it is separate
from the new standalone adapter. The async SQLite adapter executes SQLite
operations in a worker thread and serializes each connection/transaction; it
does not reuse or rename the synchronous `better-sqlite3` API. The Stage 1
PostgreSQL adapter verifies connectivity only; neither adapter creates
application tables or applies migrations. The local PostgreSQL schema
translation is not a production schema migration system.

## Stage 1 adapter configuration

These settings are consumed only if the standalone adapter is explicitly
instantiated. They are **not currently application startup settings**. Keep
them exclusively in the API host's secret manager; never add them to Netlify
build settings, frontend source, or browser-visible configuration.

| Variable | Required by adapter | Purpose and constraints |
|---|---|---|
| `NODE_ENV` | Yes | Must equal `production`. |
| `DATABASE_URL` | Yes | Secret PostgreSQL URL with protocol, host, database path, username, and password. Keep only on the API server. SSL options other than `sslmode` and duplicate identity/target query parameters are rejected. |
| `DATABASE_SSL_CA` | No | Optional PEM certificate-authority bundle for a provider trust chain not in the host's default trust store. The adapter validates the PEM certificate(s) and keeps certificate verification enabled. |
| `DATABASE_POOL_MAX` | No | Maximum pool size, default `10`, allowed `1`–`50`. |
| `DATABASE_CONNECTION_TIMEOUT_MS` | No | Connection timeout, default `5000`, allowed `1000`–`30000`. |
| `DATABASE_IDLE_TIMEOUT_MS` | No | Idle pool connection timeout, default `30000`, allowed `1000`–`300000`. |
| `DATABASE_STATEMENT_TIMEOUT_MS` | No | PostgreSQL statement timeout, default `25000`, allowed `1000`–`120000`. |

The adapter always configures TLS with `rejectUnauthorized: true`; do not
disable certificate checks to accommodate a provider. Before choosing a
managed provider or connection route, verify its certificate chain and
hostname can be validated by Node using the system trust store or the supplied
CA bundle. The adapter's `initialize()` executes only `SELECT 1`; it does not
run schema setup or migrations.

## Current schema and migration considerations

The SQLite schema is initialized in `src/db.js` and evolved by
`src/sqlite-migrations.js` and `src/auth-token-version-migration.js`. The
current 23-table schema is grouped as follows:

| Area | Tables |
|---|---|
| Identity and abuse controls | `users`, `auth_rate_limits` |
| Listings and enquiries | `listings`, `messages`, `reports`, `saved_listings` |
| Investor workflows | `investment_opportunities`, `investor_alert_preferences`, `investment_interests`, `investment_orders`, `investor_groups`, `investor_group_members`, `investor_group_posts`, `investor_group_proposals`, `investor_group_votes` |
| Services and audit | `cleaning_service_requests`, `admin_audit_log` |
| Plans, billing, and promotion | `monetization_plans`, `monetization_settings`, `billing_transactions`, `subscriptions`, `ad_campaigns`, `promotional_campaigns` |

Porting this schema requires explicit decisions and tests for SQLite
`INTEGER PRIMARY KEY AUTOINCREMENT` behavior, integer-backed boolean flags,
integer-valued prices/amounts, `TEXT` timestamps and SQLite `CURRENT_TIMESTAMP`
defaults, foreign-key actions, `CHECK` constraints, partial/unique indexes,
and queries using SQLite date functions. Preserve the meaning and precision of
currency amounts; do not infer units or convert values without auditing all
writers, readers, and payment-provider paths. PostgreSQL transactions,
parameter binding, generated IDs, and constraint/migration behavior must be
tested through the production adapter, not inferred from the local adapter's
tests.

The current SQLite migrations are not a production PostgreSQL migration
history. Design a complete, ordered PostgreSQL baseline and forward-migration
runner, including a strategy for already-existing SQLite installations and
versioned migration state. Verify every table and index against the actual
SQLite schema, then test upgrade from representative older schema versions and
repeat/recovery behavior before moving data.

## Target configuration

Once production PostgreSQL support is implemented and independently validated:

- Provision a managed PostgreSQL database in the same region as the API.
- Use a private database connection from the API service; do not expose the
  database to the public internet.
- Require TLS for connections. Verify the provider's certificate validation
  guidance and configure the application to verify the server certificate;
  do not rely on `sslmode=require` alone as proof of certificate identity.
- Store the URL and any TLS material only in the backend host's secret store.
  Use a least-privilege application role, not the database owner role.
- Set pool limits against the provider's connection cap and all API instances.
  Configure connection and statement timeouts; validate behavior on transient
  disconnects and fail startup clearly if the database cannot be reached.
- Keep schema migrations versioned, ordered, idempotent where appropriate,
  observable, and separately controlled from normal user traffic. Take a
  verified restorable backup before schema-changing releases.
- Prefer managed point-in-time recovery/backups when offered at the chosen
  tier. Independently export and restore backups on a schedule appropriate to
  the business's recovery-point and recovery-time objectives.

The Stage 1 adapter variables are specified above, but must not be added to a
production host as a database cutover yet: the application does not select or
use this adapter. Integrating PostgreSQL application selection, remaining
application query/caller refactoring, PostgreSQL schema migrations, SQLite data migration, isolated
integration tests, and restore rehearsal remain required.

## Required PostgreSQL engineering and migration gates

Before any production data move:

1. Wire the Stage 1 adapter into an explicit, fail-closed database selection
   and lifecycle. Keep SQLite working for development/tests and verify startup
   and shutdown behavior for each configured backend.
2. Review every query, transaction boundary, parameter binding, foreign key,
   uniqueness constraint, timestamp, integer/boolean representation, index,
   and ordering assumption across both engines.
3. Add isolated PostgreSQL integration tests for all API and business
   workflows, authentication and token-version migrations, admin operations,
   payment transaction transitions, duplicate webhooks, and concurrent writes.
   Existing local PostgreSQL parity tests alone do not validate production
   pooling, remote TLS, migrations, operations, or recovery.
4. Define and test a data-migration tool against synthetic data and a protected,
   authorized non-production copy. Preserve IDs, ownership, statuses, audit
   history, timestamps, country/currency data, and payment transaction
   references. Validate row counts, uniqueness, referential integrity, and
   representative amounts before and after migration.
5. Rehearse a write freeze or another explicitly reviewed consistency strategy,
   a final migration, rollback, backup restore, and reconciliation. Do not
   dual-write to SQLite and PostgreSQL unless a separately designed and tested
   consistency mechanism exists.
6. Obtain owner approval and an operational window before touching production
   data. No production database access or migration was performed for this
   guide.

Do not use the test adapter against production or rename a production database
to fit its test allowlist. Do not import data before the restore and rollback
procedures have been demonstrated.

## SQLite interim option

If the owner explicitly approves an interim SQLite launch before PostgreSQL
support exists:

- Set `DATABASE_BACKEND=sqlite` and `DATABASE_PATH=/app/data/propinet.db`.
  Mount `/app/data` on durable, encrypted storage. Confirm the storage persists
  across deploys, restarts, and rescheduling in the selected region.
- Run one API instance only. SQLite on a local disk is not a multi-instance
  shared database. Do not mount the same SQLite file concurrently on several
  API instances.
- Monitor free disk space, database/WAL size, write failures, and API health.
  Protect filesystem access and restrict database files to the service user.
- Schedule SQLite-consistent backups; do not copy only the main database file
  while the app is writing in WAL mode. Use SQLite's online backup facilities
  or a provider snapshot with documented SQLite/WAL consistency. Encrypt
  backups and restrict access.
- Test restore to a separate non-production instance with the same supported
  application version. Verify schema, account/listing counts, and critical
  workflows before relying on the backup.
- Retain multiple protected backup generations in a different failure domain
  from the live volume. Define recovery objectives, alert on failures, and
  rehearse rollback.

This interim option keeps existing SQLite compatibility but has single-instance
availability and scaling constraints. A persistent volume by itself is not a
backup strategy.

## Backups, retention, and recovery

Before launch, the owner must select and record:

- Recovery point objective (maximum acceptable data loss) and recovery time
  objective (maximum acceptable downtime).
- Automated backup schedule, retention, encryption, access policy, and
  off-platform/off-region copy where appropriate.
- Database and application version compatibility for restores.
- Named operator, incident contacts, restore approval, and a tested procedure
  to restore into an isolated environment before replacing production.
- Monitoring and alert delivery for backup completion, storage thresholds,
  database availability, migration failure, and connection exhaustion.

Never restore a backup over production as a test. Do not delete production data
or backups during a deployment or migration.
