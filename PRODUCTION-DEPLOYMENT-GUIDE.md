# PROPINET GLOBAL production deployment guide

**Status: preparation only.** No provider, Netlify site, domain, DNS record,
production database, or payment account was changed. Do not treat this guide as
evidence that a production deployment has been completed or verified.

This is the primary production deployment guide. Use the
[deployment checklist](./PRODUCTION-DEPLOYMENT-CHECKLIST.md) for release gates,
the [environment register](./PRODUCTION-ENVIRONMENT-VARIABLES.md) for backend
configuration, and the [database guide](./PRODUCTION-DATABASE-GUIDE.md) for
SQLite locking and recovery. Historical reports and planning documents are not
evidence of current deployment readiness.

## Controlled first launch

| Component | Launch decision |
|---|---|
| Frontend | Netlify |
| Backend | One separately hosted Express API instance |
| Database | Single-instance SQLite on durable storage |
| Payments | Disabled |
| Authentication | Enable only after production verification |
| Marketplace | Enable only after end-to-end production verification |
| Investor groups | Discussion and voting only; strictly non-binding |
| Enquiries | Enable only after production verification |
| PostgreSQL | Deferred migration |

In production, authentication, marketplace and enquiry routes default to
disabled. Set `AUTHENTICATION_ENABLED`, `MARKETPLACE_ENABLED` and
`ENQUIRIES_ENABLED` to `true` independently only after their release checks
pass. `/api/launch-config` exposes the public gate state to the frontend.

## Supported first-launch architecture

- **Frontend:** Netlify static site built from the repository and published
  from `dist/`.
- **API:** Render paid Node.js Web Service running the existing Express
  application, with the public API origin `https://api.propinetglobal.com`.
- **Database:** Single-instance SQLite on encrypted durable storage.
- **PostgreSQL gate:** The current application is **not ready to connect to
  managed PostgreSQL**. Production currently initializes SQLite in
  [`src/db.js`](./src/db.js), and the PostgreSQL adapter in
  [`src/postgres-local-db.js`](./src/postgres-local-db.js) is deliberately
  limited to explicitly enabled, loopback-only local development. Implement
  and test production PostgreSQL support, schema migration, data migration,
  backup, restore, and rollback before selecting PostgreSQL for a live
  deployment. `DATABASE_URL` alone does not switch the application to
  PostgreSQL.
- **Domain and TLS:** Configure `propinetglobal.com` and
  `www.propinetglobal.com` on Netlify and `api.propinetglobal.com` on the API
  host after owner approval. Verify DNS and certificates in the respective
  control panels; this repository cannot establish that they exist.
- **Environments:** Keep production and preview/staging API, database, signing
  secrets, payment credentials, and provider webhooks separate. Do not allow
  untrusted preview deployments to use production secrets or production data.

For the controlled first launch, the API needs a durable disk mounted at
`/app/data`, `DATABASE_BACKEND=sqlite`, `DATABASE_PATH=/app/data/propinet.db`,
and exactly one API instance. Do not run multiple instances against a shared
SQLite file or an ephemeral container filesystem. Managed PostgreSQL remains a
subsequent migration, not part of this release.

## Hosting costs and pricing evidence

Provider pricing was checked on **2026-11-10** using official pricing pages.
These are published entry prices, not quotes for this application or
recommendations that the smallest tier can safely support production traffic.
Recheck the providers' live pricing, usage rules, region, and selected
configuration before approval or purchase.

| Provider/service | Verified published price | Interpretation and exclusions |
|---|---:|---|
| Netlify Free | **US$0/month**, 300 credits/month | Entry plan only; check current credit consumption and plan limits before relying on it for a live site. |
| Netlify Personal | **US$9/month**, 1,000 credits/month | Optional individual paid plan; credits and any additional usage are subject to current plan rules. |
| Netlify Pro | **US$20/month**, 3,000 credits/month | Optional team plan; choose based on required controls and usage, not as a deployment prerequisite. |
| Render Starter Web Service | **US$7/month**, 512 MB RAM | Lowest paid always-on web-service tier published at review time. It is not a capacity recommendation for this API. |
| Render PostgreSQL Basic-256mb | **US$6/month**, 256 MB RAM | Entry paid managed database tier. Additional database storage is billed separately; memory, connection, backup, and recovery limits must be checked against the workload. |
| Namecheap `.com` registration | **US$15.98/year**, excluding applicable ICANN fee | Official price effective November 1, 2026; promotions and domain-specific conditions may vary. |
| Namecheap `.com` renewal | **US$19.98/year**, excluding applicable ICANN fee | Official renewal price effective November 1, 2026. Domain ownership, renewal date, and account pricing were not inspected. |

The Render entry-tier combination is **US$13/month** for a paid API service
and paid PostgreSQL instance, before any Netlify plan, additional database
storage, taxes, bandwidth or other usage, support, messaging-provider charges,
payments fees, and domain fees. This is a verified price floor, **not** a
production budget or a recommendation to use those resource sizes. No
workload-based estimate is supportable until expected traffic, data size,
availability, and recovery requirements are known.

Official price references, checked 2026-11-10:
[Netlify pricing](https://www.netlify.com/pricing/),
[Render pricing](https://render.com/pricing),
[Render PostgreSQL](https://render.com/docs/postgresql),
[Render web services](https://render.com/docs/web-services),
[Namecheap domain pricing](https://www.namecheap.com/domains/#pricing), and
[Namecheap's November 1, 2026 `.com` price change](https://www.namecheap.com/support/knowledgebase/article.aspx/10840/2201/com-price-change-november-1-2026/).

## Netlify frontend and API

`netlify.toml` builds with `npm run build` and publishes `dist/`; it does not
host `server.js`, provide the application's database, or configure a Netlify
Function for the Express routes. The build copies `index.html`, `app.js`,
`styles.css`, `currency-data.js`, and `phone-data.js` into `dist/`, and
generates `api-config.js` there from the public `PUBLIC_API_BASE_URL` build
variable. `api-config.js` is a required frontend asset, not a checked-in
source file or a place for secrets. The build script requires:

```text
PUBLIC_API_BASE_URL=https://api.propinetglobal.com
```

Set this as a **public Netlify build variable**, with an HTTPS origin only
(no `/api` path, query, fragment, or credentials). It is embedded in the
frontend and is not a secret. The backend must set `CORS_ORIGIN` to the exact
production frontend origins, for example:

```text
https://propinetglobal.com,https://www.propinetglobal.com
```

Add a preview origin only if that preview is trusted and intentionally
permitted. CORS is a browser policy, not authentication or a substitute for API
authorization. Test successful preflight and API calls from the actual
production and approved preview origins after deployment.

The app currently stores its bearer token in browser `sessionStorage`; it does
not use an HTTP-only secure session cookie. Do not describe cookie-based
session protections as configured. Protect against XSS through the normal
application security lifecycle, use HTTPS everywhere, and consider a separately
reviewed cookie/BFF architecture only as a future feature change.

## HTTPS, proxies, and headers

### Domain and DNS configuration

1. Confirm the domain is under the owner's Namecheap account and inspect the
   existing DNS zone before any change. Keep existing mail-related MX, SPF,
   DKIM, and DMARC records intact.
2. Add `propinetglobal.com` and `www.propinetglobal.com` in the Netlify site
   domain settings. Add `api.propinetglobal.com` as a custom domain on the
   Render API service.
3. Use the exact DNS records and verification instructions shown in each
   provider's dashboard. Enter those values in Namecheap DNS only after owner
   approval. Do not copy generic sample IPs, replace nameservers, or remove
   unrelated records without an approved DNS change plan.
4. Wait for provider verification and certificate provisioning. Verify each
   hostname's DNS resolution, certificate validity/coverage and renewal state,
   and HTTP-to-HTTPS behavior before publishing the production frontend.
5. Set `PUBLIC_API_BASE_URL` to `https://api.propinetglobal.com` and configure
   the API's `CORS_ORIGIN` with the exact approved frontend origins. Re-test
   the browser-to-API path after DNS and TLS are live.

No Namecheap account, DNS record, domain ownership, or certificate state was
accessed or changed for this documentation task.

### HTTPS, proxy trust, and headers

- Configure TLS at both Netlify and the API host; use HTTPS-only public origins.
  Verify certificate issuance, renewal, HTTP-to-HTTPS behavior, and hostname
  coverage in provider dashboards and with authorized requests.
- `src/security-headers.js` applies API headers and conditional HSTS. The
  Netlify configuration sets static-site headers. Verify both response sets
  after deployment; one does not replace the other.
- Leave `TRUST_PROXY` unset until the host's actual proxy chain is known. Then
  configure only a verified bounded hop count or explicit trusted proxy IP/CIDR
  values supported by the application. Do not use blanket trust (`true` or
  `*`): client IP affects rate limiting and forwarded HTTPS affects security
  decisions.
- Keep authentication rate limiting enabled. If traffic is spread across
  multiple application instances, review whether the current database-backed
  limiter is shared and behaves correctly under that deployment topology.
- Use a host health check for `GET /api/ready`; `/api/health` is liveness only.
  A successful health response
  alone does not prove database recovery, migrations, notification delivery,
  authorization, or payment correctness.

## Deployment sequence

1. Review the [environment variable register](./PRODUCTION-ENVIRONMENT-VARIABLES.md)
   and [database guide](./PRODUCTION-DATABASE-GUIDE.md); resolve all explicit
   blockers.
2. Implement and independently test production PostgreSQL support, or formally
   approve the constrained single-instance SQLite interim approach and its
   persistent storage and recovery plan.
3. Create isolated staging services first. Set staging-only origins, secrets,
   database, mail/SMS provider test configuration, and payment sandbox
   credentials. Never copy production records into staging.
4. Configure protected deployment branches, mandatory checks and review,
   environment-scoped secrets, least-privilege provider access, deployment
   previews without production secrets, and an owner-approved rollback plan.
5. Configure the API readiness health check and environment variables on the backend
   host. Do not put backend secrets in Netlify variables or frontend files.
6. Configure `PUBLIC_API_BASE_URL` in Netlify, build a reviewed frontend, and
   check the generated output for secret-like values before publishing. The
   repository build script deletes/recreates `dist` and currently rejects
   alternate output directories. Do not run it in a worktree where the
   existing `dist` must be preserved; use CI or a clean, isolated checkout
   instead.
7. After explicit owner approval, configure domains/TLS and deploy staging.
   Run the release checks in
   [the deployment checklist](./PRODUCTION-DEPLOYMENT-CHECKLIST.md).
8. Promote to production only after the owner approves, all release gates pass,
   backups and restores are tested, and rollback has been rehearsed. This
   preparation did not deploy or authorize a deployment.

## SQLite backup and restore (interim deployment)

The full runbook is [DATABASE-BACKUP-RESTORE-GUIDE.md](./DATABASE-BACKUP-RESTORE-GUIDE.md).
The API image contains the backup script at `/app/scripts/backup-sqlite.js`.
Tests, documentation, database files and environment files are not in the image.

**Create a backup** (safe while the API runs; replace `<container>`):

```bash
docker exec <container> node scripts/backup-sqlite.js
```

- The script uses `DATABASE_PATH` (`/app/data/propinet.db`). Backups go to
  `/app/data/backups/` on the same durable volume, named
  `propinet.db.backup-<UTC timestamp>-<id>.sqlite`. Set `BACKUP_DIR` to use
  another mounted path. A new backup never overwrites an older one.
- It checks `integrity_check` and `foreign_key_check` and exits non-zero on
  failure. A failure can occur after publication; inspect and preserve the
  backup directory rather than assuming no backup was kept.
- Copy the backup off the volume (for example `docker cp`) and record its
  `sha256sum`. A backup on the same volume does not survive loss of the volume.

**Restore safely:**

1. Obtain owner approval and establish recovery access to the disk and tools
   with all database users stopped; do not assume access remains after shutdown.
   Then stop and verify all database users, including the API.
2. Verify the chosen backup (`integrity_check` ok, zero `foreign_key_check`
   rows) and its checksum.
3. Move, do not delete, `propinet.db`, `propinet.db-wal` and `propinet.db-shm`
   into a dated preserved folder on the volume. Confirm the target database
   path no longer exists.
4. Restore with the overwrite-refusing command:
   `node scripts/restore-sqlite.js --backup /path/to/verified.sqlite --target /app/data/propinet.db`.
   The command verifies the source and restored copy, creates the target only
   when absent, sets mode `600`, and prints its checksum. It never replaces an
   existing database.
5. Check ownership: the file must belong to the API user (`node`, uid 1000).
   Correct ownership only through an administrator-approved operation if the
   restore was performed as root.
6. Start the API, confirm `/api/ready` returns 200, and re-run the integrity and
   foreign-key checks on the restored file.

**Not yet operationally verified:** the optional scheduler, encrypted off-site
storage, alerts and independent recovery. The basic backup command creates a
plaintext local copy; encryption and transfer require separately configured
tools. Do not call the backup arrangement production-ready before the controls
are approved, configured and tested in their real operating environment.

## Payments

Keep payments disabled until provider ownership, compliance, webhook endpoint
and signing secrets, test-mode checkout, signed event delivery, reconciliation,
refund/chargeback handling, and monitoring are verified. Use provider sandbox
accounts and synthetic test identities only. Preserve the supported NGN, USD,
GBP, and EUR behavior and existing Paystack/Stripe integration. Never set
production flags or keys in a preview deployment. The exact gates and variable
names are listed in
[the environment variable register](./PRODUCTION-ENVIRONMENT-VARIABLES.md).
