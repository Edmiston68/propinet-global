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
| `ADMIN_PASSWORD` | Secret | Unique staging value, at least 12 characters and at most 1024 UTF-8 bytes. |
| `CORS_ORIGIN` | Configuration | Exact HTTPS staging frontend origin(s), comma-separated. |
| `PUBLIC_SITE_URL` | Configuration | Trusted staging frontend origin for reset links; also payment-only if payments are later approved. |
| `TRUST_PROXY` | Configuration | Leave unset until Render's actual proxy path is verified; then use only a bounded supported value. |
| `RESEND_API_KEY` | Secret | Staging-only email provider key. |
| `EMAIL_FROM` | Controlled configuration | Verified staging sender. |
| `TWILIO_ACCOUNT_SID` | Sensitive | Staging account identifier. |
| `TWILIO_AUTH_TOKEN` | Secret | Staging-only provider token. |
| `TWILIO_FROM_NUMBER` | Controlled configuration | Verified staging sender in E.164 form. |
| `BACKUP_AGE_RECIPIENT` | Configuration | Public encryption recipient; keep the corresponding private identity outside the service. |
| `BACKUP_ALERT_EMAIL` | Sensitive operational value | Owner-approved staging recovery alert recipient. |
| `R2_ENDPOINT`, `R2_BUCKET_NAME`, `R2_BACKUP_PREFIX` | Configuration | Approved private backup destination and prefix. |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Secret | Least-privilege staging backup credentials. |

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

1. Verify the selected Frankfurt region and `0.5c-512mb` plan against the
   provider's current offerings before any account-changing action.
2. Verify the all-in cost and capacity of the selected plan and 1 GB disk.
3. Identify the reviewed branch containing the complete release candidate and
   verify its exact revision and CI results.
4. Approve staging operator accounts, secret-manager access and provider MFA.
5. Define the HTTPS staging frontend origin for `CORS_ORIGIN` and
   `PUBLIC_SITE_URL`.
6. Approve staging-only Resend and Twilio sender/recipient configuration.
7. Approve an encrypted off-volume backup destination and recovery arrangements.
8. Record retention, incident contacts and rollback owner; verify the owner's
   24-hour RPO and 8-hour RTO targets.

### Cost register — planning limits, not enforced caps

| Category | Monthly limit or preference | Cost risks and evidence required |
|---|---|---|
| Render hosting | $10 maximum | Render lists $7 for `0.5c-512mb` and $0.25/GB for persistent disk: $7.25 for one instance and 1 GB before workspace charges, taxes and usage. Workspace upgrades, extra services, increased disk and bandwidth can exceed the limit. Verify the actual workspace, accruals and applicable charges. |
| Resend and Twilio combined | $2 maximum | Check both account plans, sender/number fees, message volume and taxes together. Provider prices and actual usage have not been verified. |
| External backup storage | $2 maximum | Check storage, requests, retention, transfer/egress and taxes for the selected provider. No destination or price has been verified. |
| Monitoring | Prefer free | Verify free-tier limits, alert delivery, usage and any overages before selection. No monitor has been configured. |

These are separate limits; they are not an overall $10 budget. The Blueprint
cannot enforce a spending ceiling across providers. Alerts may lag and do not
necessarily stop charges. Do not incur charges or activate services under this
preparation; arrange any enforceable provider-side limits, independent cost
monitoring and stop/escalation procedure only after separate authorization.
Prices are published estimates, not account-specific quotes; recheck
[Render pricing](https://render.com/pricing) before action.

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
be approved and verified. Missing configuration prevents startup. The scheduler runs on the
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
  incident and rollback owners, stop conditions and cost limit.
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
records or readiness fail; the target exists; a target is exceeded; unexpected
costs arise; or isolation is uncertain. Preserve evidence and local copies;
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

| Blocker | Required approval/action | Verification |
|---|---|---|
| Region configuration unverified | Record the rationale for owner-selected Frankfurt. | Render service configuration and evidence record. |
| Plan and cost unverified | Verify the owner-selected Starter plan, workload and all-in costs. | Render service plan and budget evidence. |
| Release revision and CI | Verify the reviewed release branch and its exact revision. | Exact commit/revision and passing CI result. |
| Staging frontend origin unknown | Provision/approve a separate Netlify staging context without production secrets. | Exact HTTPS origin and generated public API configuration. |
| Staging secrets absent | Privately configure separate JWT/admin/email/SMS values. | Redacted environment register and successful production-mode startup. |
| Proxy policy unknown | Inspect Render forwarded-header behavior without assuming a hop count. | Rate-limit and forwarded-HTTPS edge tests. |
| Off-volume recovery unverified | Approve R2, or separately review implementation and explicitly approve an alternative destination; approve retention, restricted access and costs, and establish separate key custody and recovery. | Real transfer and later retrieval, protected checksums, and independent isolated restore without the original volume. |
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
