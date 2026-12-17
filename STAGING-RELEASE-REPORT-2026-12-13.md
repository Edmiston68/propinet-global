# Staging release report - 13 December 2026

## Provider verification update - 13 December 2026, 01:57-02:02 UTC

**Decision: NOT ACCEPTED.** The checks below were read-only and targeted the
approved staging service. No secrets or raw provider responses were recorded.

| Requirement | Status | Evidence |
|---|---|---|
| Render access and target | **Verified** | The authenticated Render CLI and service-variable API were accessible. At 02:02 UTC, service ID, name, release branch, repository, Docker runtime, `/api/ready`, one configured instance, disabled auto-deploy and the `/app/data` 1 GB disk matched the staging target. The CLI listed zero running instances. |
| Render service configuration | **Blocked** | At 01:59 UTC the service API returned 31 variables; at 02:00 UTC a complete owner-group listing showed no environment groups linked to this service. The configured database and mount paths, backup directory and alert command, administrator recipient, email-only mode and disabled customer/payment gates matched the staging requirements. JWT and administrator configuration passed local validation; the configured age public recipient was accepted by real `age` offline. This is configuration evidence, not proof of a running service or persistent disk. |
| Staging frontend isolation | **Blocked** | The single configured `CORS_ORIGIN` is a known production host. Staging startup and preflight reject it. The approved staging frontend origin remains unidentified. |
| Email recipients and approval | **Blocked** | `ADMIN_EMAIL` matches the approved recipient, but `BACKUP_ALERT_EMAIL` does not and `STAGING_EMAIL_ALLOWLIST` is missing or empty. `STAGING_EMAIL_PROVIDER_ISOLATION_APPROVED` is not enabled. The local candidate requires one exact allowlisted recipient; the uncommitted candidate is not the deployed release. |
| Resend account and sender | **Blocked** | At 02:00 UTC the configured key authenticated to Resend's read-only domain API (HTTP 200), but the configured non-sandbox sender domain was not found in the returned domain list. Account isolation, the key's sending scope and actual delivery remain unverified. No email was sent. |
| Cloudflare R2 | **Blocked** | Endpoint and bucket names pass local syntax checks and the configured credentials pass basic formatting checks. The prefix begins with the staging path segment but has a trailing slash, which the candidate's R2 validation rejects. `STAGING_BACKUP_R2_WRITE_APPROVED` is not enabled. Account isolation, approved bucket, permissions and remote access are unverified. No R2 request or write was made; such requests may incur charges. |
| Twilio | **Verified only as configured** | No non-empty Twilio service variables were present. Email-only staging keeps SMS disabled; account-side configuration was not checked. |
| Restoration | **Blocked for real backups** | Earlier isolated tests exercised encryption and synthetic restoration with real `age`. No actual R2 backup, independent recovery-key custody, trusted backup checksums, recovery host or remote restore has been verified. |

### Precise remaining provider and owner actions

1. Identify the approved staging frontend and set `CORS_ORIGIN` to that exact
   HTTPS origin after confirming the change cannot start or redeploy the
   existing service. Do not use the production frontend.
2. Set `BACKUP_ALERT_EMAIL` and `STAGING_EMAIL_ALLOWLIST` to the sole
   owner-approved recipient. Verify the Resend account and staging-only key
   scope, and verify or choose a staging sender domain in that account. Only
   after this evidence and recipient restrictions are established may the owner
   authorize the isolation attestation and a controlled delivery test.
3. Identify the approved isolated R2 account, bucket and credential permissions;
   correct the prefix to the approved `staging` path without a trailing slash.
   Confirm the actual storage costs and explicitly approve any remote operation
   before performing it. Do not enable the R2 write approval until the first
   write, destination and recovery arrangements have been approved.
4. For a safe real restoration demonstration, designate an independent
   recovery host and privately held matching age identity; obtain an approved
   encrypted backup and trusted encrypted/plaintext checksums, then restore to
   an absent isolated target without touching the service or existing databases.
   Confirm any retrieval cost first and verify integrity and recovery timing.
5. Review the historical test value privately, review the complete candidate,
   and obtain the exact-release CI and deployment evidence described below.
   This preparation request did not authorize a commit, push or deployment.

## Follow-up: index finding resolved

The credential-like value was in an administrator-validation test fixture. Its
existing working-tree replacement uses an explicitly synthetic value; that
one-line replacement was staged, and the index `--all-secrets` scan passed.
A separate temporary index containing all proposed tracked and untracked
release files also passed the scan. The original value remains in Git history;
its actual use as a credential was not established and must be checked privately.

The two relevant test files passed 48 tests. A current online
`npm audit --omit=dev` reported zero vulnerabilities in the unchanged
dependency lockfile; it does not cover OS packages or application-specific
security. GitHub reported that Dependabot alerts are disabled. The current
worktree Docker image built successfully and passed a network-disabled
dependency and allowlist smoke check. The release remains blocked on the
provider and recovery gates below.

## Acceptance decision: NOT ACCEPTED

The approved Render service was identified, but the current local candidate is
uncommitted and provider, recovery and deployed-service gates remain open.
There is no release commit SHA or new staging deployment to report. No
deployment, real email, provider configuration change,
production change, DNS change or paid upgrade was performed.

## Local release work

- Staging email-only mode now requires exactly one allowlisted address. The
  documented staging example uses the owner-approved address for administrator,
  allowlist and backup-alert settings. Operators must verify the configured
  address itself: the application does not hard-code it.
- Staging email-only backups now reject custom alert commands at application
  startup; deployment preflight already requires the bundled adapter. Independent
  external alert commands are outside this protection.
- The native-module test fixture now reliably simulates an unavailable module
  even when temporary files are inside the repository.
- These changes build on existing uncommitted safeguards for exact-recipient
  delivery, Resend redirect rejection, R2 write approval, staging prefix checks,
  startup validation and deployment preflight. Production email behavior is not
  changed by the staging-only restrictions.

## Automated verification

| Check | Result |
|---|---|
| Full local suite, Node 24.22.2, real age 1.1.1 and isolated synthetic PostgreSQL | 419 passed; 0 failed or skipped. No real provider requests were used. |
| Notification, backup-alert and staging deployment selection | 45 passed; 1 age-dependent test skipped in this separate run. The later full run supplied age and had no skips. |
| Local frontend build | Passed with same-origin API default; this does not verify the actual staging frontend configuration. |
| CI runtime and lockfile configuration, syntax and whitespace checks | Passed locally. |
| Git index database and credential scan with `--all-secrets` | Initially failed on a credential-like test fixture; resolved in the follow-up above. |
| Current-worktree Docker image build | Passed locally; offline smoke checks confirmed encryption tools, native database and R2 dependencies, executable adapters, and the single-recipient allowlist. The image is not a committed or deployed release. |
| npm production-dependency advisory check | Online `npm audit --omit=dev` reported 0 vulnerabilities; OS packages and application-specific security are outside its scope. |
| Container vulnerability scan | Not performed; no local container vulnerability scanner is available. |

Two preliminary full-suite attempts stopped because in-repository test
temporary directories caused module/Git discovery or Unix socket path failures.
The final run used an isolated Git discovery boundary and shorter temporary
path. Its temporary database and fixtures were removed afterward.

The remote branch points to commit `de3525664f3a93b60823e18c803c26347e522d64`.
Its existing CI run succeeded in all four jobs, including Docker and both
supported Node versions. That CI result does **not** cover the current
uncommitted worktree.

## Provider and deployed-service evidence

| Area | Evidence and limitations |
|---|---|
| Render target | Read-only CLI inspection found `propinet-global-staging-1208`, service `srv-dcbn944ipgvc73fjjv1g`, on the requested release branch and repository. It reports Docker, Frankfurt, one configured instance, auto-deploy off, `/api/ready`, and a 1 GB disk mounted at `/app/data`. |
| Deployment and live health | The four most recent listed deployments failed; the CLI listed zero instances. No deployment or live readiness/frontend probe was performed. A request that wakes the service could start the backup scheduler before its external-write gate is verified. |
| Render environment | The 01:59-02:00 UTC update above supersedes the older variable findings: paths and the age recipient key are now corrected, no linked groups were found, but production CORS and other listed staging blockers remain. Runtime configuration cannot be established without a running instance. |
| Resend | The configured key authenticated to the domain API, but the configured non-sandbox sender domain was not found. Account isolation, sending scope and delivery are unverified; no email was sent. |
| Cloudflare R2 | The configured prefix has a trailing slash rejected by the local candidate. Actual account, bucket access, permissions, write/readback and independent recovery remain unverified; no provider write was performed. |
| Twilio | No non-empty Twilio service variables were present in the 01:59 UTC service-variable listing. Email-only staging keeps SMS disabled. |
| Persistence and recovery | Local SQLite, backup, real-age encryption and restore tests passed. Actual Render disk persistence, independently held recovery identity, remote restore, monitoring/escalation, rollback and RPO/RTO remain unverified. |

## Remaining release gates

1. Privately check whether the historical test value was ever used as a real
   credential and rotate it if necessary. Review all current worktree changes
   and produce an approved immutable release revision with successful
   exact-revision CI.
2. Privately verify and correct the approved service's effective staging
   configuration, including all email recipients, SQLite paths, age recipient,
   CORS/frontend origin, backup alert command, feature gates and linked groups.
3. Verify staging-only Resend account/key scope and verified sender/domain.
   Confirm the sole configured recipient is the approved address before any
   isolation approval or controlled real delivery.
4. Verify the isolated R2 destination and permissions, recovery-key custody,
   remote backup/readback and independent restore, monitoring and rollback
   arrangements. Do not approve the immediate backup write without this evidence.
5. Once all required gates pass, deploy only to the approved staging service
   and verify exact revision, readiness, frontend/CORS, persistent database,
   restricted notifications and backup/recovery behavior. No staging readiness
   claim is supported until those checks succeed.

## Access and owner actions needed

- Identify the approved staging frontend origin and safely correct the Render
  service settings identified above. The available authenticated session
  provided read-only service variables and linked-group metadata, but not live
  process state.
- Provide account-level evidence of Resend isolation, key scope and a verified
  staging sender/domain. Confirm the sole approved recipient privately before
  authorizing any delivery or isolation attestation.
- Provide staging-scoped Cloudflare R2 access and identify the approved bucket
  and prefix; establish least-privilege scope, recovery-key custody,
  independent monitoring and a no-extra-spend remote recovery exercise before
  permitting backup writes.
- Privately determine whether the historical test value was ever a real
  credential and rotate it if necessary. Do not copy it into reports or chat.
