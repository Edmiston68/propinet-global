# PROPINET GLOBAL staging approval checklist

**Status: PREPARATION ONLY**

This checklist records the owner's communicated decisions and outstanding
verification. It does not itself authorize spending, account access, secret
creation, DNS changes, infrastructure creation, deployment, testing against
deployed services, or payment activation.

| Release detail | Value |
|---|---|
| Reviewed branch | `release/staging-2026-12-01` |
| Local release revision before checklist commit | `c4019f011f18f571b8d2d9f1911d8631ea7ef002` |
| Remote release revision at pre-push review | `f041ab17c902f0c98cc65fb91d3b284f6027d5b6` |
| Selected region | Frankfurt (Europe) |
| Selected Web Service plan | Starter ($7/month compute) |
| Hosting budget ceiling | $10/month maximum; all-in costs unverified |
| Staging API architecture | One Render Docker Web Service using SQLite on persistent storage |
| Initial feature state | Authentication, marketplace, enquiries and payments disabled |
| PostgreSQL | Excluded from this staging phase |
| Production/DNS/payments | Unchanged and outside this approval |

## Approval rules

- The owner has communicated that gates 1–9 are complete. Individual
  decision details, dates, and supporting evidence are not independently
  recorded here; missing operational details remain unverified.
- Approval of one item does not imply approval of any other item.
- Infrastructure configuration, secret entry, and deployment are separate
  authorization gates.
- Gate 10 is conditionally approved but incomplete; Gate 11 is CLOSED.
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
  and a maximum $10/month hosting budget. The prior compute-and-disk estimate
  was $7.25/month before workspace fees, taxes, and usage overages. Current
  pricing, workspace plan, existing charges, taxes, workload suitability,
  disk configuration, and compliance with the all-in ceiling remain
  unverified.
- **Risks if unresolved:** Service creation could produce unapproved charges;
  an undersized plan may fail under workload; an inappropriately sized disk may
  become full; disk capacity cannot be relied on to reduce after creation.
- **Additional spending or external account access:** **Yes.** This item
  requires explicit spend authorization and Render account access.
- **Evidence/record required:** Current quote/price, plan, region, disk size,
  monthly budget ceiling, approver, and date.

## 3. Approved staging frontend and API domains

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** `CORS_ORIGIN` and `PUBLIC_SITE_URL` require
  exact trusted HTTPS origins. The frontend's public
  `PUBLIC_API_BASE_URL` must identify the staging API without a path or
  credentials. Initial staging can use provider-assigned HTTPS hostnames to
  avoid a DNS change.
- **Details to verify:** Exact staging frontend and API origins and whether
  provider-assigned hostnames are sufficient are not recorded here. Custom
  staging subdomains require separate DNS and TLS approval.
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

- **Why approval is required:** The application backup script produces an
  integrity-checked file but does not encrypt, schedule, or upload it.
  Backups stored only at `/app/data/backups` remain in the persistent disk's
  failure domain and do not protect against disk loss.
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

## 7. RPO and RTO targets

**Approval status: COMPLETE — owner reported; evidence not recorded**

- **Why approval is required:** Backup frequency and recovery design must be
  derived from acceptable data loss and downtime. SQLite has no high
  availability; recovery means restoring the latest usable backup.
- **Details to verify:** Staging recovery point objective (maximum acceptable
  data loss), recovery time objective (maximum acceptable outage), backup
  frequency, restore rehearsal cadence, and operator response window are not
  recorded here.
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
  1. Record the current release and image/revision.
  2. Stop only the authorized staging service.
  3. Create and verify a backup, then copy and checksum it off-volume.
  4. Preserve, never overwrite, the existing database and WAL sidecars.
  5. Restore only to an absent target and verify integrity, foreign keys,
     permissions, ownership, and checksum.
  6. Deploy the recorded prior revision.
  7. Verify readiness, critical row counts, and approved synthetic workflows.
  8. Keep the preserved failed state until the owner approves disposal.

## 10. Explicit authorization for staging infrastructure configuration

**Approval status: CONDITIONALLY APPROVED — incomplete**

- **Why approval is required:** Replacing Blueprint placeholders, connecting a
  provider account, creating a Render service or disk, and entering
  environment values are paid/account-changing operations. Reviewing or pushing
  the source branch did not authorize them.
- **Conditional approval, not permission to proceed:** The owner previously
  communicated bounded infrastructure-configuration approval, subject to the
  conditions below and separate itemized authorization. The following actions
  are a proposed scope for confirmation, not authorization to perform them:
  - connect the Render account;
  - use the approved reviewed branch and commit;
  - replace plan, region, and branch placeholders;
  - create the single paid Web Service and 1 GB disk;
  - configure approved non-secret variables;
  - enter approved staging-only secrets privately;
  - configure health checks and monitoring;
  - record access and cost evidence.
- **Risks if unresolved:** Infrastructure may be created with an unapproved
  region, plan, budget, access model, or secret set; spending and security
  ownership may be unclear.
- **Outstanding conditions:** Verify current workspace plan, accrued charges,
  taxes and other costs against the $10/month ceiling. Verify a supported
  method to create the service without an initial deployment. The documented
  normal creation flow starts an initial deployment; disabling auto-deploy
  does not establish that the initial deployment is avoided. If creation
  triggers deployment, stop and obtain separate Gate 11 authorization before
  creation. Confirm the exact approved revision and missing operational details
  before any separately authorized action. No infrastructure has been created.
- **Additional spending or external account access:** **Yes.** This item
  explicitly permits account access and paid resource creation only after
  separate, itemized owner authorization.
- **Evidence/record required:** Exact approved scope, account/owner, plan,
  region, budget ceiling, commit, operator, approver, date, and expiry or
  revocation condition.
- **Evidence available:** The owner identified Frankfurt, Starter and the
  $10/month ceiling, and communicated that Gates 1–9 were completed.
  Individual gate dates and supporting evidence are not recorded. Render's
  published pricing lists $7/month for the selected compute tier and
  $0.25/GB/month for a persistent disk: a 1 GB disk yields an estimated
  $7.25/month before workspace fees, taxes and usage overages. Actual total
  costs remain unverified. A read-only service listing showed no services;
  no staging environment variables or secret values have been verified.
- **Release verification at pre-push review:** Local commit
  `c4019f011f18f571b8d2d9f1911d8631ea7ef002` contained the JWT test fix.
  Earlier local tests passed on Node 22 and Node 24, including the formerly
  failing test. At that review, the remote branch pointed to
  `f041ab17c902f0c98cc65fb91d3b284f6027d5b6`, whose test jobs failed, and
  GitHub CI for the fix was unverified. Verify the current remote revision and
  CI results before any separately authorized staging action.

## 11. Separate authorization for staging deployment and testing

**Approval status: CLOSED — separate explicit authorization required**

- **Why approval is required:** Infrastructure configuration is distinct from
  building/deploying the application and executing network, browser,
  notification, persistence, backup, and rollback tests. Tests can contact
  external providers and must not affect real users.
- **Decision needed:** Approve a separate, bounded staging deployment and test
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

## Final authorization gate

Do not create or configure infrastructure while Gate 10 conditions or required
operational details remain unverified. Do not deploy or test a deployed service
while Gate 11 is CLOSED.

Conditional approval of item 10 does not authorize bypassing its conditions
or Gate 11. Approval of item 11 must be obtained separately before any
deployment or deployed testing. Neither approval changes production, DNS,
billing policy, payment state, production secrets, or customer traffic.

### Approval record

| Item | Decision | Approver | Date | Conditions/evidence |
|---|---|---|---|---|
| 1. Render region | COMPLETE — owner reported | Owner | Not recorded | Frankfurt selected; rationale not recorded |
| 2. Plan and disk budget | COMPLETE — owner reported | Owner | Not recorded | Starter and $10 ceiling selected; all-in cost unverified |
| 3. Staging domains | COMPLETE — owner reported | Owner | Not recorded | Exact origins not recorded |
| 4. Operators and access | COMPLETE — owner reported | Owner | Not recorded | Role and access details not recorded |
| 5. Resend and Twilio | COMPLETE — owner reported | Owner | Not recorded | Provider and sender details not recorded |
| 6. Off-volume backup and retention | COMPLETE — owner reported | Owner | Not recorded | Destination and policy details not recorded |
| 7. RPO and RTO | COMPLETE — owner reported | Owner | Not recorded | Targets not recorded |
| 8. Monitoring and incidents | COMPLETE — owner reported | Owner | Not recorded | Monitoring and ownership details not recorded |
| 9. Rollback responsibilities | COMPLETE — owner reported | Owner | Not recorded | Roles and procedure details not recorded |
| 10. Infrastructure configuration | CONDITIONALLY APPROVED — incomplete | Owner | Not recorded | Budget and no-initial-deployment conditions unverified |
| 11. Deployment and testing | CLOSED | Not authorized | Not applicable | Separate explicit authorization required |
