# PROPINET GLOBAL staging approval checklist

**Status: PREPARATION ONLY**

This checklist records the owner's communicated decisions and outstanding
verification. It does not itself authorize spending, account access, secret
creation, DNS changes, infrastructure creation, deployment, testing against
deployed services, or payment activation.

**Current review: documentation and evidence only.** Earlier authorizations
remain historical records; no operational action is authorized by this review.
Stop and await owner approval before any such action.

**5 December recovery readiness:** Gate 11 remains closed. The 7/4/3 check is
local and advisory, automatic deletion is disabled, and actual storage,
billing, independent recovery, alert delivery and disk headroom remain
unverified. The current owner instruction permits synthetic local exercises,
not provider changes or deployment. See the
[backup guide](./DATABASE-BACKUP-RESTORE-GUIDE.md#8-frequency-and-retention-recommended-starting-point).

**5 December release-readiness continuation:** Gate 11 remains **CLOSED**.
The closure investigation fixed conflicting staging backup-directory handling
and notification redirect false-success locally; all four provider-dependent
blockers remain open. See the [staging handover](./STAGING-RENDER-PREPARATION.md#four-blocker-verification-handover)
for the remaining dependencies.
Synthetic recovery passed with real age and mock R2; the two-image local drill
passed HTTP 200 readiness and preserved candidate data. Neither establishes
actual provider recovery, Render persistence, alert delivery or a deployed
rollback. The rehearsal now rejects non-200 readiness responses and redirects;
the historical recovery report is retained outside this release batch.

Outstanding before relying on staging recovery or considering launch:
operations requiring a staging deployment must follow separate authorization
and applicable gate decisions.

- [ ] Identify the correct Render staging service and persistent disk; establish
      capacity and authorize a separate synthetic restart/persistence test.
- [ ] Identify approved R2 storage, least-privilege access, independently held
      keys and protected inventory; separately authorize a synthetic remote
      write/readback and independent-host restore.
- [ ] Designate independent monitoring, operators and recipients; separately
      authorize configuration and controlled alert/escalation verification.
- [ ] Approve exact immutable candidate and prior image identities, compatible
      backup and candidate-data preservation; separately authorize a synthetic
      deployed rollback and readiness check.
- [ ] Demonstrate the 24-hour RPO and 8-hour RTO with provider-backed evidence.
- [ ] Disposition the legacy-account and default-admin security issues, enforce
      controlled pre-push artifact review, and obtain a current advisory review.

These are outstanding requirements, not authorization to carry them out.
No actual provider service, deployment, restart, notification, DNS, billing,
customer data or payment change was made during this continuation.

**Current financial policy:** The owner's later limits supersede the
historical policy below: at most $10/month for Render, $2/month combined for
Resend and Twilio, and $2/month for external backup storage. Actual charges
and controls are unverified. No spending is authorized by this checklist.

**Historical financial policy:** The previously recorded dollar amounts are
planning estimates, not mandatory spending ceilings or Gate 11 conditions.
Identify fixed fees, usage charges, optional services, unexpected-charge risks
and how expenditure and usage will be monitored. A budget estimate alone must
not prevent technically necessary verification or block Gate 11. Security,
data integrity, recovery capability and renewed owner authorization for staging
deployment remain mandatory. This policy does not authorize spending, provider
changes, deployment or any other operational action.

Financial review record:

- [ ] Record fixed recurring fees and usage-based charges for each service,
      including taxes, shared allowances, overages and unexpected charges.
- [ ] Identify services or features that can be disabled safely, without
      weakening required security, recovery or alerting.
- [ ] Record the monitoring owner, dashboard or billing reports, review
      frequency, alerting and escalation for usage and expenditure; distinguish
      planned monitoring from controls actually configured and verified.
- [ ] Record estimates and unknowns without using an estimate alone to block
      necessary verification or Gate 11. Obtain separate authorization for
      spending and other operational actions.

The numbered sections 1–11 in this checklist are approval gates. Numbered
sections in the preparation document are document sections, not gate numbers.

| Release detail | Value |
|---|---|
| Reviewed branch | `release/staging-2026-12-01` |
| JWT fix / local release revision before checklist commit | `c4019f011f18f571b8d2d9f1911d8631ea7ef002` |
| Previously recorded remote revision at pre-push review | `f041ab17c902f0c98cc65fb91d3b284f6027d5b6` |
| Local and remote branch HEAD at verification | `aa0e66bd1898e33c7e79f53ed1a6f5276b3f7626` |
| Owner-approved region | Frankfurt (Europe); service configuration unverified |
| Owner-selected Web Service plan | Starter ($7/month compute); service configuration unverified |
| Hosting budget | At most $10/month; all-in costs unverified |
| Staging API architecture | One Render Docker Web Service using SQLite on persistent storage |
| Initial feature state | Authentication, marketplace, enquiries and payments disabled |
| PostgreSQL | Excluded from this staging phase |
| Production/DNS/payments | Unchanged and outside this approval |

## Approval rules

- The owner has communicated that gates 1–9 are complete. Individual
  decision details, dates, and supporting evidence are not independently
  recorded here; missing operational details remain unverified. These gates
  are not reopened by the outstanding technical verification.
- Approval of one item does not imply approval of any other item.
- On 3 December 2026 the owner authorized Gate 10 infrastructure configuration
  and Gate 11 staging deployment and synthetic testing, within the specified
  budgets and production, customer-traffic, payment and DNS restrictions.
  This historical authorization does not establish operational readiness or
  provider access and is not current permission for new operational actions.
  Renewed owner confirmation is required before deployment or recovery exercises.
- Never record secret values, provider credentials, customer data, or account
  recovery material in this document.
- Staging must remain isolated from production credentials, data, payment
  settings, customer records, and live customer traffic.

## 1. Render hosting region

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** The region determines service placement, data
  residency, latency, availability constraints, and the location of the
  persistent disk and backups.
- **Selected:** Frankfurt (Europe). The data-residency and latency rationale
  and the actual service configuration remain unverified.
- **Risks if unresolved:** Data may be stored in an unapproved jurisdiction;
  users and backup storage may experience unacceptable latency; later migration
  could require new infrastructure and data transfer.
- **Additional spending or external account access:** Region selection itself
  does not incur a documented charge, but the Render account must be accessed
  to inspect and apply the selection when separately authorized.
- **Evidence/record required:** Approved region name, approver, date, and
  data-residency rationale.

## 2. Hosting plan and 1 GB persistent disk budget

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** A paid, always-on service and persistent disk
  create recurring costs. The smallest published tier is a price floor, not a
  capacity recommendation.
- **Selected:** Starter compute at $7/month, a proposed 1 GB persistent disk,
  with a previously stated $10/month planning figure. The prior compute-and-disk estimate
  was $7.25/month before workspace fees, taxes, and usage overages. Current
  pricing, workspace plan, existing charges, taxes, workload suitability,
  disk configuration and all-in costs remain unverified.
- **Risks if unresolved:** Service creation could produce unapproved charges;
  an undersized plan may fail under workload; an inappropriately sized disk may
  become full; disk capacity cannot be relied on to reduce after creation.
- **Additional spending or external account access:** **Yes.** The owner
  selected the plan; actual all-in costs and permission to proceed with
  account-changing actions remain subject to owner authorization.
- **Evidence/record required:** Current quote/price, plan, region, disk size,
  fixed and usage charges, monitoring approach, approver, and date.

## 3. Approved staging frontend and API domains

**Approval status: PARTIAL — owner approval reported; exact frontend evidence unrecorded**

- **Why approval is required:** `CORS_ORIGIN` and `PUBLIC_SITE_URL` require
  exact trusted HTTPS origins. The frontend's public
  `PUBLIC_API_BASE_URL` must identify the staging API without a path or
  credentials. Initial staging can use provider-assigned HTTPS hostnames to
  avoid a DNS change.
- **Details to verify:** The intended Render API currently uses the provider-
  assigned origin `https://propinet-global-staging-1208.onrender.com`. The exact
  separate Netlify staging frontend origin remains unrecorded, as does owner
  confirmation that provider-assigned hostnames are sufficient. Custom staging
  subdomains require separate DNS and TLS approval.
- **Risks if unresolved:** CORS or password-reset links may fail; production
  origins could accidentally receive staging traffic; custom-domain
  configuration could affect live DNS; a frontend preview could expose or call
  the wrong environment.
- **Additional spending or external account access:** Render/Netlify account
  access is required when values are applied. Provider-assigned hostnames may
  avoid additional domain charges; custom domains require separate DNS/TLS
  authorization.
- **Evidence/record required:** Approved frontend origin, API origin,
  `PUBLIC_API_BASE_URL`, CORS list, and whether custom DNS is excluded or
  separately authorized.

The Render backup scheduler runs its first cycle immediately after successful
startup. Before authorizing a retry, record a separate approval for
`STAGING_BACKUP_R2_WRITE_APPROVED=true` only after confirming the exact staging
R2 destination, prefix, credential scope, alert recipient and independently
held age private identity. The code-level attestation prevents an accidental
unapproved write but does not prove Cloudflare permissions or account isolation.

## 4. Named staging operators, MFA and access controls

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** Staging operators need least-privilege access
  to configure services, manage secrets, inspect logs, and execute recovery
  procedures. Accountability and emergency response depend on named access.
- **Details to verify:** Staging owner, operators, secret custodians,
  least-privilege roles, MFA, access review, removal/rotation procedure, and
  incident escalation path are not recorded here.
- **Risks if unresolved:** Shared accounts and excessive privileges increase
  compromise risk; secrets may be exposed; changes may be untraceable; an
  incident may have no accountable responder.
- **Additional spending or external account access:** Render, Netlify, email,
  SMS, backup-storage, or GitHub account access may be required depending on
  assigned roles. Paid user seats or plan features must be separately approved.
- **Evidence/record required:** Redacted operator role register, MFA
  confirmation, access scopes, approver, review date, and emergency-contact
  method.

## 5. Staging-only Resend and Twilio configuration

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** Production-mode startup currently requires
  both email and SMS configuration. Staging must use isolated providers,
  senders, keys, recipients, and limits so no live customer is contacted and
  no production account is reused.
- **Details to verify:** Staging-only Resend and Twilio accounts or controlled
  sub-environments, verified staging senders, permitted synthetic recipients,
  message-use limits, and named operators are not recorded here. Private
  entry of `RESEND_API_KEY`, `EMAIL_FROM`, `TWILIO_ACCOUNT_SID`,
  `TWILIO_AUTH_TOKEN`, and `TWILIO_FROM_NUMBER` requires separate authorization.
- **Risks if unresolved:** The API will not become ready; messages could be
  sent to real recipients or billed unexpectedly; production provider
  credentials could be exposed or reused; sender verification may fail.
- **Additional spending or external account access:** **Likely.** Provider
  account access and provider usage may create charges. Budget and account
  changes require separate explicit approval. Secret values must never be
  entered in this document or chat.
- **Evidence/record required:** Redacted provider/account identifiers, sender
  verification state, approved test-recipient list, usage limits, MFA/role
  confirmation, and owner approval.

## 6. Encrypted off-volume backups and retention policy

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Operational readiness: NOT YET OPERATIONALLY VERIFIED.**
- **Local verification: PARTIALLY VERIFIED.** On 2 December 2026, the focused
  SQLite backup and restore suite passed 10 tests with no failures or skips
  using synthetic local databases. It exercised live WAL backup, integrity and foreign-key checks,
  rejection of corrupt or foreign-key-invalid sources, and restore to an
  absent target without overwriting an existing file.
- **Off-volume status:** The backup command reports a SHA-256 checksum. An
  optional repository export script encrypts a validated backup using `age`;
  it does not transfer or upload it. The runtime image now includes `age`,
  and a synthetic encrypted SQLite backup and restore passed inside the image.
  An opt-in scheduler combines backup and encryption, reports success or
  failure, and can call operator-provided transfer and alert adapters. Local
  tests exercise synthetic transfer/readback and alert failure; staging
  scheduling, alert delivery, key custody, and remote storage have not been
  operationally verified. An R2 adapter is included and mock-tested, but no
  real R2 destination or credentials are known to be configured or verified.
  Compare independently protected checksums after every transfer.
- **Local recovery tooling:** An encrypted-restore command verifies ciphertext
  and plaintext checksums and restores to an absent target. Synthetic local
  tests exercised the scheduled backup, real encryption and encrypted restore.
  The [five previously skipped tests](./STAGING-RENDER-PREPARATION.md#local-encrypted-recovery-evidence)
  are recorded as passing on 3 December 2026 using synthetic data and mocked
  R2; this review found no retained test transcript and did not rerun them.
  They do not prove staging disk access, real provider transfer, independent
  recovery or alert delivery.
- **Workstation-encryption alternative, not approved or verified:** Transfer a validated backup
  over an authenticated encrypted connection to an authorized operator
  workstation, encrypt it there using a tool such as
  [age](https://github.com/FiloSottile/age), and upload it to approved private
  off-volume storage. Protect any plaintext copy on the workstation and remove
  it under an approved retention procedure. Keep the decryption key separately
  under controlled access. Verify checksums and test downloading, decrypting,
  and restoring the copy. Service-to-workstation access, key custody, and the
  destination remain unverified; this proposal authorizes no account access or
  spending. This is distinct from the rehearsal plan's proposed encryption
  before transfer; neither alternative is approved for execution.
- **Cost consideration:** The previously estimated Starter service and 1 GB
  disk total $7.25/month before other charges. The current hosting ceiling is
  $10/month. [Backblaze B2](https://www.backblaze.com/pricing.md) is
  one possible storage provider, not an approved selection; it publishes a
  first 10 GB free allowance and usage charges, with rates that may vary by
  region. Actual account eligibility, storage location, transfers, taxes,
  other charges, and all-in cost remain unverified.
- **Why approval is required:** The basic backup script produces an
  integrity-checked file; the opt-in scheduler, encryption and R2 adapter
  require separately approved configuration and operational verification.
  The runtime image includes `age`; an independent recovery host needs it too.
  Backups stored only at `/app/data/backups` remain in the persistent disk's
  failure domain and do not protect against disk loss. The current staging
  template uses R2; an alternative destination requires separately reviewed
  implementation and explicit owner approval.
- **Details to verify:** The encrypted off-volume/off-platform destination,
  transfer method, named access, retention schedule, deletion process, backup
  frequency, checksum verification, failure alerts, and isolated restore
  testing are not recorded here.
- **Risks if unresolved:** Disk loss, corruption, or provider failure could
  destroy both the live database and its same-volume backups; unencrypted
  copies could expose customer or administrator data; backups may be retained
  too briefly or for too long.
- **Additional spending or external account access:** **Likely.** External
  storage and retrieval, encryption-key, or provider account access may
  involve recurring cost and must be approved separately.
- **Evidence/record required:** Approved storage service, encryption model,
  least-privilege transfer credentials, schedule, retention counts/duration,
  access-review owner, offload checksum, and isolated restore result.
- **Independent recovery: NOT VERIFIED.** Rehearse retrieval of a real
  off-volume copy on a separate recovery host without the original volume or
  host; compare independently protected ciphertext and plaintext checksums,
  verify integrity and foreign keys, and validate a compatible application
  and synthetic records. Record the operator, timing and outcome.
- **Real R2 transfer and retrieval: NOT VERIFIED.** The adapter and mock tests exist, but
  approved account/bucket/prefix, location and failure-domain separation,
  least-privilege access, cost, retention, lifecycle, real upload/readback
  and later retrieval are not verified. Scheduler supervision, backup-age
  monitoring, failure alerts and escalation also require operational evidence.
- **Key custody: NOT VERIFIED.** Identify authorized custodians and
  recovery operators, separate storage and access controls, key backup/escrow,
  rotation and loss/revocation procedures; test authorized key recovery
  independently. Record roles and results only, never key or credential values.
- **Monitoring: NOT VERIFIED.** Independently verify scheduler supervision,
  backup freshness and failure alerts, delivery and escalation.
- **Rehearsal plan:** The owner approved documentation only. The
  [synthetic disaster-recovery plan](./STAGING-RENDER-PREPARATION.md#controlled-synthetic-disaster-recovery-rehearsal-plan)
  remains unexecuted. Separate owner approval must specify the synthetic-only
  scope, operators and verifier, storage and recovery host, key-custody method,
  permitted provider access, time window, costs and stop conditions before
  any operational action. Deployment and customer-facing changes require
  separate authorization.

## 7. RPO and RTO targets

**Approval status: COMPLETE — owner reported; operational results unverified**

- **Why approval is required:** Backup frequency and recovery design must be
  derived from acceptable data loss and downtime. SQLite has no high
  availability; recovery means restoring the latest usable backup.
- **Owner-approved targets:** RPO of 24 hours and RTO of 8 hours. Approval of
  the targets does not establish that either has been achieved.
- **RPO: NOT VERIFIED.** Demonstrate that a retrievable, usable off-volume
  recovery point is at most 24 hours old at the incident measurement point.
  The template's 12-hour scheduler interval is not proof: job duration, failures,
  detection, escalation and remediation affect the age of the usable copy.
- **RTO: NOT VERIFIED.** Time an independent end-to-end recovery from
  incident declaration through verified service readiness, including operator
  response, access, retrieval, decryption, restore and validation; demonstrate
  completion within 8 hours. Local restore timings exclude essential stages.
- **Details to verify:** Backup and alert operation, rehearsal cadence,
  response window and measurement evidence are not recorded here.
- **Risks if unresolved:** The backup schedule may not meet operational needs;
  incident responders may not know which backup is acceptable; recovery may
  exceed expected downtime; loss since the latest backup may be
  underestimated.
- **Additional spending or external account access:** No direct cost to record
  the targets. Meeting shorter targets may require paid storage, monitoring,
  or provider capabilities and therefore needs separate approval.
- **Evidence/record required:** Approved RPO/RTO, rationale, backup cadence,
  restore target, measurement method, approver, and date.

## 8. Monitoring, alerting and incident ownership

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** `/api/health` proves only process liveness.
  Deployment safety requires readiness, restart, database, disk, migration,
  backup-age, backup-failure, notification, and application-error visibility.
- **Details to verify:** Monitored signals, thresholds, alert channel, on-call
  recipients, escalation window, maintenance windows, incident commander, and
  evidence-retention period are not recorded here. Monitoring must distinguish
  staging from production.
- **Risks if unresolved:** Failures may remain undetected; repeated restarts or
  disk exhaustion may cause data loss; stale backups may be mistaken for valid
  recovery points; sensitive data may enter logs or unsupported alert channels.
- **Additional spending or external account access:** **Possible.** Render,
  monitoring, logging, and alerting accounts may require access and paid
  features. Any associated cost requires separate approval.
- **Evidence/record required:** Named dashboard/alert owner, monitored
  endpoints and resources, thresholds, test-trigger results, recipient list,
  escalation path, and review date.

## 9. Rollback responsibilities and procedure

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Operational readiness: NOT YET OPERATIONALLY VERIFIED.** An optional
  SQLite write lock has been tested locally during snapshot creation, but
  does not prevent writes after the snapshot. Sustained write pause,
  post-shutdown recovery access, and restored-database activation have not
  been verified in staging.
- **Local offline maintenance:** An application startup gate, checked restore
  and preservation/rollback procedure have been tested with synthetic data,
  including interruption. An incomplete restore marker blocks maintenance
  exit until an operator resolves the interruption. Entry requires the
  application and all independent SQLite users to be stopped; the gate does
  not stop running processes or verify provider access, image compatibility
  or staging behavior.
- **Local implementation:** The restore tool checks the backup and restored
  copy, refuses existing targets and sidecars, optionally verifies an expected
  checksum, and reports a checksum. The application
  reads `DATABASE_PATH`; the recovery guide describes restoring to that path
  after preserving the original and starting the API. Neither activation nor
  rollback of the application and database has been rehearsed in staging.
- **Remaining gaps:** An authorized write-pause method, an encrypted
  off-volume copy procedure, access to the disk and tools after shutdown,
  activation of the restored database, and a prior-image rollback procedure
  require implementation or operational verification as appropriate. The
  backup guide now places backup and recovery-access verification before
  shutdown; this ordering has not been rehearsed in staging. Follow the
  safeguards below only after the method is verified.
- **Possible recovery approach, not approved or verified:** A supervised
  maintenance mode might allow disk and tool access while the application is
  stopped, but could require application or startup-wrapper changes and
  provider compatibility testing. If no supported, verified recovery access
  method exists, recovery is blocked. Manual operation may use the existing
  backup and restore scripts; automation, alerts, storage, and key management
  may require additional tooling or infrastructure.
- **Verification before reliance:** Rehearse backup, encryption, transfer,
  download, decryption, and restore with synthetic data; compare checksums and
  verify integrity and foreign keys. Prove the write pause stops all writers
  and recovery access works with the application stopped. Rehearse preserving
  the database and sidecars, restoring to the absent active path, and starting
  the matching prior image; verify migrations, readiness, synthetic records,
  recovery ownership, retention, RPO/RTO, and full costs. Any staging or
  account-changing activity requires separate authorization.
- **Why approval is required:** A disk-backed redeploy stops the previous
  service instance before starting its replacement. A release or schema change
  can require both an application rollback and a database restore.
- **Details to verify:** Rollback decision-maker, executor, verifier, prior
  release selection, critical row-count checks, communication path, and
  success/abort criteria are not recorded here. Verify the approved procedure
  against the safe sequence below.
- **Risks if unresolved:** Operators may overwrite evidence or the live
  database, restore the wrong backup, run two processes against SQLite, or
  prolong an incident while seeking authority.
- **Additional spending or external account access:** Render, backup-storage,
  monitoring, and GitHub access are required for an actual rollback. The
  documented tabletop review requires no spending; executing rollback requires
  the separately approved incident or deployment context.
- **Evidence/record required:** Named roles, prior revision identifier, backup
  checksum, preserved live-file location, integrity/FK results, row-count
  baseline, rollback command record, readiness checks, and final approval.
- **Required safe sequence:**
  1. Record and retain the current release image/revision for a potential
     rollback, together with the matching pre-release backup made in step 2.
  2. Verify and coordinate a write-pause method; do not assume one exists.
     While the authorized staging service and backup tool are accessible,
     create a consistent backup. Verify integrity and foreign keys, copy it
     off-volume, and verify its checksum and accessibility. Without a verified
     write pause, later writes may be lost.
  3. Before shutdown, verify that the approved recovery method can access the
     preserved database, backup, and restore tools after shutdown. Do not
     assume the service or its tools will remain accessible. If backup or
     recovery access cannot be verified, stop the procedure without shutting
     down the service.
  4. Stop only the authorized staging service; preserve, never overwrite, the
     existing database and WAL sidecars.
  5. Restore only to an absent target and verify integrity, foreign keys,
     permissions, ownership, and checksum. Restoring directly to the now-absent
     configured database path is a proposed activation method, not yet
     operationally verified.
  6. Start the recorded prior image only after the matching database is in
     place using the verified activation method. Verify image and database
     compatibility before startup; migrations run automatically at startup.
  7. Verify readiness, critical row counts, and approved synthetic workflows;
     record any data lost since the selected backup.
  8. Keep the preserved failed state until the owner approves disposal.

## 10. Explicit authorization for staging infrastructure configuration

**Approval status: HISTORICAL CONDITIONAL AUTHORIZATION — implementation incomplete**

- **Why approval is required:** Replacing Blueprint placeholders, connecting a
  provider account, creating a Render service or disk, and entering
  environment values are paid/account-changing operations. Reviewing or pushing
  the source branch did not authorize them.
- **Local configuration:** The preparation template now specifies Frankfurt,
  the published `0.5c-512mb` plan, one instance, a 1 GB `/app/data` disk,
  Docker and `/api/ready`. At the time of this assessment the branch did not
  contain the local recovery changes. Confirm the reviewed revision and its
  CI results on that branch before any deployment.
  The template does not create resources or enforce spending limits.
- **Local verification, 3 December 2026:** The complete local suite reported
  331 passed, 0 failed and 0 skipped, including disposable PostgreSQL tests.
  Frontend and Docker builds passed. A synthetic restored database was started
  on loopback and passed readiness; an incompatible schema failed as expected.
  An isolated Docker-image rehearsal measured snapshot age 1.059 seconds and
  restore plus local readiness 1.021 seconds. This did not retrieve an off-site
  backup or measure incident response, and does not establish staging RPO/RTO.
  The offline production dependency audit reported no vulnerabilities in
  cached data, and the changed-file secret/artifact scan and diff whitespace
  check passed; the scan is heuristic.
- **Configured and provider-verified:** No staging service, storage, secrets,
  scheduler, alerts or recovery access have been verified by this work.
- **Historical owner authorization:** The owner authorized staging account
  configuration, deployment and synthetic testing on 3 December 2026 within
  the stated spending and operational boundaries. Provider and access choices
  remain open. This record is not current permission for operational actions.
- **External dependencies:** Verify the actual workspace and charges, approved
  backup destination and key custody, independent scheduler/alert supervision,
  disk access and a recoverability rehearsal. Render Blueprint validation
  returned `need_payment_info`; the owner must resolve billing privately.
- **Current cost policy:** The approved monthly ceilings are $10 for hosting,
  $2 combined for communications, and $2 for external backups, including R2
  backup charges. The earlier $15 R2 figure is historical. Assess fixed fees,
  usage, optional services, surprise charges and
  monitoring without blocking necessary verification or Gate 11 on an
  estimate alone. Separate spending and operational authorization is still
  required. See the
  [cost register](./STAGING-RENDER-PREPARATION.md#cost-register--planning-limits-not-enforced-caps).
- **Historical R2 budget revision, 4 December 2026:** The owner previously
  recorded a $15/month R2 allowance and a separate $2 backup ceiling; the later
  $2/month external-backup ceiling supersedes that allowance for backups.
  The earlier `need_payment_info` result above
  concerns Render, not a confirmed R2 billing restriction.
- **Historical owner approval:** The owner communicated bounded staging infrastructure
  approval, selecting Frankfurt, Starter and a $10/month hosting ceiling.
  The expanded 3 December authorization included staging deployment but did
  not authorize exceeding cost limits or exposing customer traffic.
  The historical bounded scope included the following actions, subject to
  those conditions; new operational actions require owner approval:
  - connect the Render account;
  - use the approved reviewed branch and commit;
  - confirm the plan, region, reviewed branch and approved commit;
  - create the single paid Web Service and 1 GB disk;
  - configure approved non-secret variables;
  - enter approved staging-only secrets privately;
  - configure health checks and monitoring;
  - record access and cost evidence.
- **Risks if unresolved:** Infrastructure may be created with an unapproved
  region, plan, budget, access model, or secret set; spending and security
  ownership may be unclear.
- **Outstanding conditions:** Review workspace charges, taxes and other costs
  and their monitoring, provide billing through the provider only with separate authorization, establish
  access restrictions, and select backup and alert destinations. The earlier
  review recorded that no staging infrastructure had been created; its current
  state has not been provider-verified in this documentation review.
- **Additional spending or external account access:** **Yes.** Historically
  authorized staging expenditure was bounded; provider charges remain
  unverified and new operational actions require owner approval.
- **Evidence/record required:** Exact approved scope, account/owner, plan,
  region, cost monitoring, commit, operator, approver, date, and expiry or
  revocation condition.
- **Evidence available:** The owner identified Frankfurt and Starter, previously
  stated a $10/month ceiling, and communicated that Gates 1–9 were completed.
  The ceiling is historical and no longer mandatory.
  Individual gate dates and supporting evidence are not recorded. Render's
  published pricing lists $7/month for the selected compute tier and
  $0.25/GB/month for a persistent disk: a 1 GB disk yields an estimated
  $7.25/month before workspace fees, taxes and usage overages. Actual total
  costs remain unverified. A 5 December read-only service listing showed no
  services in the then-accessible workspace; it does not establish the current
  inventory. The later owner-reported staging service and its environment
  settings require independent verification.
- **Release verification at pre-push review:** Local commit
  `c4019f011f18f571b8d2d9f1911d8631ea7ef002` contained the JWT test fix.
  Earlier local tests passed on Node 22 and Node 24, including the formerly
  failing test. At that review, the remote branch pointed to
  `f041ab17c902f0c98cc65fb91d3b284f6027d5b6`, whose test jobs failed, and
  GitHub CI for the fix was unverified.
- **Independently verified release facts:** The local and remote release
  branches both pointed to `aa0e66bd1898e33c7e79f53ed1a6f5276b3f7626`
  during this review; that commit includes the earlier JWT fix and checklist.
  GitHub Actions run 46959860889 passed the Node 22, Node 24, Docker and
  configuration jobs for that commit. Review snapshot: on 2 December 2026,
  the checklist changes under review were not part of that verified commit.
  Recheck the revision and CI before any separately authorized staging action.

## 11. Separate authorization for staging deployment and testing

**Approval status: HISTORICALLY AUTHORIZED — renewed owner confirmation required**

- **Why approval is required:** Infrastructure configuration is distinct from
  building/deploying the application and executing network, browser,
  notification, persistence, backup, and rollback tests. Tests can contact
  external providers and must not affect real users.
- **Decision needed:** Obtain renewed owner confirmation before deployment or
  recovery exercises and finalize the bounded staging deployment and test
  plan after configuration is verified. Identify the exact commit, permitted
  test actors/recipients, allowed synthetic workflows, monitoring observer,
  stop conditions, evidence to collect, and acceptance criteria.
- **Risks if unresolved:** A configured service could deploy unexpectedly;
  tests could send external messages, consume paid quotas, expose data, enable
  gated features, or be mistaken for production acceptance.
- **Additional spending or external account access:** **Likely.** Render,
  Netlify, email/SMS, backup storage, and monitoring may be accessed and usage
  may create charges. Production services and real recipients must remain
  excluded.
- **Evidence/record required:** Approved commit, deployment command/trigger,
  test matrix, synthetic-account/recipient authorization, observation plan,
  stop conditions, expected gates, backup/restore evidence, rollback result,
  approver, and date.
- **Local deployment control prepared:** The manual
  [staging workflow](./.github/workflows/staging-deploy.yml) requires the
  protected `staging` environment, an explicit `DEPLOY-STAGING` confirmation,
  exact release-branch SHA matching, successful four-job CI for that SHA, and a
  parsed Blueprint check that staging remains one-instance SQLite with all
  authentication, marketplace, enquiry, payment and investment-fee gates false
  before a Render deployment hook can be called. Its post-deploy check verifies
  readiness, the disabled launch features, disabled payment catalog state and a
  `503` response from the unsigned payment webhook. The workflow has not been
  dispatched. The Render hook, exact staging HTTPS origin, and GitHub
  environment reviewer configuration remain external dependencies.

## Security evidence gates (3 December 2026)

The 3 December worktree assessment is in [SECURITY-REVIEW.md](./SECURITY-REVIEW.md#release-staging-security-gap-assessment-3-december-2026).
Its evidence applies to the then-uncommitted local changes, not a deployed revision.
This assessment does not authorize a commit, push, deployment, provider
access or changes to production, DNS or external services.

- [ ] Before any release commit or promotion, establish an independently
  enforced artifact check or a controlled, recorded index scan and review.
  The local hook is optional and bypassable; a CI check after pushing does not
  prevent sensitive data from entering Git history.
- [ ] Before staging recovery approval or reliance on persistent staging data,
  verify encrypted off-volume backup, protected checksums, key custody, alerts
  and independent recovery, including the 24-hour RPO and 8-hour RTO. The five
  `age`-dependent tests are recorded as passing locally on 3 December 2026;
  they and the image rehearsals do not establish staging access or independent
  off-volume recovery.
- [ ] Before enabling password reset for real users, verify the trusted site
  origin, controlled delivery, monitoring and proxy/rate-limit configuration
  under separate authorization. Local reset delivery tests mock the provider.
- [ ] Before exposing legacy real accounts, approve a compatible verified-email
  reset and risk-handling plan for bcrypt prefix collisions. Do not silently
  migrate passwords. Resolve or explicitly approve the existing automatic
  default-administrator credential rotation exception before production use.
- [ ] If PostgreSQL is ever brought into scope, run the four skipped tests on
  a disposable loopback database and verify the applicable schema and runtime.
  PostgreSQL remains excluded from the current SQLite staging phase.
- [ ] Keep backup artifacts outside repositories, inventory custom locations
  and review release contents. The index scanner cannot identify every renamed,
  encrypted, compressed or headerless backup, nor scan Git history.

## Final authorization gate

Gate 10's conditional authorization and Gate 11's staging authorization are
historical; implementation and verification remain incomplete. Any new
operational action requires owner approval. Renewed owner confirmation is
required before deployment or recovery exercises; do not deploy until the
access model and required operational details are established. Recovery
approval remains blocked by the unverified independent restore, real
off-volume transfer, key custody, monitoring and RPO/RTO evidence above.
Previous authorization does not change production, DNS, billing, payment
state, production secrets, or customer traffic.

### Approval record

| Item | Decision | Approver | Date | Conditions/evidence |
|---|---|---|---|---|
| 1. Render region | COMPLETE — owner reported | Owner | Not recorded | Frankfurt selected; rationale not recorded |
| 2. Plan and disk budget | COMPLETE — owner reported | Owner | Not recorded | Starter selected; current hosting ceiling is $10/month; all-in cost unverified |
| 3. Staging domains | COMPLETE — owner reported | Owner | Not recorded | Exact origins not recorded |
| 4. Operators and access | COMPLETE — owner reported | Owner | Not recorded | Role and access details not recorded |
| 5. Resend and Twilio | COMPLETE — owner reported | Owner | Not recorded | Provider and sender details not recorded |
| 6. Off-volume backup and retention | COMPLETE — owner reported | Owner | Not recorded | Destination and policy details not recorded |
| 7. RPO and RTO | COMPLETE — owner reported | Owner | 3 December 2026 for targets; original completion date not recorded | Owner-approved RPO 24 hours and RTO 8 hours; achievement NOT VERIFIED |
| 8. Monitoring and incidents | COMPLETE — owner reported | Owner | Not recorded | Monitoring and ownership details not recorded |
| 9. Rollback responsibilities | COMPLETE — owner reported | Owner | Not recorded | Roles and procedure details not recorded |
| 10. Infrastructure configuration | HISTORICAL CONDITIONAL AUTHORIZATION — incomplete | Owner | 3 December 2026 | Billing, access and provider details outstanding; new operational actions require owner approval |
| 11. Deployment and testing | HISTORICALLY AUTHORIZED — not deployed | Owner | 3 December 2026 | Staging only; synthetic data; customer traffic prohibited; renewed confirmation required before deployment or recovery exercises |
