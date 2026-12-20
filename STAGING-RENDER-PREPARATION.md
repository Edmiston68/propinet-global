# PROPINET GLOBAL — Render staging preparation

**Status: preparation only.** This document and
[the staging Blueprint template](./deployment/render.staging.template.yaml)
do not create a service, connect an account, provision a disk, deploy code,
create DNS records, generate credentials or change production.

Numbered sections in this document are not approval gate numbers. Gates 1–11
are recorded in [the staging approval checklist](./STAGING-APPROVAL-CHECKLIST.md).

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

The template records the selected Frankfurt region, the published
`0.5c-512mb` $7/month plan, and the reviewed branch
`release/staging-2026-12-01`. Verify the exact reviewed recovery revision,
its CI results and the branch target before any deployment. The 1 GB disk is a
minimum staging preparation value; it can be increased but not reduced after
creation. Owner approval is required before any paid service or disk exists.

Render persistent disks are accessible to one service instance and prevent
horizontal scaling. A redeploy stops the existing instance before starting its
replacement, creating a short maintenance interval.

The staging template requires a writable Linux mount at `/app/data` before
SQLite is opened. This catches a missing mount but does not establish that it
is the correct persistent Render disk or prevent a new database on an empty
replacement disk. Verify disk identity, service-user ownership, existing data
and restart persistence in an authorized staging rehearsal. Stop if the mount is
missing or unexpected; do not write customer data to an ephemeral directory.

### Four-blocker verification handover

These are procedures for future separately authorized staging-only work, not
permission to create, change, restart or deploy any service, write to R2, or
send notifications. Use only a designated synthetic database and recipient.
Record operators, scope, stop conditions, timestamps and protected evidence;
never record secret values. Stop if account, service, disk, image, target or
recovery access is ambiguous.

Read-only check on 5 December 2026: Render CLI authentication succeeded, one
workspace was accessible, and the active workspace listed no services,
including previews. This is historical evidence, not the current service
inventory. A later owner-reported staging service is
`propinet-global-staging-1208`; its account, disk and current configuration
still require independent verification.
The template's enabled scheduler starts a backup immediately, so its first
startup can write to R2. Explicit authorization for that external write is
required in addition to any staging deployment authorization.

### Provider snapshot - 16 December 2026

The approved service's four customer and payment feature flags are explicitly
`false`, satisfying the previously failed email-only startup check. This is
configuration evidence, not proof of a successful startup. The existing
Render service serves its own staging frontend and API. Use
`https://propinet-global-staging-1208.onrender.com` for Render
`CORS_ORIGIN`, `PUBLIC_SITE_URL`, and GitHub's protected
`STAGING_API_ORIGIN` and `STAGING_FRONTEND_ORIGIN`; do not create another
staging frontend project. At that time, the Render CORS origin was a
production host and needed correction before deployment.

Update on 19 December 2026: the configured Render CORS origin was corrected
to the existing staging service origin. Live verification is still pending
because the service has no running instance; do not change CORS again without
new evidence of a defect.

### Existing service configuration checklist

The following reflects the read-only Render and GitHub checks on 19 December
2026. Reconfirm settings before any separately approved action. Do not record
recipient addresses, credentials or encryption identities in this document.
No configuration change or deployment is authorized by this checklist.
The 20 December saved-variable preflight confirmed the staging public URL,
single-recipient allowlist alignment and R2 prefix now pass local configuration
checks; these checks do not verify provider access, recipient ownership, or
runtime behavior.

- [x] `PUBLIC_SITE_URL` matches the existing staging service origin.
- [x] `STAGING_EMAIL_ALLOWLIST` contains one recipient matching `ADMIN_EMAIL`
  and `BACKUP_ALERT_EMAIL`; recipient approval remains a separate check.
- [x] `R2_BACKUP_PREFIX` passes the candidate's staging-prefix format check;
  destination isolation and access remain separate checks.
- [x] `BACKUP_ALERT_STATE_DIR` was verified on 20 December as the absolute path
  `/app/data/backups`. This is saved-configuration evidence, not proof of
  successful startup or alert delivery.
- [ ] Independently verify the staging Resend account, API key scope, sender
  domain and recipient isolation. Keep
  `STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED=false` until that verification
  and explicit approval are complete.
- [ ] Independently verify the staging R2 account, bucket, prefix, credential
  scope and separate age recovery-key custody. Keep
  `STAGING_BACKUP_R2_WRITE_APPROVED=false` until the destination, recovery
  arrangements and immediate first backup write are explicitly approved.
- [ ] Add GitHub staging environment secrets
  `RENDER_STAGING_DEPLOY_HOOK_URL` and `RENDER_STAGING_API_KEY`, and assign
  a required reviewer. The secrets and reviewer were absent in the last
  metadata check. Both GitHub staging origin variables already matched the
  existing service origin.
- [ ] Review the uncommitted candidate, obtain passing CI for its exact commit,
  establish an approved viable rollback plan and obtain separate deployment
  authorization. A rollback SHA alone is not proof of recoverability.
- [ ] After a separately authorized deployment, verify HTTP 200 readiness,
  staging notification isolation, persistent storage, independent monitoring,
  encrypted off-volume backup and isolated restore. These remain unverified.

The last check found the configured age recipient syntactically valid, but
that does not verify its private key or recovery. Leave `CORS_ORIGIN` unchanged
unless new evidence identifies a defect. Do not enable Twilio, modify production,
Netlify or DNS, or create another service. Keep the release frozen while the
required gates remain open.

The application reads `RESEND_API_KEY`, `EMAIL_FROM` and
`BACKUP_ALERT_EMAIL`; `RESEND_FROM_EMAIL` and `BACKUP_ALERT_RECIPIENT` are not
aliases. The 20 December saved-configuration checks confirmed that the
allowlist contains one recipient matching both `ADMIN_EMAIL` and
`BACKUP_ALERT_EMAIL`, and that `EMAIL_FROM` matches the corrected staging
sender. This does not establish recipient approval or key scope. Verify those
independently; keep
`STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED=false` until isolation is verified
and explicitly approved. Do not change the saved sender or recipients again
without new evidence of a defect.

A read-only check on 20 December 2026 found
`mail.staging.propinetglobal.com` verified in `eu-west-1`. The configured key
successfully listed domains, which a Resend sending-only key cannot do; it is
therefore not the required domain-restricted sending-only credential. Replace it
privately with a separately reviewed key before considering the isolation gate.

The staging candidate requires the exact staging sender domain, the approved
Render service and branch, and a code-pinned SHA-256 fingerprint of an
independently reviewed staging-only Resend key. The pin list is empty: staging
email startup and deployment preflight intentionally fail closed. Independently
verify that the replacement key has
sending-only access restricted to that domain before reviewing and adding its
fingerprint in `src/staging-email-isolation.js`. A fingerprint does not itself
prove provider scope, and key rotation requires a new reviewed pin. Keep both
provider-isolation and backup-write approvals false until separately authorized.
The Render environment markers are configuration checks, not a security
boundary against forged environment variables. Provider-side key restrictions
remain essential. The bundled email alert adapter also cannot run from an
independent monitoring host under this runtime restriction; arrange a separate
approved monitoring channel before relying on off-service alerts.

The R2 endpoint, bucket, credentials and age recipient are configured, but
remote ownership, access and recovery are unverified. The corrected saved R2
prefix passes the candidate's staging-prefix format check; this does not prove
destination isolation or access. A read-only staging-prefix listing on
20 December 2026 returned HTTP 401; no backup was written.
Keep `STAGING_BACKUP_R2_WRITE_APPROVED=false` until the exact destination,
least-privilege scope, costs, recipient, independent recovery-key custody and
immediate first write are approved. The current R2 adapter also requires this
flag for downloads: authorize a read and use an isolated recovery environment,
not the running service, for a rehearsal. Never enable the flag on the
service merely to test a download.

1. **R2 recovery:** Identify the approved account, endpoint, bucket, prefix,
   least-privilege access, separate recovery host and independently held age
   identity. After explicit authorization, use
   `node scripts/run-sqlite-backup.js --source <synthetic-db> --dest-dir <backup-dir> --export-dir <encrypted-dir> --recipient <public-recipient> --transfer-command <absolute-r2-adapter>`
   and retain the transfer receipt, snapshot start, ciphertext and plaintext
   checksums in an independently protected inventory. On the separate recovery
   host, use `node scripts/rehearse-encrypted-sqlite.js --download-command
   <absolute-r2-adapter> --object-key <receipt-key> --identity <private-key-file>
   --target <absent-isolated-target> --encrypted-sha256 <ciphertext-checksum>
   --backup-sha256 <plaintext-checksum> --snapshot-start-ms <recorded-start>
   --max-snapshot-age-seconds <limit> --max-restore-seconds <limit>
   --check-readiness`. Verify restored synthetic marker and integrity as well
   as readiness; keep the original and do not delete remote objects. Verify
   account permissions, inventory completeness, lifecycle and recoverable
   7/4/3 points separately; mock tests cannot establish them.
2. **Render persistence:** Read-only, identify the exact staging service, disk
   and region, mount, ownership, permissions and free space. Before an
   authorized staging restart, record a synthetic marker and database integrity
   and independently verify the disk identity. After the restart, verify the
   same disk and marker, integrity, HTTP 200 readiness and independent alerts.
   Stop if disk identity or recovery access cannot be established; a writable
   mount alone is not sufficient.
3. **Independent alerting:** After separate approval, assign independent
   supervision and a controlled recipient. Configure and exercise readiness,
   backup-age, backup/transfer, database and disk alerts, restart detection,
   alert delivery failure and monitor-heartbeat failure. Record actual receipt,
   escalation and recovery, not just adapter exit status. Monitor the monitor
   from a separate failure domain.
4. **Deployed rollback:** Identify immutable approved candidate and previous
   image digests, compatible schema and matching known-good backup. Before any
   authorized staging rollback, verify offline recovery access, stop all
   database users, preserve the candidate database and sidecars, and use the
   maintenance/restore sequence in the [backup guide](./DATABASE-BACKUP-RESTORE-GUIDE.md#3-offline-maintenance-and-restore).
   Verify integrity, the expected pre-release synthetic marker, previous-image
   HTTP readiness and preserved candidate-era data; document any reconciliation.
   A local image or source-file hash does not identify a deployed image.

For the RPO and RTO, independently time the complete provider-backed incident
response from declaration through retrieval, restoration and compatible
application readiness. A locally timed restore is not the complete RTO.

## 2. Fixed, prompted and excluded variables

### Safe fixed values in the template

| Variable | Staging value | Reason |
|---|---|---|
| `NODE_ENV` | `production` | Exercises production validation and fail-closed behavior. |
| `DATABASE_BACKEND` | `sqlite` | PostgreSQL is excluded from this stage. |
| `DATABASE_PATH` | `/app/data/propinet.db` | Uses the persistent disk mount. |
| `REQUIRED_SQLITE_MOUNT_PATH` | `/app/data` | Refuses startup if the expected writable mount is absent. |
| `BACKUP_DIR` | `/app/data/backups` | Temporary same-volume backup destination during first verification. |
| `STAGING_BACKUP_ENABLED` | `true` | Enables the reviewed staging backup implementation. |
| `AUTHENTICATION_ENABLED` | `false` | Prevents customer account access until accepted. |
| `MARKETPLACE_ENABLED` | `false` | Prevents listing/report/saved-item access until accepted. |
| `ENQUIRIES_ENABLED` | `false` | Prevents enquiry access until accepted. |
| `PAYMENTS_ENABLED` | `false` | Prevents checkout and webhook mutation. |
| `PAYMENTS_COMPLIANCE_APPROVED` | `false` | No compliance activation. |
| `PAYMENTS_VERIFICATION_TESTED` | `false` | No provider verification claim. |
| `INVESTMENT_FEES_COMPLIANCE_APPROVED` | `false` | No investment-fee activation. |
| `STAGING_EMAIL_ONLY` | `true` | Staging-only exception; requires customer and payment gates explicitly disabled and prevents SMS even if Twilio credentials are present. |
| `BACKUP_ALERT_STATE_DIR` | `/app/data/backups` | Private persistent alert-deduplication state. |

When staging backups are enabled, `BACKUP_DIR`, if set, must be the absolute
`backups` directory beside the database; a conflicting value prevents startup.
The bundled alert adapter also requires `BACKUP_ALERT_STATE_DIR` to be that
same absolute directory, including the leading `/`. The corrected Render
value was verified on 20 December 2026 as `/app/data/backups`; runtime
behavior remains unverified.
The encrypted export directory is `encrypted-backups` beside the database.

### Prompted privately in the Render dashboard

These values use `sync: false` and must never be committed to the Blueprint:

| Variable | Classification | Staging requirement |
|---|---|---|
| `JWT_SECRET` | Secret | Unique staging-only random value, at least 32 characters. |
| `ADMIN_EMAIL` | Sensitive operational value | The sole owner-approved staging recipient, configured privately. |
| `ADMIN_PASSWORD` | Secret | Unique staging value, at least 12 characters and at most 1024 UTF-8 bytes. |
| `CORS_ORIGIN` | Configuration | `https://propinet-global-staging-1208.onrender.com`, matching `STAGING_FRONTEND_ORIGIN`. |
| `PUBLIC_SITE_URL` | Configuration | Required by deployment preflight; `https://propinet-global-staging-1208.onrender.com`, matching `STAGING_FRONTEND_ORIGIN`. |
| `TRUST_PROXY` | Configuration | Leave blank for now; any future value requires separate approval and verification of Render's actual proxy path. |
| `RESEND_API_KEY` | Secret | Staging-only email provider key. |
| `EMAIL_FROM` | Controlled configuration | Verified staging sender. |
| `STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED` | Controlled configuration | Set to `true` only after confirming the Resend credential, sender and permitted recipients cannot target production configuration. |
| `STAGING_EMAIL_ALLOWLIST` | Sensitive operational value | The sole owner-approved staging recipient; other recipients are blocked. |
| `BACKUP_AGE_RECIPIENT` | Configuration | Public encryption recipient; keep the corresponding private identity outside the service. |
| `STAGING_BACKUP_R2_WRITE_APPROVED` | Controlled configuration | Set to `true` only after the exact staging R2 destination, least-privilege credential scope, alert recipient and recovery-key custody are approved. |
| `BACKUP_ALERT_EMAIL` | Sensitive operational value | The same owner-approved staging recipient. |
| `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_BACKUP_PREFIX` | Configuration | Approved private backup destination and prefix. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Secret | Least-privilege staging backup credentials. |

Configure `ADMIN_EMAIL`, `STAGING_EMAIL_ALLOWLIST` and `BACKUP_ALERT_EMAIL`
privately to the same sole owner-approved staging recipient. Keep the Blueprint
prompts and production configuration unchanged. No other staging email
recipient is approved.

Twilio remains outstanding and is not prompted by the staging Blueprint.
Do not configure `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, or
`TWILIO_FROM_NUMBER` until separately approved.

Render supplies `PORT`; do not hardcode it for the service. The explicit
staging email-only mode requires Resend and an administrator email but not
Twilio. It refuses to start if any customer or payment gate is not explicitly
disabled, and SMS remains disabled even with Twilio credentials. Do not set
this staging exception on production: without it, production still requires
both notification providers.

Staging email-only mode requires
`STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED=true` and an exact
`STAGING_EMAIL_ALLOWLIST` containing exactly one recipient. Startup fails if the list is missing or malformed or
does not include the administrator; backup startup also requires its recovery
recipient to be listed. Every staging email is checked against the normalized
exact allowlist before a provider request, so an unlisted recipient fails
closed. The approval flag remains a fail-closed owner attestation, not provider
verification: startup cannot prove Resend account or credential scope from an
API key. Email-only staging backups require the bundled alert adapter; custom
`BACKUP_ALERT_COMMAND` values are rejected at startup and by deployment preflight.
Operators must also verify privately that the configured recipient is the
approved address; the application does not hard-code that address.

The protected GitHub `staging` environment must provide the same existing
Render HTTPS origin for `STAGING_API_ORIGIN` and `STAGING_FRONTEND_ORIGIN`.
Before triggering Render, deployment preflight requires that exact origin for
both GitHub origin variables, `CORS_ORIGIN`, and `PUBLIC_SITE_URL`. Production-mode
staging startup requires it as the sole CORS origin before opening SQLite.
Requests without an Origin header remain available for same-origin and non-browser
clients; requests with an Origin header are restricted to the configured origin.

The Render Docker service serves the staging frontend directly. Its
`/api-config.js` intentionally publishes an empty API base, so browser requests
use same-origin `/api`. Do not create another Netlify staging site or change
the production Netlify site. After a separately authorized deployment, the
staging verifier checks that file, API readiness, CORS origin
and browser preflight for the supported methods and authorization/JSON headers.

`STAGING_BACKUP_R2_WRITE_APPROVED` is intentionally fail-closed. If it is
absent or not exactly `true`, application startup stops before backup
directories are created, SQLite is opened, or the scheduler can perform its
immediate first cycle. The deployment preflight also requires `true`, a staging-specific R2
prefix beginning with `staging`, and rejects the known production frontend and
API hostnames. This is an explicit owner attestation, not proof of provider-side
credential scope; R2 ownership and permissions still require independent
owner verification.

### Existing service reconciliation

A read-only check of `propinet-global-staging-1208` found a valid existing age
public recipient under the mistaken key
`BACKUP_AGE_RECIPIENTBACKUP_AGE_RECIPIENT`. After separate authorization,
preserve that value and configure it under `BACKUP_AGE_RECIPIENT`; do not
generate a replacement. The service also needs the fixed values in the table
above, an approved separate staging `CORS_ORIGIN`, and an approved R2 prefix
whose first path segment is `staging`. Changing the prefix does not move existing
objects. Verify the destination and permissions before approving a write.
These observations do not constitute permission to change provider settings.

### Excluded variables

Do not configure any of the following in this staging Blueprint:

- `DATABASE_URL` or any PostgreSQL connection value;
- `LOCAL_POSTGRES_*`;
- live `PAYSTACK_*` or `STRIPE_*` secrets;
- `PAYMENTS_ENABLED=true`;
- production feature-gate values;
- production `PUBLIC_API_BASE_URL` values in unapproved previews.

## 3. Required approvals before Blueprint use

1. Verify the selected Frankfurt region and `0.5c-512mb` plan against the
   provider's current offerings before any account-changing action.
2. Verify that the selected plan and disk have sufficient capacity. Review
   all-in costs and monitoring separately; a budget estimate alone must not
   prevent necessary verification or block Gate 11.
3. Identify the reviewed branch containing the complete release candidate and
   verify its exact revision and CI results.
4. Approve staging operator accounts, secret-manager access and provider MFA.
5. Set `PUBLIC_SITE_URL` to the existing staging service origin shown above.
   Leave `TRUST_PROXY` unset until the proxy path is independently verified.
6. Verify the staging Resend account, credential scope and sender/domain; the
   staging recipient is approved, but provider verification and delivery remain
   unconfirmed. Leave Twilio outstanding until separately approved.
7. Approve an encrypted off-volume backup destination and recovery arrangements.
8. Record retention, incident contacts and rollback owner; verify the owner's
   24-hour RPO and 8-hour RTO targets.

### Cost register

The owner's later instruction sets maximum monthly budgets of $10 for
Render, $2 combined for Resend and Twilio, and $2 for external backup
storage. These limits supersede conflicting historical estimates below.
Actual provider costs and enforcement remain unverified; do not authorize
spending or create services from these estimates.

| Category | Prior planning figure or preference | Cost risks and evidence required |
|---|---|---|
| Render hosting | Previously $10/month | Render lists $7 for `0.5c-512mb` and $0.25/GB for persistent disk: $7.25 for one instance and 1 GB before workspace charges, taxes and usage. Workspace upgrades, extra services, increased disk and bandwidth add costs. Verify the actual workspace, accruals and applicable charges. |
| Resend and Twilio combined | Previously $2/month | Check both account plans, sender/number fees, message volume and taxes together. Provider prices and actual usage have not been verified. |
| Cloudflare R2 | Previously $15/month | Owner revised the historical R2 allowance to $15/month on 4 December 2026. Actual account usage and billing status are unverified. |
| External backup storage | Current ceiling: $2/month | R2 backup costs count toward this ceiling. Check storage, requests, retention, transfer/egress and taxes. |
| Monitoring | Prefer free | Verify free-tier limits, alert delivery, usage and any overages before selection. No monitor has been configured. |

The other table figures are historical estimates, not the current budget limits
stated above; R2 backup charges count toward the $2 external-backup ceiling and
must not be double-counted. An estimate
alone does not establish actual cost or authorize spending.
Security, data integrity, recovery capability and separate owner authorization
for staging deployment remain mandatory. Document for each service fixed
recurring fees, usage-based charges, whether it can safely be disabled,
unexpected-charge risks and the person and method for monitoring usage and
expenditure. Disabling a service must not weaken required recovery or security.
Actual provider configuration and monitoring remain unverified. Alerts may lag
and do not necessarily stop charges. This preparation does not authorize
spending, service activation, provider changes or deployment; obtain separate
authorization for those actions. Prices are published estimates, not
account-specific quotes; recheck
[Render pricing](https://render.com/pricing) before action.

#### R2 backup estimate and account status

On 4 December 2026, [Cloudflare's R2 pricing](https://developers.cloudflare.com/r2/pricing/)
listed Standard storage at $0.015/GB-month, Class A requests at $4.50/million,
and Class B requests at $0.36/million, with an account-wide monthly free tier
of 10 GB-month, 1 million Class A and 10 million Class B requests. Direct R2
egress is free; other metered services and taxes may add charges. Free-tier
usage and billing-unit rounding are account-wide considerations.

Illustration only: approximately 60 successful backups in 30 days, each
100 MB encrypted, with one upload and one verification download each, add
at most 6 GB of objects and about 60 Class A and 60 Class B requests before
retries, restarts or recovery tests. If the account's Standard free allowances
are otherwise unused, estimated incremental R2 charges are $0; actual
database size, object retention, account usage and pricing are not verified.
Without retention, storage keeps growing; neither the scheduler nor the
Blueprint enforces a spending cap.

The prior record identifies unverified R2 configuration and operational
evidence, not a confirmed billing refusal or $10 R2 limit. The current session
has no R2 configuration or credentials, so account restrictions, billing
status and the cause of any earlier provider error cannot be determined.
Cloudflare states that R2 requires an account subscription, including for
free-tier usage; check the existing account without purchasing or upgrading.

### Creation safety

Do not connect or deploy the Blueprint until the outstanding conditions and
the current authorization requirements are satisfied. Gate 10's conditional
authorization and Gate 11's staging authorization are historical; any new
operational action requires owner approval, including renewed confirmation
before deployment or recovery exercises. Render's
[Blueprint setup](https://render.com/docs/infrastructure-as-code#setup)
states that approving deployment starts resource deployment. Turning off
`autoDeployTrigger` only disables automatic service deployments; it does not
prove that initial creation avoids deployment or that Blueprint sync is off.
No supported no-initial-deployment service creation method has been verified.
Before any authorized account action, stop and obtain separate owner approval
if creation would deploy. Never adopt an existing service or select the old
repository. Confirm the repository, exact reviewed commit, blank root
directory, Dockerfile and context, cost, disk and private values before any
separately approved creation.

## 4. Health-check evidence procedure

After separate service-creation approval, record the following without exposing
environment values:

```sh
STAGING_API_ORIGIN=https://propinet-global-staging-1208.onrender.com
STAGING_FRONTEND_ORIGIN=https://propinet-global-staging-1208.onrender.com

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

The image starts Node directly so it can receive termination signals and drain
requests; local application shutdown tests do not establish Render's shutdown
deadline, disk behavior, or restart semantics. Verify those in an authorized
staging rehearsal. The image includes `age`; provision and verify it separately
on any authorized recovery host.

1. Create a synthetic staging record through an approved staging test flow.
2. Restart only the staging service.
3. Verify the record remains available.
4. Verify only one service instance is running.
5. Inspect disk usage and confirm `/app/data` persists across the restart.

### Backup

The staging blueprint opts in to the in-process scheduler. Before deploying,
securely configure `BACKUP_AGE_RECIPIENT`, `BACKUP_ALERT_EMAIL`, and the five
R2 environment variables documented in the backup guide. The bundled alert
adapter uses the staging Resend configuration; its recipient and delivery must
be approved and verified. `BACKUP_ALERT_STATE_DIR` must match the private
backup directory. Missing configuration prevents startup. The scheduler runs on the
same persistent SQLite disk, but external supervision, remote storage,
notification delivery and recovery still require staging verification.

#### Local encrypted recovery evidence

The local record reports that on 3 December 2026 the five previously skipped
`age` integration tests passed against the then-current local staging worktree:

1. Encrypted export decrypted to the verified SQLite backup.
2. A scheduled encrypted backup restored with its recorded checksums.
3. Mock transfer and readback detected corruption, rejected a wrong key, and
  preserved local files on transfer failure.
4. A recovery rehearsal rejected an integrity-valid but incompatible schema.
5. The R2 adapter backup job verified mock readback and preserved local copies
  when mock upload failed.

The tests used synthetic databases and keys, mock R2 access, and a disposable
container with external networking disabled. No real R2 service was contacted.
This review found the recorded result and matching test cases, not a retained
test-run transcript; it did not rerun them.

| Requirement | Evidence status | Remaining evidence |
|---|---|---|
| Local encrypted recovery tooling | **PARTIALLY VERIFIED** | Five synthetic local passes are reported above; they do not prove deployed operation or an independent recovery. |
| Independent backup recovery | **NOT VERIFIED** | Retrieve an off-volume copy from a separate failure domain and restore it on an independent recovery host, without relying on the original volume or host. Verify protected checksums, integrity, foreign keys, compatible application startup and synthetic data. |
| Real R2 transfer and retrieval | **NOT VERIFIED** | The adapter and mock readback were locally exercised; real R2 configuration, upload, readback and later retrieval are unverified. |
| Encryption-key custody and recovery | **NOT VERIFIED** | Record custodians, least-privilege access, separate storage, backup/escrow, rotation and a tested recovery process without recording key material. |
| Monitoring and alerts | **NOT VERIFIED** | Independently supervise backup freshness and failures, alert delivery and escalation. |
| RPO of 24 hours | **NOT VERIFIED** | Demonstrate a retrievable, usable off-volume recovery point no more than 24 hours old at the incident measurement point, including detection and failed-cycle response. |
| RTO of 8 hours | **NOT VERIFIED** | Time the complete independent recovery from incident declaration through verified service readiness, including response, access, retrieval, decryption, restore and validation. |

The [approval record](./STAGING-APPROVAL-CHECKLIST.md#approval-record) records
the owner-approved 24-hour RPO and 8-hour RTO targets, not verified achieved
service levels. An independent recovery exercise and the other outstanding
controls are blocking evidence for staging recovery approval.
Any operational exercise requires owner approval under the current change
control; this document does not authorize one.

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

The repository includes an optional Cloudflare R2 adapter with mock-tested
upload and checksum-verified readback; no R2 destination or credentials are
known to be configured or verified. The current staging template uses R2; an
alternative destination requires separately reviewed implementation and
explicit owner approval. Before reliance, approve the destination,
failure-domain separation, region, costs, retention/lifecycle, restricted
access and recovery access. After separate authorization, verify actual
encrypted upload, readback and later retrieval against independently protected
checksums, and rehearse independent recovery. Do not assume service SSH, SCP,
or disk access is available after shutdown. Do not place credentials or
backup contents in this repository.

### Isolated restore rehearsal

The following local restore procedure does not by itself establish independent
recovery. See the controlled synthetic disaster-recovery plan below for the
separate storage and host requirements.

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

### Controlled synthetic disaster-recovery rehearsal plan

**Documentation approved; execution NOT AUTHORIZED and NOT VERIFIED.** This
plan uses synthetic data only. It does not authorize creating backups, keys,
resources or credentials, accessing providers, transferring data or deploying.
An independent recovery exercise requires separate, explicit owner approval.
The procedure below proposes encryption before transfer. It is distinct from
the [workstation-encryption alternative](./STAGING-APPROVAL-CHECKLIST.md#6-encrypted-off-volume-backups-and-retention-policy);
neither alternative is approved for execution.

#### Prerequisites

- Approve the exact scope, time window, named operators, independent verifier,
  incident and rollback owners, stop conditions and cost monitoring.
- Approve a private storage destination in a separate failure domain, its
  region, retention, lifecycle, access restrictions, costs and recovery access;
  verify the recovery host is separate from the original host and volume.
- Approve a key custodian, least-privilege access and a separately protected
  key backup/escrow and recovery process, including loss and rotation handling.
  Never record key material or credentials in the repository, logs or chat.
- Approve a synthetic-only source and isolated recovery target with an absent
  database path, compatible reviewed application revision and recovery tools.
  Keep all artifacts outside the repository and isolate the exercise from
  production, customer traffic, DNS, payments and notification recipients.
- Agree on independently protected checksum and timestamp records, synchronized
  clocks, evidence storage and retention, and independent monitoring,
  failure-alert delivery and escalation. Verify sufficient capacity and access
  before proceeding.

#### Procedure and expected results

1. Prepare an isolated synthetic SQLite dataset with known counts and markers.
   Record the snapshot start time and create a consistent backup. Expect
   `integrity_check: ok`, zero foreign-key violations and a recorded plaintext
   SHA-256 checksum.
2. Encrypt the verified backup; record its ciphertext checksum independently.
   Transfer only the encrypted synthetic backup to the approved separate
   location and verify readback against the protected checksum. A mock
   transfer does not verify a provider. Preserve local copies on failure.
3. Declare the simulated incident and start the end-to-end clock. The recovery
   operator works on the independent host without access to the original host
   or volume, retrieves the stored ciphertext and compares it with the
   independently protected checksum.
4. Have the authorized custodian use the separately controlled key recovery
   process. Verify the recovered key can decrypt the synthetic backup without
   exposing the key or recording its value. Record the responsible roles and
   result.
5. Restore only to an absent isolated target. Verify the plaintext checksum,
   SQLite integrity, zero foreign-key violations, synthetic counts and markers,
   and compatible application readiness. Keep the restored file unchanged when
   checking startup migrations by using a separate temporary copy. An isolated
   readiness check is not deployed staging readiness.
6. Preserve an access-controlled audit record of scope, approver, operators,
   revision, relevant storage and custody controls, protected checksums,
   timestamps, results, errors and deviations. Do not record secrets,
   credentials or backup contents. Have the independent verifier review it.

#### Measurements and acceptance

- **RPO:** incident declaration time minus the recovered backup's recorded
  snapshot start time. A usable, retrievable recovery point must be at most
  24 hours old. Check backup monitoring, detection, escalation and response to
  failed cycles separately; a single passing run does not guarantee future RPO.
- **RTO:** elapsed time from incident declaration to verified service readiness,
  including response, access, retrieval, key recovery, decryption, restore and
  validation. It must not exceed 8 hours. Record each stage and clock source.
  Local-only readiness and timing do not establish deployed staging RTO;
  measuring that requires a separately authorized staging exercise.
- Passing the synthetic exercise is evidence for its tested scope only; it
  does not automatically establish continuing recovery readiness.

#### Failure conditions and safeguards

Stop and record failure if access, transfer, retrieval, key recovery or
monitoring fails; checksums differ; integrity, foreign keys, schema, synthetic
records or readiness fail; the target exists; a recovery target is exceeded;
or isolation is uncertain. Escalate unexpected costs according to the
separately approved exercise scope, without treating an estimate alone as a
technical failure. Preserve evidence and local copies;
inspect uncertain uploads and partials under an approved procedure. Never
overwrite or delete a live database or sidecars, and do not assume recovery
access after shutdown. Any live-service rollback or activation requires a
separate approved procedure. Do not resume after a stop without owner direction.

### Rollback

Before a staging release:

1. Record the current image/revision.
2. Create and offload a verified backup.
3. Record the backup checksum and critical row counts.
4. Before shutdown, verify that recovery tools and the disk will remain
   accessible with all database users stopped; otherwise stop the procedure.
5. If rollback is required, stop all database users, preserve the failed
   database and its sidecars, and restore only to an absent target using the
   verified access method. Start the recorded prior image only after confirming
   its compatibility with the selected pre-release backup. Neither provider
   access nor the rollback has been rehearsed in staging.
6. Verify readiness, integrity, row counts and a synthetic login/listing flow.

## 6. Outstanding blockers

The repository now includes a manual [CI-gated staging deployment workflow](./.github/workflows/staging-deploy.yml).
It is not an authorization or a completed deployment. It runs only for the
approved release branch through the protected `staging` GitHub environment,
requires an explicit `DEPLOY-STAGING` confirmation, verifies that the requested
40-character SHA is still the branch tip, requires a successful four-job CI run
for that exact SHA, and supplies that SHA to the separately configured Render
deploy hook. It waits for the Render API to report that deployment ID live at
the requested commit before checking readiness and that authentication, marketplace and enquiries
remain disabled. It checks that both public investment-opportunity and
advertisement routes return the marketplace-disabled response. It also checks that payment and investment-fee controls remain
disabled in the public catalog and that an unsigned payment webhook returns
`503`.

Before the workflow can be used, an authorized operator must configure the
`RENDER_STAGING_DEPLOY_HOOK_URL` and `RENDER_STAGING_API_KEY` environment
secrets, the `RENDER_STAGING_SERVICE_ID`, `RENDER_STAGING_OWNER_ID`, and
`STAGING_API_ORIGIN` and `STAGING_FRONTEND_ORIGIN` environment variables,
and ensure the GitHub `staging` environment has the required reviewers. Independently approve and pin the
service, owner and exact HTTPS origin. The API key must be able to read the
service, its environment variables, all environment groups in the owner
workspace and deployment status; verify the minimum available permissions and
API compatibility before use. The preflight rejects linked environment groups,
an incomplete group listing, or a failed group lookup because service variable
listings [omit inherited group values](https://api-docs.render.com/reference/get-env-vars-for-service).
Independently confirm the token can see
every group in the workspace; a restricted view cannot prove isolation. The reviewed service
identity is `propinet-global-staging-1208`, matching the existing Render
service reported by the owner; the attached disk and current configuration
remain unverified. The preflight rejects mismatched
service identity, repository, root directory, Docker runtime, branch,
auto-deploy, autoscaling, disk, health-check, startup-variable and
unsafe feature settings. The trigger and standalone verifier reject the known
production frontend and API hostnames, including trailing-dot and alternate-port
forms; other production aliases must still be identified and excluded during
the independent origin review. They do not establish disk isolation,
credential separation, R2 isolation or independent monitoring. Those remain
separate, unverified operational requirements. The Render service's first deployment
still requires separate Gate 11 execution approval. No workflow has been
dispatched by this preparation work. A queued response without a deployment ID
or a timed-out request requires dashboard inspection before any retry; the
request may still have initiated a deployment.

The workflow does not automatically roll back or redeploy on failure. A failed
verification may leave the candidate live: stop and inspect the service and
verification details. The required `rollback_sha` is a reference only; an
ancestor SHA does not establish database compatibility or recovery readiness.
Before any separately authorized manual rollback or redeployment, verify the
prior image and matching backup, preserve the candidate database and sidecars,
and follow the recovery procedure above. Provider-backed recovery and rollback
remain unverified.

| Blocker | Required approval/action | Verification |
|---|---|---|
| Region configuration unverified | Record the rationale for owner-selected Frankfurt. | Render service configuration and evidence record. |
| Plan capacity unverified | Verify the owner-selected Starter plan and workload capacity. | Render service plan and capacity evidence. Review costs and monitoring separately; an estimate alone is not a Gate 11 blocker. |
| Release revision and CI | Verify the reviewed release branch and its exact revision. | Exact commit/revision and passing CI result. |
| Staging frontend live verification pending | Use the existing Render service origin for both frontend and API; leave the corrected `PUBLIC_SITE_URL` and CORS settings unchanged unless new evidence identifies a defect. Do not create another staging project. | Same-origin Render frontend/API configuration and generated `/api-config.js` use an empty API base. |
| Staging secrets absent or unverified | Privately configure separate JWT/admin/email values; leave SMS outstanding. The workflow validates their presence and format without printing values, and validates the public age recipient with `age` before triggering deployment. | Redacted environment register and successful production-mode staging startup. |
| Proxy policy unknown | Inspect Render forwarded-header behavior without assuming a hop count. | Rate-limit and forwarded-HTTPS edge tests. |
| Off-volume recovery unverified | Approve R2, or separately review implementation and explicitly approve an alternative destination; approve retention, restricted access and costs, and establish separate key custody and recovery. The workflow validates R2 and encryption-setting presence and syntax before deployment, but does not contact R2. | Real transfer and later retrieval, protected checksums, and independent isolated restore without the original volume. |
| Monitoring not connected | Approve alert channel and named recipients. | Trigger readiness, restart, disk and backup-age alerts. |
| Recovery targets unverified | Assign incident, key-custody and rollback roles; retain the owner-recorded 24-hour RPO and 8-hour RTO. | Demonstrate a usable off-volume point within 24 hours and end-to-end recovery within 8 hours; record monitoring, response and rollback evidence. |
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
