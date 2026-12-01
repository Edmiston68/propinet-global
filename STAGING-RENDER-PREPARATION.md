# PROPINET GLOBAL — Render staging preparation

**Status: preparation only.** This document and
[the staging Blueprint template](./deployment/render.staging.template.yaml)
do not create a service, connect an account, provision a disk, deploy code,
create DNS records, generate credentials or change production.

## 1. Approved scope and architecture

The proposed staging service is:

- Render Docker Web Service;
- exactly one API instance;
- no automatic deployment or preview generation;
- an encrypted Render persistent disk mounted at `/app/data`;
- `DATABASE_BACKEND=sqlite`;
- `DATABASE_PATH=/app/data/propinet.db`;
- `/api/ready` as the Render HTTP health-check path;
- all customer feature gates false at first boot;
- all payments and payment approvals false;
- no custom domain until DNS/TLS is separately approved;
- no PostgreSQL database or `DATABASE_URL`.

The template is deliberately not deployable until an approved plan, region
and reviewed branch replace the placeholder strings. The 1 GB disk is a
minimum staging preparation value; it can be increased but not reduced after
creation. Owner approval is required before any paid service or disk exists.

Render persistent disks are accessible to one service instance and prevent
horizontal scaling. A redeploy stops the existing instance before starting its
replacement, creating a short maintenance interval.

## 2. Fixed, prompted and excluded variables

### Safe fixed values in the template

| Variable | Staging value | Reason |
|---|---|---|
| `NODE_ENV` | `production` | Exercises production validation and fail-closed behavior. |
| `DATABASE_BACKEND` | `sqlite` | PostgreSQL is excluded from this stage. |
| `DATABASE_PATH` | `/app/data/propinet.db` | Uses the persistent disk mount. |
| `BACKUP_DIR` | `/app/data/backups` | Temporary same-volume backup destination during first verification. |
| `AUTHENTICATION_ENABLED` | `false` | Prevents customer account access until accepted. |
| `MARKETPLACE_ENABLED` | `false` | Prevents listing/report/saved-item access until accepted. |
| `ENQUIRIES_ENABLED` | `false` | Prevents enquiry access until accepted. |
| `PAYMENTS_ENABLED` | `false` | Prevents checkout and webhook mutation. |
| `PAYMENTS_COMPLIANCE_APPROVED` | `false` | No compliance activation. |
| `PAYMENTS_VERIFICATION_TESTED` | `false` | No provider verification claim. |
| `INVESTMENT_FEES_COMPLIANCE_APPROVED` | `false` | No investment-fee activation. |

### Prompted privately in the Render dashboard

These values use `sync: false` and must never be committed to the Blueprint:

| Variable | Classification | Staging requirement |
|---|---|---|
| `JWT_SECRET` | Secret | Unique staging-only random value, at least 32 characters. |
| `ADMIN_EMAIL` | Sensitive operational value | Deliverable staging administrator address. |
| `ADMIN_PASSWORD` | Secret | Unique staging value, 12–72 UTF-8 bytes. |
| `CORS_ORIGIN` | Configuration | Exact HTTPS staging frontend origin(s), comma-separated. |
| `PUBLIC_SITE_URL` | Configuration | Trusted staging frontend origin for reset links; also payment-only if payments are later approved. |
| `TRUST_PROXY` | Configuration | Leave unset until Render's actual proxy path is verified; then use only a bounded supported value. |
| `RESEND_API_KEY` | Secret | Staging-only email provider key. |
| `EMAIL_FROM` | Controlled configuration | Verified staging sender. |
| `TWILIO_ACCOUNT_SID` | Sensitive | Staging account identifier. |
| `TWILIO_AUTH_TOKEN` | Secret | Staging-only provider token. |
| `TWILIO_FROM_NUMBER` | Controlled configuration | Verified staging sender in E.164 form. |

Render supplies `PORT`; do not hardcode it for the service. Current production
startup validates both email and SMS notification configuration, so a staging
service cannot become ready until both channels have valid staging values.

### Excluded variables

Do not configure any of the following in this staging Blueprint:

- `DATABASE_URL` or any PostgreSQL connection value;
- `LOCAL_POSTGRES_*`;
- live `PAYSTACK_*` or `STRIPE_*` secrets;
- `PAYMENTS_ENABLED=true`;
- production feature-gate values;
- production `PUBLIC_API_BASE_URL` values in unapproved previews.

## 3. Required approvals before Blueprint use

1. Select and approve the Render region.
2. Select and approve a paid plan. The published minimum paid Web Service
   estimate is US$7/month; this is a price floor, not a capacity recommendation.
3. Approve the 1 GB minimum disk at the current published estimate of
   US$0.25/month, plus any chosen increase.
4. Identify an approved reviewed branch containing the complete release
   candidate. The current local implementation is not committed.
5. Approve staging operator accounts, secret-manager access and provider MFA.
6. Define the HTTPS staging frontend origin for `CORS_ORIGIN` and
   `PUBLIC_SITE_URL`.
7. Approve staging-only Resend and Twilio sender/recipient configuration.
8. Approve an encrypted off-volume backup destination.
9. Record RPO, RTO, retention, incident contacts and rollback owner.

## 4. Health-check evidence procedure

After separate service-creation approval, record the following without exposing
environment values:

```sh
STAGING_API_ORIGIN=https://<approved-staging-service>.onrender.com

curl -fsS "$STAGING_API_ORIGIN/api/health"
curl -fsS "$STAGING_API_ORIGIN/api/ready"
curl -fsS "$STAGING_API_ORIGIN/api/launch-config"
```

Expected initial results:

- `/api/health` returns `200`;
- `/api/ready` returns `200` with `status: "ready"`;
- `/api/launch-config` reports authentication, marketplace and enquiries as
  `false`, and investor groups as non-binding.

Confirm:

- Render's configured health-check path is `/api/ready`;
- a temporary forced readiness failure produces a failed health response;
- Render restarts an unhealthy instance and the event is visible in logs;
- HTTPS certificate verification succeeds without `-k`;
- forwarded HTTPS and the chosen `TRUST_PROXY` value are validated at the edge.

Verify failed feature access without authentication or writes:

```sh
curl -sS -o /dev/null -w '%{http_code}\n' \
  "$STAGING_API_ORIGIN/api/listings"

curl -sS -o /dev/null -w '%{http_code}\n' \
  -X POST -H 'Content-Type: application/json' -d '{}' \
  "$STAGING_API_ORIGIN/api/monetization/webhooks/paystack"
```

Both requests must return `503` while their feature/payment gates remain
disabled. Do not send valid payment signatures or provider credentials.

## 5. Persistence, backup and restore evidence

### Persistence

1. Create a synthetic staging record through an approved staging test flow.
2. Restart only the staging service.
3. Verify the record remains available.
4. Verify only one service instance is running.
5. Inspect disk usage and confirm `/app/data` persists across the restart.

### Backup

Run inside the authorized staging service:

```sh
node scripts/backup-sqlite.js \
  --source "$DATABASE_PATH" \
  --dest-dir "$BACKUP_DIR"
```

Record only:

- command exit status;
- backup filename;
- byte size;
- SHA-256 checksum;
- `integrity_check: ok`;
- zero `foreign_key_check` violations.

Render's daily disk snapshot is an additional safety layer, not the application
backup. It is same-region and retained for seven days. It must not be treated as
the only SQLite recovery method.

### Off-volume copy

Transfer the verified backup from the disk-backed service to the separately
approved encrypted storage. Use the SSH/SCP details supplied by Render; do not
place credentials, SSH commands containing secrets, or backup contents in this
repository. Verify the checksum after transfer and confirm access restrictions.

### Isolated restore rehearsal

Do not restore over the staging live database. First create an isolated target
that does not exist:

```sh
mkdir -p /app/data/restore-rehearsal
node scripts/restore-sqlite.js \
  --backup /approved/path/to/verified-backup.sqlite \
  --target /app/data/restore-rehearsal/propinet-restored.db
```

The command must:

- refuse if the target already exists;
- verify integrity and foreign keys;
- create the restored file as mode `0600`;
- print a SHA-256 checksum.

Then verify the restored database independently, compare row counts, and start
an isolated smoke process only under an approved test plan. Stop and preserve
the rehearsal evidence. Do not replace the live `propinet.db`.

### Rollback

Before a staging release:

1. Record the current image/revision.
2. Create and offload a verified backup.
3. Record the backup checksum and critical row counts.
4. Stop the old service during the Render disk-backed redeploy.
5. If rollback is required, restore only to an absent target after preserving
   the failed database and deploy the recorded prior revision.
6. Verify readiness, integrity, row counts and a synthetic login/listing flow.

## 6. Outstanding blockers

| Blocker | Required approval/action | Verification |
|---|---|---|
| Region not selected | Approve Oregon, Ohio, Virginia, Frankfurt or Singapore with data-residency rationale. | Render service configuration and evidence record. |
| Plan not selected | Approve paid compute tier after workload review. | Render service plan and budget approval. |
| Reviewed branch absent | Review the current local worktree and authorize a release change set. | Exact commit/revision and CI result. |
| Staging frontend origin unknown | Provision/approve a separate Netlify staging context without production secrets. | Exact HTTPS origin and generated public API configuration. |
| Staging secrets absent | Privately configure separate JWT/admin/email/SMS values. | Redacted environment register and successful production-mode startup. |
| Proxy policy unknown | Inspect Render forwarded-header behavior without assuming a hop count. | Rate-limit and forwarded-HTTPS edge tests. |
| Off-volume backup target unknown | Approve encrypted storage, retention, credentials and access. | Restore a copied backup and compare checksum. |
| Monitoring not connected | Approve alert channel and named recipients. | Trigger readiness, restart, disk and backup-age alerts. |
| Contacts/RPO/RTO unresolved | Assign operator/rollback owner and approve recovery targets. | Signed incident and rollback tabletop record. |
| DNS/TLS staging decision unresolved | Use the Render hostname initially, or approve a staging subdomain later. | Certificate verification and HTTPS request evidence. |

## 7. Stop conditions

Stop staging preparation and request authorization if any step would:

- create or change a paid service or disk;
- modify a Render, Netlify or Namecheap account;
- create or reveal a production secret;
- use production customer data;
- enable any payment or feature gate;
- change DNS/TLS;
- replace or delete a live database;
- bypass the reviewed branch or deployment approval process.
